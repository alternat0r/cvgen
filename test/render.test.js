import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeResume, SECTIONS, TEMPLATES } from '../shared/schema.js';
import { renderResumeBody, renderResumeDocument, safeUrl } from '../shared/render.js';

const XSS = '"><img src=x onerror=alert(1)><script>alert(1)</script>';

test('safeUrl only allows http and https', () => {
  assert.equal(safeUrl('example.com/a'), 'https://example.com/a');
  assert.equal(safeUrl('http://example.com/'), 'http://example.com/');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd']) {
    assert.equal(safeUrl(bad), '', bad);
  }
});

test('escapes hostile text in every field of every section and template', () => {
  const hostile = { basics: {} };
  for (const key of ['name', 'title', 'email', 'phone', 'location', 'website', 'linkedin', 'github', 'summary']) {
    hostile.basics[key] = XSS;
  }
  for (const [key, section] of Object.entries(SECTIONS)) {
    hostile[key] = [Object.fromEntries(section.fields.map((f) => [f.key, XSS]))];
  }
  for (const docType of ['resume', 'cv']) {
    for (const { id } of TEMPLATES) {
      const html = renderResumeDocument(normalizeResume({ ...hostile, docType, settings: { template: id } }), { css: '' });
      assert.ok(!html.includes('<script>alert'), `${docType}/${id} script`);
      assert.ok(!html.includes('<img src=x'), `${docType}/${id} img`);
    }
  }
});

test('javascript: links are rendered as text, not links', () => {
  const html = renderResumeBody(normalizeResume({
    basics: { website: 'javascript:alert(1)' },
    projects: [{ name: 'P', url: 'javascript:alert(2)' }],
  }));
  assert.ok(!/href="javascript/i.test(html));
  assert.ok(html.includes('javascript:alert(1)')); // visible as plain text
});

test('resume hides CV-only sections, but CV shows them', () => {
  const data = { publications: [{ title: 'My Paper' }], experience: [{ role: 'Dev' }] };
  const asResume = renderResumeBody(normalizeResume({ ...data, docType: 'resume' }));
  const asCv = renderResumeBody(normalizeResume({ ...data, docType: 'cv' }));
  assert.ok(!asResume.includes('My Paper'));
  assert.ok(asResume.includes('Dev'));
  assert.ok(asCv.includes('My Paper'));
});

test('skips blank entries and empty sections', () => {
  const html = renderResumeBody(normalizeResume({ experience: [{ role: '  ' }], skills: [] }));
  assert.ok(!html.includes('sec-experience'));
  assert.ok(!html.includes('sec-skills'));
});

test('multi-line details become a list', () => {
  const html = renderResumeBody(normalizeResume({ experience: [{ role: 'R', details: '- one\n• two' }] }));
  assert.ok(html.includes('<ul><li>one</li><li>two</li></ul>'));
});

test('uses the selected paper size', () => {
  const css = '';
  assert.ok(renderResumeDocument(normalizeResume({ settings: { paper: 'letter' } }), { css }).includes('size:Letter'));
  assert.ok(renderResumeDocument(normalizeResume({}), { css }).includes('size:A4'));
});

test('custom sections appear in the main column of every template and for both document types', async () => {
  const { TEMPLATES } = await import('../shared/schema.js');
  const resume = {
    basics: { name: 'A' },
    skills: [{ items: 'Go' }],
    customSections: [{ id: 'ach', title: 'Achievements', entries: [{ title: 'Won an award', sub: 'Acme', date: '2024', details: 'one\ntwo' }] }],
  };
  for (const docType of ['resume', 'cv']) {
    for (const t of TEMPLATES) {
      const html = renderResumeBody(normalizeResume({ ...resume, docType, settings: { template: t.id } }));
      assert.ok(html.includes('<section class="sec sec-custom"><h2>Achievements</h2>'), `${t.id} ${docType}`);
      assert.ok(html.includes('Won an award') && html.includes('<li>one</li>'), t.id);
      if (t.layout !== 'single') {
        const side = html.split('<aside class="col-side">')[1] ?? '';
        assert.ok(!side.includes('Achievements'), `${t.id}: custom sections belong in the main column`);
      }
    }
  }
});

test('custom sections come after the built-in ones, in the order they were made', () => {
  const html = renderResumeBody(
    normalizeResume({
      basics: { name: 'A' },
      experience: [{ role: 'Dev' }],
      customSections: [
        { id: 'one', title: 'First', entries: [{ title: 'x' }] },
        { id: 'two', title: 'Second', entries: [{ title: 'y' }] },
      ],
    }),
  );
  const at = (text) => html.indexOf(text);
  assert.ok(at('Experience') < at('First') && at('First') < at('Second'));
});

test('empty custom sections and empty entries are left out, and a missing title gets a default', () => {
  const html = renderResumeBody(
    normalizeResume({
      basics: { name: 'A' },
      customSections: [
        { id: 'blank', title: 'Nothing here', entries: [] },
        { id: 'blank2', title: 'Only blanks', entries: [{}, { title: '  ' }] },
        { id: 'untitled', title: '', entries: [{ title: 'Kept' }, {}] },
      ],
    }),
  );
  assert.ok(!html.includes('Nothing here') && !html.includes('Only blanks'));
  assert.ok(html.includes('<h2>Additional</h2>'));
  assert.equal((html.match(/class="entry"/g) ?? []).length, 1);
});

test('custom section text is escaped', () => {
  const html = renderResumeBody(
    normalizeResume({ customSections: [{ id: 'x', title: '<img src=x onerror=alert(1)>', entries: [{ title: '<script>1</script>', details: '"><b>' }] }] }),
  );
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>') && !html.includes('<b>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});
