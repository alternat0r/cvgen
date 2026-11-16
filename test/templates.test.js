import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalizeResume, pageLayoutOf, TEMPLATE_GROUPS, TEMPLATES } from '../shared/schema.js';
import { onAccent, renderResumeBody, renderResumeDocument } from '../shared/render.js';

const css = readFileSync(new URL('../shared/resume.css', import.meta.url), 'utf8');
const appCss = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');

const sample = {
  basics: { name: 'A', summary: 'S' },
  experience: [{ role: 'Dev' }],
  skills: [{ items: 'Go' }],
};

test('template ids are unique and every template has a group', () => {
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const t of TEMPLATES) assert.ok(TEMPLATE_GROUPS.includes(t.group), t.id);
  for (const group of TEMPLATE_GROUPS) assert.ok(TEMPLATES.some((t) => t.group === group), group);
});

test('several professional templates are offered', () => {
  assert.ok(TEMPLATES.filter((t) => t.group === 'Professional').length >= 3);
});

test('every template has styles', () => {
  for (const t of TEMPLATES) assert.ok(css.includes(`.tpl-${t.id}`), t.id);
});

test('every template renders with its own class, for both document types', () => {
  for (const docType of ['resume', 'cv']) {
    for (const t of TEMPLATES) {
      const html = renderResumeBody(normalizeResume({ ...sample, docType, settings: { template: t.id } }));
      assert.ok(html.includes(`tpl-${t.id}`), t.id);
      assert.ok(html.includes('Dev'), t.id);
      assert.ok(html.includes('Go'), t.id);
    }
  }
});

test('only two-column templates use columns, with skills in the narrow one', () => {
  for (const t of TEMPLATES) {
    const html = renderResumeBody(normalizeResume({ ...sample, settings: { template: t.id } }));
    assert.equal(html.includes('class="cols"'), t.layout !== 'single', t.id);
    if (t.layout !== 'single') assert.match(html, /col-side.*sec-skills/, t.id);
  }
});

test('a two-column template with nothing for the narrow column still shows its content', () => {
  const html = renderResumeBody(normalizeResume({ experience: [{ role: 'Dev' }], settings: { template: 'sidebar' } }));
  assert.ok(html.includes('Dev'));
  assert.ok(!html.includes('class="cols"'));
});

test('an unknown or removed template falls back instead of breaking', () => {
  const resume = normalizeResume({ ...sample, settings: { template: 'does-not-exist' } });
  assert.equal(resume.settings.template, 'classic');
  assert.ok(renderResumeBody(resume).includes('tpl-classic'));
});

test('banner text stays readable on any accent colour', () => {
  assert.equal(onAccent('#1f4e5f'), '#fff');
  assert.equal(onAccent('#000000'), '#fff');
  assert.equal(onAccent('#ffffff'), '#1d1d1f');
  assert.equal(onAccent('#ffe066'), '#1d1d1f');
});

test('dark mode defines every colour variable that light mode does', () => {
  const block = (selector) => appCss.split(selector)[1].split('}')[0];
  const colours = (text) => [...text.matchAll(/(--[\w-]+):\s*#/g)].map((match) => match[1]).sort();
  assert.deepEqual(colours(block(":root[data-theme='dark'] {")), colours(block(':root {')));
});

test('Atlas prints with no page margin, so its design can reach the paper’s edges', () => {
  const doc = (template) => renderResumeDocument(normalizeResume({ ...sample, settings: { template } }), { css: '' });
  assert.match(doc('atlas'), /@page\{size:A4;margin:0mm 0mm\}/);
  assert.match(doc('classic'), /@page\{size:A4;margin:15mm 17mm\}/, 'other templates keep their margins');
});

test('page layout says how much padding a template keeps from the top and bottom of each page', () => {
  assert.deepEqual(pageLayoutOf('atlas'), { bleed: true, printMarginMm: { x: 0, y: 0 }, padYMm: 12 });
  assert.deepEqual(pageLayoutOf('classic'), { bleed: false, printMarginMm: { x: 17, y: 15 }, padYMm: 15 });
  assert.equal(pageLayoutOf('does-not-exist').bleed, false);
  for (const t of TEMPLATES) {
    const layout = pageLayoutOf(t.id);
    assert.ok(layout.padYMm > 0, `${t.id} must keep content away from the page edge`);
    if (layout.bleed) assert.deepEqual(layout.printMarginMm, { x: 0, y: 0 }, t.id);
  }
});

test('the sheet carries the page height and padding its styles need', () => {
  const html = renderResumeBody(normalizeResume({ ...sample, settings: { template: 'atlas', paper: 'letter' } }));
  assert.ok(html.includes('--page-h:279.4mm'));
  assert.ok(html.includes('--pad-y:12mm'));
});

test('Halo is full bleed, with the name in the main column and the summary in the side column', () => {
  assert.deepEqual(pageLayoutOf('halo'), { bleed: true, printMarginMm: { x: 0, y: 0 }, padYMm: 12 });
  const photo = 'data:image/png;base64,iVBORw0KGgo=';
  const html = renderResumeBody(normalizeResume({ ...sample, basics: { ...sample.basics, name: 'Ann Lee', photo }, settings: { template: 'halo' } }));
  assert.ok(html.includes('tpl-halo') && html.includes('has-photo'));
  const [main, side] = html.split('<aside class="col-side">');
  assert.ok(main.includes('<h1>Ann Lee</h1>'), 'the name heads the main column');
  assert.ok(!html.slice(0, html.indexOf('<div class="cols">')).includes('<h1>'), 'nothing sits above the columns');
  assert.ok(side.includes('class="photo"') && side.includes('sec-summary'), 'photo and summary are in the side column');
  assert.ok(!main.includes('sec-summary'));
  assert.ok(css.includes('.tpl-halo'));
});
