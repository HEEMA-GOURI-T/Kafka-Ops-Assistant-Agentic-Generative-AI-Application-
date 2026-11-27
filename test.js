// Run: npm test  (uses a temp database)
process.env.DB_FILE = require('path').join(require('os').tmpdir(), 'toolshed-test-' + Date.now() + '.json');
const assert = require('assert'), server = require('./server');
server.listen(0, async () => {
  const base = 'http://localhost:' + server.address().port;
  const call = async (m, p, b, t) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t && { Authorization: 'Bearer ' + t }) }, body: b && JSON.stringify(b) }); return { s: r.status, d: await r.json() }; };
  try {
    const a = (await call('POST', '/api/register', { name: 'Asha', email: 'a@x.in', area: 'Fairlands', password: 'password1' })).d;
    const b = (await call('POST', '/api/register', { name: 'Ravi', email: 'b@x.in', area: 'Fairlands', password: 'password2' })).d;
    const item = (await call('POST', '/api/items', { title: 'Cordless drill', category: 'Power tools', maxDays: 3 }, a.token)).d;
    const r = (await call('POST', `/api/items/${item.id}/request`, { days: 2 }, b.token)).d;
    assert.equal((await call('POST', `/api/requests/${r.id}/approve`, null, b.token)).s, 400);
    assert.equal((await call('POST', `/api/requests/${r.id}/approve`, null, a.token)).d.status, 'approved');
    assert.equal((await call('POST', `/api/items/${item.id}/request`, {}, b.token)).s, 400);
    assert.equal((await call('POST', `/api/requests/${r.id}/returned`, null, a.token)).d.status, 'returned');
    assert.equal((await call('GET', '/api/items?q=drill')).d[0].status, 'available');
    console.log('All tests passed'); process.exit(0);
  } catch (e) { console.error(e); process.exit(1); }
});
