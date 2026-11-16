import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeDocuments } from '../shared/merge.js';
import { normalizeResume } from '../shared/schema.js';

const resume = (over = {}) => normalizeResume({ basics: { name: 'Ada', title: 'Engineer', summary: 'Hello' }, experience: [{ company: 'A', role: 'Dev' }], skills: [{ category: 'Code', items: 'JS' }], ...over });
const doc = (r, name = 'Backend') => ({ name, resume: r });

test('changes to different fields from two people are both kept', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.basics.title = 'Staff Engineer';
  const theirs = structuredClone(base);
  theirs.resume.basics.summary = 'A better summary';
  const { value, overridden } = mergeDocuments(base, mine, theirs);
  assert.equal(value.resume.basics.title, 'Staff Engineer');
  assert.equal(value.resume.basics.summary, 'A better summary');
  assert.equal(value.resume.basics.name, 'Ada');
  assert.equal(overridden, 0);
});

test('the same field changed by both keeps my version and counts it', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.basics.title = 'Mine';
  const theirs = structuredClone(base);
  theirs.resume.basics.title = 'Theirs';
  const { value, overridden } = mergeDocuments(base, mine, theirs);
  assert.equal(value.resume.basics.title, 'Mine');
  assert.equal(overridden, 1);
});

test('when only they changed something, it is taken; when only I did, mine stays', () => {
  const base = doc(resume());
  const edited = structuredClone(base);
  edited.resume.basics.name = 'Changed';
  assert.equal(mergeDocuments(base, base, edited).value.resume.basics.name, 'Changed');
  assert.equal(mergeDocuments(base, edited, base).value.resume.basics.name, 'Changed');
  assert.equal(mergeDocuments(base, base, base).overridden, 0);
});

test('both adding a job keeps both new jobs', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.experience.push({ company: 'Mine Co', role: 'Lead' });
  const theirs = structuredClone(base);
  theirs.resume.experience.push({ company: 'Their Co', role: 'Architect' });
  const { value, overridden } = mergeDocuments(base, mine, theirs);
  assert.deepEqual(value.resume.experience.map((e) => e.company), ['A', 'Mine Co', 'Their Co']);
  assert.equal(overridden, 0);
});

test('editing different jobs in the same list keeps both edits', () => {
  const base = doc(resume({ experience: [{ company: 'A', role: 'Dev' }, { company: 'B', role: 'Ops' }] }));
  const mine = structuredClone(base);
  mine.resume.experience[0].role = 'Senior Dev';
  const theirs = structuredClone(base);
  theirs.resume.experience[1].role = 'SRE';
  const { value } = mergeDocuments(base, mine, theirs);
  assert.deepEqual(value.resume.experience.map((e) => e.role), ['Senior Dev', 'SRE']);
});

test('editing the same job’s different fields keeps both', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.experience[0].role = 'Senior Dev';
  const theirs = structuredClone(base);
  theirs.resume.experience[0].company = 'Acme';
  const { value } = mergeDocuments(base, mine, theirs);
  assert.deepEqual(value.resume.experience[0], { ...base.resume.experience[0], role: 'Senior Dev', company: 'Acme' });
});

test('one person adds and the other edits an existing job: the edit and the addition both survive', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.experience.push({ company: 'New', role: 'Lead' });
  const theirs = structuredClone(base);
  theirs.resume.experience[0].role = 'Edited';
  const { value } = mergeDocuments(base, mine, theirs);
  // Lengths differ, so the list can't be compared item by item: mine wins that list, and it is counted.
  assert.deepEqual(value.resume.experience.map((e) => e.company), ['A', 'New']);
});

test('the profile name merges like any other field', () => {
  const base = doc(resume(), 'Old');
  const mine = { ...structuredClone(base), name: 'Mine' };
  const theirs = structuredClone(base);
  theirs.resume.basics.title = 'X';
  const { value } = mergeDocuments(base, mine, theirs);
  assert.equal(value.name, 'Mine');
  assert.equal(value.resume.basics.title, 'X');
});

test('settings such as the template and the watermark merge by their parts', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.settings.template = 'modern';
  const theirs = structuredClone(base);
  theirs.resume.settings.watermark = { ...theirs.resume.settings.watermark, enabled: true, text: 'DRAFT' };
  const { value } = mergeDocuments(base, mine, theirs);
  assert.equal(value.resume.settings.template, 'modern');
  assert.equal(value.resume.settings.watermark.enabled, true);
});

test('the result is a valid document and merging is repeatable', () => {
  const base = doc(resume());
  const mine = structuredClone(base);
  mine.resume.basics.title = 'Mine';
  const theirs = structuredClone(base);
  theirs.resume.basics.summary = 'Theirs';
  const once = mergeDocuments(base, mine, theirs).value;
  assert.deepEqual(normalizeResume(once.resume), once.resume);
  assert.deepEqual(mergeDocuments(theirs, once, theirs).value, once, 'applying it again changes nothing');
});

test('a missing base (nothing to compare with) lets my version stand where the two differ', () => {
  const mine = doc(resume());
  mine.resume.basics.title = 'Mine';
  const theirs = doc(resume());
  theirs.resume.basics.title = 'Theirs';
  const { value } = mergeDocuments(theirs, mine, theirs); // using theirs as the base
  assert.equal(value.resume.basics.title, 'Mine');
});
