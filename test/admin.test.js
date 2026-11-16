import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ADMIN_EMAIL, createApp } from '../server/app.js';
import { createStore } from '../server/store.js';

const store = createStore(':memory:');
const ADMIN = 'boss@example.com';
let server;
let base;

before(async () => {
  const pdf = { render: async () => Buffer.from('%PDF') };
  const app = createApp({ store, pdf, rateLimits: false, adminEmail: ADMIN });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  store.close();
});

let counter = 0;
function account({ email, verified = true } = {}) {
  counter += 1;
  const user = store.upsertUser({ sub: `admin-test-${counter}`, email: email ?? `person${counter}@example.com`, name: `Person ${counter}`, emailVerified: verified });
  const cookie = `cvgen_session=${store.createSession(user.id)}`;
  const call = (method, path, body) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { user, call };
}
const admin = account({ email: ADMIN });

test('the built-in admin address is the one the owner asked for', () => {
  assert.equal(ADMIN_EMAIL, 'alternator99@gmail.com');
});

test('only the admin account can reach the admin page and API', async () => {
  const person = account();
  const stranger = await fetch(`${base}/api/admin/users`);
  assert.equal(stranger.status, 404);
  assert.equal((await person.call('GET', '/api/admin/users')).status, 404);
  assert.equal((await person.call('GET', '/admin')).status, 404);
  assert.equal((await person.call('GET', '/admin.js')).status, 404);
  assert.equal((await person.call('PUT', `/api/admin/users/${person.user.id}/plan`, { plan: 'premium' })).status, 404);
  assert.equal(store.findUserById(person.user.id).plan, 'free');
  assert.equal((await admin.call('GET', '/admin')).status, 200);
  assert.equal((await admin.call('GET', '/api/admin/users')).status, 200);
});

test('an unverified email that matches the admin address is not the admin', async () => {
  const impostor = account({ email: ADMIN.toUpperCase(), verified: false });
  assert.equal((await impostor.call('GET', '/api/admin/users')).status, 404);
  const me = await (await impostor.call('GET', '/api/me')).json();
  assert.equal(me.user.isAdmin, false);
  assert.equal((await (await admin.call('GET', '/api/me')).json()).user.isAdmin, true);
});

test('the admin lists and searches accounts, with totals', async () => {
  const target = account({ email: 'findme-xyz@example.com' });
  const result = await (await admin.call('GET', '/api/admin/users?q=FINDME-XYZ')).json();
  assert.deepEqual(result.users.map((u) => u.id), [target.user.id]);
  assert.equal(result.matching, 1);
  assert.ok(result.totals.users >= 2);
});

test('the admin can set an account to premium instantly, for a while, or end it', async () => {
  const target = account();
  let res = await admin.call('PUT', `/api/admin/users/${target.user.id}/plan`, { plan: 'premium' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).user.plan, 'premium');
  assert.equal((await (await target.call('GET', '/api/me')).json()).user.plan, 'premium');

  res = await admin.call('PUT', `/api/admin/users/${target.user.id}/plan`, { plan: 'premium', days: 7 });
  const { user } = await res.json();
  assert.equal(user.plan, 'premium');
  assert.ok(Date.parse(user.planExpiresAt) > Date.now());

  res = await admin.call('PUT', `/api/admin/users/${target.user.id}/plan`, { plan: 'free' });
  assert.equal((await res.json()).user.plan, 'free');
});

test('plan requests are validated', async () => {
  const target = account();
  const put = (body) => admin.call('PUT', `/api/admin/users/${target.user.id}/plan`, body);
  assert.equal((await put({ plan: 'gold' })).status, 422);
  assert.equal((await put({ plan: 'free', days: 5 })).status, 422);
  assert.equal((await put({ plan: 'premium', days: -1 })).status, 422);
  assert.equal((await put({ plan: 'premium', days: 1.5 })).status, 422);
  assert.equal((await admin.call('PUT', '/api/admin/users/nobody/plan', { plan: 'premium' })).status, 404);
});

test('banning signs the account out at once, and unbanning lets it back in', async () => {
  const target = account();
  assert.equal((await target.call('GET', '/api/me')).status, 200);
  assert.equal((await (await target.call('GET', '/api/me')).json()).user.email, target.user.email);

  const res = await admin.call('PUT', `/api/admin/users/${target.user.id}/ban`, { banned: true });
  assert.equal((await res.json()).user.banned, true);
  assert.equal((await (await target.call('GET', '/api/me')).json()).user, null, 'the session no longer works');
  assert.equal((await target.call('PUT', '/api/me/draft', { data: {}, baseRevision: 0 })).status, 401);
  assert.equal(store.upsertUser({ sub: `admin-test-${counter}`, email: target.user.email, name: 'x' }).bannedAt !== null, true);

  await admin.call('PUT', `/api/admin/users/${target.user.id}/ban`, { banned: false });
  const again = store.createSession(target.user.id);
  const me = await fetch(`${base}/api/me`, { headers: { cookie: `cvgen_session=${again}` } });
  assert.equal((await me.json()).user.email, target.user.email);
});

test('the admin sees daily totals and activity, and nobody else does', async () => {
  const person = account();
  assert.equal((await person.call('GET', '/api/admin/stats')).status, 404);

  const before = (await (await admin.call('GET', '/api/admin/stats?days=3')).json());
  assert.equal(before.series.length, 3);
  const today = (s) => s.series.at(-1);

  store.count('pdf');
  store.count('pdf');
  store.count('error');
  const link = await person.call('POST', '/api/resumes', { basics: { name: 'Ann' } });
  assert.equal(link.status, 201);
  await person.call('GET', '/api/me'); // being seen counts as activity

  const after = await (await admin.call('GET', '/api/admin/stats?days=3')).json();
  assert.equal(today(after).pdf, today(before).pdf + 2);
  assert.equal(today(after).error, today(before).error + 1);
  assert.equal(today(after).link, today(before).link + 1);
  assert.ok(today(after).signups >= 1, 'accounts made today are counted from the accounts themselves');
  assert.ok(after.active.day >= 1 && after.active.month >= after.active.week && after.active.week >= after.active.day);
  assert.equal((await (await admin.call('GET', '/api/admin/stats?days=500')).json()).series.length, 90, 'the range is capped');
});

test('the admin account itself can’t be banned', async () => {
  const res = await admin.call('PUT', `/api/admin/users/${admin.user.id}/ban`, { banned: true });
  assert.equal(res.status, 409);
  assert.equal((await admin.call('GET', '/api/admin/users')).status, 200);
});
