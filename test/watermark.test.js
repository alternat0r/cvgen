import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { TEMPLATES, WATERMARK_DEFAULTS, WATERMARK_RANGES, normalizeResume, normalizeWatermark } from '../shared/schema.js';
import { renderResumeBody, renderResumeDocument, watermarkMarkup } from '../shared/render.js';
import { openFetch } from './helpers.js';

const css = readFileSync(new URL('../shared/resume.css', import.meta.url), 'utf8');
const make = (watermark, template = 'classic') => normalizeResume({ basics: { name: 'Ada' }, settings: { template, watermark } });

test('there is no watermark unless one is switched on, so existing documents are unchanged', () => {
  assert.equal(normalizeResume({}).settings.watermark.enabled, false);
  assert.ok(!renderResumeBody(make(undefined)).includes('watermark'));
  assert.ok(!renderResumeBody(make({ enabled: false, text: 'DRAFT' })).includes('watermark'));
  assert.ok(!renderResumeBody(make({ enabled: true, text: '   ' })).includes('watermark'), 'no text, nothing to print');
  assert.equal(normalizeWatermark(null).enabled, false);
});

test('every setting is clamped or replaced, whatever it is sent', () => {
  const wild = normalizeWatermark({ enabled: 'yes', text: 'x'.repeat(500), layout: 'diagonal', font: 'comic', bold: 'no', italic: 1, color: 'red', size: 99999, opacity: -5, rotation: 'abc', spacing: NaN, offsetX: Infinity, offsetY: null, gap: {} });
  assert.equal(wild.enabled, false);
  assert.equal(wild.text.length, 60);
  assert.equal(wild.layout, 'center');
  assert.equal(wild.font, 'sans');
  assert.equal(wild.bold, true);
  assert.equal(wild.italic, false);
  assert.equal(wild.color, '#888888');
  assert.equal(wild.size, WATERMARK_RANGES.size.max);
  assert.equal(wild.opacity, WATERMARK_RANGES.opacity.min);
  assert.equal(wild.rotation, WATERMARK_DEFAULTS.rotation);
  assert.equal(wild.spacing, WATERMARK_DEFAULTS.spacing);
  assert.equal(wild.offsetX, WATERMARK_DEFAULTS.offsetX);
  assert.equal(wild.offsetY, WATERMARK_DEFAULTS.offsetY);
  assert.equal(wild.gap, WATERMARK_DEFAULTS.gap);
  for (const [key, { min, max }] of Object.entries(WATERMARK_RANGES)) {
    assert.equal(normalizeWatermark({ [key]: -1e9 })[key], min, key);
    assert.equal(normalizeWatermark({ [key]: 1e9 })[key], max, key);
    assert.equal(normalizeWatermark({ [key]: '12.6' })[key], Math.min(max, Math.max(min, 13)), key);
  }
  // Settings survive being cleaned twice, so saving and loading never drift.
  assert.deepEqual(normalizeWatermark(wild), wild);
});

test('the text is cleaned: no control or direction-changing characters, spaces collapsed', () => {
  assert.equal(normalizeWatermark({ text: '  A\u0000B\n\tC‮d  e ' }).text, 'A B C d e');
  assert.equal(normalizeWatermark({ text: 42 }).text, WATERMARK_DEFAULTS.text);
});

test('centred: one line of text with its style as variables', () => {
  const html = watermarkMarkup(normalizeWatermark({ enabled: true, text: 'SECRET', size: 90, opacity: 25, rotation: -20, color: '#112233', offsetX: 5, offsetY: -7, spacing: 10, italic: true, bold: false, font: 'serif' }));
  assert.match(html, /^<div class="watermark" aria-hidden="true" style="/);
  for (const part of ['--wm-size:90pt', '--wm-opacity:0.25', '--wm-rotate:-20deg', '--wm-color:#112233', '--wm-x:5%', '--wm-y:-7%', '--wm-spacing:0.1em', '--wm-weight:400', '--wm-style:italic', 'Georgia']) {
    assert.ok(html.includes(part), part);
  }
  assert.ok(html.endsWith('<span>SECRET</span></div>'));
});

test('tiled: one repeat as a picture inside the page itself, sized for the turned text', () => {
  const upright = watermarkMarkup(normalizeWatermark({ enabled: true, text: 'DRAFT', layout: 'tile', rotation: 0, gap: 0 }));
  const turned = watermarkMarkup(normalizeWatermark({ enabled: true, text: 'DRAFT', layout: 'tile', rotation: -45, gap: 0 }));
  const roomy = watermarkMarkup(normalizeWatermark({ enabled: true, text: 'DRAFT', layout: 'tile', rotation: 0, gap: 200 }));
  assert.match(upright, /class="watermark wm-tile"/);
  assert.match(upright, /url\('data:image\/svg\+xml,%3Csvg/);
  const size = (html) => html.match(/background-size:(\d+)px (\d+)px/).slice(1).map(Number);
  const [uw, uh] = size(upright);
  const [tw, th] = size(turned);
  const [rw, rh] = size(roomy);
  assert.ok(th > uh, 'a turned repeat is taller');
  assert.ok(rw > uw && rh > uh, 'more space between repeats makes a bigger cell');
  assert.ok(tw > 24 && uw > 24);
  const svg = decodeURIComponent(upright.match(/url\('data:image\/svg\+xml,([^']+)'\)/)[1]);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('>DRAFT</text>'));
});

test('hostile text cannot break out of the markup, the style attribute or the picture', () => {
  const hostile = '"><script>alert(1)</script></text></svg><svg onload=alert(1)>\'";}</style>';
  for (const layout of ['center', 'tile']) {
    const html = watermarkMarkup(normalizeWatermark({ enabled: true, text: hostile, layout }));
    const outside = html.replace(/url\('[^']*'\)/g, '');
    assert.ok(!/<script|<svg/i.test(outside) && !/<[a-z][^>]*\son[a-z]+\s*=/i.test(outside), layout);
    const picture = html.match(/url\('([^']*)'\)/)?.[1];
    if (picture) {
      const svg = decodeURIComponent(picture.slice(picture.indexOf(',') + 1));
      assert.ok(!svg.includes('<script') && !svg.includes('<svg onload'), 'inside the picture');
      assert.equal((svg.match(/<svg/g) ?? []).length, 1, 'one svg element only');
      assert.equal((svg.match(/<text/g) ?? []).length, 1, 'one text element only');
    }
  }
  const color = normalizeWatermark({ enabled: true, text: 'x', color: '#000;}</style><script>alert(1)</script>' });
  assert.equal(color.color, '#888888');
});

test('every template carries the watermark, and its page is marked so the watermark can sit over it', () => {
  for (const template of TEMPLATES) {
    const html = renderResumeBody(make({ enabled: true, text: 'DRAFT' }, template.id));
    assert.match(html, /class="sheet tpl-[a-z0-9-]+[^"]* has-watermark/, template.id);
    assert.equal((html.match(/class="watermark/g) ?? []).length, 1, template.id);
    assert.ok(html.indexOf('class="watermark') > html.indexOf('</header>'), 'after the content, so it paints over it');
  }
});

test('the styles keep it clickable-through, repeated on every printed page, and hidden inside the preview sheet', () => {
  assert.match(css, /\.watermark \{[^}]*pointer-events: none/);
  assert.match(css, /@media print \{ \.watermark \{ position: fixed; \} \}/);
  assert.match(css, /body\.is-preview \.sheet > \.watermark \{ display: none; \}/);
  assert.match(css, /body\.is-preview \.page-wm/);
});

const store = createStore(':memory:');
let server;
let base;
before(async () => {
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf: { render: async (html) => Buffer.from(html) }, rateLimits: false }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  store.close();
});

test('it reaches share-link pages, the PDF, and the public page’s security policy still holds', async () => {
  const body = { basics: { name: 'Ada' }, settings: { watermark: { enabled: true, text: 'FOR ADA ONLY', layout: 'tile' } } };
  const send = (path) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const created = await (await send('/api/resumes')).json();
  const page = await openFetch(`${base}/r/${created.slug}`);
  const html = await page.text();
  assert.ok(html.includes('wm-tile') && html.includes('FOR%20ADA%20ONLY'), 'on the public page');
  assert.match(page.headers.get('content-security-policy'), /img-src data:/, 'the picture is data, which the policy allows');
  assert.ok(!/script-src/.test(page.headers.get('content-security-policy')));
  const pdfHtml = await (await send('/api/pdf')).text();
  assert.ok(pdfHtml.includes('wm-tile'), 'in what is printed');
  assert.ok(renderResumeDocument(normalizeResume(body), { css }).includes('@media print { .watermark { position: fixed; } }'));
});

test('it is saved with a profile like every other setting, and can be turned off again', async () => {
  const wm = make({ enabled: true, text: 'KEEP', size: 55, color: '#abcdef' }).settings.watermark;
  assert.deepEqual(normalizeResume(JSON.parse(JSON.stringify(make({ enabled: true, text: 'KEEP', size: 55, color: '#abcdef' })))).settings.watermark, wm);
  assert.equal(make({ ...wm, enabled: false }).settings.watermark.text, 'KEEP', 'the text is kept while it is off');
});
