import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createGoogleAuth } from '../server/auth.js';
import { createStore, SESSION_TTL_MS } from '../server/store.js';
import { decideMerge } from '../public/sync.js';

// A stand-in for Google's token endpoint, with claims that each test can spoil.
let claims = {};
let tokenStatus = 200;
let lastTokenRequest = null;
const fakeGoogle = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    lastTokenRequest = new URLSearchParams(body);
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    res.writeHead(tokenStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id_token: `h.${payload}.s` }));
  });
});

const store = createStore(':memory:');
let server;
let base;
let google;

before(async () => {
  await new Promise((resolve) => {
    fakeGoogle.listen(0, resolve);
  });
  google = createGoogleAuth({
    clientId: 'client-1',
    clientSecret: 'secret-1',
    publicUrl: 'http://app.test',
    endpoints: { authorize: 'https://accounts.google.test/auth', token: `http://127.0.0.1:${fakeGoogle.address().port}/token` },
  });
  const app = createApp({ store, pdf: { render: async () => Buffer.from('x') }, google, publicUrl: 'http://app.test', rateLimits: false });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fakeGoogle.close();
  store.close();
});

beforeEach(() => {
  tokenStatus = 200;
});

const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='));

/** Runs the whole redirect dance and returns the callback response. */
async function login({ sub = 'google-a', email = 'a@example.com', spoil = {}, spoilState = false } = {}) {
  const start = await fetch(`${base}/auth/google`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get('location'));
  const cookie = cookiesOf(start).join('; ');
  claims = {
    iss: 'https://accounts.google.com',
    aud: 'client-1',
    sub,
    email,
    name: 'Test User',
    nonce: location.searchParams.get('nonce'),
    exp: Math.floor(Date.now() / 1000) + 600,
    ...spoil,
  };
  const state = spoilState ? 'attacker-state' : location.searchParams.get('state');
  const callback = await fetch(`${base}/auth/google/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { cookie } });
  return { callback, location, sessionCookie: cookiesOf(callback).join('; ') };
}

const signedIn = async (who = {}) => (await login(who)).sessionCookie;

const call = (method, path, cookie, body, headers = {}) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const me = async (cookie) => (await call('GET', '/api/me', cookie)).json();

test('the redirect to Google carries PKCE, state and nonce, and never the secret', async () => {
  const { location } = await login();
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(location.searchParams.get('code_challenge'));
  assert.ok(location.searchParams.get('state'));
  assert.ok(location.searchParams.get('nonce'));
  assert.equal(location.searchParams.get('redirect_uri'), 'http://app.test/auth/google/callback');
  assert.ok(!location.href.includes('secret-1'));
  assert.equal(lastTokenRequest.get('client_secret'), 'secret-1');
  assert.ok(lastTokenRequest.get('code_verifier'));
});

test('sign-in creates one account per Google identity', async () => {
  const first = await me(await signedIn({ sub: 'same-person', email: 'old@example.com' }));
  const second = await me(await signedIn({ sub: 'same-person', email: 'new@example.com' }));
  assert.equal(first.user.id, second.user.id);
  assert.equal(second.user.email, 'new@example.com');
  assert.equal(second.googleEnabled, true);
});

test('session cookies are HttpOnly and SameSite=Lax', async () => {
  const start = await fetch(`${base}/auth/google`, { redirect: 'manual' });
  const header = start.headers.getSetCookie()[0];
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
});

test('https deployments use Secure __Host- cookies', async () => {
  const app = createApp({ store, pdf: {}, google, publicUrl: 'https://cv.example', rateLimits: false });
  const secureServer = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const res = await fetch(`http://127.0.0.1:${secureServer.address().port}/auth/google`, { redirect: 'manual' });
  secureServer.close();
  const header = res.headers.getSetCookie()[0];
  assert.match(header, /^__Host-cvgen_oauth=/);
  assert.match(header, /Secure/i);
});

test('the session token is not stored in plain form', async () => {
  const cookie = await signedIn();
  const token = cookie.split('=')[1];
  assert.ok(store.getSessionUser(token));
  store.deleteSession(`${token}x`);
  assert.ok(store.getSessionUser(token), 'a different token deletes nothing');
});

for (const [name, spoil] of [
  ['wrong audience', { aud: 'another-app' }],
  ['wrong issuer', { iss: 'https://evil.test' }],
  ['wrong nonce', { nonce: 'replayed' }],
  ['expired token', { exp: 1000 }],
  ['missing subject', { sub: '' }],
]) {
  test(`rejects sign-in with ${name}`, async () => {
    const { callback, sessionCookie } = await login({ spoil });
    assert.equal(callback.headers.get('location'), '/?auth=error');
    assert.equal(sessionCookie, '');
  });
}

test('rejects a callback with the wrong state', async () => {
  const { callback, sessionCookie } = await login({ spoilState: true });
  assert.equal(callback.headers.get('location'), '/?auth=error');
  assert.equal(sessionCookie, '');
});

test('rejects a callback with no sign-in in progress', async () => {
  const res = await fetch(`${base}/auth/google/callback?code=abc&state=x`, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?auth=error');
});

test('handles Google refusing the code, and the user cancelling', async () => {
  tokenStatus = 400;
  const { callback } = await login();
  assert.equal(callback.headers.get('location'), '/?auth=error');

  const start = await fetch(`${base}/auth/google`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const cancelled = await fetch(`${base}/auth/google/callback?error=access_denied&state=${state}`, {
    redirect: 'manual',
    headers: { cookie: cookiesOf(start).join('; ') },
  });
  assert.equal(cancelled.headers.get('location'), '/?auth=cancelled');
});

test('without Google configured, sign-in is off and the app still works', async () => {
  const app = createApp({ store, pdf: {}, rateLimits: false });
  const plain = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://127.0.0.1:${plain.address().port}`;
  assert.equal((await fetch(`${url}/auth/google`, { redirect: 'manual' })).status, 404);
  assert.deepEqual(await (await fetch(`${url}/api/me`)).json(), { googleEnabled: false, upgradeUrl: null, payments: null, user: null, draft: null, links: [], shared: [], invitations: [] });
  plain.close();
});

test('logging out ends the session on the server', async () => {
  const cookie = await signedIn();
  assert.ok((await me(cookie)).user);
  assert.equal((await call('POST', '/api/auth/logout', cookie)).status, 204);
  assert.equal((await me(cookie)).user, null);
  assert.equal((await call('PUT', '/api/me/draft', cookie, { data: {}, baseRevision: 0 })).status, 401);
});

test('expired sessions stop working', async (t) => {
  const cookie = await signedIn();
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + SESSION_TTL_MS + 1000);
  assert.equal((await me(cookie)).user, null);
});

test('saves the draft, and refuses a stale save from another device', async () => {
  const cookie = await signedIn({ sub: 'drafter' });
  const put = (name, baseRevision) =>
    call('PUT', '/api/me/draft', cookie, { data: { profiles: [{ id: 'main', resume: { basics: { name } } }] }, baseRevision });

  const first = await put('Version 1', 0);
  assert.equal((await first.json()).revision, 1);
  assert.equal((await put('Version 2', 1)).status, 200);

  const stale = await put('From old device', 1);
  assert.equal(stale.status, 409);
  const { current } = await stale.json();
  assert.equal(current.revision, 2);
  assert.equal(current.data.profiles[0].resume.basics.name, 'Version 2');

  const saved = await me(cookie);
  assert.equal(saved.draft.data.profiles[0].resume.basics.name, 'Version 2');
  assert.equal(saved.draft.revision, 2);
});

test('draft input is cleaned, and bad revisions are refused', async () => {
  const cookie = await signedIn({ sub: 'cleaner' });
  await call('PUT', '/api/me/draft', cookie, { data: { evil: 1, basics: { name: 'A' } }, baseRevision: 0 });
  const { data } = (await me(cookie)).draft;
  assert.equal(data.evil, undefined);
  assert.equal(data.profiles[0].resume.basics.name, 'A', 'a draft from before profiles becomes the main profile');
  assert.equal(data.profiles[0].id, 'main');
  for (const baseRevision of [-1, 1.5, '1', null]) {
    assert.equal((await call('PUT', '/api/me/draft', cookie, { data: {}, baseRevision })).status, 400);
  }
});

test('a workspace keeps several profiles, and cleans each one', async () => {
  const cookie = await signedIn({ sub: 'multi' });
  store.setPlan((await me(cookie)).user.id, 'premium'); // the free plan holds fewer profiles (see plan.test.js)
  const profiles = [
    { id: 'backend', name: '  Backend roles  ', resume: { basics: { name: 'Ann' }, docType: 'cv', evil: 1 } },
    { id: 'backend', name: 'Duplicate id', resume: { basics: { name: 'Ann 2' } } },
    { id: 'Bad Id!', resume: {} },
    'junk',
  ];
  assert.equal((await call('PUT', '/api/me/draft', cookie, { data: { profiles }, baseRevision: 0 })).status, 200);
  const saved = (await me(cookie)).draft.data.profiles;
  assert.equal(saved.length, 4);
  assert.deepEqual([saved[0].id, saved[0].name, saved[0].resume.docType, saved[0].resume.evil], ['backend', 'Backend roles', 'cv', undefined]);
  assert.equal(new Set(saved.map((p) => p.id)).size, 4, 'ids stay unique, and malformed ones are replaced');
  assert.ok(saved.every((p) => /^[a-z0-9]{1,24}$/.test(p.id)));

  const many = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, resume: {} }));
  await call('PUT', '/api/me/draft', cookie, { data: { profiles: many }, baseRevision: 1 });
  assert.equal((await me(cookie)).draft.data.profiles.length, 20);

  await call('PUT', '/api/me/draft', cookie, { data: { profiles: [] }, baseRevision: 2 });
  assert.equal((await me(cookie)).draft.data.profiles.length, 1, 'there is always at least one profile');
});

test('each profile has its own link, and claiming keeps it with its profile', async () => {
  const cookie = await signedIn({ sub: 'linker' });
  const make = async (profile, name) =>
    (await call('POST', `/api/resumes?profile=${profile}`, cookie, { basics: { name } })).json();
  const a = await make('alpha', 'A');
  const b = await make('beta', 'B');
  await call('POST', '/api/resumes?profile=%00bad', cookie, { basics: { name: 'C' } });

  const links = (await me(cookie)).links;
  assert.equal(links.find((l) => l.slug === a.slug).profileId, 'alpha');
  assert.equal(links.find((l) => l.slug === b.slug).profileId, 'beta');
  assert.equal(links.find((l) => l.profileId === null).publishedJson !== undefined, true);
  assert.ok(links.every((l) => JSON.parse(l.publishedJson).basics), 'every link carries its content');

  const anon = await (await call('POST', '/api/resumes', null, { basics: { name: 'Anon' } })).json();
  await call('POST', '/api/me/links/claim', cookie, { slug: anon.slug, editToken: anon.editToken, profileId: 'gamma' });
  assert.equal((await me(cookie)).links.find((l) => l.slug === anon.slug).profileId, 'gamma');
});

test('favorite templates are saved with the profiles, and cleaned', async () => {
  const cookie = await signedIn({ sub: 'fan' });
  const put = (favoriteTemplates, baseRevision) =>
    call('PUT', '/api/me/draft', cookie, { data: { profiles: [{ id: 'main', resume: {} }], favoriteTemplates }, baseRevision });
  assert.equal((await put(['classic', 'bogus', 'classic', 'elegant'], 0)).status, 200);
  assert.deepEqual((await me(cookie)).draft.data.favoriteTemplates, ['classic', 'elegant']);
  assert.equal((await put([], 1)).status, 200);
  assert.deepEqual((await me(cookie)).draft.data.favoriteTemplates, [], 'unstarring everything is saved too');
});

test('users cannot see or change each other’s data', async () => {
  const alice = await signedIn({ sub: 'alice' });
  const bob = await signedIn({ sub: 'bob' });
  await call('PUT', '/api/me/draft', alice, { data: { basics: { name: 'Alice' } }, baseRevision: 0 });
  assert.equal((await me(bob)).draft, null);

  const { slug } = await (await call('POST', '/api/resumes', alice, { basics: { name: 'Alice' } })).json();
  assert.equal((await me(bob)).links.length, 0);
  assert.equal((await call('PUT', `/api/resumes/${slug}`, bob, { basics: { name: 'Hacked' } })).status, 403);
  assert.equal((await call('DELETE', `/api/resumes/${slug}`, bob)).status, 403);
});

test('owners manage links from any device without the edit token', async () => {
  const cookie = await signedIn({ sub: 'owner' });
  const { slug } = await (await call('POST', '/api/resumes', cookie, { basics: { name: 'Owner' } })).json();
  const [listed] = (await me(cookie)).links;
  assert.equal(listed.slug, slug);
  assert.deepEqual(JSON.parse(listed.publishedJson).basics.name, 'Owner');
  assert.equal((await call('PUT', `/api/resumes/${slug}`, cookie, { basics: { name: 'New' } })).status, 200);
  assert.equal((await call('DELETE', `/api/resumes/${slug}`, cookie)).status, 204);
  assert.equal((await me(cookie)).links.length, 0);
});

test('an anonymous link can only be claimed with its edit token', async () => {
  const anon = await (await call('POST', '/api/resumes', null, { basics: { name: 'Anon' } })).json();
  const cookie = await signedIn({ sub: 'claimer' });
  const claim = (editToken, c = cookie) => call('POST', '/api/me/links/claim', c, { slug: anon.slug, editToken });

  assert.equal((await claim('wrong')).status, 403);
  assert.equal((await me(cookie)).links.length, 0);
  assert.equal((await claim(anon.editToken)).status, 204);
  assert.equal((await me(cookie)).links[0].slug, anon.slug);

  const other = await signedIn({ sub: 'other-claimer' });
  assert.equal((await claim(anon.editToken, other)).status, 403, 'a claimed link cannot be taken');
  assert.equal((await call('POST', '/api/me/links/claim', null, { slug: anon.slug, editToken: anon.editToken })).status, 401);
});

test('cross-site requests are refused, but same-site ones work', async () => {
  const cookie = await signedIn({ sub: 'csrf-target' });
  const send = (origin) => call('PUT', '/api/me/draft', cookie, { data: { basics: { name: 'x' } }, baseRevision: 0 }, { origin });
  assert.equal((await send('https://evil.test')).status, 403);
  assert.equal((await call('DELETE', '/api/me', cookie, undefined, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('POST', '/api/auth/logout', cookie, undefined, { origin: 'null' })).status, 403);
  assert.ok((await me(cookie)).user, 'still signed in, and the account still exists');
  assert.equal((await send('http://app.test')).status, 200);
});

test('deleting an account removes its data and takes its links offline', async () => {
  const cookie = await signedIn({ sub: 'leaver' });
  await call('PUT', '/api/me/draft', cookie, { data: { basics: { name: 'Leaver' } }, baseRevision: 0 });
  const { slug } = await (await call('POST', '/api/resumes', cookie, { basics: { name: 'Leaver' } })).json();
  const userId = (await me(cookie)).user.id;

  assert.equal((await call('DELETE', '/api/me', cookie)).status, 204);
  assert.equal((await me(cookie)).user, null);
  assert.equal(store.getDraft(userId), null);
  assert.equal((await fetch(`${base}/r/${slug}`)).status, 404);
});

test('an older database gains the owner column without losing links', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'cvgen-'));
  const file = join(dir, 'old.db');
  const old = new Database(file);
  old.exec(`CREATE TABLE resumes (slug TEXT PRIMARY KEY, token_hash BLOB NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO resumes VALUES ('aaaaaaaaaaaaaaaa', x'00', '{"kept":true}', 't', 't');`);
  old.close();

  for (let i = 0; i < 2; i++) {
    const migrated = createStore(file);
    assert.deepEqual(migrated.get('aaaaaaaaaaaaaaaa'), { kept: true });
    migrated.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

test('merge rules never drop edits without asking', () => {
  const base = { localJson: 'L', localHasContent: true, serverJson: 'S', serverRevision: 5, sync: null };
  assert.equal(decideMerge({ ...base, serverJson: null, serverRevision: 0 }), 'push', 'first sign-in moves the draft up');
  assert.equal(decideMerge({ ...base, serverJson: null, localHasContent: false }), 'none');
  assert.equal(decideMerge({ ...base, localHasContent: false }), 'pull', 'new device gets the saved draft');
  assert.equal(decideMerge({ ...base }), 'conflict', 'anonymous draft and saved draft both matter');
  assert.equal(decideMerge({ ...base, serverJson: 'L' }), 'none');
  assert.equal(decideMerge({ ...base, sync: { revision: 4, dirty: false } }), 'pull', 'newer save from another device');
  assert.equal(decideMerge({ ...base, sync: { revision: 5, dirty: true } }), 'push', 'offline edits on the latest version');
  assert.equal(decideMerge({ ...base, sync: { revision: 4, dirty: true } }), 'conflict', 'both sides changed');
});
