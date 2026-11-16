// Turns a normalized resume into HTML. Runs in the browser (live preview) and on
// the server (public page and PDF), so all three stay identical.
//
// Every user value must pass through esc() or safeUrl(): public pages and the PDF
// renderer both consume this output.

import { DOC_TYPES, PAPERS, SECTIONS, SIDE_SECTIONS, TEMPLATES, WATERMARK_FONTS, customKey, effectiveSectionOrder, isCustomKey, pageLayoutOf } from './schema.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Returns a normalized http(s) URL, or '' for anything else (javascript:, data:, ...). */
export function safeUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

const has = (value) => String(value ?? '').trim() !== '';
const join = (parts, sep = ' · ') => parts.filter(has).map((p) => p.trim()).join(sep);
const range = (from, to) => join([from, to], ' – ');

function link(url, text) {
  const href = safeUrl(url);
  const label = has(text) ? text.trim() : String(url ?? '').trim();
  return href ? `<a href="${esc(href)}">${esc(label)}</a>` : esc(label);
}

function emailLink(email) {
  const value = email.trim();
  return /^[^\s<>"']+@[^\s<>"']+$/.test(value) ? `<a href="mailto:${esc(value)}">${esc(value)}</a>` : esc(value);
}

function phoneLink(phone) {
  const digits = phone.replace(/[^\d+]/g, '');
  return digits ? `<a href="tel:${esc(digits)}">${esc(phone.trim())}</a>` : esc(phone.trim());
}

/** Several lines (or a leading bullet) become a list; a single plain line stays a paragraph. */
function richText(text) {
  if (!has(text)) return '';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && !/^[-•*]\s/.test(lines[0])) return `<p>${esc(lines[0])}</p>`;
  return `<ul>${lines.map((l) => `<li>${esc(l.replace(/^[-•*]\s*/, ''))}</li>`).join('')}</ul>`;
}

function entry({ title, titleHtml, sub, date, body }) {
  const heading = titleHtml ?? esc(title ?? '');
  const subline = has(sub) ? `<p class="entry-sub">${esc(sub)}</p>` : '';
  const dateline = has(date) ? `<span class="entry-date">${esc(date)}</span>` : '';
  return `<div class="entry"><div class="entry-head"><h3>${heading}</h3>${dateline}</div>${subline}${richText(body)}</div>`;
}

const VIEWS = {
  experience: (e) =>
    entry({ title: e.role || e.company, sub: join([e.role ? e.company : '', e.location]), date: range(e.start, e.end), body: e.details }),
  education: (e) =>
    entry({ title: e.degree || e.school, sub: join([e.degree ? e.school : '', e.location]), date: range(e.start, e.end), body: e.details }),
  projects: (e) => entry({ titleHtml: has(e.name) ? link(e.url, e.name) : link(e.url), body: e.details }),
  research: (e) =>
    entry({ title: e.title || e.institution, sub: e.title ? e.institution : '', date: range(e.start, e.end), body: e.details }),
  teaching: (e) =>
    entry({ title: e.course || e.institution, sub: e.course ? e.institution : '', date: range(e.start, e.end), body: e.details }),
  publications: (e) =>
    entry({ titleHtml: has(e.title) ? link(e.url, e.title) : link(e.url), sub: join([e.authors, e.venue]), date: e.year }),
  awards: (e) => entry({ title: e.title, sub: e.issuer, date: e.year }),
  certifications: (e) => entry({ title: e.name, sub: e.issuer, date: e.date }),
  skills: (e) => {
    const label = has(e.category) ? `<strong>${esc(e.category.trim())}</strong> ` : '';
    return `<p class="skill">${label}${esc((e.items ?? '').trim())}</p>`;
  },
  languages: (e) => `<p class="skill">${join([esc(e.name), esc(e.level)], ' – ')}</p>`,
  references: (e) =>
    entry({ title: e.name, sub: join([e.position, e.organization, e.contact]) }),
};

function renderSection(key, resume) {
  const entries = resume[key].filter((item) => Object.values(item).some(has));
  if (!entries.length) return '';
  return `<section class="sec sec-${key}"><h2>${esc(SECTIONS[key].title)}</h2>${entries.map(VIEWS[key]).join('')}</section>`;
}

function contactItems(basics) {
  return [
    has(basics.email) && ['email', emailLink(basics.email)],
    has(basics.phone) && ['phone', phoneLink(basics.phone)],
    has(basics.location) && ['location', esc(basics.location.trim())],
    has(basics.website) && ['website', link(basics.website)],
    has(basics.linkedin) && ['linkedin', link(basics.linkedin)],
    has(basics.github) && ['github', link(basics.github)],
  ].filter(Boolean);
}

const contactList = (items) =>
  `<ul class="contacts">${items.map(([kind, html]) => `<li class="c-${kind}">${html}</li>`).join('')}</ul>`;

// The photo is validated by normalizeResume as a png/jpeg/webp data URL.
const photoImage = (basics) => (basics.photo ? `<img class="photo" src="${esc(basics.photo)}" alt="">` : '');

/** The band layout keeps the photo and contacts in the side column, so the header is only the name. */
function renderBandHeader(basics, placeholder) {
  const name = has(basics.name)
    ? `<h1>${esc(basics.name.trim())}</h1>`
    : placeholder
      ? '<h1 class="placeholder">Your name</h1>'
      : '';
  const title = has(basics.title) ? `<p class="headline">${esc(basics.title.trim())}</p>` : '';
  return `<header class="head"><div class="head-text">${name}${title}</div></header>`;
}

/** The person's own sections. One with no entries is left out, and so is an entry with nothing in it. */
function renderCustomSection(custom) {
  const entries = custom.entries.filter((item) => Object.values(item).some(has));
  if (!entries.length) return '';
  const title = has(custom.title) ? custom.title.trim() : 'Additional';
  const views = entries.map((e) => entry({ title: e.title, sub: e.sub, date: e.date, body: e.details }));
  return `<section class="sec sec-custom"><h2>${esc(title)}</h2>${views.join('')}</section>`;
}

function renderHeader(basics, placeholder) {
  const name = has(basics.name)
    ? `<h1>${esc(basics.name.trim())}</h1>`
    : placeholder
      ? '<h1 class="placeholder">Your name</h1>'
      : '';
  const contacts = contactItems(basics);
  return `<header class="head">${photoImage(basics)}<div class="head-text">${name}${
    has(basics.title) ? `<p class="headline">${esc(basics.title.trim())}</p>` : ''
  }${contacts.length ? contactList(contacts) : ''}</div></header>`;
}

/** Whichever of white or near-black is more readable on the accent colour, which can be any custom colour. */
export function onAccent(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.0603 ? '#fff' : '#1d1d1f';
}

/**
 * The watermark, or '' if there is none. Centred, it is one line of text placed over the page. Tiled, it is a picture
 * of one repeat (an SVG, kept in the page itself so that nothing is fetched) laid over the page as a pattern; the
 * repeat is made large enough for the turned text, plus the chosen space between repeats.
 * Every value comes from normalizeWatermark, and the text is escaped.
 */
export function watermarkMarkup(wm) {
  if (!wm?.enabled || !String(wm.text ?? '').trim()) return '';
  const font = WATERMARK_FONTS[wm.font] ?? WATERMARK_FONTS.sans;
  const weight = wm.bold ? 700 : 400;
  const style = wm.italic ? 'italic' : 'normal';
  if (wm.layout !== 'tile') {
    const vars = `--wm-size:${wm.size}pt;--wm-color:${esc(wm.color)};--wm-opacity:${wm.opacity / 100};--wm-rotate:${wm.rotation}deg;--wm-x:${wm.offsetX}%;--wm-y:${wm.offsetY}%;--wm-spacing:${wm.spacing / 100}em;--wm-font:${esc(font.css)};--wm-weight:${weight};--wm-style:${style}`;
    return `<div class="watermark" aria-hidden="true" style="${vars}"><span>${esc(wm.text)}</span></div>`;
  }
  const size = (wm.size * 4) / 3; // pt to CSS px
  const chars = [...wm.text].length;
  const length = chars * size * (wm.bold ? 0.7 : 0.64) + chars * size * (wm.spacing / 100);
  const angle = (wm.rotation * Math.PI) / 180;
  const gap = (size * wm.gap) / 100;
  const clamp = (n) => Math.min(4000, Math.max(24, Math.ceil(n)));
  const width = clamp(length * Math.abs(Math.cos(angle)) + size * 1.2 * Math.abs(Math.sin(angle)) + gap);
  const height = clamp(length * Math.abs(Math.sin(angle)) + size * 1.2 * Math.abs(Math.cos(angle)) + gap);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" dominant-baseline="central" transform="rotate(${wm.rotation} ${width / 2} ${height / 2})" ` +
    `font-family="${esc(font.css)}" font-size="${size.toFixed(1)}" font-weight="${weight}" font-style="${style}" letter-spacing="${(size * wm.spacing / 100).toFixed(2)}" ` +
    `fill="${esc(wm.color)}" fill-opacity="${wm.opacity / 100}">${esc(wm.text)}</text></svg>`;
  const url = `data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}`;
  return `<div class="watermark wm-tile" aria-hidden="true" style="background-image:url('${url}');background-size:${width}px ${height}px"></div>`;
}

/** The resume itself, without <html>/<head>. Expects a normalized resume. */
/** `branding` adds a small "Made with CV Gen" line at the end, which free plans carry. */
export function renderResumeBody(resume, { placeholder = false, branding = false } = {}) {
  const { docType, settings, basics } = resume;
  const summary = has(basics.summary)
    ? `<section class="sec sec-summary"><h2>${docType === 'cv' ? 'Profile' : 'Summary'}</h2>${richText(basics.summary)}</section>`
    : '';
  // The person's order, which can put their own sections between the built-in ones.
  const order = effectiveSectionOrder(resume);
  const customs = new Map(resume.customSections.map((custom) => [customKey(custom.id), custom]));
  const render = (keys) => keys.map((key) => (isCustomKey(key) ? renderCustomSection(customs.get(key)) : renderSection(key, resume))).join('');

  const template = TEMPLATES.find((t) => t.id === settings.template);
  const aside = template.header === 'aside'; // the name heads the main column; the summary sits in the side column
  const band = template.header === 'band' || aside;
  const brand = branding ? '<p class="made-with">Made with CV Gen</p>' : '';
  let content;
  if (template.layout !== 'single') {
    const contacts = contactItems(basics);
    const intro = band ? photoImage(basics) + (aside ? summary : '') + (contacts.length ? `<section class="sec sec-contact"><h2>Contact</h2>${contactList(contacts)}</section>` : '') : '';
    const sideSections = render(order.filter((key) => SIDE_SECTIONS.has(key)));
    const side = sideSections || intro ? intro + sideSections : '';
    const main = (aside ? renderBandHeader(basics, placeholder) : '') + (aside ? '' : summary) + render(order.filter((key) => !SIDE_SECTIONS.has(key))) + (band ? brand : '');
    content = side || band
      ? `<div class="cols"><div class="col-main">${main}</div><aside class="col-side">${side}</aside></div>`
      : main;
  } else {
    content = summary + render(order);
  }
  if (!band) content += brand;

  const paper = PAPERS[settings.paper];
  const watermark = watermarkMarkup(settings.watermark);
  return `<main class="sheet tpl-${settings.template}${band && basics.photo ? ' has-photo' : ''} photo-${settings.photoShape}${watermark ? ' has-watermark' : ''}" style="--accent:${esc(settings.accent)};--on-accent:${onAccent(settings.accent)};--page-w:${paper.widthMm}mm;--page-h:${paper.heightMm}mm;--pad-y:${pageLayoutOf(settings.template).padYMm}mm">${aside ? '' : band ? renderBandHeader(basics, placeholder) : renderHeader(basics, placeholder)}${content}${watermark}</main>`;
}

export function documentTitle(resume) {
  const type = DOC_TYPES[resume.docType].label;
  return has(resume.basics.name) ? `${resume.basics.name.trim()} – ${type}` : type;
}

/** A complete HTML document. `before` is trusted markup placed ahead of the resume. */
export function renderResumeDocument(resume, { css, before = '', placeholder = false, bodyClass = '', branding = false } = {}) {
  const paper = PAPERS[resume.settings.paper];
  const { printMarginMm } = pageLayoutOf(resume.settings.template);
  const page = `@page{size:${paper.css};margin:${printMarginMm.y}mm ${printMarginMm.x}mm}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
<title>${esc(documentTitle(resume))}</title>
<style>${page}
${css}</style>
</head>
<body class="${esc(bodyClass)}">${before}${renderResumeBody(resume, { placeholder, branding })}</body>
</html>`;
}
