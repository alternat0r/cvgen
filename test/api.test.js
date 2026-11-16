import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { PdfBusyError } from '../server/pdf.js';
import { createStore } from '../server/store.js';
import { openFetch } from './helpers.js';

const store = createStore(':memory:');
let pdfCalls = [];
let pdfError = null;
const pdf = {
  async render(html) {
    if (pdfError) throw pdfError;
    pdfCalls.push(html);
    return Buffer.from('%PDF-fake');
  },
};

let server;
let base;

before(async () => {
  const app = createApp({ store, pdf, rateLimits: false });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  store.close();
});

const send = (method, path, body, token) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const publish = async (name = 'Jan Kowalski') => (await send('POST', '/api/resumes', { basics: { name } })).json();

test('link lifecycle: create, view, update, delete', async () => {
  const { slug, editToken, path } = await publish();
  assert.match(slug, /^[a-z2-9]{16}$/);

  let page = await openFetch(base + path);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Jan Kowalski'));

  const updated = await send('PUT', `/api/resumes/${slug}`, { basics: { name: 'Anna Nowak' } }, editToken);
  assert.equal(updated.status, 200);
  page = await openFetch(base + path);
  const html = await page.text();
  assert.ok(html.includes('Anna Nowak'));
  assert.ok(!html.includes('Jan Kowalski'));

  assert.equal((await send('DELETE', `/api/resumes/${slug}`, undefined, editToken)).status, 204);
  assert.equal((await openFetch(base + path)).status, 404);
});

test('changing a link needs its own token', async () => {
  const first = await publish();
  const second = await publish();
  const url = `/api/resumes/${first.slug}`;
  assert.equal((await send('PUT', url, { basics: { name: 'Hacked' } })).status, 403);
  assert.equal((await send('PUT', url, { basics: { name: 'Hacked' } }, second.editToken)).status, 403);
  assert.equal((await send('DELETE', url, undefined, 'wrong')).status, 403);
  assert.ok(!(await (await openFetch(`${base}/r/${first.slug}`)).text()).includes('Hacked'));
});

test('the edit token is never stored or served in plain form', async () => {
  const { slug, editToken } = await publish();
  assert.ok(!(await (await openFetch(`${base}/r/${slug}`)).text()).includes(editToken));
  assert.ok(!JSON.stringify(store.get(slug)).includes(editToken));
});

test('publishing needs a name', async () => {
  assert.equal((await send('POST', '/api/resumes', { basics: { name: '   ' } })).status, 422);
});

test('public page is locked down and stays out of search engines', async () => {
  const { path } = await publish();
  const res = await openFetch(base + path);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.ok(!csp.includes('script-src'));
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('CDNs are told not to rewrite pages', async () => {
  const { path } = await publish();
  assert.match((await openFetch(base + path)).headers.get('cache-control'), /no-transform/);
  for (const file of ['/', '/app.js', '/theme.js', '/shared/render.js']) {
    assert.match((await fetch(base + file)).headers.get('cache-control'), /no-transform/, file);
  }
});

test('stored markup is escaped on the public page', async () => {
  const { path } = await publish('<script>alert(1)</script>');
  const html = await (await openFetch(base + path)).text();
  assert.ok(!html.includes('<script>'));
});

test('unknown and malformed slugs return 404', async () => {
  assert.equal((await openFetch(`${base}/r/aaaaaaaaaaaaaaaa`)).status, 404);
  assert.equal((await openFetch(`${base}/r/..%2f..%2fetc`)).status, 404);
  assert.equal((await openFetch(`${base}/r/aaaaaaaaaaaaaaaa/pdf`)).status, 404);
  assert.equal((await send('PUT', '/api/resumes/aaaaaaaaaaaaaaaa', { basics: { name: 'x' } }, 't')).status, 404);
});

test('PDF endpoints return a named attachment', async () => {
  pdfCalls = [];
  const res = await send('POST', '/api/pdf', { basics: { name: 'Łukasz Żółć' }, docType: 'cv' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  const disposition = res.headers.get('content-disposition');
  assert.match(disposition, /filename="Lukasz-Zolc-CV\.pdf"/);
  assert.match(disposition, /filename\*=UTF-8''/);
  assert.equal(pdfCalls.length, 1);

  const { slug } = await publish();
  const pub = await openFetch(`${base}/r/${slug}/pdf`);
  assert.equal(pub.status, 200);
  assert.ok(!pdfCalls[1].includes('public-bar"><a'), 'the PDF has no web page bar');
});

test('errors come back as clean JSON', async () => {
  const oversized = await send('POST', '/api/pdf', { basics: { name: 'x' }, pad: 'y'.repeat(3_000_000) });
  assert.equal(oversized.status, 413);

  const invalid = await fetch(`${base}/api/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
  assert.equal(invalid.status, 400);

  pdfError = new PdfBusyError('full');
  assert.equal((await send('POST', '/api/pdf', {})).status, 503);
  pdfError = new Error('chrome exploded with a secret path');
  const failed = await send('POST', '/api/pdf', {});
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes('secret'));
  pdfError = null;
});

test('reports the app version from package.json', async () => {
  const { readFileSync } = await import('node:fs');
  const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.deepEqual(await (await fetch(`${base}/api/version`)).json(), { version: expected });
});
