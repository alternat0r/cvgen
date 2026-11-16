// The admin page. Everything it shows comes from /api/admin, which only answers the admin account.
// Text from accounts (names, emails) is only ever put on the page as text, never as HTML.

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

let page = 0;
let query = '';

async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}

let toastTimer;
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 4000);
}

const date = (iso) => (iso ? new Date(iso).toLocaleDateString() : '');

async function act(request, done) {
  try {
    await request();
    toast(done);
    await load();
  } catch (error) {
    toast(error.message);
  }
}

function row(user) {
  const setPlan = (plan, days) => act(() => api('PUT', `/api/admin/users/${user.id}/plan`, { plan, ...(days ? { days } : {}) }), 'Plan updated.');
  const premiumFor = () => {
    const answer = prompt('Premium for how many days?', '30');
    if (answer === null) return;
    const days = Number(answer);
    if (!Number.isInteger(days) || days < 1) return toast('Enter a whole number of days.');
    setPlan('premium', days);
  };
  const ban = (banned) => {
    if (banned && !confirm(`Ban ${user.email}? They will be signed out and can’t sign in until unbanned. Nothing is deleted.`)) return;
    act(() => api('PUT', `/api/admin/users/${user.id}/ban`, { banned }), banned ? 'Account banned.' : 'Account unbanned.');
  };
  const button = (label, onclick, className = 'btn') => el('button', { type: 'button', className, onclick }, label);
  const premium = user.plan === 'premium';
  return el(
    'tr',
    {},
    el('td', {}, el('div', {}, user.email || '(no email)'), el('div', { className: 'muted' }, user.name), user.isAdmin ? el('span', { className: 'tag' }, 'Admin') : null),
    el(
      'td',
      {},
      el('span', { className: `tag${premium ? ' tag-premium' : ''}` }, premium ? 'Premium' : 'Free'),
      premium && user.planExpiresAt ? el('div', { className: 'muted' }, `until ${date(user.planExpiresAt)}`) : null,
      user.banned ? el('div', {}, el('span', { className: 'tag tag-banned' }, `Banned ${date(user.bannedAt)}`)) : null,
    ),
    el('td', {}, String(user.links)),
    el('td', {}, date(user.createdAt)),
    el(
      'td',
      {},
      el(
        'div',
        { className: 'row-actions' },
        premium ? button('Set free', () => setPlan('free')) : button('Premium', () => setPlan('premium'), 'btn btn-primary'),
        premium && user.planExpiresAt ? button('Make permanent', () => setPlan('premium')) : null,
        premium ? null : button('Premium for days…', premiumFor),
        user.isAdmin ? null : user.banned ? button('Unban', () => ban(false)) : button('Ban', () => ban(true), 'btn btn-danger'),
      ),
    ),
  );
}

async function load() {
  const { users, matching, pageSize, totals } = await api('GET', `/api/admin/users?page=${page}&q=${encodeURIComponent(query)}`);
  $('totals').replaceChildren(
    ...[['Accounts', totals.users], ['Premium', totals.premium], ['Banned', totals.banned]].map(([label, n]) =>
      el('div', { className: 'total' }, el('strong', {}, String(n)), el('span', { className: 'muted' }, label))),
  );
  $('rows').replaceChildren(...(users.length ? users.map(row) : [el('tr', {}, el('td', { colSpan: 5, className: 'muted' }, 'No accounts found.'))]));
  const last = Math.max(0, Math.ceil(matching / pageSize) - 1);
  $('pager').replaceChildren(
    el('button', { type: 'button', className: 'btn', disabled: page === 0, onclick: () => { page -= 1; load(); } }, 'Previous'),
    el('span', { className: 'muted' }, `Page ${page + 1} of ${last + 1} · ${matching} account${matching === 1 ? '' : 's'}`),
    el('button', { type: 'button', className: 'btn', disabled: page >= last, onclick: () => { page += 1; load(); } }, 'Next'),
  );
}

async function loadStats() {
  const { series, active } = await api('GET', '/api/admin/stats?days=14');
  $('activity').replaceChildren(
    ...[['Active today', active.day], ['Active, 7 days', active.week], ['Active, 30 days', active.month]].map(([label, n]) =>
      el('div', { className: 'total' }, el('strong', {}, String(n)), el('span', { className: 'muted' }, label))),
  );
  const cell = (n, bad = false) => el('td', { className: bad && n ? 'bad' : '' }, String(n));
  $('stats-rows').replaceChildren(
    ...[...series].reverse().map((d) => el('tr', {}, el('td', {}, d.day), cell(d.signups), cell(d.pdf), cell(d.link), cell(d.pdf_busy, true), cell(d.error, true))),
  );
}

$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  query = $('query').value;
  page = 0;
  load().catch((error) => toast(error.message));
});

load().catch((error) => toast(error.message));
loadStats().catch((error) => toast(error.message));
