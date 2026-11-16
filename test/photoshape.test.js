import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PHOTO_SHAPES, TEMPLATES, normalizeResume } from '../shared/schema.js';
import { renderResumeBody } from '../shared/render.js';

const css = readFileSync(new URL('../shared/resume.css', import.meta.url), 'utf8');
const PHOTO = 'data:image/png;base64,iVBORw0KGgo=';
const make = (settings = {}, template = 'classic') =>
  normalizeResume({ basics: { name: 'Ada', photo: PHOTO }, settings: { template, ...settings } });

test('the photo is round unless another shape is chosen, so existing documents look the same', () => {
  assert.equal(normalizeResume({}).settings.photoShape, 'round');
  assert.equal(make().settings.photoShape, 'round');
  assert.match(renderResumeBody(make()), /class="sheet tpl-classic photo-round"/);
});

test('every offered shape is kept, and anything else falls back to round', () => {
  for (const shape of Object.keys(PHOTO_SHAPES)) assert.equal(make({ photoShape: shape }).settings.photoShape, shape);
  for (const bad of ['star', '', null, 3, {}, '__proto__', 'constructor', 'round"onload="x']) {
    assert.equal(make({ photoShape: bad }).settings.photoShape, 'round', String(bad));
  }
});

test('the shape reaches the page in every template, and there is a style for each non-round shape', () => {
  for (const shape of Object.keys(PHOTO_SHAPES)) {
    for (const template of TEMPLATES) {
      assert.match(renderResumeBody(make({ photoShape: shape }, template.id)), new RegExp(`class="sheet tpl-${template.id}[^"]*photo-${shape}"`), `${template.id} ${shape}`);
    }
    if (shape !== 'round') assert.ok(css.includes(`.photo-${shape} .photo`), `style for ${shape}`);
  }
});

test('tall shapes are not overridden by the fixed square sizes some templates set', () => {
  // Those template rules have the same weight as a plain shape rule, so the shape rule must be heavier.
  assert.ok(css.includes('main.sheet.photo-portrait .photo, main.sheet.photo-oval .photo { height: auto; aspect-ratio: 3 / 4; }'));
  assert.ok(css.includes('body:not(.is-preview) main.sheet.photo-portrait .photo'), 'also in the narrow-screen layout');
});

test('a document with no photo is unaffected by the shape', () => {
  const html = renderResumeBody(normalizeResume({ basics: { name: 'Ada' }, settings: { photoShape: 'hexagon' } }));
  assert.ok(!html.includes('<img'));
});
