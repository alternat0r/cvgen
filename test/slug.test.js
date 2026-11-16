import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { openFetch } from './helpers.js';
import { slugProblem, slugify, SLUG_RE } from '../shared/slug.js';

const store = createStore(':memory:');
let server;
let base;

before(async () => {
  const app = createApp({ store, pdf: {}, rateLimits: false });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  store.close();
});

// Custom addresses are a Premium feature, so `send` acts as a premium account and `sendAnon` as nobody.
const premiumUser = store.upsertUser({ sub: 'slug-tests', email: 'slug@example.com', name: 'Slug Tester' });
store.setPlan(premiumUser.id, 'premium');
const premiumCookie = `cvgen_session=${store.createSession(premiumUser.id)}`;

const request = (cookie) => (method, path, body, token) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const send = request(premiumCookie);
const sendAnon = request(null);
const doc = (name = 'Ann Lee') => ({ basics: { name } });

test('names become tidy addresses', () => {
  assert.equal(slugify('Ann Lee'), 'ann-lee');
  assert.equal(slugify('  Zażółć  Kowalski!! '), 'zazolc-kowalski');
  assert.equal(slugify('José Álvarez-Núñez'), 'jose-alvarez-nunez');
  assert.equal(slugify('日本語'), '');
  assert.equal(slugify(''), '');
  assert.ok(slugify('a'.repeat(50) + ' b').length <= 30);
  assert.ok(!slugify('x'.repeat(29) + ' y').endsWith('-'));
});

test('only well-formed, unreserved addresses are accepted', () => {
  for (const good of ['ann-lee', 'abc', 'a1-b2-c3', 'x'.repeat(30)]) assert.equal(slugProblem(good), '', good);
  for (const bad of ['ab', 'x'.repeat(31), 'Ann', 'ann_lee', 'ann lee', '-ann', 'ann-', 'ann--lee', 'ann/lee', '../etc', 'ann.lee', 'admin', 'api', '']) {
    assert.notEqual(slugProblem(bad), '', bad);
  }
  assert.notEqual(slugProblem(undefined), '');
  assert.notEqual(slugProblem(['ann-lee']), '');
});

test('random addresses still match the general pattern', () => {
  const random = store.create({ x: 1 }).slug;
  assert.match(random, SLUG_RE);
  assert.match(random, /^[a-z2-9]{16}$/);
});

test('a link can be created at a custom address, and then opened there', async () => {
  const res = await send('POST', '/api/resumes?slug=ann-lee', doc());
  assert.equal(res.status, 201);
  const { slug, path, editToken } = await res.json();
  assert.equal(slug, 'ann-lee');
  assert.equal(path, '/r/ann-lee');
  assert.ok(editToken);
  const page = await openFetch(`${base}/r/ann-lee`);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Ann Lee'));
  assert.equal((await openFetch(`${base}/r/ann-lee/pdf`, { method: 'HEAD' })).status !== 404, true);
});

test('a taken address is refused, and nothing is overwritten', async () => {
  await send('POST', '/api/resumes?slug=taken-name', doc('First'));
  const second = await send('POST', '/api/resumes?slug=taken-name', doc('Second'));
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /taken/);
  assert.ok((await (await openFetch(`${base}/r/taken-name`)).text()).includes('First'));
});

test('bad custom addresses are refused with a reason', async () => {
  for (const slug of ['ab', 'Ann', 'admin', 'a--b', 'x'.repeat(31), '%2e%2e']) {
    const res = await send('POST', `/api/resumes?slug=${slug}`, doc());
    assert.equal(res.status, 422, slug);
    assert.ok((await res.json()).error);
  }
  const array = await send('POST', '/api/resumes?slug=abc&slug=def', doc());
  assert.equal(array.status, 422, 'repeating the parameter is not a way around the checks');
});

test('without a custom address the link is random and unguessable', async () => {
  const { slug } = await (await send('POST', '/api/resumes', doc())).json();
  assert.match(slug, /^[a-z2-9]{16}$/);
});

test('the address can be changed, and the old one stops working', async () => {
  const { slug, editToken } = await (await send('POST', '/api/resumes', doc('Mover'))).json();
  const moved = await send('POST', `/api/resumes/${slug}/address`, { slug: 'mover-cv' }, editToken);
  assert.equal(moved.status, 200);
  assert.deepEqual(await moved.json(), { slug: 'mover-cv', path: '/r/mover-cv' });
  assert.equal((await openFetch(`${base}/r/${slug}`)).status, 404);
  assert.ok((await (await openFetch(`${base}/r/mover-cv`)).text()).includes('Mover'));

  // The same edit token still controls it at the new address.
  assert.equal((await send('PUT', '/api/resumes/mover-cv', doc('Mover 2'), editToken)).status, 200);

  const random = await send('POST', '/api/resumes/mover-cv/address', { slug: null }, editToken);
  const { slug: back } = await random.json();
  assert.match(back, /^[a-z2-9]{16}$/);
  assert.equal((await openFetch(`${base}/r/mover-cv`)).status, 404);
  assert.equal((await send('DELETE', `/api/resumes/${back}`, undefined, editToken)).status, 204);
});

test('changing the address cannot take someone else’s, or be done without permission', async () => {
  const mine = await (await send('POST', '/api/resumes', doc('Mine'))).json();
  await send('POST', '/api/resumes?slug=someone-elses', doc('Theirs'));

  const clash = await send('POST', `/api/resumes/${mine.slug}/address`, { slug: 'someone-elses' }, mine.editToken);
  assert.equal(clash.status, 409);
  assert.ok((await (await openFetch(`${base}/r/someone-elses`)).text()).includes('Theirs'));
  assert.equal((await openFetch(`${base}/r/${mine.slug}`)).status, 200, 'my link is unchanged after a failed change');

  // Without the edit token or the owner's session, nobody (not even another premium account) can move it.
  assert.equal((await sendAnon('POST', `/api/resumes/${mine.slug}/address`, { slug: 'hijacked' })).status, 403);
  assert.equal((await sendAnon('POST', `/api/resumes/${mine.slug}/address`, { slug: 'hijacked' }, 'wrong-token')).status, 403);
  assert.equal((await send('POST', '/api/resumes/nobody-here/address', { slug: 'x-y-z' }, mine.editToken)).status, 404);
  assert.equal((await send('POST', `/api/resumes/${mine.slug}/address`, { slug: 'Bad Name' }, mine.editToken)).status, 422);
  assert.equal((await send('POST', `/api/resumes/${mine.slug}/address`, { slug: 'mine-same' }, mine.editToken)).status, 200);
  assert.equal((await send('POST', '/api/resumes/mine-same/address', { slug: 'mine-same' }, mine.editToken)).status, 200, 'choosing the current address is harmless');
});

test('custom addresses cannot be used to reach other paths', async () => {
  for (const path of ['/r/api', '/r/..%2fapi', '/r/ADMIN']) assert.equal((await fetch(base + path)).status, 404, path);
});

test('the availability check says whether a name is free, and why not', async () => {
  const check = async (slug) => (await fetch(`${base}/api/slug-check?slug=${encodeURIComponent(slug)}`)).json();
  await send('POST', '/api/resumes?slug=in-use-now', doc());

  assert.deepEqual(await check('free-to-take'), { available: true });
  assert.deepEqual(await check('in-use-now'), { available: false });
  for (const bad of ['ab', 'Admin', 'admin', 'a--b', 'has space']) {
    const result = await check(bad);
    assert.equal(result.available, false, bad);
    assert.ok(result.problem, bad);
  }
  const missing = await (await fetch(`${base}/api/slug-check`)).json();
  assert.equal(missing.available, false);
  const twice = await (await fetch(`${base}/api/slug-check?slug=free-name&slug=other`)).json();
  assert.equal(twice.available, false, 'a repeated parameter is not a way to get a different answer');
});

test('a name reported as free can be created, and then reports as taken', async () => {
  const check = async (slug) => (await (await fetch(`${base}/api/slug-check?slug=${slug}`)).json()).available;
  assert.equal(await check('round-trip'), true);
  assert.equal((await send('POST', '/api/resumes?slug=round-trip', doc())).status, 201);
  assert.equal(await check('round-trip'), false);
});

test('the availability check is never cached', async () => {
  const res = await fetch(`${base}/api/slug-check?slug=anything`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});
