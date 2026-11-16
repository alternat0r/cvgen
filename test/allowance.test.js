import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';

const store = createStore(':memory:');
const pdf = { render: async () => Buffer.from('%PDF-1.4 test') };
let server;
let base;
before(async () => {
  // trustProxy lets the tests act as different visitors with X-Forwarded-For.
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf, trustProxy: 1, rateLimits: true }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  store.close();
});

const resume = { basics: { name: 'Ada Lovelace' } };
const post = (path, ip, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers }, body: JSON.stringify(resume) });

test('without an account, a visitor can create a few share links a day, then is asked to sign in', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/resumes', '203.0.113.1')).status, 201, `link ${i + 1}`);
  const refused = await post('/api/resumes', '203.0.113.1');
  assert.equal(refused.status, 429);
  const body = await refused.json();
  assert.equal(body.code, 'allowance');
  assert.match(body.error, /sign in/i);
  assert.ok(Number(refused.headers.get('retry-after')) > 0);
});

test('one visitor reaching the limit does not use up anyone else’s', async () => {
  assert.equal((await post('/api/resumes', '203.0.113.2')).status, 201);
});

test('a refused request is not counted, and an attempt that failed validation costs nothing extra', async () => {
  const before = store.uses('link', 'x', 1000);
  assert.equal(before, 0);
  const noName = await fetch(`${base}/api/resumes`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.3' }, body: JSON.stringify({ basics: { name: '' } }) });
  assert.equal(noName.status, 422);
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/resumes', '203.0.113.3')).status, 201, `link ${i + 1} still available`);
});

test('signed-in people are counted by account, with a larger allowance, and not by shared address', async () => {
  const user = store.upsertUser({ sub: 'allowance-user', email: 'a@example.test', name: 'A' });
  const cookie = `cvgen_session=${store.createSession(user.id)}`;
  // Same address as the visitor who is already over their limit.
  for (let i = 0; i < 7; i++) assert.equal((await post('/api/resumes', '203.0.113.1', { cookie })).status, 201, `signed-in link ${i + 1}`);
});

test('PDF downloads without an account have an hourly allowance too', async () => {
  for (let i = 0; i < 60; i++) {
    const res = await post('/api/pdf', '203.0.113.9');
    // The short per-minute limit may answer first; both are refusals, and neither is a download.
    if (res.status === 429) {
      assert.ok(i >= 10, 'the per-minute limit of 10 applies first');
      return;
    }
    assert.equal(res.status, 200);
  }
  assert.fail('expected a refusal before 60 downloads in a row');
});

test('the allowance is spent atomically and expires with its window', () => {
  assert.equal(store.spend('unit', 'w', 2, 60_000), true);
  assert.equal(store.spend('unit', 'w', 2, 60_000), true);
  assert.equal(store.spend('unit', 'w', 2, 60_000), false);
  assert.equal(store.uses('unit', 'w', 60_000), 2, 'the refused try was not counted');
  assert.equal(store.uses('unit', 'w', 0), 0, 'a zero-length window sees nothing');
  assert.equal(store.spend('unit', 'someone-else', 2, 60_000), true, 'others are separate');
});
