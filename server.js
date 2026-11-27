// Toolshed backend: zero dependencies. Node 18+.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data.json');
const PUBLIC = path.join(__dirname, 'public');

// ---------- tiny JSON database ----------
let db = { users: [], items: [], requests: [], sessions: {} };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
let saveTimer;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => {
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); }, 50); };
const uid = () => crypto.randomBytes(6).toString('hex');

// ---------- helpers ----------
const CATEGORIES = ['Hand tools', 'Power tools', 'Garden', 'Kitchen', 'Ladders & access', 'Camping', 'Other'];
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (m) => new HttpError(400, m), clean = (s, n) => String(s ?? '').trim().slice(0, n);

function hash(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); }
function verify(pw, stored) {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 64)); }

const publicUser = (u) => u && ({ id: u.id, name: u.name, area: u.area });
const itemView = (i) => ({ ...i, owner: publicUser(db.users.find(u => u.id === i.ownerId)) });
const reqView = (r) => ({ ...r, item: db.items.find(i => i.id === r.itemId),
  borrower: publicUser(db.users.find(u => u.id === r.borrowerId)),
  owner: publicUser(db.users.find(u => u.id === r.ownerId)) });

function auth(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  const s = db.sessions[t];
  if (!s || s.expires < Date.now()) return null;
  return db.users.find(u => u.id === s.userId) || null;
}
function needUser(req) { const u = auth(req); if (!u) throw new HttpError(401, 'Please sign in.'); return u; }
function startSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = { userId: user.id, expires: Date.now() + 14 * 864e5 }; save(); return token; }

// simple rate limit for auth endpoints
const hits = new Map();
function limit(ip) { const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 60000);
  a.push(now); hits.set(ip, a); if (a.length > 20) throw new HttpError(429, 'Too many attempts. Wait a minute.'); }

// ---------- routes ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('POST', '/api/register', (ctx) => {
  limit(ctx.ip);
  const name = clean(ctx.body.name, 60), email = clean(ctx.body.email, 120).toLowerCase(),
        area = clean(ctx.body.area, 60), pw = String(ctx.body.password || '');
  if (!name || !area) throw bad('Name and neighbourhood are required.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Enter a valid email address.');
  if (pw.length < 8) throw bad('Password must be at least 8 characters.');
  if (db.users.some(u => u.email === email)) throw bad('That email is already registered.');
  const user = { id: uid(), name, email, area, pass: hash(pw), joined: new Date().toISOString() };
  db.users.push(user);
  return { token: startSession(user), user: publicUser(user) };
});
route('POST', '/api/login', (ctx) => {
  limit(ctx.ip);
  const u = db.users.find(x => x.email === clean(ctx.body.email, 120).toLowerCase());
  if (!u || !verify(String(ctx.body.password || ''), u.pass)) throw new HttpError(401, 'Email or password is wrong.');
  return { token: startSession(u), user: publicUser(u) };
});
route('POST', '/api/logout', (ctx) => {
  delete db.sessions[(ctx.req.headers.authorization || '').replace('Bearer ', '')]; save(); return { ok: true }; });
route('GET', '/api/me', (ctx) => ({ user: publicUser(auth(ctx.req)), categories: CATEGORIES }));

route('GET', '/api/items', (ctx) => {
  const q = (ctx.query.get('q') || '').toLowerCase(), cat = ctx.query.get('category'), area = ctx.query.get('area');
  return db.items.filter(i => (!cat || i.category === cat) && (!q || (i.title + i.description).toLowerCase().includes(q)))
    .map(itemView).filter(i => !area || i.owner?.area.toLowerCase() === area.toLowerCase())
    .sort((a, b) => b.created.localeCompare(a.created)); });
route('POST', '/api/items', (ctx) => {
  const u = needUser(ctx.req), b = ctx.body;
  const title = clean(b.title, 80), description = clean(b.description, 500);
  if (!title) throw bad('Give the item a name.');
  if (!CATEGORIES.includes(b.category)) throw bad('Pick a category.');
  const maxDays = Math.min(Math.max(parseInt(b.maxDays) || 3, 1), 30);
  const item = { id: uid(), ownerId: u.id, title, description, category: b.category, condition: clean(b.condition, 30) || 'Good',
    maxDays, status: 'available', created: new Date().toISOString() };
  db.items.push(item); save(); return itemView(item);
});
route('DELETE', '/api/items/:id', (ctx) => {
  const u = needUser(ctx.req), i = db.items.find(x => x.id === ctx.params.id);
  if (!i) throw new HttpError(404, 'Item not found.');
  if (i.ownerId !== u.id) throw new HttpError(403, 'Only the owner can remove this.');
  if (i.status === 'lent') throw bad('This item is out on loan. Mark it returned first.');
  db.items = db.items.filter(x => x !== i);
  db.requests = db.requests.filter(r => r.itemId !== i.id); save(); return { ok: true }; });

route('POST', '/api/items/:id/request', (ctx) => {
  const u = needUser(ctx.req), i = db.items.find(x => x.id === ctx.params.id);
  if (!i) throw new HttpError(404, 'Item not found.');
  if (i.ownerId === u.id) throw bad('You can’t borrow your own item.');
  if (i.status !== 'available') throw bad('This item is on loan right now.');
  if (db.requests.some(r => r.itemId === i.id && r.borrowerId === u.id && r.status === 'pending'))
    throw bad('You already have a pending request for this item.');
  const days = Math.min(Math.max(parseInt(ctx.body.days) || 1, 1), i.maxDays);
  const r = { id: uid(), itemId: i.id, ownerId: i.ownerId, borrowerId: u.id, days,
    message: clean(ctx.body.message, 300), status: 'pending', created: new Date().toISOString() };
  db.requests.push(r); save(); return reqView(r);
});
route('GET', '/api/requests', (ctx) => {
  const u = needUser(ctx.req), mine = db.requests.filter(r => r.ownerId === u.id || r.borrowerId === u.id)
    .sort((a, b) => b.created.localeCompare(a.created)).map(reqView);
  return { incoming: mine.filter(r => r.ownerId === u.id), outgoing: mine.filter(r => r.borrowerId === u.id) };
});
route('POST', '/api/requests/:id/:action', (ctx) => {
  const u = needUser(ctx.req), r = db.requests.find(x => x.id === ctx.params.id), a = ctx.params.action;
  if (!r) throw new HttpError(404, 'Request not found.');
  const item = db.items.find(i => i.id === r.itemId), isOwner = r.ownerId === u.id, isBorrower = r.borrowerId === u.id;
  const now = new Date().toISOString();
  if (a === 'approve' && isOwner && r.status === 'pending') {
    if (item.status !== 'available') throw bad('Item is already on loan.');
    r.status = 'approved'; r.approvedAt = now; r.dueAt = new Date(Date.now() + r.days * 864e5).toISOString();
    item.status = 'lent';
    db.requests.filter(x => x.itemId === item.id && x.status === 'pending' && x !== r).forEach(x => x.status = 'declined');
  } else if (a === 'decline' && isOwner && r.status === 'pending') r.status = 'declined';
  else if (a === 'cancel' && isBorrower && r.status === 'pending') r.status = 'cancelled';
  else if (a === 'returned' && isOwner && r.status === 'approved') { r.status = 'returned'; r.returnedAt = now; item.status = 'available'; }
  else throw bad('That action isn’t possible for this request.');
  save(); return reqView(r);
});

// ---------- server ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return serveStatic(req, res, '/') ;
  res.writeHead(200, { 'Content-Type': (MIME[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
}
const send = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, decodeURIComponent(url.pathname));
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
  req.on('end', () => {
    try {
      for (const r of routes) {
        const m = r.method === req.method && url.pathname.match(r.re);
        if (!m) continue;
        let body = {};
        if (raw) { try { body = JSON.parse(raw); } catch { throw bad('Request body must be JSON.'); } }
        return send(res, 200, r.fn({ req, body, query: url.searchParams, params: m.groups || {}, ip: req.socket.remoteAddress }));
      }
      throw new HttpError(404, 'Not found.');
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      send(res, e.code || 500, { error: e instanceof HttpError ? e.message : 'Something went wrong on our side.' });
    }
  });
});
if (require.main === module) server.listen(PORT, () => console.log(`Toolshed running at http://localhost:${PORT}`));
module.exports = server;
