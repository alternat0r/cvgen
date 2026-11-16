import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { UNLOCK_TTL_MS } from '../server/linkPassword.js';
import { createStore } from '../server/store.js';
import { openCookie, openFetch } from './helpers.js';

// Shared links must not end up in web archives. Archives save whatever address they are given, so the protection is
// that an address first shows only a button, with nothing about the document on it.

const dir = mkdtempSync(join(tmpdir(), 'cvgen-archive-'));
const store = createStore(join(dir, 'a.db'));
const printed = [];
const servers = [];
let base;

const startApp = async (options = {}, useStore = store) => {
  const pdf = { render: async (html) => (printed.push(html), Buffer.from('%PDF')) };
  const app = createApp({ store: useStore, pdf, rateLimits: false, ...options });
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

const NAME = 'Private Person';
const call = (method, path, { body, headers = {}, cookie, url = base } = {}) =>
  fetch(url + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const press = (slug, { cookie, url = base, body = 'open=1', headers = {} } = {}) =>
  fetch(`${url}/r/${slug}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}), ...headers },
    body,
  });
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('cvgen_link_'));
const newLink = async (options = {}) => (await call('POST', '/api/resumes', { body: { basics: { name: NAME } }, ...options })).json();
const auth = (link) => ({ Authorization: `Bearer ${link.editToken}` });
let counter = 0;
function account() {
  counter += 1;
  const user = store.upsertUser({ sub: `archive-${counter}`, email: 'a@example.com', name: 'Owner' });
  return { user, cookie: `cvgen_session=${store.createSession(user.id)}` };
}

/* ---------- What an archive sees ---------- */

test('a new link shows only an "Open" button, and nothing about the document', async () => {
  const link = await newLink();
  assert.equal(link.archiveProtection, true);
  const res = await call('GET', `/r/${link.slug}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="open" value="1"') && html.includes('Open resume'));
  assert.ok(!html.includes(NAME), 'no name, no content');
  assert.ok(!/<a\s/i.test(html), 'no links for an archive to follow');
  assert.ok(!/<script/i.test(html), 'it runs no scripts');
  assert.deepEqual([...html.matchAll(/action="([^"]*)"/g)].map((m) => m[1]), [`/r/${link.slug}`], 'its only address is its own');
});

test('everything an archive could save from the address is free of personal details', async () => {
  const link = await (await call('POST', '/api/resumes', { body: { basics: { name: NAME, email: 'secret@example.com', phone: '+44 20 7946 0123' }, experience: [{ role: 'Spy' }] } })).json();
  for (const path of [`/r/${link.slug}`, `/r/${link.slug}/pdf`]) {
    const res = await fetch(base + path); // follows the redirect from the PDF address, as an archive would
    const text = await res.text();
    for (const secret of [NAME, 'secret@example.com', '7946', 'Spy']) assert.ok(!text.includes(secret), `${path} leaked ${secret}`);
    assert.ok(res.headers.get('content-type').startsWith('text/html'), 'never a PDF');
  }
});

test('the button page asks archives and search engines not to keep it, and is never cached', async () => {
  const link = await newLink();
  const res = await call('GET', `/r/${link.slug}`);
  const robots = res.headers.get('x-robots-tag');
  for (const word of ['noindex', 'nofollow', 'noarchive', 'nosnippet', 'noimageindex']) assert.ok(robots.includes(word), word);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.match(res.headers.get('cache-control'), /no-transform/, 'CDNs must not rewrite it');
  assert.match(await res.text(), /<meta name="robots" content="[^"]*noarchive/);
  assert.match(res.headers.get('content-security-policy'), /form-action 'self'/);
});

/* ---------- A person opening a link ---------- */

test('pressing the button opens the page, using a cookie for that one link', async () => {
  const link = await newLink();
  const pressed = await press(link.slug);
  assert.equal(pressed.status, 303);
  assert.equal(pressed.headers.get('location'), `/r/${link.slug}`);
  const setCookie = pressed.headers.getSetCookie()[0];
  assert.match(setCookie, new RegExp(`^cvgen_link_${link.slug}=`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, new RegExp(`Path=/r/${link.slug}`));
  assert.match(setCookie, /Max-Age=43200/);

  const page = await call('GET', `/r/${link.slug}`, { cookie: cookieOf(pressed) });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(NAME));
  assert.match(page.headers.get('x-robots-tag'), /noarchive/, 'the page itself asks not to be copied');
  assert.match(html, /<meta name="robots" content="[^"]*noarchive/);
  assert.match(page.headers.get('cache-control'), /no-store/);
});

test('the PDF needs the same step, and works after it', async () => {
  const link = await newLink();
  printed.length = 0;
  const before = await call('GET', `/r/${link.slug}/pdf`);
  assert.equal(before.status, 302);
  assert.equal(before.headers.get('location'), `/r/${link.slug}`);
  assert.equal(printed.length, 0, 'nothing was rendered for a visitor who hasn’t pressed Open');
  const after = await call('GET', `/r/${link.slug}/pdf`, { cookie: cookieOf(await press(link.slug)) });
  assert.equal(after.status, 200);
  assert.equal(printed.length, 1);
  assert.match(after.headers.get('x-robots-tag'), /noarchive/);
});

test('only the button counts: posting anything else just shows the button again', async () => {
  const link = await newLink();
  for (const body of ['', 'open=0', 'open=', 'password=anything', 'open=2', 'open=1x']) {
    const res = await press(link.slug, { body });
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(res.headers.getSetCookie().length, 0, JSON.stringify(body));
    assert.ok((await res.text()).includes('Open resume'));
  }
  const asJson = await call('POST', `/r/${link.slug}`, { body: { open: '1' } });
  assert.equal(asJson.headers.getSetCookie().length, 0, 'a JSON body is not the form');
});

test('the cookie works for its own link only, can’t be forged, and runs out', async (t) => {
  const first = await newLink();
  const second = await newLink();
  const cookie = cookieOf(await press(first.slug));
  assert.ok((await (await call('GET', `/r/${first.slug}`, { cookie })).text()).includes(NAME));

  const moved = cookie.replace(`cvgen_link_${first.slug}`, `cvgen_link_${second.slug}`);
  assert.ok(!(await (await call('GET', `/r/${second.slug}`, { cookie: moved })).text()).includes(NAME), 'not valid on another link');
  assert.ok(!(await (await call('GET', `/r/${first.slug}`, { cookie: `${cookie.slice(0, -3)}abc` })).text()).includes(NAME), 'a changed cookie');
  assert.ok(!(await (await call('GET', `/r/${first.slug}`, { cookie: `cvgen_link_${first.slug}=1999999999999.forged` })).text()).includes(NAME));

  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + UNLOCK_TTL_MS + 5000);
  assert.ok(!(await (await call('GET', `/r/${first.slug}`, { cookie })).text()).includes(NAME), 'after 12 hours it asks again');
});

test('a cookie from another server can’t open a link, because each server signs with its own secret', async () => {
  const other = createStore(join(dir, 'other.db'));
  const otherBase = await startApp({}, other);
  const link = await newLink();
  const foreign = await (await call('POST', '/api/resumes', { body: { basics: { name: NAME } }, url: otherBase })).json();
  const cookie = cookieOf(await press(foreign.slug, { url: otherBase }));
  const forged = cookie.replace(`cvgen_link_${foreign.slug}`, `cvgen_link_${link.slug}`);
  assert.ok(!(await (await call('GET', `/r/${link.slug}`, { cookie: forged })).text()).includes(NAME));
  other.close();
});

test('the server’s secret is made once and kept, and each database has its own', () => {
  const secret = store.secret('open-link');
  assert.ok(secret.length >= 40);
  assert.equal(store.secret('open-link'), secret);
  assert.notEqual(store.secret('another'), secret);
  const fresh = createStore(':memory:');
  assert.notEqual(fresh.secret('open-link'), secret);
  fresh.close();
});

test('the owner of a link in an account is never asked, and nor is anyone else who isn’t them asked less', async () => {
  const owner = account();
  const link = await newLink({ cookie: owner.cookie });
  assert.ok((await (await call('GET', `/r/${link.slug}`, { cookie: owner.cookie })).text()).includes(NAME));
  assert.equal((await call('GET', `/r/${link.slug}/pdf`, { cookie: owner.cookie })).status, 200);
  assert.ok(!(await (await call('GET', `/r/${link.slug}`, { cookie: account().cookie })).text()).includes(NAME));
  assert.ok(!(await (await call('GET', `/r/${link.slug}`, { headers: auth(link) })).text()).includes(NAME), 'an edit key alone doesn’t skip the step');
});

/* ---------- The owner's switch ---------- */

test('an owner can turn the step off and on again', async () => {
  const link = await newLink();
  const put = (enabled) => call('PUT', `/api/resumes/${link.slug}/archive-protection`, { body: { enabled }, headers: auth(link) });
  assert.deepEqual(await (await put(false)).json(), { archiveProtection: false });
  assert.ok((await (await call('GET', `/r/${link.slug}`)).text()).includes(NAME), 'open to anyone who has the address');
  assert.equal((await call('GET', `/r/${link.slug}/pdf`)).status, 200);
  assert.deepEqual(await (await put(true)).json(), { archiveProtection: true });
  assert.ok(!(await (await call('GET', `/r/${link.slug}`)).text()).includes(NAME), 'the button is back');
});

test('only the owner can change it, and only with a real yes or no', async () => {
  const link = await newLink();
  const put = (body, headers) => call('PUT', `/api/resumes/${link.slug}/archive-protection`, { body, headers });
  assert.equal((await put({ enabled: false })).status, 403);
  assert.equal((await put({ enabled: false }, { Authorization: 'Bearer wrong' })).status, 403);
  assert.equal((await call('PUT', '/api/resumes/nobody-here/archive-protection', { body: { enabled: false }, headers: auth(link) })).status, 404);
  for (const bad of [{}, { enabled: 'false' }, { enabled: 0 }, { enabled: null }, { enabled: [] }, []]) {
    assert.equal((await put(bad, auth(link))).status, 422, JSON.stringify(bad));
  }
  assert.ok(!(await (await call('GET', `/r/${link.slug}`)).text()).includes(NAME), 'still protected after all those attempts');
});

test('an account sees the setting for each of its links', async () => {
  const owner = account();
  const on = await newLink({ cookie: owner.cookie });
  const off = await newLink({ cookie: owner.cookie });
  await call('PUT', `/api/resumes/${off.slug}/archive-protection`, { body: { enabled: false }, cookie: owner.cookie });
  const links = (await (await call('GET', '/api/me', { cookie: owner.cookie })).json()).links;
  assert.equal(links.find((l) => l.slug === on.slug).archiveProtection, true);
  assert.equal(links.find((l) => l.slug === off.slug).archiveProtection, false);
});

test('updating or moving a link keeps its setting', async () => {
  const owner = account();
  const link = await newLink({ cookie: owner.cookie });
  await call('PUT', `/api/resumes/${link.slug}/archive-protection`, { body: { enabled: false }, cookie: owner.cookie });
  await call('PUT', `/api/resumes/${link.slug}`, { body: { basics: { name: 'Changed' } }, cookie: owner.cookie });
  assert.ok((await (await call('GET', `/r/${link.slug}`)).text()).includes('Changed'));
  const moved = store.rename(link.slug, 'moved-archive-test');
  assert.ok((await (await call('GET', `/r/${moved}`)).text()).includes('Changed'), 'still off at the new address');
});

/* ---------- Passwords and the step ---------- */

test('a password is asked for instead of the button, never as well', async () => {
  const link = await (await call('POST', '/api/resumes', { body: { basics: { name: NAME } }, headers: { 'X-Link-Password': Buffer.from('open-sesame').toString('base64url') } })).json();
  const html = await (await call('GET', `/r/${link.slug}`)).text();
  assert.ok(html.includes('type="password"') && !html.includes('Open resume'));
  const entered = await fetch(`${base}/r/${link.slug}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=open-sesame' });
  assert.equal(entered.status, 303);
  assert.ok((await (await call('GET', `/r/${link.slug}`, { cookie: cookieOf(entered) })).text()).includes(NAME), 'one step, not two');
});

test('a button cookie doesn’t open a link once it has a password, and the other way round', async () => {
  const link = await newLink();
  const buttonCookie = cookieOf(await press(link.slug));
  await call('PUT', `/api/resumes/${link.slug}/password`, { body: { password: 'new-password' }, headers: auth(link) });
  const html = await (await call('GET', `/r/${link.slug}`, { cookie: buttonCookie })).text();
  assert.ok(!html.includes(NAME) && html.includes('type="password"'));
  await call('PUT', `/api/resumes/${link.slug}/password`, { body: { password: null }, headers: auth(link) });
  assert.ok((await (await call('GET', `/r/${link.slug}`)).text()).includes('Open resume'), 'without the password a new visitor gets the button again');
  assert.ok((await (await call('GET', `/r/${link.slug}`, { cookie: buttonCookie })).text()).includes(NAME), 'and an unexpired button cookie works again');
});

/* ---------- Turning archivers away ---------- */

const ARCHIVERS = [
  'ia_archiver',
  'Mozilla/5.0 (compatible; archive.org_bot +http://archive.org/details/archive.org_bot)',
  'Mozilla/5.0 (compatible; special_archiver/3.4.1 +https://archive.org)',
  'Mozilla/5.0 (compatible; Wayback Machine)',
  'Mozilla/5.0 (compatible; heritrix/3.4.0 +http://archive.org)',
  'ArchiveBot/1.0 (ArchiveTeam)',
  'Archive-It (+http://archive-it.org/)',
  'Wget/1.21.4',
  'HTTrack 3.49',
  'Webrecorder/5.0',
  'Conifer',
  'Perma.cc archiver',
  'pywb/2.7',
];

test('known archiving services and site-copying tools are refused on share links, whatever they hold', async () => {
  const link = await newLink();
  const cookie = cookieOf(await press(link.slug));
  for (const agent of ARCHIVERS) {
    for (const [method, path, extra] of [['GET', `/r/${link.slug}`, {}], ['GET', `/r/${link.slug}/pdf`, {}], ['POST', `/r/${link.slug}`, { body: 'open=1', form: true }]]) {
      const res = await fetch(`${base}${path}`, {
        method,
        redirect: 'manual',
        headers: { 'User-Agent': agent, cookie, ...(extra.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        body: extra.body,
      });
      assert.equal(res.status, 403, `${agent} ${method} ${path}`);
      assert.match(res.headers.get('x-robots-tag'), /noarchive/);
      const text = await res.text();
      assert.ok(!text.includes(NAME) && text.includes('Archiving isn’t allowed'));
      assert.equal(res.headers.getSetCookie().length, 0, 'no cookie for an archiver');
    }
  }
});

test('refused even for an address that doesn’t exist, so nothing can be probed', async () => {
  const res = await fetch(`${base}/r/no-such-link`, { headers: { 'User-Agent': 'ia_archiver' } });
  assert.equal(res.status, 403);
});

test('ordinary browsers, link previews and tools are not refused', async () => {
  const link = await newLink();
  const agents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
    'Slackbot-LinkExpanding 1.0', 'facebookexternalhit/1.1', 'LinkedInBot/1.0', 'Twitterbot/1.0', 'Googlebot/2.1', 'curl/8.5.0',
  ];
  for (const agent of agents) {
    const res = await fetch(`${base}/r/${link.slug}`, { headers: { 'User-Agent': agent } });
    assert.equal(res.status, 200, agent);
    assert.ok(!(await res.text()).includes(NAME), `${agent} sees only the button`);
  }
});

test('the editor, the About page and the API are open to archivers, as they hold nothing private', async () => {
  for (const path of ['/', '/about', '/api/version', '/robots.txt']) {
    const res = await fetch(base + path, { headers: { 'User-Agent': 'archive.org_bot' } });
    assert.equal(res.status, 200, path);
  }
});

/* ---------- robots.txt ---------- */

test('robots.txt asks the archives that read it to stay out of shared links, and leaves everyone else alone', async () => {
  const res = await fetch(`${base}/robots.txt`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/plain/);
  const text = await res.text();
  for (const agent of ['ia_archiver', 'archive.org_bot', 'special_archiver', 'Heritrix', 'ArchiveBot']) {
    assert.match(text, new RegExp(`User-agent: ${agent}\\nDisallow: /r/\\n`), agent);
  }
  const star = text.split('User-agent: *')[1];
  assert.match(star, /Allow: \//);
  assert.ok(!/Disallow: \/\s*$/m.test(text.replace(/Disallow: \/r\//g, '')), 'no blanket ban on anyone');
});

/* ---------- Limits ---------- */

test('pressing "Open" is limited per address, but generously enough for an office', async () => {
  const strict = await startApp({ rateLimits: true });
  const link = await (await call('POST', '/api/resumes', { body: { basics: { name: NAME } }, url: strict })).json();
  const statuses = [];
  for (let i = 0; i < 62; i++) statuses.push((await press(link.slug, { url: strict })).status);
  assert.equal(statuses.filter((s) => s === 303).length, 60);
  assert.deepEqual(statuses.slice(60), [429, 429]);
});

/* ---------- Where it shows ---------- */

test('every document the app makes asks not to be archived', async () => {
  const { renderResumeDocument } = await import('../shared/render.js');
  const { normalizeResume } = await import('../shared/schema.js');
  const html = renderResumeDocument(normalizeResume({ basics: { name: 'A' } }), { css: '' });
  assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">/);
});

test('the policy explains the button, and is honest about what it can’t stop', async () => {
  const page = await (await fetch(`${base}/about`)).text();
  assert.ok(page.includes('Keeping web archives out') && page.includes('Wayback Machine'));
  assert.ok(page.includes('can\'t be absolute') || page.includes('can’t be absolute'));
  assert.ok(page.includes('ask that archive to remove it'));
});

test('the test helper opens links the way a person does', async () => {
  const link = await newLink();
  assert.ok((await openCookie(`${base}/r/${link.slug}`)).startsWith('cvgen_link_'));
  assert.ok((await (await openFetch(`${base}/r/${link.slug}`)).text()).includes(NAME));
  assert.equal(await openCookie(`${base}/r/no-such-link`), '');
});
