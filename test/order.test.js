import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveSectionOrder, normalizeResume, SECTION_ORDER } from '../shared/schema.js';
import { renderResumeBody } from '../shared/render.js';
import { toMarkdown, toPlainText } from '../shared/export.js';

// The order sections appear in: the person's own, which can put custom sections between built-in ones.

const withCustoms = (extra = {}) =>
  normalizeResume({
    customSections: [
      { id: 'ach', title: 'Achievements', entries: [{ title: 'x' }] },
      { id: 'vol', title: 'Volunteering', entries: [{ title: 'y' }] },
    ],
    ...extra,
  });
const at = (html, text) => html.indexOf(text);

/* ---------- The rules ---------- */

test('a resume nobody has reordered keeps the standard order, with custom sections last', () => {
  const resume = withCustoms();
  assert.deepEqual(effectiveSectionOrder(resume, 'resume'), [...SECTION_ORDER.resume, 'custom:ach', 'custom:vol']);
  assert.deepEqual(effectiveSectionOrder(resume, 'cv'), [...SECTION_ORDER.cv, 'custom:ach', 'custom:vol']);
  assert.deepEqual(resume.sectionOrder, { resume: [], cv: [] });
});

test('a saved order is followed, and anything not in it is placed after', () => {
  const resume = withCustoms({ sectionOrder: { resume: ['custom:vol', 'skills', 'experience'] } });
  const order = effectiveSectionOrder(resume, 'resume');
  assert.deepEqual(order.slice(0, 3), ['custom:vol', 'skills', 'experience']);
  assert.deepEqual(order.slice(3), ['projects', 'education', 'certifications', 'languages', 'custom:ach']);
  assert.equal(order.length, SECTION_ORDER.resume.length + 2);
});

test('the order for Resume and for CV are kept separately', () => {
  const resume = withCustoms({ sectionOrder: { resume: ['custom:ach'], cv: ['references', 'custom:vol'] } });
  assert.equal(effectiveSectionOrder(resume, 'resume')[0], 'custom:ach');
  assert.deepEqual(effectiveSectionOrder(resume, 'cv').slice(0, 2), ['references', 'custom:vol']);
});

test('unknown, repeated, wrong-type and stale keys are dropped from a saved order', () => {
  const resume = withCustoms({
    sectionOrder: { resume: ['skills', 'bogus', 'skills', 'research', 'custom:gone', 5, null, 'custom:ach', '__proto__', 'constructor'], cv: 'nope' },
  });
  assert.deepEqual(resume.sectionOrder.resume, ['skills', 'custom:ach'], 'research is a CV section, so it is dropped from the resume order');
  assert.deepEqual(resume.sectionOrder.cv, []);
});

test('deleting a custom section removes its place in the order', () => {
  const resume = withCustoms({ sectionOrder: { resume: ['custom:vol', 'experience'] } });
  const without = normalizeResume({ ...resume, customSections: resume.customSections.filter((c) => c.id !== 'vol') });
  assert.deepEqual(without.sectionOrder.resume, ['experience']);
  assert.ok(!effectiveSectionOrder(without, 'resume').includes('custom:vol'));
});

test('cleaning a saved order twice changes nothing, and bad input gives the standard order', () => {
  const once = withCustoms({ sectionOrder: { resume: ['custom:ach', 'skills', 'skills', 'nope'] } });
  assert.deepEqual(normalizeResume(once), once);
  for (const bad of [null, 'x', 5, [], [1, 2], { resume: 'x', cv: {} }]) {
    const resume = normalizeResume({ sectionOrder: bad });
    assert.deepEqual(resume.sectionOrder, { resume: [], cv: [] });
    assert.deepEqual(effectiveSectionOrder(resume, 'resume'), SECTION_ORDER.resume);
  }
});

/* ---------- What people see ---------- */

test('sections are shown in the person order, with custom sections between built-in ones', () => {
  const resume = {
    basics: { name: 'A' },
    experience: [{ role: 'Dev' }],
    skills: [{ items: 'Go' }],
    education: [{ degree: 'BSc' }],
    customSections: [{ id: 'ach', title: 'Achievements', entries: [{ title: 'Won' }] }],
  };
  const standard = renderResumeBody(normalizeResume(resume));
  assert.ok(at(standard, 'Experience') < at(standard, 'Skills') && at(standard, 'Education') < at(standard, 'Achievements'));

  const custom = renderResumeBody(normalizeResume({ ...resume, sectionOrder: { resume: ['skills', 'custom:ach', 'education', 'experience'] } }));
  assert.ok(at(custom, 'Skills') < at(custom, 'Achievements'));
  assert.ok(at(custom, 'Achievements') < at(custom, 'Education'));
  assert.ok(at(custom, 'Education') < at(custom, 'Experience'));
});

test('the order applies to the document type being shown', () => {
  const resume = {
    basics: { name: 'A' },
    experience: [{ role: 'Dev' }],
    education: [{ degree: 'BSc' }],
    sectionOrder: { resume: ['experience', 'education'], cv: ['education', 'experience'] },
  };
  const asResume = renderResumeBody(normalizeResume({ ...resume, docType: 'resume' }));
  const asCv = renderResumeBody(normalizeResume({ ...resume, docType: 'cv' }));
  assert.ok(at(asResume, 'Experience') < at(asResume, 'Education'));
  assert.ok(at(asCv, 'Education') < at(asCv, 'Experience'));
});

test('in two-column templates the side column and the main column each follow the order', () => {
  const resume = {
    basics: { name: 'A' },
    experience: [{ role: 'Dev' }],
    education: [{ degree: 'BSc' }],
    skills: [{ items: 'Go' }],
    languages: [{ name: 'English' }],
    customSections: [{ id: 'ach', title: 'Achievements', entries: [{ title: 'Won' }] }],
    sectionOrder: { resume: ['custom:ach', 'education', 'experience', 'languages', 'skills'] },
    settings: { template: 'modern' },
  };
  const [main, side] = renderResumeBody(normalizeResume(resume)).split('<aside class="col-side">');
  assert.ok(at(main, 'Achievements') < at(main, 'Education') && at(main, 'Education') < at(main, 'Experience'));
  assert.ok(at(side, 'Languages') < at(side, 'Skills'));
  assert.ok(!side.includes('Achievements'), 'custom sections stay in the main column');
});

test('exports follow the person order too', () => {
  const resume = normalizeResume({
    basics: { name: 'Ann' },
    experience: [{ role: 'Dev' }],
    skills: [{ items: 'Go' }],
    customSections: [{ id: 'ach', title: 'Achievements', entries: [{ title: 'Won' }] }],
    sectionOrder: { resume: ['custom:ach', 'skills', 'experience'] },
  });
  const md = toMarkdown(resume);
  assert.ok(at(md, '## Achievements') < at(md, '## Skills') && at(md, '## Skills') < at(md, '## Experience'));
  const text = toPlainText(resume);
  assert.ok(at(text, 'ACHIEVEMENTS') < at(text, 'SKILLS') && at(text, 'SKILLS') < at(text, 'EXPERIENCE'));
});

test('a section with nothing in it takes no place on the page, wherever it is put', () => {
  const html = renderResumeBody(
    normalizeResume({ basics: { name: 'A' }, experience: [{ role: 'Dev' }], customSections: [{ id: 'empty', title: 'Hidden', entries: [] }], sectionOrder: { resume: ['custom:empty', 'experience'] } }),
  );
  assert.ok(!html.includes('Hidden'));
  assert.ok(html.includes('Experience'));
});
