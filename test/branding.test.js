import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';

const root = new URL('../', import.meta.url);
const file = (path) => new URL(path, root);
const bytes = (path) => readFileSync(file(path));

const store = createStore(':memory:');
let server;
let base;
before(async () => {
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf: {}, rateLimits: false }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  store.close();
});

/* Reading image sizes straight from the files, so no image library is needed. */
const png = (buffer) => {
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};
const jpeg = (buffer) => {
  assert.deepEqual([...buffer.subarray(0, 2)], [0xff, 0xd8], 'a JPEG');
  let at = 2;
  while (at < buffer.length) {
    assert.equal(buffer[at], 0xff, 'a marker');
    const marker = buffer[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buffer.readUInt16BE(at + 5), width: buffer.readUInt16BE(at + 7) };
    at += 2 + buffer.readUInt16BE(at + 2);
  }
  throw new Error('no size found');
};
const ico = (buffer) => {
  assert.deepEqual([...buffer.subarray(0, 4)], [0, 0, 1, 0], 'an ICO');
  return Array.from({ length: buffer.readUInt16LE(4) }, (_, i) => buffer[6 + i * 16] || 256).sort((a, b) => a - b);
};

test('the favicon files are real images of the sizes browsers ask for', () => {
  assert.deepEqual(ico(bytes('public/favicon.ico')), [16, 32, 48], 'one file with all three sizes');
  assert.deepEqual(png(bytes('public/favicon-16.png')), { width: 16, height: 16 });
  assert.deepEqual(png(bytes('public/favicon-32.png')), { width: 32, height: 32 });
  assert.deepEqual(png(bytes('public/brand/apple-touch-icon.png')), { width: 180, height: 180 });
  assert.deepEqual(png(bytes('public/brand/icon-192.png')), { width: 192, height: 192 });
  assert.deepEqual(png(bytes('public/brand/icon-512.png')), { width: 512, height: 512 });
});

test('the header logo is a web-sized image, not the original artwork', () => {
  const size = jpeg(bytes('public/brand/cvgen-logo.jpg'));
  assert.ok(size.width <= 600 && size.width > size.height, `${size.width}x${size.height}`);
  assert.ok(statSync(file('public/brand/cvgen-logo.jpg')).size < 60_000, 'small enough to load at once');
});

const pages = {
  'the editor': () => readFileSync(file('public/index.html'), 'utf8'),
  'the About page': () => readFileSync(file('server/about.html'), 'utf8'),
};

for (const [name, html] of Object.entries(pages)) {
  test(`${name} shows the logo, with a name, and with its size set so the page doesn’t jump`, () => {
    const tag = html().match(/<a class="brand" href="\/"><img ([^>]*)><\/a>/)?.[1];
    assert.ok(tag, 'the logo is the link home');
    assert.match(tag, /src="\/brand\/cvgen-logo\.jpg"/);
    assert.match(tag, /alt="CV Gen"/);
    const width = Number(tag.match(/width="(\d+)"/)[1]);
    const height = Number(tag.match(/height="(\d+)"/)[1]);
    const real = jpeg(bytes('public/brand/cvgen-logo.jpg'));
    assert.ok(Math.abs(width / height - real.width / real.height) < 0.02, 'the shape matches the image, so it isn’t stretched');
  });

  test(`${name} declares the favicons and the icon for phones`, () => {
    const text = html();
    for (const href of ['/favicon.ico', '/favicon-32.png', '/favicon-16.png', '/brand/apple-touch-icon.png']) {
      assert.ok(text.includes(`href="${href}"`), href);
    }
    assert.match(text, /<meta name="theme-color" content="#[0-9a-f]{6}">/i);
    assert.ok(!text.includes('data:image/svg+xml'), 'the old placeholder icon is gone');
  });
}

test('every local image a page names exists, and the app serves it as that kind of image', async () => {
  const types = { '.ico': 'image/', '.png': 'image/png', '.jpg': 'image/jpeg' };
  const index = await (await fetch(`${base}/`)).text();
  const about = await (await fetch(`${base}/about`)).text();
  for (const html of [index, about]) {
    const paths = [...html.matchAll(/(?:href|src)="(\/(?:brand\/|favicon)[^"]+)"/g)].map((m) => m[1]);
    assert.ok(paths.length >= 5, 'the pages do reference the icons and the logo');
    for (const path of new Set(paths)) {
      assert.ok(existsSync(file(`public${path}`)), `${path} exists`);
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      assert.ok(res.headers.get('content-type').startsWith(types[path.slice(path.lastIndexOf('.'))]), `${path}: ${res.headers.get('content-type')}`);
      assert.ok((await res.arrayBuffer()).byteLength > 100, path);
    }
  }
});

test('/favicon.ico works for anything that asks for it without reading the page, such as résumé pages', async () => {
  const res = await fetch(`${base}/favicon.ico`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /icon/);
});

test('the large original artwork is kept out of what is uploaded to the server', { skip: !existsSync(new URL('../deploy/deploy.sh', import.meta.url)) && 'deploy/ is not in this copy' }, () => {
  const deploy = readFileSync(file('deploy/deploy.sh'), 'utf8');
  assert.ok(deploy.includes('--exclude=./logo.jpg'));
  assert.ok(!deploy.includes('\r'), 'no stray carriage returns that an editor could strip');
  assert.ok(deploy.includes('\\r'), 'the line-ending cleanups use the escape');
  // Nothing may point at the original, or the page would break once it is left out of the upload.
  for (const path of ['public/index.html', 'server/about.html', 'public/app.css', 'public/app.js', 'server/app.js']) {
    assert.ok(!/(["'(]\/?|\/)logo\.jpg/.test(readFileSync(file(path), 'utf8').replace(/brand\/cvgen-logo\.jpg/g, '')), `${path} refers to the original artwork`);
  }
});

test('the script that builds the images is kept, so a changed logo can be turned into new ones', () => {
  const script = readFileSync(file('scripts/make-branding.py'), 'utf8');
  assert.ok(script.includes('public/brand/cvgen-logo.jpg') && script.includes('favicon.ico'));
});
