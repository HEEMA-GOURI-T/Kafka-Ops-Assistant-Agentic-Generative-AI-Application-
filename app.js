// Toolshed frontend: vanilla JS single-page app with hash routing.
const $ = (s) => document.querySelector(s);
const state = { user: null, token: localStorage.getItem('token'), categories: [] };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

async function api(method, path, body) {
  const res = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json', ...(state.token && { Authorization: 'Bearer ' + state.token }) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { if (res.status === 401 && state.token) setSession(null); throw new Error(data.error || 'Request failed.'); }
  return data;
}
function setSession(token, user) {
  state.token = token; state.user = user || null;
  token ? localStorage.setItem('token', token) : localStorage.removeItem('token');
}
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800); }

function renderNav() {
  const on = (h) => (location.hash || '#/') === h ? ' class="on"' : '';
  $('#nav').innerHTML = `<a href="#/"${on('#/')}>Browse</a>` + (state.user
    ? `<a href="#/share"${on('#/share')}>Lend an item</a><a href="#/dashboard"${on('#/dashboard')}>My loans</a><button id="out">Sign out (${esc(state.user.name.split(' ')[0])})</button>`
    : `<a href="#/login"${on('#/login')}>Sign in</a><a href="#/register"${on('#/register')}>Join</a>`);
  $('#out')?.addEventListener('click', async () => { await api('POST', '/logout').catch(() => {}); setSession(null); renderNav(); location.hash = '#/'; });
}

// ---------- views ----------
async function browse() {
  const app = $('#app');
  app.innerHTML = `<section class="pegboard"><h1>Don’t buy it.<br>Borrow it from next door.</h1>
    <p class="lead">Toolshed connects neighbours who own tools with neighbours who need them for a weekend.</p></section>
    <div class="filters"><input id="q" type="search" placeholder="Search drills, ladders, pressure cookers…" aria-label="Search items">
    <select id="cat" aria-label="Category"><option value="">All categories</option>${state.categories.map(c => `<option>${esc(c)}</option>`).join('')}</select></div>
    <div id="list" class="grid"></div>`;
  const load = async () => {
    const items = await api('GET', `/items?q=${encodeURIComponent($('#q').value)}&category=${encodeURIComponent($('#cat').value)}`);
    $('#list').innerHTML = items.length ? items.map(card).join('') : `<div class="empty" style="grid-column:1/-1">No items match. ${state.user ? '<a href="#/share">Lend the first one.</a>' : '<a href="#/register">Join</a> and lend the first one.'}</div>`;
  };
  let t; $('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
  $('#cat').addEventListener('change', load);
  $('#list').addEventListener('click', onCardClick);
  load();
}
function card(i) {
  const mine = state.user?.id === i.ownerId;
  return `<article class="card"><span class="meta">${esc(i.category)} · ${esc(i.condition)}</span><h3>${esc(i.title)}</h3>
    <p style="margin:0">${esc(i.description) || '<span class="meta">No description.</span>'}</p>
    <p class="meta" style="margin:0">${esc(i.owner?.name)} in ${esc(i.owner?.area)} · up to ${i.maxDays} day${i.maxDays > 1 ? 's' : ''}</p>
    <div class="actions"><span class="tag ${i.status === 'available' ? 'ok' : 'lent'}">${i.status === 'available' ? 'Available' : 'On loan'}</span>
    ${mine ? `<button class="btn danger sm" data-del="${i.id}">Remove</button>`
      : i.status === 'available' ? `<button class="btn sm" data-req="${i.id}" data-max="${i.maxDays}">Request</button>` : ''}</div></article>`;
}
async function onCardClick(e) {
  const del = e.target.dataset.del, req = e.target.dataset.req;
  try {
    if (del && confirm('Remove this item from Toolshed?')) { await api('DELETE', '/items/' + del); toast('Item removed.'); route(); }
    if (req) {
      if (!state.user) { location.hash = '#/login'; return; }
      const days = parseInt(prompt(`How many days do you need it? (1 to ${e.target.dataset.max})`, '1'), 10);
      if (!days) return;
      const message = prompt('Add a note for the owner (optional):', '') ?? '';
      await api('POST', `/items/${req}/request`, { days, message }); toast('Request sent.'); 
    }
  } catch (err) { toast(err.message); }
}

function authForm(mode) {
  const reg = mode === 'register';
  $('#app').innerHTML = `<div class="panel"><h1 style="font-size:2rem">${reg ? 'Join your neighbours' : 'Sign in'}</h1>
    <form id="f" novalidate>${reg ? '<label for="name">Your name</label><input id="name" autocomplete="name" required><label for="area">Neighbourhood</label><input id="area" placeholder="e.g. Fairlands" required>' : ''}
    <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
    <label for="password">Password${reg ? ' (8+ characters)' : ''}</label><input id="password" type="password" autocomplete="${reg ? 'new' : 'current'}-password" required>
    <p class="err" id="err"></p><button class="btn">${reg ? 'Create account' : 'Sign in'}</button></form>
    <p class="meta">${reg ? 'Already a member? <a href="#/login">Sign in</a>' : 'New here? <a href="#/register">Create an account</a>'}</p></div>`;
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (id) => $('#' + id)?.value;
    try {
      const d = await api('POST', reg ? '/register' : '/login', { name: v('name'), area: v('area'), email: v('email'), password: v('password') });
      setSession(d.token, d.user); renderNav(); location.hash = '#/dashboard';
    } catch (err) { $('#err').textContent = err.message; }
  });
}

function shareForm() {
  if (!state.user) return (location.hash = '#/login');
  $('#app').innerHTML = `<div class="panel"><h1 style="font-size:2rem">Lend an item</h1><form id="f">
    <label for="title">What is it?</label><input id="title" maxlength="80" required placeholder="Cordless drill with bit set">
    <label for="category">Category</label><select id="category">${state.categories.map(c => `<option>${esc(c)}</option>`).join('')}</select>
    <label for="description">Anything borrowers should know?</label><textarea id="description" rows="3" maxlength="500" placeholder="Battery lasts about an hour. Please return charged."></textarea>
    <label for="condition">Condition</label><select id="condition"><option>Like new</option><option selected>Good</option><option>Well used</option></select>
    <label for="maxDays">Longest loan (days)</label><input id="maxDays" type="number" min="1" max="30" value="3">
    <p class="err" id="err"></p><button class="btn">Add to Toolshed</button></form></div>`;
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/items', Object.fromEntries(['title', 'category', 'description', 'condition', 'maxDays'].map(k => [k, $('#' + k).value])));
      toast('Item added.'); location.hash = '#/';
    } catch (err) { $('#err').textContent = err.message; }
  });
}

const statusTag = (s) => `<span class="tag ${s === 'approved' ? 'lent' : s === 'returned' || s === 'pending' ? 'ok' : 'bad'}">${{ pending: 'Waiting', approved: 'On loan', declined: 'Declined', returned: 'Returned', cancelled: 'Cancelled' }[s]}</span>`;
async function dashboard() {
  if (!state.user) return (location.hash = '#/login');
  const [{ incoming, outgoing }, items] = await Promise.all([api('GET', '/requests'), api('GET', '/items')]);
  const mine = items.filter(i => i.ownerId === state.user.id);
  const act = (r, a, label, cls = '') => `<button class="btn sm ${cls}" data-act="${a}" data-id="${r.id}">${label}</button>`;
  const inRow = (r) => `<div class="row"><div><strong>${esc(r.item?.title)}</strong> ${statusTag(r.status)}<br><span class="meta">${esc(r.borrower?.name)} (${esc(r.borrower?.area)}) wants it for ${r.days} day${r.days > 1 ? 's' : ''}${r.dueAt ? ' · due ' + fmt(r.dueAt) : ''}</span>${r.message ? `<br>“${esc(r.message)}”` : ''}</div>
    <div class="actions" style="margin:0;padding:0">${r.status === 'pending' ? act(r, 'approve', 'Approve') + act(r, 'decline', 'Decline', 'ghost') : r.status === 'approved' ? act(r, 'returned', 'Mark returned') : ''}</div></div>`;
  const outRow = (r) => `<div class="row"><div><strong>${esc(r.item?.title)}</strong> ${statusTag(r.status)}<br><span class="meta">From ${esc(r.owner?.name)} (${esc(r.owner?.area)}) · ${r.days} day${r.days > 1 ? 's' : ''}${r.dueAt ? ' · return by ' + fmt(r.dueAt) : ''}</span></div>
    <div class="actions" style="margin:0;padding:0">${r.status === 'pending' ? act(r, 'cancel', 'Cancel request', 'ghost') : ''}</div></div>`;
  const list = (a, fn, msg) => a.length ? a.map(fn).join('') : `<div class="empty">${msg}</div>`;
  $('#app').innerHTML = `<h1>Hi, ${esc(state.user.name.split(' ')[0])}.</h1>
    <h2>Requests for your items</h2>${list(incoming, inRow, 'No requests yet. Neighbours will see your items on the Browse page.')}
    <h2>Items you asked to borrow</h2>${list(outgoing, outRow, 'Nothing requested. <a href="#/">Browse what’s nearby.</a>')}
    <h2>Your items</h2><div class="grid">${mine.length ? mine.map(card).join('') : '<div class="empty" style="grid-column:1/-1"><a href="#/share">Lend your first item.</a></div>'}</div>`;
  $('#app').onclick = async (e) => {
    if (e.target.dataset.act) {
      try { await api('POST', `/requests/${e.target.dataset.id}/${e.target.dataset.act}`); toast('Done.'); dashboard(); } catch (err) { toast(err.message); }
    } else onCardClick(e).then(() => {});
  };
}

// ---------- router ----------
async function route() {
  renderNav();
  const h = location.hash || '#/'; $('#app').onclick = null;
  try {
    if (h === '#/login') authForm('login');
    else if (h === '#/register') authForm('register');
    else if (h === '#/share') shareForm();
    else if (h === '#/dashboard') await dashboard();
    else await browse();
  } catch (err) { $('#app').innerHTML = `<div class="empty">${esc(err.message)}</div>`; }
  $('#app').focus({ preventScroll: true });
}
window.addEventListener('hashchange', route);
(async () => {
  try { const d = await api('GET', '/me'); state.user = d.user; state.categories = d.categories; } catch { setSession(null); }
  if (!state.categories.length) state.categories = (await api('GET', '/me').catch(() => ({ categories: [] }))).categories;
  route();
})();
