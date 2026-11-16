import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeResume } from '../shared/schema.js';
import { renderResumeDocument } from '../shared/render.js';
import { exportFileName, toMarkdown, toPlainText } from '../shared/export.js';

const sample = normalizeResume({
  basics: { name: 'Ann Lee', title: 'Engineer', email: 'ann@example.com', phone: '+44 20 7946 0123', location: 'Leeds', website: 'ann.example.com', summary: 'One line summary.' },
  experience: [{ role: 'Dev', company: 'Acme', location: 'Leeds', start: '2020', end: 'Now', details: 'Built a thing\n- Shipped a thing' }],
  projects: [{ name: 'queue-lens', url: 'github.com/ann/queue-lens', details: 'A tool' }],
  skills: [{ category: 'Languages', items: 'Go, SQL' }],
  languages: [{ name: 'English', level: 'Native' }],
  publications: [{ title: 'A paper', authors: 'Lee, A.', venue: 'Journal', year: '2021' }],
});

test('Markdown has a heading, linked contacts, sections and bullet lists', () => {
  const out = toMarkdown(sample);
  assert.match(out, /^# Ann Lee\n\n\*\*Engineer\*\*\n\n/);
  assert.ok(out.includes('[ann@example.com](mailto:ann@example.com)'));
  assert.ok(out.includes('[ann.example.com](https://ann.example.com/)'));
  assert.ok(out.includes('## Summary\n\nOne line summary.'));
  assert.ok(out.includes('### Dev\n\n*Acme · Leeds* · 2020 – Now\n\n- Built a thing\n- Shipped a thing'));
  assert.ok(out.includes('### [queue-lens](https://github.com/ann/queue-lens)'));
  assert.ok(out.includes('- **Languages:** Go, SQL'));
  assert.ok(out.includes('- English – Native'));
  assert.ok(out.endsWith('\n') && !out.endsWith('\n\n'));
});

test('plain text has no Markdown or HTML syntax', () => {
  const out = toPlainText(sample);
  assert.match(out, /^ANN LEE\nEngineer\nann@example.com\n/);
  assert.ok(out.includes('EXPERIENCE\n==========\n\nDev - Acme · Leeds (2020 – Now)\n  - Built a thing\n  - Shipped a thing'));
  assert.ok(out.includes('Languages: Go, SQL'));
  assert.ok(!/[*#<>[\]]/.test(out.replace(/={2,}/g, '')), 'no stray markup characters');
});

test('only the sections a document type shows are exported', () => {
  const resume = normalizeResume({ ...sample, docType: 'resume' });
  assert.ok(!toMarkdown(resume).includes('Publications'), 'publications belong to the CV');
  assert.ok(toMarkdown({ ...resume, docType: 'cv' }).includes('## Publications'));
});

test('Markdown escapes user text so it cannot become formatting or HTML', () => {
  const out = toMarkdown(
    normalizeResume({ basics: { name: '*Bold* <b>x</b>', summary: '# not a heading' }, experience: [{ role: '[link](javascript:alert(1))', details: '1. not a list' }] }),
  );
  assert.ok(out.includes('# \\*Bold\\* \\<b\\>x\\</b\\>'));
  assert.ok(out.includes('\\# not a heading'));
  assert.ok(out.includes('### \\[link\\](javascript:alert(1))'), 'brackets are escaped, so this stays text');
  assert.ok(out.includes('\n1\\. not a list'), 'a leading "1." would otherwise start a numbered list');
});

test('unsafe URLs are never linked', () => {
  const out = toMarkdown(normalizeResume({ basics: { name: 'A', website: 'javascript:alert(1)', linkedin: 'data:text/html,x' } }));
  assert.ok(!out.includes('](javascript'));
  assert.ok(!out.includes('](data'));
  assert.ok(out.includes('\n\njavascript:alert(1) · data:text/html,x\n'), 'both still appear, as plain text');
});

test('parentheses in URLs do not end the Markdown link early', () => {
  const out = toMarkdown(normalizeResume({ basics: { name: 'A', website: 'example.com/a_(b)' } }));
  assert.ok(out.includes('(https://example.com/a_%28b%29)'));
});

test('an empty resume exports as empty text instead of failing', () => {
  const empty = normalizeResume({});
  assert.equal(toMarkdown(empty).trim(), '');
  assert.equal(toPlainText(empty).trim(), '');
});

test('entries with only some fields still export', () => {
  const out = toPlainText(normalizeResume({ awards: [{ issuer: 'Only issuer' }], experience: [{ company: 'Co' }], docType: 'cv' }));
  assert.ok(out.includes('Only issuer'));
  assert.equal(out, 'EXPERIENCE\n==========\n\nCo\n\nAWARDS\n======\n\nOnly issuer\n');
});

test('HTML export is the standalone, styled document and keeps content escaped', () => {
  const html = renderResumeDocument(normalizeResume({ basics: { name: '<script>x</script>' }, settings: { template: 'atlas' } }), { css: '.sheet{}' });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('tpl-atlas'));
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('file names are safe on every system', () => {
  assert.equal(exportFileName(normalizeResume({ basics: { name: 'Ann Lee' } }), 'md'), 'Ann Lee – Resume.md');
  assert.equal(exportFileName(normalizeResume({ basics: { name: 'a/b\\c:d*e?"f<g>h|i' } }), 'txt'), 'abcdefghi – Resume.txt');
  assert.equal(exportFileName(normalizeResume({}), 'html'), 'Resume.html');
});

test('lines that Markdown would read as structure are escaped', () => {
  const out = toMarkdown(normalizeResume({ basics: { name: 'A', summary: '---' }, skills: [{ items: '- dash' }], docType: 'cv' }));
  assert.ok(out.includes('\n\\---\n'));
  assert.ok(out.includes('- \\- dash'));
});

test('custom sections are exported after the built-in ones, in Markdown and plain text', () => {
  const resume = normalizeResume({
    basics: { name: 'Ann' },
    experience: [{ role: 'Dev', company: 'Acme' }],
    customSections: [{ id: 'ach', title: 'Achievements', entries: [{ title: 'Award', sub: 'Acme', date: '2024', details: 'one\ntwo' }] }, { id: 'e', title: 'Empty', entries: [{}] }],
  });
  const md = toMarkdown(resume);
  assert.ok(md.indexOf('## Experience') < md.indexOf('## Achievements'));
  assert.ok(md.includes('## Achievements\n\n### Award\n\n*Acme* · 2024\n\n- one\n- two'));
  assert.ok(!md.includes('Empty'));
  const text = toPlainText(resume);
  assert.ok(text.includes('ACHIEVEMENTS\n============\n\nAward - Acme (2024)\n  - one\n  - two'));
});
