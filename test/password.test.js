import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import Database from 'better-sqlite3';
import { createApp } from '../server/app.js';
import { checkLinkPassword, hashLinkPassword, makeUnlockToken, UNLOCK_TTL_MS, unlockTokenValid } from '../server/linkPassword.js';
import { createStore } from '../server/store.js';
import { encodePasswordHeader, PASSWORD_MAX, PASSWORD_MIN, passwordProblem, suggestPassword } from '../shared/linkPassword.js';

const dir = mkdtempSync(join(tmpdir(), 'cvgen-pw-'));
const dbFile = join(dir, 'pw.db');
const store = createStore(dbFile);
const printed = []; // the HTML the PDF renderer was given
const servers = [];
let base;

const startApp = async (options = {}) => {
  const pdf = { render: async (html) => (printed.push(html), Buffer.from('%PDF')) };
  const app = createApp({ store, pdf, rateLimits: false, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};

before(async () => {
  base = await startApp();
});
after(() => {
  for (const server of servers) server.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const PASSWORD = 'correct horse';
// The password goes in a header, encoded so that spaces and any language survive the trip.
const encode = (password) => Buffer.from(password, 'utf8').toString('base64url');
const doc = (name = 'Ann Lee') => ({ basics: { name } });

const call = (method, path, { body, headers = {}, cookie, url = base } = {}) =>
  fetch(url + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const submit = (slug, password, { cookie, url = base } = {}) =>
  fetch(`${url}/r/${slug}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams({ password }).toString(),
  });
const unlockCookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('cvgen_link_'));

/** A link with a password, made without an account. */
async function protectedLink(password = PASSWORD, name = 'Ann Lee') {
  const res = await call('POST', '/api/resumes', { body: doc(name), headers: { 'X-Link-Password': encode(password) } });
  assert.equal(res.status, 201);
  return res.json();
}
/** A signed-in account, as a cookie. */
function account() {
  const user = store.upsertUser({ sub: `pw-${Math.random()}`, email: 'pw@example.com', name: 'Owner' });
  return { user, cookie: `cvgen_session=${store.createSession(user.id)}` };
}

/* ---------- The password rules ---------- */

test('a link password needs real text of a sensible length', () => {
  assert.equal(passwordProblem('abcdef'), '');
  assert.equal(passwordProblem('has some spaces'), '');
  assert.equal(passwordProblem('x'.repeat(PASSWORD_MAX)), '');
  for (const bad of ['', '      ', 'short', 'x'.repeat(PASSWORD_MAX + 1), null, undefined, 123456, ['abcdefg'], {}]) {
    assert.notEqual(passwordProblem(bad), '', String(bad));
  }
  assert.match(passwordProblem('abc'), new RegExp(String(PASSWORD_MIN)));
});

test('suggested passwords are easy to read out, long enough, and different each time', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const suggestion = suggestPassword();
    assert.match(suggestion, /^[a-hj-km-np-z2-9]{4}-[a-hj-km-np-z2-9]{4}-[a-hj-km-np-z2-9]{4}$/, 'no look-alike characters');
    assert.equal(passwordProblem(suggestion), '');
    seen.add(suggestion);
  }
  assert.ok(seen.size > 190);
});

test('the encoding the editor uses is exactly what the server decodes', () => {
  for (const password of ['abcdef', '  spaced  ', 'пароль', '密码保护', 'émoji 🔐', 'a+b/c=d', 'x'.repeat(PASSWORD_MAX), '~!@#$%^&*()_+{}|:"<>?']) {
    const sent = encodePasswordHeader(password);
    assert.equal(sent, Buffer.from(password, 'utf8').toString('base64url'));
    assert.match(sent, /^[A-Za-z0-9_-]+$/, 'safe in a header, with no padding');
    assert.equal(Buffer.from(sent, 'base64url').toString('utf8'), password);
  }
});

/* ---------- Hashing and the unlock token ---------- */

test('a password is stored only as a salted hash, and checks correctly', async () => {
  const hash = await hashLinkPassword(PASSWORD);
  assert.match(hash, /^s1\$[\w-]+\$[\w-]+$/);
  assert.ok(!hash.includes(PASSWORD) && !hash.includes(Buffer.from(PASSWORD).toString('base64url')));
  assert.equal(await checkLinkPassword(PASSWORD, hash), true);
  assert.equal(await checkLinkPassword('wrong password', hash), false);
  assert.equal(await checkLinkPassword(PASSWORD.toUpperCase(), hash), false, 'case matters');
  assert.notEqual(await hashLinkPassword(PASSWORD), hash, 'a new salt every time');
});

test('equivalent Unicode spellings of a password match, and nothing malformed ever does', async () => {
  const hash = await hashLinkPassword('café-2024');
  assert.equal(await checkLinkPassword('café-2024', hash), true);
  for (const stored of [null, undefined, '', 'x', 's1$$', 's1$abc$', 's2$abc$def', 's1$abc$def', `${hash}extra$`, 5]) {
    assert.equal(await checkLinkPassword(PASSWORD, stored), false, String(stored));
  }
  for (const attempt of [undefined, null, 5, {}, ['a'], 'x'.repeat(5000)]) assert.equal(await checkLinkPassword(attempt, hash), false);
});

test('an unlock token works for its link until it expires, and for nothing else', async () => {
  const hash = await hashLinkPassword(PASSWORD);
  const other = await hashLinkPassword(PASSWORD);
  const now = 1_800_000_000_000;
  const token = makeUnlockToken(hash, 'ann-lee', now);
  assert.equal(unlockTokenValid(token, hash, 'ann-lee', now + 1000), true);
  assert.equal(unlockTokenValid(token, hash, 'ann-lee', now + UNLOCK_TTL_MS + 1), false, 'expired');
  assert.equal(unlockTokenValid(token, hash, 'someone-else', now + 1000), false, 'another link');
  assert.equal(unlockTokenValid(token, other, 'ann-lee', now + 1000), false, 'the password was changed');
  assert.equal(unlockTokenValid(token, null, 'ann-lee', now + 1000), false, 'the password was removed');
  const [expires, signature] = token.split('.');
  assert.equal(unlockTokenValid(`${Number(expires) + 1}.${signature}`, hash, 'ann-lee', now + 1000), false, 'a longer expiry can’t be forged');
  assert.equal(unlockTokenValid(`${now + 10 * UNLOCK_TTL_MS}.${signature}`, hash, 'ann-lee', now + 1000), false);
  for (const junk of [undefined, null, '', 'x', '.', 'a.b.c', `${expires}.`, `.${signature}`, 5, `${expires}.${signature}.more`]) {
    assert.equal(unlockTokenValid(junk, hash, 'ann-lee', now + 1000), false, String(junk));
  }
});

/* ---------- Setting a password ---------- */

test('a link can be created with a password, and it is never stored or sent back in plain form', async () => {
  const link = await protectedLink();
  assert.equal(link.protected, true);
  assert.ok(!JSON.stringify(link).includes(PASSWORD));

  const raw = new Database(dbFile, { readonly: true });
  const row = raw.prepare('SELECT password_hash FROM resumes WHERE slug = ?').get(link.slug);
  raw.close();
  assert.match(row.password_hash, /^s1\$/);
  assert.ok(!row.password_hash.includes(PASSWORD));
});

/** Turns off the "press Open" step, so a test can look at the password layer on its own. */
const withoutOpenStep = (link) =>
  call('PUT', `/api/resumes/${link.slug}/archive-protection`, { body: { enabled: false }, headers: { Authorization: `Bearer ${link.editToken}` } });

test('a link made without a password has none, and shows its page once the open step is off', async () => {
  const link = await (await call('POST', '/api/resumes', { body: doc() })).json();
  assert.equal(link.protected, false);
  await withoutOpenStep(link);
  const page = await call('GET', `/r/${link.slug}`);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Ann Lee'));
  assert.equal((await call('POST', '/api/resumes', { body: doc(), headers: { 'X-Link-Password': '' } }).then((r) => r.json())).protected, false, 'an empty header means none');
});

test('a bad password is refused when creating, and no link is made', async () => {
  const owner = account();
  for (const password of ['short', ' '.repeat(10), 'x'.repeat(PASSWORD_MAX + 1)]) {
    const res = await call('POST', '/api/resumes', { body: doc(), cookie: owner.cookie, headers: { 'X-Link-Password': encode(password) } });
    assert.equal(res.status, 422, JSON.stringify(password));
    assert.ok((await res.json()).error);
  }
  assert.deepEqual((await (await call('GET', '/api/me', { cookie: owner.cookie })).json()).links, [], 'nothing was published without its password');
});

test('passwords in any language, and with spaces at the ends, survive the trip and open the link', async () => {
  for (const password of ['  spaced out  ', 'пароль-2024', '密码保护链接', 'émoji 🔐 password', 'x'.repeat(PASSWORD_MAX)]) {
    const link = await protectedLink(password, 'Unicode');
    const entered = await submit(link.slug, password);
    assert.equal(entered.status, 303, JSON.stringify(password));
    assert.equal((await submit(link.slug, password.trim() === password ? `${password}x` : password.trim())).status, 401, 'what was typed is what counts');
  }
});

test('a header that isn’t an encoded password is refused', async () => {
  for (const header of ['not base64!', 'has space', 'a'.repeat(500), '%%%']) {
    const res = await fetch(`${base}/api/resumes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Link-Password': header }, body: JSON.stringify(doc()) });
    assert.equal(res.status, 422, header);
  }
});

test('a password in the address is ignored, so it can’t be set by accident or end up in logs', async () => {
  const link = await (await call('POST', '/api/resumes?password=secret-pass', { body: doc() })).json();
  assert.equal(link.protected, false);
});

test('a password can be added, changed and removed with the edit key', async () => {
  const link = await (await call('POST', '/api/resumes', { body: doc() })).json();
  await withoutOpenStep(link);
  const open = async () => (await call('GET', `/r/${link.slug}`)).status === 200 && (await (await call('GET', `/r/${link.slug}`)).text()).includes('Ann Lee');
  const setPassword = (password, token = link.editToken) => call('PUT', `/api/resumes/${link.slug}/password`, { body: { password }, headers: token ? { Authorization: `Bearer ${token}` } : {} });

  assert.equal(await open(), true);
  assert.deepEqual(await (await setPassword('first-pass')).json(), { protected: true });
  assert.equal(await open(), false, 'now asked for a password');
  assert.equal((await submit(link.slug, 'first-pass')).status, 303);

  assert.equal((await setPassword('second-pass')).status, 200);
  assert.equal((await submit(link.slug, 'first-pass')).status, 401, 'the old password no longer works');
  assert.equal((await submit(link.slug, 'second-pass')).status, 303);

  assert.deepEqual(await (await setPassword(null)).json(), { protected: false });
  assert.equal(await open(), true, 'open again');
});

test('only the owner can change a link’s password, and bad passwords are refused', async () => {
  const link = await protectedLink();
  const put = (password, headers) => call('PUT', `/api/resumes/${link.slug}/password`, { body: { password }, headers });
  assert.equal((await put('new-password')).status, 403, 'no edit key');
  assert.equal((await put('new-password', { Authorization: 'Bearer wrong' })).status, 403);
  assert.equal((await put(null)).status, 403, 'removing it needs the key too');
  assert.equal((await call('PUT', '/api/resumes/nobody-here/password', { body: { password: 'new-password' }, headers: { Authorization: `Bearer ${link.editToken}` } })).status, 404);
  for (const bad of ['short', 123456, ['abcdefgh'], { a: 1 }, '', '       ']) {
    assert.equal((await put(bad, { Authorization: `Bearer ${link.editToken}` })).status, 422, JSON.stringify(bad));
  }
  assert.equal((await submit(link.slug, PASSWORD)).status, 303, 'the password is still the original');
});

test('an account owner can set a password with their session, and others can’t', async () => {
  const owner = account();
  const stranger = account();
  const link = await (await call('POST', '/api/resumes', { body: doc('Owned'), cookie: owner.cookie })).json();
  const put = (cookie) => call('PUT', `/api/resumes/${link.slug}/password`, { body: { password: 'owner-pass' }, cookie });
  assert.equal((await put(stranger.cookie)).status, 403);
  assert.equal((await put(owner.cookie)).status, 200);
});

/* ---------- Opening a protected link ---------- */

test('a protected link shows only a password prompt, and nothing about the document', async () => {
  const link = await protectedLink(PASSWORD, 'Secret Person');
  const res = await call('GET', `/r/${link.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('This link is protected') && html.includes('type="password"') && html.includes(`action="/r/${link.slug}"`));
  assert.ok(!html.includes('Secret Person'), 'no name, no content');
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.match(res.headers.get('content-security-policy'), /form-action 'self'/);
  assert.ok(!/<script/i.test(html), 'the prompt runs no scripts');
});

test('the right password opens the link, on any page of it, using a cookie for that link only', async () => {
  const link = await protectedLink(PASSWORD, 'Secret Person');
  const entered = await submit(link.slug, PASSWORD);
  assert.equal(entered.status, 303);
  assert.equal(entered.headers.get('location'), `/r/${link.slug}`);
  const setCookie = entered.headers.getSetCookie()[0];
  assert.match(setCookie, new RegExp(`^cvgen_link_${link.slug}=`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, new RegExp(`Path=/r/${link.slug}`));
  assert.match(setCookie, /Max-Age=43200/);
  assert.ok(!setCookie.includes(PASSWORD));

  const cookie = unlockCookieOf(entered);
  const page = await call('GET', `/r/${link.slug}`, { cookie });
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Secret Person'));
  assert.match(page.headers.get('cache-control'), /no-store/, 'a protected page isn’t kept by caches');
  printed.length = 0;
  const pdf = await call('GET', `/r/${link.slug}/pdf`, { cookie });
  assert.equal(pdf.status, 200);
  assert.equal(printed.length, 1);
});

test('the PDF of a protected link needs the password too', async () => {
  const link = await protectedLink();
  printed.length = 0;
  const res = await call('GET', `/r/${link.slug}/pdf`);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/r/${link.slug}`);
  assert.equal(printed.length, 0, 'nothing was rendered');
});

test('a wrong password is refused with a message, and gives no cookie', async () => {
  const link = await protectedLink(PASSWORD, 'Secret Person');
  for (const attempt of ['wrong', PASSWORD.toUpperCase(), PASSWORD + ' ', '']) {
    const res = await submit(link.slug, attempt);
    assert.equal(res.status, 401, JSON.stringify(attempt));
    const html = await res.text();
    assert.ok(html.includes('isn’t right') && !html.includes('Secret Person'));
    assert.equal(res.headers.getSetCookie().length, 0);
  }
  const noField = await fetch(`${base}/r/${link.slug}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(noField.status, 401, 'only the form is accepted');
});

test('an unlock works for one link only, and cannot be forged or kept past a change', async (t) => {
  const first = await protectedLink(PASSWORD, 'First');
  const second = await protectedLink(PASSWORD, 'Second');
  const cookie = unlockCookieOf(await submit(first.slug, PASSWORD));
  assert.equal((await call('GET', `/r/${first.slug}`, { cookie })).status, 200);
  assert.ok(!(await (await call('GET', `/r/${second.slug}`, { cookie })).text()).includes('Second'), 'the same password on another link needs its own unlock');

  const moved = cookie.replace(`cvgen_link_${first.slug}`, `cvgen_link_${second.slug}`);
  assert.ok(!(await (await call('GET', `/r/${second.slug}`, { cookie: moved })).text()).includes('Second'), 'a cookie can’t be reused on another link');
  const tampered = `${cookie.slice(0, -2)}xx`;
  assert.ok(!(await (await call('GET', `/r/${first.slug}`, { cookie: tampered })).text()).includes('First'));

  // After 12 hours it's asked for again.
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + UNLOCK_TTL_MS + 5000);
  assert.ok(!(await (await call('GET', `/r/${first.slug}`, { cookie })).text()).includes('First'), 'expired');
});

test('changing or removing the password ends every unlock already given', async () => {
  const link = await protectedLink(PASSWORD, 'Changing');
  await withoutOpenStep(link); // the password decides while there is one, and this decides once it's gone
  const cookie = unlockCookieOf(await submit(link.slug, PASSWORD));
  const authorization = { Authorization: `Bearer ${link.editToken}` };
  const sees = async () => (await (await call('GET', `/r/${link.slug}`, { cookie })).text()).includes('Changing');
  assert.equal(await sees(), true);

  await call('PUT', `/api/resumes/${link.slug}/password`, { body: { password: 'another-pass' }, headers: authorization });
  assert.equal(await sees(), false, 'the old unlock no longer works after a change');

  await call('PUT', `/api/resumes/${link.slug}/password`, { body: { password: null }, headers: authorization });
  assert.equal(await sees(), true, 'with no password everyone can see it');
});

test('the owner of a link in an account can open it without the password, and others can’t', async () => {
  const owner = account();
  const link = await (await call('POST', '/api/resumes', { body: doc('Mine'), cookie: owner.cookie, headers: { 'X-Link-Password': encode(PASSWORD) } })).json();
  assert.ok((await (await call('GET', `/r/${link.slug}`, { cookie: owner.cookie })).text()).includes('Mine'));
  assert.equal((await call('GET', `/r/${link.slug}/pdf`, { cookie: owner.cookie })).status, 200);
  assert.ok(!(await (await call('GET', `/r/${link.slug}`, { cookie: account().cookie })).text()).includes('Mine'), 'a different account is asked');
  assert.ok(!(await (await call('GET', `/r/${link.slug}`)).text()).includes('Mine'));
});

test('someone holding only the edit key is still asked for the password to view', async () => {
  const link = await protectedLink(PASSWORD, 'Visible');
  const page = await call('GET', `/r/${link.slug}`, { headers: { Authorization: `Bearer ${link.editToken}` } });
  assert.ok(!(await page.text()).includes('Visible'));
});

test('submitting the form for a link without a password, or one that doesn’t exist, behaves', async () => {
  const open = await (await call('POST', '/api/resumes', { body: doc() })).json();
  const asked = await submit(open.slug, 'anything');
  assert.equal(asked.status, 200, 'a link with only the open step just shows the button again');
  assert.equal(asked.headers.getSetCookie().length, 0, 'and gives no cookie for a password');
  await withoutOpenStep(open);
  const res = await submit(open.slug, 'anything');
  assert.equal(res.status, 303);
  assert.equal(res.headers.getSetCookie().length, 0, 'no cookie is given for a link that needed none');
  assert.equal((await submit('no-such-link', 'anything')).status, 404);
  assert.equal((await submit('../etc', 'x')).status, 404);
});

test('guessing is slowed: only a few attempts per address in a short time', async () => {
  const strict = await startApp({ rateLimits: true });
  const link = await (await fetch(`${strict}/api/resumes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Link-Password': encode(PASSWORD) }, body: JSON.stringify(doc()) })).json();
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await submit(link.slug, `guess-${i}`, { url: strict })).status);
  assert.deepEqual(statuses, [...Array(10).fill(401), 429, 429]);
  assert.equal((await submit(link.slug, PASSWORD, { url: strict })).status, 429, 'even the right one has to wait');
});

test('over https the unlock cookie is Secure', async () => {
  const secure = await startApp({ publicUrl: 'https://cv.example' });
  const link = await (await fetch(`${secure}/api/resumes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Link-Password': encode(PASSWORD) }, body: JSON.stringify(doc()) })).json();
  const res = await submit(link.slug, PASSWORD, { url: secure });
  assert.match(res.headers.getSetCookie()[0], /Secure/i);
});

/* ---------- What the editor is told ---------- */

test('an account sees which of its links are protected, and never a password or hash', async () => {
  const owner = account();
  const open = await (await call('POST', '/api/resumes?profile=a', { body: doc('Open'), cookie: owner.cookie })).json();
  const closed = await (await call('POST', '/api/resumes?profile=b', { body: doc('Closed'), cookie: owner.cookie, headers: { 'X-Link-Password': encode(PASSWORD) } })).json();
  const me = await (await call('GET', '/api/me', { cookie: owner.cookie })).json();
  assert.equal(me.links.find((l) => l.slug === open.slug).protected, false);
  assert.equal(me.links.find((l) => l.slug === closed.slug).protected, true);
  const text = JSON.stringify(me);
  assert.ok(!text.includes(PASSWORD) && !text.includes('s1$') && !text.includes('password_hash') && !text.includes('passwordHash'));
});

test('moving a link to another address keeps its password', async () => {
  const link = await protectedLink(PASSWORD, 'Moved');
  assert.equal(store.rename(link.slug, 'moved-link-xyz'), 'moved-link-xyz');
  assert.ok(!(await (await call('GET', '/r/moved-link-xyz')).text()).includes('Moved'));
  assert.equal((await submit('moved-link-xyz', PASSWORD)).status, 303);
});

test('updating a protected link keeps it protected', async () => {
  const link = await protectedLink(PASSWORD, 'Before');
  const res = await call('PUT', `/api/resumes/${link.slug}`, { body: doc('After'), headers: { Authorization: `Bearer ${link.editToken}` } });
  assert.equal(res.status, 200);
  assert.ok(!(await (await call('GET', `/r/${link.slug}`)).text()).includes('After'));
  const cookie = unlockCookieOf(await submit(link.slug, PASSWORD));
  assert.ok((await (await call('GET', `/r/${link.slug}`, { cookie })).text()).includes('After'));
});

test('an older database gains the password column, and its links stay open', async () => {
  const oldFile = join(dir, 'old.db');
  const old = new Database(oldFile);
  old.exec(`CREATE TABLE resumes (slug TEXT PRIMARY KEY, token_hash BLOB NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO resumes VALUES ('aaaaaaaaaaaaaaaa', x'00', '{"kept":true}', 't', 't');`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const migrated = createStore(oldFile);
    assert.deepEqual(migrated.getForViewing('aaaaaaaaaaaaaaaa'), { resume: { kept: true }, passwordHash: null, archiveProtection: true });
    migrated.close();
  }
});

test('the privacy policy describes the link password and its cookie', async () => {
  const page = await (await fetch(`${base}/about`)).text();
  assert.ok(page.includes('Link access cookie') && page.includes('12 hours'));
  assert.ok(/set a password|add a password/i.test(page));
  assert.ok(page.includes('scrambled, salted version'));
});
