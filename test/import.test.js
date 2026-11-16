import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_IMPORT_CHARS, parseMarkdownResume } from '../shared/import.js';
import { toMarkdown } from '../shared/export.js';
import { effectiveSectionOrder, MAX_CUSTOM_SECTIONS, normalizeResume } from '../shared/schema.js';

// Ids are predictable in these tests.
const ids = () => {
  let n = 0;
  return () => `id${++n}`;
};
const parse = (markdown, options = {}) => parseMarkdownResume(markdown, { makeId: ids(), ...options });
const entries = (list, ...fields) => list.map((entry) => Object.fromEntries(fields.map((field) => [field, entry[field]])));

/* ---------- Reading back what the app exports ---------- */

const rich = {
  basics: {
    name: 'Ann Lee',
    title: 'Senior Engineer',
    email: 'ann@example.com',
    phone: '+44 20 7946 0123',
    location: 'Leeds, UK',
    website: 'ann.example.com',
    linkedin: 'linkedin.com/in/ann',
    github: 'github.com/ann',
    summary: 'Backend engineer.\nI enjoy hard problems.',
  },
  experience: [
    { role: 'Senior Engineer', company: 'Acme Ltd', location: 'Leeds', start: 'Mar 2021', end: 'Present', details: 'Led the migration\nCut costs by 30%' },
    { role: 'Engineer', company: 'Brightline', location: '', start: '2017', end: '2021', details: 'Built a pipeline' },
  ],
  education: [{ degree: 'BSc Computer Science', school: 'University of Leeds', location: 'Leeds, UK', start: '2012', end: '2015', details: '' }],
  projects: [{ name: 'queue-lens', url: 'https://github.com/ann/queue-lens', details: 'A dashboard' }],
  skills: [
    { category: 'Languages', items: 'Go, TypeScript, SQL' },
    { category: 'Infrastructure', items: 'AWS, Kubernetes' },
  ],
  certifications: [{ name: 'AWS Solutions Architect', issuer: 'Amazon Web Services', date: '2023' }],
  languages: [
    { name: 'English', level: 'Native' },
    { name: 'Spanish', level: 'Conversational' },
  ],
  customSections: [
    { id: 'ach', title: 'Achievements', entries: [{ title: 'Employee of the Year', sub: 'Acme Ltd', date: '2023', details: 'Chosen from 400 colleagues\nLed the winning team' }] },
    { id: 'vol', title: 'Volunteering', entries: [{ title: 'Code mentor', sub: 'Code Club', date: '2019 – 2022', details: '' }] },
  ],
  sectionOrder: { resume: ['skills', 'custom:ach', 'experience', 'education'] },
};
const richCv = {
  ...rich,
  docType: 'cv',
  projects: [], // projects belong to a resume, so a CV doesn't show (or export) them
  research: [{ title: 'Graph databases', institution: 'Leeds', start: '2015', end: '2018', details: 'PhD work' }],
  teaching: [{ course: 'Databases', institution: 'Leeds', start: '2016', end: '2018', details: 'Tutorials' }],
  publications: [{ title: 'A paper on graphs', authors: 'Lee, A.; Park, B.', venue: 'Journal of Data', year: '2021', url: '' }],
  awards: [{ title: 'Best paper', issuer: 'Data Conf', year: '2021' }],
  references: [{ name: 'Dr Park', position: 'Professor', organization: 'Leeds', contact: 'park@example.com' }],
  sectionOrder: { cv: ['references', 'custom:vol', 'education', 'experience'] },
};

/** What a person would see in each section, without ids or settings, for comparing a document with its copy. */
const content = (resume) => ({
  basics: { ...resume.basics, photo: '' },
  sections: Object.fromEntries(['experience', 'education', 'projects', 'research', 'teaching', 'publications', 'awards', 'certifications', 'skills', 'languages', 'references'].map((key) => [key, resume[key]])),
  // Custom sections come back in the order they appear in the document, so they're compared by name.
  customs: resume.customSections.map(({ title, entries: items }) => ({ title, items })).sort((a, b) => a.title.localeCompare(b.title)),
  order: effectiveSectionOrder(resume).map((key) => (key.startsWith('custom:') ? `custom:${resume.customSections.find((c) => `custom:${c.id}` === key).title}` : key)),
});

for (const [name, source] of [['a resume', rich], ['a CV', richCv]]) {
  test(`${name} exported as Markdown comes back as the same document`, () => {
    const original = normalizeResume(source);
    const { resume, report } = parse(toMarkdown(original), { docType: original.docType });
    assert.deepEqual(content(resume), content(original));
    assert.equal(resume.docType, original.docType);
    assert.equal(report.isEmpty, false);
    assert.deepEqual(report.notes, [], 'nothing was left out');
  });
}

test('importing is stable: the Markdown of what was imported is the Markdown that was pasted', () => {
  const markdown = toMarkdown(normalizeResume(rich));
  const { resume } = parse(markdown);
  assert.equal(toMarkdown(resume), markdown);
});

test('formatting characters that the export escapes come back as the original text', () => {
  const original = normalizeResume({
    basics: { name: '*Ann* [Lee]', summary: '# not a heading' },
    experience: [{ role: 'Dev_ops <b>lead</b>', company: 'A*B', details: '1. first\n- dash start\n`code`' }],
  });
  const { resume } = parse(toMarkdown(original));
  assert.equal(resume.basics.name, '*Ann* [Lee]');
  assert.equal(resume.basics.summary, '# not a heading');
  assert.equal(resume.experience[0].role, 'Dev_ops <b>lead</b>');
  assert.equal(resume.experience[0].company, 'A*B');
  // A details line that starts with a dash is a bullet, and the export drops the dash, as the editor does.
  assert.deepEqual(resume.experience[0].details.split('\n'), ['1. first', 'dash start', '`code`']);
});

/* ---------- Reading Markdown written by hand ---------- */

test('a typical hand-written resume is understood', () => {
  const { resume, report } = parse(`
# Jane Doe
Software Engineer | jane@example.com | +1 (555) 123-4567 | San Francisco, CA
[LinkedIn](https://www.linkedin.com/in/janedoe) · [GitHub](https://github.com/janedoe) · [janedoe.dev](https://janedoe.dev)

## About me
Engineer who likes small teams.

## Work Experience

### Senior Engineer — Acme Corp (Jan 2020 – Present)
- Built the billing system
- Mentored 4 engineers

### Engineer | Beta Inc | 2016-2019
Shipped the mobile app.

## Education
### B.S. Computer Science, Stanford University (2012 – 2016)

## Technical Skills
- **Languages:** Python, Go
- **Tools:** Docker, Git

## Languages
- English (Native)
- French – Intermediate
`);
  assert.deepEqual(
    { ...resume.basics, photo: undefined },
    {
      name: 'Jane Doe',
      title: 'Software Engineer',
      email: 'jane@example.com',
      phone: '+1 (555) 123-4567',
      location: 'San Francisco, CA',
      website: 'janedoe.dev',
      linkedin: 'linkedin.com/in/janedoe',
      github: 'github.com/janedoe',
      summary: 'Engineer who likes small teams.',
      photo: undefined,
    },
  );
  assert.deepEqual(entries(resume.experience, 'role', 'company', 'start', 'end', 'details'), [
    { role: 'Senior Engineer', company: 'Acme Corp', start: 'Jan 2020', end: 'Present', details: 'Built the billing system\nMentored 4 engineers' },
    { role: 'Engineer', company: 'Beta Inc', start: '2016', end: '2019', details: 'Shipped the mobile app.' },
  ]);
  assert.equal(resume.education[0].start, '2012');
  assert.deepEqual(entries(resume.skills, 'category', 'items'), [
    { category: 'Languages', items: 'Python, Go' },
    { category: 'Tools', items: 'Docker, Git' },
  ]);
  assert.deepEqual(entries(resume.languages, 'name', 'level'), [
    { name: 'English', level: 'Native' },
    { name: 'French', level: 'Intermediate' },
  ]);
  assert.equal(resume.docType, 'resume');
  assert.equal(report.docType, null);
});

test('different names for the same section are recognised', () => {
  const titles = {
    'Professional Summary': 'summary', 'Employment History': 'experience', 'Professional Experience': 'experience',
    'Academic Background': 'education', 'Certificates': 'certifications', 'Tech Stack': 'skills', 'Honors & Awards': 'awards',
  };
  for (const [heading, key] of Object.entries(titles)) {
    const { resume } = parse(`# A\n\n## ${heading}\n- Something worth keeping\n`);
    if (key === 'summary') assert.equal(resume.basics.summary, 'Something worth keeping', heading);
    else assert.equal(resume[key].length, 1, heading);
  }
});

test('entries can be bold lines instead of sub-headings, and bullets can be entries', () => {
  const { resume } = parse(`# A

## Experience
**Lead Developer** — Orbit (2019 – 2022)
- Ran the team

**Developer**, Nova, 2016 – 2019
- Wrote code

## Certifications
- AWS Architect — Amazon (2023)
- Scrum Master
`);
  assert.deepEqual(entries(resume.experience, 'role', 'company', 'start', 'end', 'details'), [
    { role: 'Lead Developer', company: 'Orbit', start: '2019', end: '2022', details: 'Ran the team' },
    { role: 'Developer', company: 'Nova', start: '2016', end: '2019', details: 'Wrote code' },
  ]);
  assert.deepEqual(entries(resume.certifications, 'name', 'issuer', 'date'), [
    { name: 'AWS Architect', issuer: 'Amazon', date: '2023' },
    { name: 'Scrum Master', issuer: '', date: '' },
  ]);
});

test('underlined headings, front matter, Windows line endings, quotes and rules are all fine', () => {
  const { resume } = parse('---\ntitle: My CV\n---\r\nJane Doe\r\n========\r\n\r\nEngineer\r\n\r\nSkills\r\n------\r\n\r\n> - Go\r\n\r\n***\r\n');
  assert.equal(resume.basics.name, 'Jane Doe');
  assert.equal(resume.basics.title, 'Engineer');
  assert.equal(resume.skills[0].items, 'Go');
});

test('labelled contact lines are understood', () => {
  const { resume } = parse('# A\n\nEmail: a@example.com\nPhone: 555 0100 200\nWebsite: a.example.org\nLocation: Oslo\n');
  assert.deepEqual(
    [resume.basics.email, resume.basics.phone, resume.basics.website, resume.basics.location],
    ['a@example.com', '555 0100 200', 'a.example.org', 'Oslo'],
  );
});

test('the name can follow a tagline, and a lone name with sections at the same level is still the name', () => {
  assert.deepEqual([parse('# Jane Doe — Data Scientist\n').resume.basics.name, parse('# Jane Doe — Data Scientist\n').resume.basics.title], ['Jane Doe', 'Data Scientist']);
  const same = parse('# Jane Doe\n# Experience\n- Worked at Acme\n# Education\n- BSc\n');
  assert.equal(same.resume.basics.name, 'Jane Doe');
  assert.equal(same.resume.experience.length, 1);
  assert.equal(same.resume.education.length, 1);
});

test('a document with no name heading does not mistake a custom section for the name', () => {
  const { resume } = parse('## Achievements\n- Won a prize\n\n## Experience\n- Dev at Acme\n');
  assert.equal(resume.basics.name, '');
  assert.equal(resume.customSections[0].title, 'Achievements');
});

/* ---------- Custom sections, order and document type ---------- */

test('sections that aren’t built in become custom sections, and the order they were written in is kept', () => {
  const { resume, report } = parse(
    `# A\n\n## Skills\n- Go\n\n## Achievements\n### Won the hackathon\n2023\n\n## Experience\n- Dev — Acme\n\n## Volunteering\n- Mentor\n`,
    { makeId: ids() },
  );
  assert.deepEqual(resume.customSections.map((c) => c.title), ['Achievements', 'Volunteering']);
  assert.deepEqual(effectiveSectionOrder(resume).slice(0, 4), ['skills', 'custom:id1', 'experience', 'custom:id2']);
  assert.deepEqual(report.sections.map((s) => s.label), ['Skills', 'Experience', 'Achievements', 'Volunteering']);
  assert.deepEqual(report.sections.filter((s) => s.custom).map((s) => s.label), ['Achievements', 'Volunteering']);
});

test('only as many custom sections as are allowed are imported, and the rest are reported', () => {
  const text = Array.from({ length: MAX_CUSTOM_SECTIONS + 2 }, (_, i) => `## Extra ${i}\n- Item ${i}\n`).join('\n');
  const { resume, report } = parse(`# A\n\n${text}`);
  assert.equal(resume.customSections.length, MAX_CUSTOM_SECTIONS);
  assert.deepEqual(report.ignored, ['Extra 5', 'Extra 6']);
  assert.ok(report.notes.some((note) => note.includes('Extra 5')));
});

test('the same section written twice is merged, and empty sections are skipped', () => {
  const { resume } = parse('# A\n\n## Awards\n- One\n\n## Interests\n\n## Awards\n- Two\n');
  assert.equal(resume.awards.length, 2);
  assert.equal(resume.customSections.length, 0);
});

test('a CV-only section switches to a CV, and a resume stays a resume otherwise', () => {
  assert.equal(parse('# A\n\n## Publications\n- A paper\n').resume.docType, 'cv');
  assert.equal(parse('# A\n\n## Publications\n- A paper\n').report.docType, 'cv');
  assert.equal(parse('# A\n\n## Experience\n- Dev\n').resume.docType, 'resume');
  assert.equal(parse('# A\n\n## Experience\n- Dev\n', { docType: 'cv' }).resume.docType, 'cv', 'the current type is kept');
  assert.equal(parse('# A\n\n## Experience\n- Dev\n', { docType: 'cv' }).report.docType, null);
});

/* ---------- What is not imported ---------- */

test('images, tables and code are left out, and the person is told', () => {
  const { report, resume } = parse('# A\n\n![me](photo.png)\n\n## Skills\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n- Go\n');
  assert.equal(resume.basics.photo, '');
  assert.ok(report.notes.some((n) => /Images/.test(n)));
  assert.ok(report.notes.some((n) => /Tables/.test(n)));
  assert.ok(report.notes.some((n) => /Code/.test(n)));
  assert.equal(resume.skills[0].items, 'Go');
});

test('details at the top that can’t be placed are reported instead of being lost silently', () => {
  const { report } = parse('# A\nEngineer | Leeds | Extra one | Extra two\n');
  assert.ok(report.notes.some((n) => n.includes('Extra one')));
});

test('very long text is cut, and quickly', () => {
  const started = Date.now();
  const { report } = parse(`# A\n\n## Skills\n${'- Skill\n'.repeat(60_000)}`);
  assert.ok(Date.now() - started < 3000, 'finished in a reasonable time');
  assert.ok(report.notes.some((n) => /very long/.test(n)));
  assert.ok(MAX_IMPORT_CHARS >= 100_000);
});

/* ---------- Safety ---------- */

test('nothing is ever executed or kept as markup: tags and scripts are plain text at most', () => {
  const { resume } = parse(
    `# <script>alert(1)</script>Jane\n\n## Experience\n### <img src=x onerror=alert(1)> Dev\n- <b>bold</b> and [link](javascript:alert(1))\n\n## Projects\n### [Proj](javascript:alert(1))\n### [Real](https://example.com/x)\n`,
  );
  const all = JSON.stringify(resume);
  assert.ok(!all.includes('<script') && !all.includes('<img') && !all.includes('<b>'));
  assert.equal(resume.projects[0].url, '', 'only http(s) links are kept');
  assert.equal(resume.projects[1].url, 'https://example.com/x');
  assert.ok(!all.includes('javascript:'));
});

test('whatever is pasted, the result is a valid resume and nothing throws', () => {
  let seed = 12345;
  const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pieces = ['# ', '## ', '### ', '- ', '* ', '1. ', '**', '*', '_', '`', '[', ']', '(', ')', '|', '---', '===', '>', '\n', '\n\n', ' — ', ' | ', '2020 – 2022', 'Present', 'Experience', 'Skills', 'x@y.z', '+44 7', '\t', '‮', '\u0000', '<a>', '\\', '![i](u)', 'word', 'Éclair'];
  for (let i = 0; i < 400; i++) {
    const text = Array.from({ length: 1 + Math.floor(random() * 60) }, () => pieces[Math.floor(random() * pieces.length)]).join('');
    const { resume, report } = parse(text);
    assert.deepEqual(normalizeResume(resume), resume, `valid for: ${JSON.stringify(text)}`);
    assert.equal(typeof report.isEmpty, 'boolean');
  }
  for (const input of [null, undefined, 5, {}, [], '', '   \n\n', '#', '##', '- ', '---\n---', '﻿']) {
    assert.doesNotThrow(() => parse(input));
  }
});

test('empty or meaningless text is reported as nothing found', () => {
  for (const text of ['', '   ', '\n\n', '---', '```\ncode\n```', null]) assert.equal(parse(text).report.isEmpty, true, JSON.stringify(text));
  assert.equal(parse('just some words').report.isEmpty, false, 'a line of text is at least read as the title');
});

test('"Role, Company" splits at the last comma only when nothing underneath names the company', () => {
  const flat = parse('# A\n\n## Experience\n### Senior Engineer, Platform Team, Acme\n- Work\n\n## Education\n### B.S. Computer Science, Stanford University\n').resume;
  assert.deepEqual(entries(flat.experience, 'role', 'company'), [{ role: 'Senior Engineer, Platform Team', company: 'Acme' }]);
  assert.deepEqual(entries(flat.education, 'degree', 'school'), [{ degree: 'B.S. Computer Science', school: 'Stanford University' }]);
  const named = parse('# A\n\n## Experience\n### Engineer, Platform\n*Acme Ltd* · 2020 – 2022\n').resume;
  assert.deepEqual(entries(named.experience, 'role', 'company', 'start'), [{ role: 'Engineer, Platform', company: 'Acme Ltd', start: '2020' }]);
});
