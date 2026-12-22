// Builds the static, offline-capable copy of the editor into dist/, for GitHub Pages.
//
// Only the files listed here are published, so the server, its tests and the deploy scripts can never end up on the site.
// Paths are made relative, because a project site lives under /<repository>/ and not at the root.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(root, 'dist');
const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'";

// Source → where it goes in dist/. Copied as they are.
const COPIES = [
  ...['app.css', 'theme.js', 'sync.js', 'example.js', 'favicon.ico', 'favicon-16.png', 'favicon-32.png'].map((f) => [`public/${f}`, f]),
  ...readdirSync(resolve(root, 'public/brand')).map((f) => [`public/brand/${f}`, `brand/${f}`]),
  ...['schema.js', 'render.js', 'merge.js', 'export.js', 'import.js', 'slug.js', 'linkPassword.js', 'plans.js', 'resume.css'].map((f) => [`shared/${f}`, `shared/${f}`]),
  ['static/register-sw.js', 'register-sw.js'],
  ['static/manifest.webmanifest', 'manifest.webmanifest'],
];

const written = [];

function write(name, content) {
  mkdirSync(dirname(resolve(out, name)), { recursive: true });
  writeFileSync(resolve(out, name), content);
  written.push(name);
}

/** A replacement that stops the build if the source no longer contains what it expects. */
function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`Build: couldn’t find ${JSON.stringify(from)}. Update scripts/build-static.mjs.`);
  return text.replaceAll(from, to);
}

const read = (name) => readFileSync(resolve(root, name), 'utf8').replaceAll('\r\n', '\n');

function page(html) {
  let result = swap(html, '<html lang="en">', `<html lang="en" data-static="${version}">`);
  result = swap(result, '<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  result = swap(result, '</head>', '  <link rel="manifest" href="./manifest.webmanifest">\n  <script src="./register-sw.js" defer></script>\n</head>');
  return result;
}

rmSync(out, { recursive: true, force: true });

for (const [from, to] of COPIES) {
  mkdirSync(dirname(resolve(out, to)), { recursive: true });
  copyFileSync(resolve(root, from), resolve(out, to));
  written.push(to);
}

let index = read('public/index.html').replace(/(href|src)="\//g, '$1="./');
index = swap(index, 'href="./about"', 'href="./about.html"');
index = swap(index, 'download it as a PDF or share it with a private link.', 'and save it as a PDF. Works offline, and nothing leaves your device.');
// These need a server.
index = swap(index, 'id="share-btn"', 'id="share-btn" hidden');
index = swap(index, 'id="collab-btn"', 'id="collab-btn" hidden');
write('index.html', page(index));
write('about.html', page(read('static/about.html').replace('{{VERSION}}', version)));

let app = swap(read('public/app.js'), "'/shared/", "'./shared/");
app = swap(app, "'/example.js'", "'./example.js'");
app = swap(app, "'/sync.js'", "'./sync.js'");
write('app.js', app);

// Every module an emitted module imports must have been published too.
for (const name of written.filter((f) => f.endsWith('.js'))) {
  for (const [, target] of readFileSync(resolve(out, name), 'utf8').matchAll(/(?:\bfrom|^import)\s+'([^']+)'/gm)) {
    if (!target.startsWith('.') || !existsSync(resolve(out, dirname(name), target))) throw new Error(`Build: ${name} imports ${target}, which isn’t in dist/.`);
  }
}

// The service worker keeps every published file, under a name that changes whenever any of them does.
const files = [...written].sort();
const hash = createHash('sha256');
for (const name of files) hash.update(name).update(readFileSync(resolve(out, name)));
const worker = swap(swap(read('static/sw.js'), "'__CACHE__'", JSON.stringify(hash.digest('hex').slice(0, 16))), "['__FILES__']", JSON.stringify(['./', ...files.map((f) => `./${f}`)]));
write('sw.js', worker);

console.log(`Built ${written.length} files into dist/ (v${version}).`);
