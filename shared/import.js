// Reads a resume or CV written in Markdown and turns it into the app's own data. It runs in the browser on text the
// person pastes, so nothing is uploaded, and it never throws: whatever it can't make sense of is left out and reported.
//
// It reads back what the app's own Markdown export produces, and is forgiving about the usual ways people write
// a resume in Markdown: a name heading, a line of contact details, then a heading for each section.

import { MAX_CUSTOM_SECTIONS, SECTIONS, customKey, newProfileId, normalizeResume } from './schema.js';

export const MAX_IMPORT_CHARS = 200_000;

// Headings that mean one of the built-in sections. Anything else becomes a custom section.
const ALIASES = {
  summary: ['summary', 'profile', 'about', 'about me', 'objective', 'career objective', 'professional summary', 'personal statement', 'personal profile'],
  experience: ['experience', 'work experience', 'professional experience', 'employment', 'employment history', 'work history', 'career history', 'relevant experience'],
  education: ['education', 'academic background', 'education and training', 'academic qualifications', 'qualifications'],
  projects: ['projects', 'personal projects', 'selected projects', 'side projects', 'key projects', 'open source'],
  skills: ['skills', 'technical skills', 'core skills', 'key skills', 'competencies', 'core competencies', 'technologies', 'tech stack'],
  certifications: ['certifications', 'certification', 'certificates', 'licenses', 'licences', 'licenses and certifications', 'courses', 'training'],
  languages: ['languages', 'language skills'],
  research: ['research', 'research experience'],
  teaching: ['teaching', 'teaching experience'],
  publications: ['publications', 'selected publications', 'papers'],
  awards: ['awards', 'honors', 'honours', 'awards and honors', 'awards and honours', 'honors and awards', 'honours and awards'],
  references: ['references', 'referees'],
};
const SECTION_BY_TITLE = new Map(Object.entries(ALIASES).flatMap(([key, titles]) => titles.map((title) => [title, key])));
const CV_ONLY = new Set(['research', 'teaching', 'publications', 'awards', 'references']);
// Titles and links in these sections often contain dashes, so a heading isn't split at them.
const NO_SPLIT = new Set(['publications', 'projects']);

/* ---------- Text ---------- */

// An escaped character (\*) must survive the removal of formatting, so it is swapped for a private-use stand-in.
const protect = (text) => text.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, (_all, c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const restore = (text) => text.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

/** The words of a line of Markdown, without the formatting. */
function plain(raw) {
  const text = protect(String(raw ?? '').replace(/[-]/g, ''))
    .replace(/!\[[^\]]{0,500}\]\([^)]{0,2000}\)/g, '')
    .replace(/\[([^\]]{0,500})\]\([^)]{0,2000}\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/(^|[\s(])_(.+?)_(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1');
  return restore(text).replace(/\s+/g, ' ').trim();
}

const linksIn = (raw) =>
  [...String(raw ?? '').matchAll(/\[([^\]]{0,500})\]\(\s*<?([^)\s>]{1,2000})>?(?:\s+"[^"]{0,500}")?\s*\)/g)].map((m) => ({ text: plain(m[1]), url: m[2] }));

const titleKey = (text) => plain(text).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const webUrl = (url) => (/^https?:\/\/\S+$/i.test(url ?? '') ? url : '');

/* ---------- Dates ---------- */

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const POINT = `(?:(?:${MONTH}\\s+)?\\d{4}|\\d{1,2}[/.]\\d{4})`;
const END = `(?:present|current|now|ongoing|today|${POINT})`;
const RANGE_RE = new RegExp(`[(\\[]?\\s*\\b(${POINT})\\s*(?:–|—|-|to)\\s*(${END})\\b\\s*[)\\]]?`, 'i');
const SINGLE_BRACKETED_RE = new RegExp(`[(\\[]\\s*\\b(${POINT})\\b\\s*[)\\]]`, 'i');
const SINGLE_TRAILING_RE = new RegExp(`\\s[–—|·-]\\s*\\b(${POINT})\\s*$`, 'i');
const SINGLE_ANY_RE = new RegExp(`\\b(${POINT})\\b`, 'i');
const ANY_DATE_RE = new RegExp(`\\b${POINT}\\b`, 'i');

const tidy = (text) => text.replace(/^[\s,·|•—–-]+|[\s,·|•—–-]+$/g, '').replace(/\s+/g, ' ');
const capitalise = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** Takes a date or range out of a line. `loose` also accepts a bare year, which suits a line that is only details. */
function takeDate(text, { loose }) {
  const range = text.match(RANGE_RE);
  if (range) {
    return { rest: tidy(text.replace(range[0], ' ')), date: range[0].replace(/^[(\[]\s*|\s*[)\]]$/g, '').trim(), start: range[1], end: capitalise(range[2]) };
  }
  const single = text.match(SINGLE_BRACKETED_RE) ?? text.match(SINGLE_TRAILING_RE) ?? (loose ? text.match(SINGLE_ANY_RE) : null);
  if (single) return { rest: tidy(text.replace(single[0], ' ')), date: single[1], start: single[1], end: '' };
  return { rest: tidy(text), date: '', start: '', end: '' };
}

/* ---------- Blocks ---------- */

/** Splits Markdown into headings, bullets and paragraphs. Code, tables and rules are skipped (and noted). */
function toBlocks(markdown, notes) {
  let lines = markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && (line.trim() === '---' || line.trim() === '...'));
    if (end > 0) lines = lines.slice(end + 1); // front matter
  }

  const blocks = [];
  let para = null;
  let fenced = false;
  let sawCode = false;
  let sawTable = false;
  let afterBlank = true;
  const flush = () => {
    if (para) blocks.push(para);
    para = null;
  };

  for (const original of lines) {
    if (/^\s*(```|~~~)/.test(original)) {
      flush();
      fenced = !fenced;
      sawCode = true;
      continue;
    }
    if (fenced) continue;
    if (!original.trim()) {
      flush();
      afterBlank = true;
      continue;
    }
    const line = original.replace(/^\s*>\s?/, '');
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      sawTable = true;
      continue;
    }
    // A line of === or --- under a single line of text makes it a heading.
    if (para && para.lines.length === 1 && /^\s*(=+|-+)\s*$/.test(line) && /^\s*(={2,}|-{2,})\s*$/.test(line)) {
      blocks.push({ type: 'heading', level: line.includes('=') ? 1 : 2, text: para.lines[0].trim() });
      para = null;
      afterBlank = false;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      afterBlank = false;
      continue;
    }
    const bullet = line.match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      flush();
      blocks.push({ type: 'bullet', indent: bullet[1].length, text: bullet[3].trim() });
      afterBlank = false;
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (!para && last?.type === 'bullet' && !afterBlank && /^\s/.test(line)) {
      last.text += ` ${line.trim()}`; // a bullet that carries on over the next line
      continue;
    }
    if (!para) para = { type: 'para', lines: [] };
    para.lines.push(line.trim());
    afterBlank = false;
  }
  flush();
  if (sawCode) notes.push('Code blocks weren’t imported.');
  if (sawTable) notes.push('Tables weren’t imported.');
  return blocks;
}

/* ---------- The header: name, title and contact details ---------- */

const LABELS = { email: 'email', 'e-mail': 'email', mail: 'email', phone: 'phone', tel: 'phone', telephone: 'phone', mobile: 'phone', cell: 'phone', website: 'website', web: 'website', site: 'website', url: 'website', portfolio: 'website', linkedin: 'linkedin', github: 'github', location: 'location', address: 'location', city: 'location' };
const EMAIL_RE = /^[^\s<>"'@]+@[^\s<>"'@]+\.[^\s<>"'@]+$/;
const DOMAIN_RE = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i;

function looksLikePhone(text) {
  const digits = text.replace(/\D/g, '');
  return /^\+?[\d\s().-]{7,}$/.test(text) && digits.length >= 7 && digits.length <= 15;
}

/** One line of the header, cut into the separate things it lists. */
function headerItems(line) {
  const pieces = line.split(/\s*(?:\||·|•)\s*|\s+[–—-]\s+|\s{3,}/).filter((piece) => piece.trim());
  return pieces.flatMap((piece) => {
    const links = linksIn(piece);
    if (links.length > 1) return links.map((link) => ({ text: link.text, url: link.url, label: '' }));
    let text = plain(piece);
    const label = text.match(/^([A-Za-z-]{2,12})\s*[:：]\s*(.+)$/);
    let named = '';
    if (label && LABELS[label[1].toLowerCase()]) {
      named = LABELS[label[1].toLowerCase()];
      text = label[2];
    }
    return [{ text, url: links[0]?.url ?? '', label: named }];
  });
}

function readHeader(lines, basics, notes) {
  const leftovers = [];
  lines.forEach((line, lineIndex) => {
    for (const { text, url, label } of headerItems(line)) {
      const address = `${url} ${text}`.toLowerCase();
      const set = (field, value) => {
        if (!value) return;
        if (basics[field]) leftovers.push(text);
        else basics[field] = value;
      };
      const shown = DOMAIN_RE.test(text) ? text : url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '') || text;
      if (url.startsWith('mailto:') || EMAIL_RE.test(text) || label === 'email') set('email', url.startsWith('mailto:') ? url.slice(7) : text);
      else if (url.startsWith('tel:') || label === 'phone' || looksLikePhone(text)) set('phone', text || url.slice(4));
      else if (label === 'linkedin' || address.includes('linkedin.com')) set('linkedin', shown);
      else if (label === 'github' || address.includes('github.com')) set('github', shown);
      else if (label === 'website' || webUrl(url) || DOMAIN_RE.test(text)) set('website', shown);
      else if (label === 'location') set('location', text);
      else if (lineIndex === 0 && !basics.title && text) basics.title = text;
      else if (!basics.location && text) basics.location = text;
      else if (text) leftovers.push(text);
    }
  });
  if (leftovers.length) notes.push(`Some details at the top weren’t recognised: ${leftovers.slice(0, 3).join(', ')}${leftovers.length > 3 ? '…' : ''}.`);
}

/* ---------- Entries ---------- */

const separators = (text) => text.split(/\s+(?:—|–|-|\||@|·|•)\s+/).map((part) => part.trim()).filter(Boolean);

// "Role, Company" is split at its last comma, but only where nothing under the heading names the company.
const COMMA_SPLIT = new Set(['experience', 'education', 'research', 'teaching']);

/** An entry's heading line: its title, anything after a dash or bar (company, school...), and a date at the end. */
function readHeading(raw, key, { commaSplit = false } = {}) {
  const dated = takeDate(plain(raw), { loose: false });
  let parts = NO_SPLIT.has(key) ? [dated.rest] : separators(dated.rest);
  if (key === 'experience' && parts.length === 1) parts = parts[0].split(/\s+at\s+/i).map((part) => part.trim()).filter(Boolean);
  if (commaSplit && COMMA_SPLIT.has(key) && parts.length === 1 && parts[0].includes(',')) {
    const cut = parts[0].lastIndexOf(',');
    parts = [parts[0].slice(0, cut), parts[0].slice(cut + 1)].map((part) => part.trim()).filter(Boolean);
  }
  return { title: parts[0] ?? '', sub: parts.slice(1), ...dated, url: webUrl(linksIn(raw)[0]?.url) };
}

/** The line under a heading: usually the company or school, a place, and the dates. */
function readMeta(raw) {
  const dated = takeDate(plain(raw), { loose: true });
  return { sub: dated.rest.split(/\s+[·|•—–-]\s+|\s*[·|•]\s*/).map((part) => part.trim()).filter(Boolean), ...dated };
}

const looksLikeMeta = (block) => {
  const text = block.lines.join(' ');
  if (block.lines.length > 2 || text.length >= 160) return false;
  return /^\s*(\*(?!\*)|_(?!_))/.test(block.lines[0]) || ANY_DATE_RE.test(text) || /\s[·|•]\s/.test(text);
};

/** Groups a section's blocks into entries: one per sub-heading, or per bold-led line, or per bullet. */
function groupEntries(blocks) {
  const hasHeadings = blocks.some((block) => block.type === 'heading');
  const entries = [];
  const loose = [];
  let current = null;
  const start = (head) => {
    current = { head, meta: null, lines: [] };
    entries.push(current);
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      start(block.text);
    } else if (block.type === 'bullet') {
      if (current) current.lines.push(plain(block.text));
      else loose.push({ head: block.text });
    } else {
      const boldLed = !hasHeadings && /^\s*(\*\*|__)/.test(block.lines[0]);
      if (boldLed) {
        start(block.lines[0]);
        if (block.lines.length > 1) current.lines.push(plain(block.lines.slice(1).join(' ')));
      } else if (current && current.meta === null && current.lines.length === 0 && looksLikeMeta(block)) {
        current.meta = block.lines.join(' ');
      } else if (current) {
        current.lines.push(plain(block.lines.join(' ')));
      } else {
        loose.push({ head: '', lines: [plain(block.lines.join(' '))] });
      }
    }
  }
  // Lines before any entry: a list of bullets is a list of entries, and plain text is one entry's details.
  const looseEntries = loose.filter((item) => item.head).map((item) => ({ head: item.head, meta: null, lines: [] }));
  const looseText = loose.filter((item) => !item.head).flatMap((item) => item.lines);
  if (looseText.length) looseEntries.push({ head: '', meta: null, lines: looseText });
  return [...looseEntries, ...entries];
}

/** What every entry says, whichever section it is in: { title, sub, date, start, end, url, body }. */
function describe(entry, key) {
  const head = readHeading(entry.head, key, { commaSplit: !entry.meta });
  const meta = entry.meta ? readMeta(entry.meta) : { sub: [], date: '', start: '', end: '' };
  return {
    title: head.title,
    sub: [...head.sub, ...meta.sub],
    date: meta.date || head.date,
    start: meta.date ? meta.start : head.start,
    end: meta.date ? meta.end : head.end,
    url: head.url,
    body: entry.lines.join('\n'),
  };
}

// The reverse of what the Markdown export writes for each section.
const FIELDS = {
  experience: (e) => ({ role: e.title, company: e.sub[0], location: e.sub[1], start: e.start, end: e.end, details: e.body }),
  education: (e) => ({ degree: e.title, school: e.sub[0], location: e.sub[1], start: e.start, end: e.end, details: e.body }),
  projects: (e) => ({ name: e.title, url: e.url, details: e.body }),
  research: (e) => ({ title: e.title, institution: e.sub[0], start: e.start, end: e.end, details: e.body }),
  teaching: (e) => ({ course: e.title, institution: e.sub[0], start: e.start, end: e.end, details: e.body }),
  publications: (e) => ({ title: e.title, authors: e.sub[0], venue: e.sub[1], year: e.date, url: e.url }),
  awards: (e) => ({ title: e.title, issuer: e.sub[0], year: e.date }),
  certifications: (e) => ({ name: e.title, issuer: e.sub[0], date: e.date }),
  references: (e) => ({ name: e.title, position: e.sub[0], organization: e.sub[1], contact: e.sub[2] }),
  custom: (e) => ({ title: e.title, sub: e.sub.join(' · '), date: e.date, details: e.body }),
};

const hasText = (entry) => Object.values(entry).some((value) => String(value ?? '').trim());
const clean = (entry) => Object.fromEntries(Object.entries(entry).map(([field, value]) => [field, value ?? '']));

function entriesFor(key, blocks) {
  return groupEntries(blocks)
    .map((entry) => clean(FIELDS[key](describe(entry, key))))
    .filter(hasText);
}

/* ---------- Skills and languages ---------- */

/** The lines of a section's text: each bullet, and each paragraph, once. */
function linesOf(blocks) {
  return blocks.flatMap((block) => {
    if (block.type === 'bullet') return [plain(block.text)];
    if (block.type === 'para') return [plain(block.lines.join(' '))];
    return [plain(block.text)];
  }).filter(Boolean);
}

function skillEntries(blocks) {
  const entries = [];
  const uncategorised = [];
  const add = (text) => {
    const labelled = text.match(/^([^:：]{1,40})[:：]\s*(.+)$/);
    if (labelled) entries.push({ category: labelled[1].trim(), items: labelled[2].trim() });
    else uncategorised.push(text);
  };
  let group = null;
  for (const block of blocks) {
    if (block.type === 'heading') {
      group = { category: plain(block.text), items: [] };
      entries.push(group);
    } else if (group) {
      group.items.push(...linesOf([block]));
    } else {
      linesOf([block]).forEach(add);
    }
  }
  const named = entries.map((entry) => (Array.isArray(entry.items) ? { category: entry.category, items: entry.items.join(', ') } : entry));
  if (uncategorised.length) named.push({ category: '', items: uncategorised.join(', ') });
  return named.filter(hasText);
}

function languageEntries(blocks) {
  const entries = [];
  for (const line of linesOf(blocks)) {
    const parts = line.match(/^(.+?)\s*(?:[–—-]|:)\s*(.+)$/) ?? line.match(/^(.+?)\s*\((.+)\)$/);
    if (parts) entries.push({ name: parts[1].trim(), level: parts[2].trim() });
    else if (line.includes(',')) line.split(',').forEach((name) => name.trim() && entries.push({ name: name.trim(), level: '' }));
    else entries.push({ name: line, level: '' });
  }
  return entries.filter(hasText);
}

/* ---------- The whole document ---------- */

/**
 * Turns Markdown into a resume. `docType` is the document type the person is working in (an imported CV-only section
 * such as Publications switches it to 'cv'). Returns `{ resume, report }`, where `report` says what was recognised.
 * `makeId` exists so that tests can predict the ids of custom sections.
 */
export function parseMarkdownResume(markdown, { docType = 'resume', makeId = newProfileId } = {}) {
  const notes = [];
  let text = String(markdown ?? '');
  if (text.length > MAX_IMPORT_CHARS) {
    text = text.slice(0, MAX_IMPORT_CHARS);
    notes.push('The text was very long, so only the first part was read.');
  }
  const blocks = toBlocks(text, notes);
  if (/!\[[^\]]{0,500}\]\([^)]{0,2000}\)/.test(text)) notes.push('Images weren’t imported. You can add a photo in Personal details.');

  // The first heading is the name, unless it is a section heading, or one of several headings of its level.
  const headings = blocks.filter((block) => block.type === 'heading');
  const first = headings[0];
  const isSection = (heading) => SECTION_BY_TITLE.has(titleKey(heading.text));
  const nameHeading =
    first && !isSection(first) && (headings.filter((h) => h.level === first.level).length === 1 || (first.level === 1 && headings[1] && isSection(headings[1])))
      ? first
      : null;

  const basics = { name: '', title: '', email: '', phone: '', location: '', website: '', linkedin: '', github: '', summary: '' };
  const rest = blocks.filter((block) => block !== nameHeading);
  const sectionLevel = Math.min(...rest.filter((block) => block.type === 'heading').map((block) => block.level), 7);

  const header = [];
  const sections = [];
  for (const block of rest) {
    if (block.type === 'heading' && block.level === sectionLevel) sections.push({ title: block.text, blocks: [] });
    else if (sections.length) sections[sections.length - 1].blocks.push(block);
    else header.push(block);
  }

  if (nameHeading) {
    const [name, ...tagline] = separators(plain(nameHeading.text));
    basics.name = name ?? '';
    if (tagline.length) basics.title = tagline.join(' – ');
  }
  readHeader(
    header.flatMap((block) => (block.type === 'para' ? block.lines : block.type === 'bullet' ? [block.text] : [])),
    basics,
    notes,
  );

  const built = {}; // built-in sections: key -> entries
  const customs = new Map(); // custom sections: normalised title -> { id, title, entries }
  const order = [];
  const ignored = [];
  const place = (key) => {
    if (!order.includes(key)) order.push(key);
  };

  for (const section of sections) {
    const key = SECTION_BY_TITLE.get(titleKey(section.title));
    if (key === 'summary') {
      basics.summary = [basics.summary, ...linesOf(section.blocks)].filter(Boolean).join('\n');
    } else if (key) {
      const entries = key === 'skills' ? skillEntries(section.blocks) : key === 'languages' ? languageEntries(section.blocks) : entriesFor(key, section.blocks);
      if (!entries.length) continue;
      built[key] = [...(built[key] ?? []), ...entries];
      place(key);
    } else {
      const title = plain(section.title);
      const entries = entriesFor('custom', section.blocks);
      if (!title || !entries.length) continue;
      const id = titleKey(title);
      if (customs.has(id)) {
        customs.get(id).entries.push(...entries);
      } else if (customs.size >= MAX_CUSTOM_SECTIONS) {
        ignored.push(title);
      } else {
        customs.set(id, { id: makeId(), title, entries });
        place(customKey(customs.get(id).id));
      }
    }
  }
  if (ignored.length) notes.push(`Only ${MAX_CUSTOM_SECTIONS} custom sections are allowed, so these weren’t imported: ${ignored.join(', ')}.`);

  const toCv = Object.keys(built).some((key) => CV_ONLY.has(key));
  const finalType = toCv ? 'cv' : docType;
  const customSections = [...customs.values()];
  const resume = normalizeResume({
    docType: finalType,
    basics,
    ...built,
    customSections,
    sectionOrder: { [finalType]: order },
  });

  const report = {
    docType: toCv ? 'cv' : null,
    found: {
      name: Boolean(resume.basics.name),
      title: Boolean(resume.basics.title),
      contacts: ['email', 'phone', 'location', 'website', 'linkedin', 'github'].filter((field) => resume.basics[field]).length,
      summary: Boolean(resume.basics.summary),
    },
    sections: [
      ...Object.keys(built).map((key) => ({ label: SECTIONS[key].title, count: resume[key].length })),
      ...resume.customSections.map((custom) => ({ label: custom.title, count: custom.entries.length, custom: true })),
    ],
    ignored,
    notes,
  };
  report.isEmpty = !report.found.name && !report.found.title && !report.found.contacts && !report.found.summary && !report.sections.length;
  return { resume, report };
}
