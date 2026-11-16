import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore, SESSION_TTL_MS } from '../server/store.js';

const store = createStore(':memory:');
const servers = [];
const start = async (options = {}) => {
  const app = createApp({ store, pdf: {}, rateLimits: false, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const { version } = JSON.parse(read('../package.json'));

let withContact;
let withoutContact;
before(async () => {
  withContact = await start({ contactEmail: 'privacy@example.org' });
  withoutContact = await start();
});
after(() => {
  for (const server of servers) server.close();
  store.close();
});

test('the About page covers the app and the privacy policy', async () => {
  const res = await fetch(`${withContact}/about`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  for (const heading of ['About CV Gen', 'Privacy policy', 'Contact', 'Cookies and browser storage', 'Share links are public', 'Keeping and deleting your information']) {
    assert.ok(html.includes(heading), heading);
  }
  for (const id of ['about', 'privacy', 'contact']) assert.ok(html.includes(`id="${id}"`), `#${id} can be linked to`);
  assert.ok(!html.includes('{{'), 'every placeholder is filled in');
});

test('the page shows the running version', async () => {
  assert.ok((await (await fetch(`${withContact}/about`)).text()).includes(`Version ${version}`));
});

test('a contact address is shown as a link when one is set, and a plain notice when not', async () => {
  const set = await (await fetch(`${withContact}/about`)).text();
  assert.ok(set.includes('<a href="mailto:privacy@example.org">privacy@example.org</a>'));
  const unset = await (await fetch(`${withoutContact}/about`)).text();
  assert.ok(unset.includes('contact details haven’t been published yet'));
  assert.ok(!unset.includes('mailto:'));
});

test('a contact setting that isn’t an email address is ignored, so it can’t inject markup', async () => {
  for (const bad of ['<script>alert(1)</script>', 'x@y.z"><b>', 'no-at-sign', 'a b@c.d', '', 'javascript:alert(1)']) {
    const html = await (await fetch(`${await start({ contactEmail: bad })}/about`)).text();
    assert.ok(!html.includes('mailto:'), bad);
    assert.ok(!html.includes('<script>alert') && !html.includes('<b>'), bad);
    assert.ok(html.includes('haven’t been published yet'), bad);
  }
});

test('/privacy leads to the policy, for places that ask for a privacy policy address', async () => {
  const res = await fetch(`${withContact}/privacy`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/about#privacy');
});

test('the page is served with the same protective headers as the editor', async () => {
  const res = await fetch(`${withContact}/about`);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('the raw page template is not served as a file', async () => {
  for (const path of ['/about.html', '/server/about.html', '/../server/about.html']) {
    const res = await fetch(`${withContact}${path}`);
    assert.equal(res.status, 404, path);
  }
});

test('the editor links to the About page', () => {
  assert.match(read('../public/index.html'), /<a [^>]*href="\/about"[^>]*>/);
});

/* The policy makes promises. These keep it from drifting away from what the app does. */

test('the policy states the real sign-in lifetime', () => {
  const days = SESSION_TTL_MS / 86_400_000;
  assert.ok(read('../server/about.html').includes(`${days} days`));
});

test('the pages load nothing from other companies, as the policy says', () => {
  for (const file of ['../public/index.html', '../server/about.html']) {
    const html = read(file);
    // Links the reader may click are fine. Things the page itself loads are not.
    assert.deepEqual(
      [...html.matchAll(/<(?:script|img|iframe|link)\b[^>]*\b(?:src|href)="(?:https?:)?\/\/[^"]+"/g)].map((m) => m[0]),
      [],
      `${file} must not pull in outside scripts, images, frames or styles`,
    );
  }
});

test('the app sends no requests to other sites, and sets no tracking', () => {
  const app = read('../public/app.js');
  assert.ok(!/fetch\(\s*['"`]https?:/.test(app), 'fetch is only used for this site');
  for (const word of ['analytics', 'gtag', 'googletagmanager', 'facebook', 'hotjar', 'segment.', 'mixpanel']) {
    assert.ok(!app.toLowerCase().includes(word) && !read('../public/index.html').toLowerCase().includes(word), word);
  }
});
