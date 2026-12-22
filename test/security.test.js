import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { parseMarkdownResume } from '../shared/import.js';
import { openFetch } from './helpers.js';

const store = createStore(':memory:');
const pdf = { render: async (html) => Buffer.from(html) };
let server;
let base;
let secureServer;
let secureBase;
before(async () => {
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf, rateLimits: false }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  secureServer = await new Promise((resolve) => {
    const s = createApp({ store, pdf, rateLimits: false, publicUrl: 'https://cvgen.example' }).listen(0, () => resolve(s));
  });
  secureBase = `http://127.0.0.1:${secureServer.address().port}`;
});
after(() => {
  server.close();
  secureServer.close();
  store.close();
});

const json = (url, body, init = {}) =>
  fetch(url, { method: 'POST', ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) }, body: JSON.stringify(body) });

test('once a link belongs to an account, its old edit token no longer works', async () => {
  const created = await (await json(`${base}/api/resumes`, { basics: { name: 'Ada' } })).json();
  const bearer = { authorization: `Bearer ${created.editToken}` };
  const put = (headers) => fetch(`${base}/api/resumes/${created.slug}`, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ basics: { name: 'Edited' } }) });
  assert.equal((await put(bearer)).status, 200, 'works before it is claimed');

  const user = store.upsertUser({ sub: 'sec-owner', email: 'o@example.test', name: 'O' });
  const cookie = `cvgen_session=${store.createSession(user.id)}`;
  const claim = await json(`${base}/api/me/links/claim`, { slug: created.slug, editToken: created.editToken }, { headers: { cookie } });
  assert.equal(claim.status, 204);

  assert.equal((await put(bearer)).status, 403, 'a copy of the old token is now useless');
  assert.equal((await put({ cookie })).status, 200, 'the owner still can');
  assert.equal((await json(`${base}/api/me/links/claim`, { slug: created.slug, editToken: created.editToken }, { headers: { cookie } })).status, 403, 'and it can’t claim again');
});

test('hostile text in every field never becomes script or markup on the public page or in the PDF html', async () => {
  const payload = '</script><img src=x onerror=alert(1)><svg onload=alert(1)>"\'`${7*7}{{7*7}}';
  const fields = (keys) => Object.fromEntries(keys.map((k) => [k, payload]));
  const body = {
    basics: { ...fields(['name', 'title', 'email', 'phone', 'location', 'summary']), website: 'javascript:alert(1)', linkedin: 'JaVa\tScRiPt:alert(1)', github: 'data:text/html,<script>alert(1)</script>' },
    experience: [fields(['company', 'role', 'location', 'start', 'end', 'details'])],
    projects: [{ name: payload, url: 'vbscript:msgbox(1)', details: payload }],
    publications: [{ title: payload, url: ' javascript:alert(1)', authors: payload, venue: payload, year: payload }],
    customSections: [{ id: 'x', title: payload, entries: [fields(['title', 'sub', 'date', 'details'])] }],
    settings: { template: 'classic', accent: '#000;}</style><script>alert(1)</script>' },
  };
  const created = await (await json(`${base}/api/resumes`, body)).json();
  const page = await (await openFetch(`${base}/r/${created.slug}`)).text();
  // The hostile text may appear as visible, escaped text. What must never appear is real markup or a live link.
  const live = (html) => [/<script/i, /<img[^>]*onerror/i, /<svg/i, /<[a-z][^>]*\son[a-z]+\s*=/i, /href="\s*(javascript|vbscript|data):/i, /<\/style><script/i];
  for (const html of [page, await (await json(`${base}/api/pdf`, body)).text()]) {
    for (const pattern of live(html)) assert.ok(!pattern.test(html), `${pattern} matched`);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'shown as plain text instead');
  }
});

test('only png, jpeg and webp photos are accepted: no SVG, no markup, no other schemes', async () => {
  const photos = ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,AAAA"onerror="x', 'javascript:alert(1)', 'https://evil.example/x.png', 'data:text/html;base64,PGI+'];
  for (const photo of photos) {
    const created = await (await json(`${base}/api/resumes`, { basics: { name: 'Ada', photo } })).json();
    const page = await (await openFetch(`${base}/r/${created.slug}`)).text();
    assert.ok(!page.includes('<img class="photo"'), photo);
  }
});

test('the public page cannot run scripts, load anything remote or be framed', async () => {
  const created = await (await json(`${base}/api/resumes`, { basics: { name: 'Ada' } })).json();
  const res = await openFetch(`${base}/r/${created.slug}`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.ok(!/script-src|unsafe-eval/.test(csp) && !csp.includes("'unsafe-inline'; img-src http"));
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('odd values in the API are refused or ignored, never crash the server', async () => {
  const created = await (await json(`${base}/api/resumes`, { basics: { name: 'Ada' } })).json();
  const auth = { authorization: `Bearer ${created.editToken}` };
  const attempts = [
    json(`${base}/api/resumes/${created.slug}/address`, { slug: ['a', 'b'] }, { headers: auth }),
    json(`${base}/api/resumes/${created.slug}/address`, { slug: { $ne: 1 } }, { headers: auth }),
    json(`${base}/api/resumes/${created.slug}/password`, { password: { a: 1 } }, { headers: auth }),
    json(`${base}/api/resumes/${created.slug}/archive-protection`, { enabled: 'yes' }, { headers: auth }),
    json(`${base}/api/resumes?slug[]=abc`, { basics: { name: 'Ada' } }),
    json(`${base}/api/resumes`, { basics: { name: 'Ada' }, __proto__: { polluted: true }, constructor: { prototype: { polluted: true } } }),
    json(`${base}/api/me/draft`, [1, 2, 3]),
    fetch(`${base}/api/resumes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"basics":' }),
    fetch(`${base}/api/slug-check?slug[]=a&slug[]=b`),
    fetch(`${base}/r/..%2F..%2Fetc%2Fpasswd`),
    fetch(`${base}/r/${'a'.repeat(5000)}`),
    fetch(`${base}/shared/..%2Fserver%2Fstore.js`),
    fetch(`${base}/..%2f..%2fpackage.json`),
    fetch(`${base}/.env`),
  ];
  for (const response of await Promise.all(attempts)) assert.ok(response.status >= 200 && response.status < 500, `status ${response.status}`);
  assert.equal({}.polluted, undefined, 'Object.prototype is untouched');
  // The server still answers.
  assert.equal((await fetch(`${base}/api/version`)).status, 200);
});

test('server source and private files are not served', async () => {
  for (const path of ['/server/store.js', '/server/app.js', '/package.json', '/.env', '/data/resumes.db', '/node_modules/express/package.json', '/deploy/cvgen.env', '/test/security.test.js', '/shared/../server/store.js']) {
    const res = await fetch(base + path);
    const type = res.headers.get('content-type') ?? '';
    assert.ok(res.status === 404 || type.includes('html'), `${path}: ${res.status} ${type}`);
    assert.ok(!(await res.clone().text()).includes('createStore'), path);
  }
});

test('over https the app asks browsers to keep using https, and it never offers camera or location', async () => {
  const secure = await fetch(`${secureBase}/api/version`);
  assert.match(secure.headers.get('strict-transport-security'), /^max-age=\d+$/);
  assert.ok(!secure.headers.get('strict-transport-security').includes('includeSubDomains'), 'other sites on the domain are not affected');
  assert.match(secure.headers.get('permissions-policy'), /camera=\(\)/);
  assert.equal((await fetch(`${base}/api/version`)).headers.get('strict-transport-security'), null, 'not over plain http');
});

test('importing hostile Markdown finishes quickly instead of freezing the page', () => {
  const inputs = ['['.repeat(100_000), '[a]('.repeat(25_000), '!['.repeat(50_000), '![]('.repeat(25_000), `[x](${'('.repeat(100_000)}`];
  for (const input of inputs) {
    const started = performance.now();
    parseMarkdownResume(input);
    assert.ok(performance.now() - started < 3000, `${input.slice(0, 8)}… took ${Math.round(performance.now() - started)}ms`);
  }
});

test('the files that hold secrets are never part of what is uploaded in a deploy', { skip: !existsSync(new URL('../deploy/deploy.sh', import.meta.url)) && 'deploy/ is not in this copy' }, () => {
  const deploy = readFileSync(new URL('../deploy/deploy.sh', import.meta.url), 'utf8');
  for (const excluded of ['--exclude=.env', '--exclude=data', '--exclude=./deploy/cvgen.env', '--exclude=node_modules']) assert.ok(deploy.includes(excluded), excluded);
});
