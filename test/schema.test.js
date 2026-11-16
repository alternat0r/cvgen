import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyCustomSection, emptyResume, MAIN_PROFILE_ID, MAX_CUSTOM_SECTIONS, MAX_CUSTOM_TITLE, normalizeResume, normalizeWorkspace, SECTION_ORDER, SECTIONS } from '../shared/schema.js';

test('defaults to a resume, not a CV', () => {
  assert.equal(emptyResume().docType, 'resume');
  assert.equal(normalizeResume({ docType: 'nonsense' }).docType, 'resume');
  assert.equal(normalizeResume({ docType: 'cv' }).docType, 'cv');
});

test('handles non-object input', () => {
  for (const input of [null, undefined, 'x', 3, []]) {
    assert.deepEqual(normalizeResume(input), emptyResume());
  }
});

test('drops unknown keys and non-string values', () => {
  const out = normalizeResume({
    evil: 1,
    basics: { name: 'A', extra: 'x', title: { a: 1 } },
    experience: [{ role: 'R', admin: true }],
  });
  assert.equal(out.evil, undefined);
  assert.equal(out.basics.extra, undefined);
  assert.equal(out.basics.title, '');
  assert.equal(out.experience[0].role, 'R');
  assert.equal(out.experience[0].admin, undefined);
});

test('does not treat prototype names as valid enum values', () => {
  const out = normalizeResume({ docType: 'constructor', settings: { paper: '__proto__' } });
  assert.equal(out.docType, 'resume');
  assert.equal(out.settings.paper, 'a4');
});

test('limits string length and entry count', () => {
  const out = normalizeResume({
    basics: { name: 'x'.repeat(5000) },
    skills: Array.from({ length: 500 }, () => ({ items: 'a' })),
  });
  assert.equal(out.basics.name.length, 200);
  assert.equal(out.skills.length, 50);
});

test('rejects unsafe photos and accents', () => {
  const svg = 'data:image/svg+xml;base64,PHN2Zz4=';
  assert.equal(normalizeResume({ basics: { photo: svg } }).basics.photo, '');
  assert.equal(normalizeResume({ basics: { photo: 'https://evil.test/a.png' } }).basics.photo, '');
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(normalizeResume({ basics: { photo: png } }).basics.photo, png);
  assert.notEqual(normalizeResume({ settings: { accent: 'red;}</style><script>' } }).settings.accent, 'red;}</style><script>');
});

test('every section in an order list is defined', () => {
  for (const order of Object.values(SECTION_ORDER)) {
    for (const key of order) assert.ok(SECTIONS[key], key);
  }
});

test('a lone resume becomes the main profile, deterministically', () => {
  const legacy = { basics: { name: 'Ann' }, docType: 'cv' };
  const { profiles } = normalizeWorkspace(legacy);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].id, MAIN_PROFILE_ID);
  assert.equal(profiles[0].resume.basics.name, 'Ann');
  assert.deepEqual(normalizeWorkspace(legacy), normalizeWorkspace(legacy), 'browser and server must agree');
});

test('normalizing a workspace twice changes nothing', () => {
  const once = normalizeWorkspace({ profiles: [{ id: 'a1', name: ' x'.repeat(50), resume: { basics: { name: 'N' } } }, { name: 'no id' }] });
  assert.deepEqual(normalizeWorkspace(once), once);
});

test('workspace input of any shape yields at least one profile', () => {
  for (const input of [null, undefined, 'x', 3, [], { profiles: 'no' }, { profiles: [] }]) {
    assert.ok(normalizeWorkspace(input).profiles.length >= 1);
  }
});

test('custom sections keep their title and entries, and are cleaned like everything else', () => {
  const resume = normalizeResume({
    customSections: [
      { id: 'achieve', title: 'Achievements', entries: [{ title: 'Award', sub: 'Acme', date: '2024', details: 'a\nb', evil: 1 }, 'junk'] },
      'not a section',
    ],
  });
  assert.equal(resume.customSections.length, 2);
  const [first] = resume.customSections;
  assert.deepEqual(Object.keys(first), ['id', 'title', 'entries']);
  assert.equal(first.id, 'achieve');
  assert.deepEqual(first.entries[0], { title: 'Award', sub: 'Acme', date: '2024', details: 'a\nb' });
  assert.deepEqual(first.entries[1], { title: '', sub: '', date: '', details: '' }, 'a junk entry becomes an empty one');
  assert.equal(resume.customSections[1].title, '');
});

test('custom sections are limited in number, title length and entries', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}x`, title: 'T'.repeat(100), entries: Array.from({ length: 80 }, () => ({ title: 'x' })) }));
  const { customSections } = normalizeResume({ customSections: many });
  assert.equal(customSections.length, MAX_CUSTOM_SECTIONS);
  assert.equal(customSections[0].title.length, MAX_CUSTOM_TITLE);
  assert.equal(customSections[0].entries.length, 50);
});

test('section ids stay unique and stable, and cleaning twice changes nothing', () => {
  const messy = normalizeResume({ customSections: [{ id: 'same' }, { id: 'same' }, { id: 'Bad Id!' }, {}, { id: 'x'.repeat(40) }] });
  const ids = messy.customSections.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^[a-z0-9]{1,24}$/.test(id)));
  assert.deepEqual(normalizeResume(messy), messy);
  assert.deepEqual(normalizeResume({ customSections: [{ id: 'same' }, { id: 'same' }] }), normalizeResume({ customSections: [{ id: 'same' }, { id: 'same' }] }));
});

test('input without custom sections, or with the wrong type, gives none', () => {
  assert.deepEqual(emptyResume().customSections, []);
  for (const bad of [null, 'x', 5, {}, [null]]) assert.ok(Array.isArray(normalizeResume({ customSections: bad }).customSections));
  assert.deepEqual(normalizeResume({ customSections: 'x' }).customSections, []);
});

test('a new custom section starts empty with its own id', () => {
  const a = emptyCustomSection();
  const b = emptyCustomSection();
  assert.deepEqual([a.title, a.entries], ['', []]);
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^[a-z0-9]{10}$/);
});

test('favorite templates keep only known ids, once each, in the order they were starred', () => {
  const { favoriteTemplates } = normalizeWorkspace({ profiles: [], favoriteTemplates: ['atlas', 'nope', 'classic', 'atlas', 5, null, '__proto__', 'bold'] });
  assert.deepEqual(favoriteTemplates, ['atlas', 'classic', 'bold']);
});

test('favorite templates default to none, whatever the input', () => {
  assert.deepEqual(normalizeWorkspace({}).favoriteTemplates, []);
  assert.deepEqual(normalizeWorkspace({ basics: { name: 'A' } }).favoriteTemplates, [], 'a draft from before profiles has none');
  for (const bad of ['atlas', 7, {}, null, true]) assert.deepEqual(normalizeWorkspace({ profiles: [], favoriteTemplates: bad }).favoriteTemplates, []);
});

test('cleaning a workspace with favorites twice changes nothing', () => {
  const once = normalizeWorkspace({ profiles: [{ id: 'a1', resume: {} }], favoriteTemplates: ['elegant', 'bogus', 'elegant'] });
  assert.deepEqual(normalizeWorkspace(once), once);
  assert.deepEqual(once.favoriteTemplates, ['elegant']);
});
