// Turns a normalized resume into Markdown or plain text, for pasting into other
// tools or keeping as a portable copy. (HTML export is the renderer's own document.)
//
// Markdown output is escaped, and links only ever use http(s), mailto and tel.

import { SECTIONS, customKey, effectiveSectionOrder, isCustomKey } from './schema.js';
import { documentTitle, safeUrl } from './render.js';

const has = (value) => String(value ?? '').trim() !== '';
const join = (parts, sep = ' · ') => parts.filter(has).map((p) => p.trim()).join(sep);
const range = (from, to) => join([from, to], ' – ');

/** Several lines (or a leading bullet) are a list; a single plain line is a paragraph. */
function bodyOf(text) {
  if (!has(text)) return null;
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && !/^[-•*]\s/.test(lines[0])) return { paragraph: lines[0] };
  return { bullets: lines.map((l) => l.replace(/^[-•*]\s*/, '')) };
}

/** One entry as { title, sub, date, url, body }. Mirrors what the renderer shows for each section. */
function entryOf(key, e) {
  switch (key) {
    case 'experience':
      return { title: e.role || e.company, sub: join([e.role ? e.company : '', e.location]), date: range(e.start, e.end), body: e.details };
    case 'education':
      return { title: e.degree || e.school, sub: join([e.degree ? e.school : '', e.location]), date: range(e.start, e.end), body: e.details };
    case 'projects':
      return { title: e.name || e.url, url: e.name ? e.url : '', body: e.details };
    case 'research':
      return { title: e.title || e.institution, sub: e.title ? e.institution : '', date: range(e.start, e.end), body: e.details };
    case 'teaching':
      return { title: e.course || e.institution, sub: e.course ? e.institution : '', date: range(e.start, e.end), body: e.details };
    case 'publications':
      return { title: e.title || e.url, url: e.title ? e.url : '', sub: join([e.authors, e.venue]), date: e.year };
    case 'awards':
      return { title: e.title, sub: e.issuer, date: e.year };
    case 'certifications':
      return { title: e.name, sub: e.issuer, date: e.date };
    case 'references':
      return { title: e.name, sub: join([e.position, e.organization, e.contact]) };
    default:
      return null;
  }
}

/** The document as plain data, which both formats then lay out. */
function collect(resume) {
  const { basics, docType } = resume;
  const contacts = [
    has(basics.email) && { text: basics.email.trim(), url: /^[^\s<>"']+@[^\s<>"']+$/.test(basics.email.trim()) ? `mailto:${basics.email.trim()}` : '' },
    has(basics.phone) && { text: basics.phone.trim(), url: basics.phone.replace(/[^\d+]/g, '') ? `tel:${basics.phone.replace(/[^\d+]/g, '')}` : '' },
    has(basics.location) && { text: basics.location.trim(), url: '' },
    has(basics.website) && { text: basics.website.trim(), url: safeUrl(basics.website) },
    has(basics.linkedin) && { text: basics.linkedin.trim(), url: safeUrl(basics.linkedin) },
    has(basics.github) && { text: basics.github.trim(), url: safeUrl(basics.github) },
  ].filter(Boolean);

  const sections = [];
  if (has(basics.summary)) {
    sections.push({ title: docType === 'cv' ? 'Profile' : 'Summary', body: bodyOf(basics.summary) });
  }
  const customs = new Map(resume.customSections.map((custom) => [customKey(custom.id), custom]));
  for (const key of effectiveSectionOrder(resume)) {
    if (isCustomKey(key)) {
      const custom = customs.get(key);
      const entries = custom.entries.filter((item) => Object.values(item).some(has));
      if (entries.length) {
        sections.push({
          title: has(custom.title) ? custom.title.trim() : 'Additional',
          entries: entries.map((e) => ({ title: e.title.trim(), sub: e.sub.trim(), date: e.date.trim(), body: bodyOf(e.details) })),
        });
      }
      continue;
    }
    const items = resume[key].filter((item) => Object.values(item).some(has));
    if (!items.length) continue;
    const title = SECTIONS[key].title;
    if (key === 'skills') {
      sections.push({ title, lines: items.map((e) => ({ label: has(e.category) ? e.category.trim() : '', text: (e.items ?? '').trim() })) });
    } else if (key === 'languages') {
      sections.push({ title, lines: items.map((e) => ({ label: '', text: join([e.name, e.level], ' – ') })) });
    } else {
      sections.push({
        title,
        entries: items.map((e) => {
          const entry = entryOf(key, e);
          return { ...entry, title: (entry.title ?? '').trim(), sub: (entry.sub ?? '').trim(), date: (entry.date ?? '').trim(), body: bodyOf(entry.body) };
        }),
      });
    }
  }
  return { name: basics.name.trim(), title: basics.title.trim(), contacts, sections };
}

/* ---------- Markdown ---------- */

/** Backslash-escapes what Markdown would treat as formatting, wherever it appears. */
const md = (text) =>
  String(text)
    .replace(/[\\`*_[\]<>|]/g, '\\$&')
    .replace(/^(\s*)(\d+)([.)])(\s)/, '$1$2\\$3$4') // "1. x" would start a numbered list
    .replace(/^(\s*)([#+-])(\s)/, '$1\\$2$3') // "# x" a heading, "- x" a bullet
    .replace(/^(\s*)([-=]{2,}\s*)$/, '$1\\$2'); // a line of dashes or equals can underline the line above

const mdUrl = (url) => url.replace(/\(/g, '%28').replace(/\)/g, '%29');
// Whatever the source, only http(s), mailto and tel addresses become links. Anything else stays text.
const mdLink = (text, rawUrl) => {
  const url = /^(mailto|tel):/.test(rawUrl) ? rawUrl : safeUrl(rawUrl);
  return url ? `[${md(text)}](${mdUrl(url)})` : md(text);
};

export function toMarkdown(resume) {
  const doc = collect(resume);
  const blocks = [];
  if (doc.name) blocks.push(`# ${md(doc.name)}`);
  if (doc.title) blocks.push(`**${md(doc.title)}**`);
  if (doc.contacts.length) blocks.push(doc.contacts.map((c) => mdLink(c.text, c.url)).join(' · '));

  const body = (part) => (part ? (part.paragraph ? md(part.paragraph) : part.bullets.map((b) => `- ${md(b)}`).join('\n')) : '');
  for (const section of doc.sections) {
    blocks.push(`## ${section.title}`);
    if (section.body) blocks.push(body(section.body));
    if (section.lines) {
      blocks.push(section.lines.map((l) => `- ${l.label ? `**${md(l.label)}:** ` : ''}${md(l.text)}`).join('\n'));
    }
    for (const entry of section.entries ?? []) {
      const meta = [entry.sub && `*${md(entry.sub)}*`, entry.date && md(entry.date)].filter(Boolean).join(' · ');
      blocks.push([entry.title && `### ${mdLink(entry.title, entry.url)}`, meta, body(entry.body)].filter(Boolean).join('\n\n'));
    }
  }
  return `${blocks.join('\n\n')}\n`;
}

/* ---------- Plain text ---------- */

export function toPlainText(resume) {
  const doc = collect(resume);
  const blocks = [];
  const header = [doc.name.toUpperCase(), doc.title, ...doc.contacts.map((c) => c.text)].filter(Boolean);
  if (header.length) blocks.push(header.join('\n'));

  const body = (part) => (part ? (part.paragraph ?? part.bullets.map((b) => `  - ${b}`).join('\n')) : '');
  for (const section of doc.sections) {
    blocks.push(`${section.title.toUpperCase()}\n${'='.repeat(section.title.length)}`);
    if (section.body) blocks.push(body(section.body));
    if (section.lines) blocks.push(section.lines.map((l) => (l.label ? `${l.label}: ${l.text}` : l.text)).join('\n'));
    for (const entry of section.entries ?? []) {
      const head = [entry.title, entry.sub].filter(Boolean).join(' - ');
      blocks.push(
        [entry.date ? `${head} (${entry.date})` : head, entry.url && `  ${entry.url}`, body(entry.body)].filter(Boolean).join('\n'),
      );
    }
  }
  return `${blocks.join('\n\n')}\n`;
}

/** A file name from the document title, safe on Windows, macOS and Linux. */
export function exportFileName(resume, extension) {
  const base = documentTitle(resume).replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim() || 'Resume';
  return `${base}.${extension}`;
}
