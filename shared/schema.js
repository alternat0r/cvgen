// Single source of truth for the resume data model. The editor builds its form
// from this, the renderer reads it, and the server uses it to sanitize input.

export const DOC_TYPES = {
  resume: { label: 'Resume', hint: 'Short and targeted: aim for 1–2 pages focused on the role you want.' },
  cv: { label: 'CV', hint: 'Full history: adds research, teaching, publications, awards and references.' },
};

export const TEMPLATE_GROUPS = ['Professional', 'Modern', 'Creative'];

// Each id needs a matching .tpl-<id> block in resume.css. `layout` places the
// narrow column of SIDE_SECTIONS: 'single' has none. `header: 'band'` moves the photo and
// contact details into that column, under a full-width colour band holding the name. `header: 'aside'` does the same
// but puts the name at the top of the main column instead, and the summary joins the side column.
// `bleed: true` lets the design run to the paper's edges (see pageLayoutOf).
export const TEMPLATES = [
  { id: 'classic', label: 'Classic', group: 'Professional', layout: 'single' },
  { id: 'executive', label: 'Executive', group: 'Professional', layout: 'single' },
  { id: 'corporate', label: 'Corporate', group: 'Professional', layout: 'single' },
  { id: 'compact', label: 'Compact', group: 'Professional', layout: 'single' },
  { id: 'academic', label: 'Academic', group: 'Professional', layout: 'single' },
  { id: 'modern', label: 'Modern', group: 'Modern', layout: 'side-right' },
  { id: 'sidebar', label: 'Sidebar', group: 'Modern', layout: 'side-left' },
  { id: 'minimal', label: 'Minimal', group: 'Modern', layout: 'single' },
  { id: 'timeline', label: 'Timeline', group: 'Modern', layout: 'single' },
  { id: 'technical', label: 'Technical', group: 'Modern', layout: 'single' },
  { id: 'elegant', label: 'Elegant', group: 'Modern', layout: 'single' },
  { id: 'bold', label: 'Bold', group: 'Creative', layout: 'single' },
  { id: 'gradient', label: 'Gradient', group: 'Creative', layout: 'single' },
  { id: 'duo', label: 'Duo', group: 'Creative', layout: 'side-left' },
  { id: 'studio', label: 'Studio', group: 'Creative', layout: 'single' },
  { id: 'editorial', label: 'Editorial', group: 'Creative', layout: 'single' },
  { id: 'ribbon', label: 'Ribbon', group: 'Creative', layout: 'single' },
  { id: 'atlas', label: 'Atlas', group: 'Creative', layout: 'side-left', header: 'band', bleed: true },
  { id: 'halo', label: 'Halo', group: 'Creative', layout: 'side-left', header: 'aside', bleed: true },
];

export const ACCENTS = ['#1f4e5f', '#2b4c9b', '#7a2e3a', '#2f6b3f', '#5b3a8c', '#222222'];

// Printable area is the page minus the margins in PAGE_MARGIN_MM.
export const PAPERS = {
  a4: { label: 'A4', css: 'A4', widthMm: 210, heightMm: 297 },
  letter: { label: 'US Letter', css: 'Letter', widthMm: 215.9, heightMm: 279.4 },
};
// The shape the photo is cut to. 'round' is the original look and the default.
export const PHOTO_SHAPES = {
  round: { label: 'Round' },
  rounded: { label: 'Rounded' },
  square: { label: 'Square' },
  portrait: { label: 'Portrait' },
  oval: { label: 'Oval' },
  hexagon: { label: 'Hexagon' },
};
// An optional text watermark, printed over every page. Every value is clamped here, so nothing else needs to check.
export const WATERMARK_FONTS = {
  sans: { label: 'Sans-serif', css: 'Arial, Helvetica, sans-serif' },
  serif: { label: 'Serif', css: 'Georgia, Times New Roman, serif' },
  mono: { label: 'Monospace', css: 'Courier New, monospace' },
};
export const WATERMARK_LAYOUTS = { center: { label: 'Centred' }, tile: { label: 'Tiled' } };
export const WATERMARK_DEFAULTS = {
  enabled: false,
  text: 'DRAFT',
  layout: 'center',
  font: 'sans',
  bold: true,
  italic: false,
  color: '#888888',
  size: 72, // pt
  opacity: 15, // percent
  rotation: -35, // degrees
  spacing: 5, // letter spacing, in hundredths of the font size
  offsetX: 0, // percent of the page width, centred layout only
  offsetY: 0, // percent of the page height, centred layout only
  gap: 60, // space between repeats as a percent of the font size, tiled layout only
};
export const WATERMARK_RANGES = {
  size: { min: 10, max: 200, unit: 'pt', label: 'Size' },
  opacity: { min: 2, max: 80, unit: '%', label: 'Opacity' },
  rotation: { min: -90, max: 90, unit: '°', label: 'Rotation' },
  spacing: { min: 0, max: 50, unit: '', label: 'Letter spacing' },
  offsetX: { min: -50, max: 50, unit: '%', label: 'Across' },
  offsetY: { min: -50, max: 50, unit: '%', label: 'Down' },
  gap: { min: 0, max: 200, unit: '%', label: 'Space between' },
};
export const WATERMARK_MAX_TEXT = 60;

export function normalizeWatermark(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const d = WATERMARK_DEFAULTS;
  const number = (key) => {
    const { min, max } = WATERMARK_RANGES[key];
    const raw = src[key];
    const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN;
    return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : d[key];
  };
  const text = typeof src.text === 'string'
    ? src.text.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, WATERMARK_MAX_TEXT)
    : d.text;
  return {
    enabled: src.enabled === true,
    text,
    layout: Object.hasOwn(WATERMARK_LAYOUTS, src.layout) ? src.layout : d.layout,
    font: Object.hasOwn(WATERMARK_FONTS, src.font) ? src.font : d.font,
    bold: typeof src.bold === 'boolean' ? src.bold : d.bold,
    italic: typeof src.italic === 'boolean' ? src.italic : d.italic,
    color: typeof src.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(src.color) ? src.color.toLowerCase() : d.color,
    size: number('size'),
    opacity: number('opacity'),
    rotation: number('rotation'),
    spacing: number('spacing'),
    offsetX: number('offsetX'),
    offsetY: number('offsetY'),
    gap: number('gap'),
  };
}

export const PAGE_MARGIN_MM = { y: 15, x: 17 };
// A full-bleed template (`bleed: true`) paints to the paper's edges, so the printer margin is zero. Its content
// is padded instead, and that padding repeats on every page, so text keeps this distance from the top and bottom.
export const BLEED_PAD_MM = { y: 12 };

/** The page margin a template prints with, and the top and bottom padding its content keeps. */
export function pageLayoutOf(templateId) {
  const bleed = Boolean(TEMPLATES.find((t) => t.id === templateId)?.bleed);
  return bleed
    ? { bleed, printMarginMm: { x: 0, y: 0 }, padYMm: BLEED_PAD_MM.y }
    : { bleed, printMarginMm: PAGE_MARGIN_MM, padYMm: PAGE_MARGIN_MM.y };
}

const field = (key, label, opts = {}) => ({ key, label, type: 'text', max: 200, ...opts });
const details = (label = 'Details', placeholder = 'One point per line') =>
  field('details', label, { type: 'textarea', max: 4000, wide: true, placeholder });
const start = () => field('start', 'Start', { max: 40, placeholder: 'Jan 2022' });
const end = () => field('end', 'End', { max: 40, placeholder: 'Present' });

export const BASICS_FIELDS = [
  field('name', 'Full name', { autocomplete: 'name' }),
  field('title', 'Professional title', { placeholder: 'Senior Product Designer' }),
  field('email', 'Email', { inputType: 'email', autocomplete: 'email' }),
  field('phone', 'Phone', { inputType: 'tel', autocomplete: 'tel' }),
  field('location', 'Location', { placeholder: 'City, Country' }),
  field('website', 'Website', { inputType: 'url', placeholder: 'yoursite.com' }),
  field('linkedin', 'LinkedIn', { inputType: 'url', placeholder: 'linkedin.com/in/you' }),
  field('github', 'GitHub', { inputType: 'url', placeholder: 'github.com/you' }),
  field('summary', 'Summary', {
    type: 'textarea',
    max: 2000,
    wide: true,
    placeholder: 'Two or three sentences on what you do and what you are looking for.',
  }),
];

export const SECTIONS = {
  experience: {
    title: 'Experience',
    add: 'Add position',
    label: 'role',
    fields: [
      field('role', 'Job title'),
      field('company', 'Company'),
      start(),
      end(),
      field('location', 'Location', { wide: true }),
      details('Achievements', 'One achievement per line. Numbers help: “Cut build time by 40%”.'),
    ],
  },
  education: {
    title: 'Education',
    add: 'Add education',
    label: 'degree',
    fields: [
      field('degree', 'Degree or qualification'),
      field('school', 'School'),
      start(),
      end(),
      field('location', 'Location', { wide: true }),
      details(),
    ],
  },
  projects: {
    title: 'Projects',
    add: 'Add project',
    label: 'name',
    fields: [
      field('name', 'Project name'),
      field('url', 'Link', { inputType: 'url' }),
      details('Description'),
    ],
  },
  research: {
    title: 'Research',
    add: 'Add research position',
    label: 'title',
    fields: [
      field('title', 'Title or topic'),
      field('institution', 'Institution'),
      start(),
      end(),
      details(),
    ],
  },
  teaching: {
    title: 'Teaching',
    add: 'Add teaching position',
    label: 'course',
    fields: [
      field('course', 'Course or role'),
      field('institution', 'Institution'),
      start(),
      end(),
      details(),
    ],
  },
  publications: {
    title: 'Publications',
    add: 'Add publication',
    label: 'title',
    fields: [
      field('title', 'Title', { wide: true, max: 400 }),
      field('authors', 'Authors', { wide: true, max: 400 }),
      field('venue', 'Journal or conference'),
      field('year', 'Year', { max: 20 }),
      field('url', 'Link or DOI URL', { inputType: 'url', wide: true }),
    ],
  },
  awards: {
    title: 'Awards',
    add: 'Add award',
    label: 'title',
    fields: [field('title', 'Award'), field('issuer', 'Awarded by'), field('year', 'Year', { max: 20 })],
  },
  certifications: {
    title: 'Certifications',
    add: 'Add certification',
    label: 'name',
    fields: [field('name', 'Certification'), field('issuer', 'Issuer'), field('date', 'Date', { max: 40 })],
  },
  skills: {
    title: 'Skills',
    add: 'Add skill group',
    label: 'category',
    fields: [
      field('category', 'Group', { placeholder: 'Languages' }),
      field('items', 'Skills', { max: 600, placeholder: 'TypeScript, Go, SQL' }),
    ],
  },
  languages: {
    title: 'Languages',
    add: 'Add language',
    label: 'name',
    fields: [field('name', 'Language'), field('level', 'Level', { placeholder: 'Fluent' })],
  },
  references: {
    title: 'References',
    add: 'Add reference',
    label: 'name',
    fields: [
      field('name', 'Name'),
      field('position', 'Position'),
      field('organization', 'Organization'),
      field('contact', 'Email or phone'),
    ],
  },
};

// Which sections each document type shows, in display order. Switching type
// never deletes data; sections outside the list are simply hidden.
export const SECTION_ORDER = {
  resume: ['experience', 'projects', 'skills', 'education', 'certifications', 'languages'],
  cv: [
    'education',
    'experience',
    'research',
    'teaching',
    'publications',
    'awards',
    'certifications',
    'skills',
    'languages',
    'references',
  ],
};

// Sections the person makes themselves ("Achievements", "Volunteering"...). Each has a title and a list of entries
// that share these fields. They follow the built-in sections, in the main column, in every template.
export const MAX_CUSTOM_SECTIONS = 5;
export const MAX_CUSTOM_TITLE = 60;
export const CUSTOM_SECTION = {
  add: 'Add entry',
  label: 'title',
  fields: [
    field('title', 'Heading', { wide: true, placeholder: 'Employee of the Year' }),
    field('sub', 'Subheading', { placeholder: 'Organisation or place' }),
    field('date', 'Date', { max: 40, placeholder: '2024' }),
    details('Details'),
  ],
};

// A section's place in an order list: a built-in section by its key ('experience'), a custom one as 'custom:<id>'.
export const CUSTOM_KEY_PREFIX = 'custom:';
export const customKey = (id) => `${CUSTOM_KEY_PREFIX}${id}`;
export const isCustomKey = (key) => key.startsWith(CUSTOM_KEY_PREFIX);

/**
 * The order the sections of a document type are shown in: the person's saved order first, then anything they
 * haven't placed yet (a section added later, say) in its default place. A resume that has never been reordered
 * therefore keeps the standard order, with custom sections last.
 */
export function effectiveSectionOrder(resume, docType = resume.docType) {
  const available = [...SECTION_ORDER[docType], ...resume.customSections.map((custom) => customKey(custom.id))];
  const placed = (resume.sectionOrder?.[docType] ?? []).filter((key, i, all) => available.includes(key) && all.indexOf(key) === i);
  return [...placed, ...available.filter((key) => !placed.includes(key))];
}

// Sections placed in the narrow column of two-column templates.
export const SIDE_SECTIONS = new Set(['skills', 'languages', 'certifications', 'awards']);

const MAX_ENTRIES = 50;
const MAX_PHOTO_CHARS = 1_500_000;
const PHOTO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const ACCENT_RE = /^#[0-9a-fA-F]{6}$/;

function cleanFields(fields, input) {
  const out = {};
  for (const f of fields) {
    const value = input?.[f.key];
    out[f.key] = typeof value === 'string' ? value.slice(0, f.max) : '';
  }
  return out;
}

export function emptyEntry(sectionKey) {
  return cleanFields(SECTIONS[sectionKey].fields, {});
}

/**
 * Builds a valid resume from untrusted input. Only known keys survive, strings
 * are length-limited and enums fall back to defaults, so the output is safe to
 * store. It is not safe to print as HTML without the renderer's escaping.
 */
export function normalizeResume(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const settings = src.settings && typeof src.settings === 'object' ? src.settings : {};

  const photo =
    typeof src.basics?.photo === 'string' &&
    src.basics.photo.length <= MAX_PHOTO_CHARS &&
    PHOTO_RE.test(src.basics.photo)
      ? src.basics.photo
      : '';

  const resume = {
    docType: Object.hasOwn(DOC_TYPES, src.docType) ? src.docType : 'resume',
    settings: {
      template: TEMPLATES.some((t) => t.id === settings.template) ? settings.template : 'classic',
      accent: typeof settings.accent === 'string' && ACCENT_RE.test(settings.accent) ? settings.accent : ACCENTS[0],
      paper: Object.hasOwn(PAPERS, settings.paper) ? settings.paper : 'a4',
      photoShape: Object.hasOwn(PHOTO_SHAPES, settings.photoShape) ? settings.photoShape : 'round',
      watermark: normalizeWatermark(settings.watermark),
    },
    basics: { ...cleanFields(BASICS_FIELDS, src.basics), photo },
  };

  for (const [key, section] of Object.entries(SECTIONS)) {
    const entries = Array.isArray(src[key]) ? src[key].slice(0, MAX_ENTRIES) : [];
    resume[key] = entries.map((entry) => cleanFields(section.fields, entry));
  }

  // Ids keep a section recognisable as it's edited and moved. One that's missing or repeated gets a fixed
  // replacement, so cleaning the same input twice gives the same result.
  const seenIds = new Set();
  const customs = Array.isArray(src.customSections) ? src.customSections.slice(0, MAX_CUSTOM_SECTIONS) : [];
  resume.customSections = customs.map((item, index) => {
    const custom = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
    let id = typeof custom.id === 'string' && PROFILE_ID_RE.test(custom.id) ? custom.id : `s${index}`;
    for (let n = 1; seenIds.has(id); n++) id = `s${index}n${n}`;
    seenIds.add(id);
    const entries = Array.isArray(custom.entries) ? custom.entries.slice(0, MAX_ENTRIES) : [];
    return {
      id,
      title: typeof custom.title === 'string' ? custom.title.slice(0, MAX_CUSTOM_TITLE) : '',
      entries: entries.map((entry) => cleanFields(CUSTOM_SECTION.fields, entry)),
    };
  });

  // A saved order for each document type. Keys that no longer exist (a deleted custom section) or don't belong to the
  // type are dropped, and each appears once. An empty list means the standard order.
  resume.sectionOrder = Object.fromEntries(
    Object.keys(DOC_TYPES).map((type) => {
      const saved = Array.isArray(src.sectionOrder?.[type]) ? src.sectionOrder[type] : [];
      const available = new Set([...SECTION_ORDER[type], ...resume.customSections.map((custom) => customKey(custom.id))]);
      return [type, saved.filter((key, i) => typeof key === 'string' && available.has(key) && saved.indexOf(key) === i)];
    }),
  );
  return resume;
}

export function emptyCustomSection() {
  return { id: newProfileId(), title: '', entries: [] };
}

export function emptyResume() {
  return normalizeResume({});
}

/* ---------- Profiles ---------- */

// A profile is one named document (say "Backend roles" or "Academic CV"). Someone's
// profiles travel together as a workspace, which is what an account saves.
export const MAX_PROFILES = 20;
export const MAIN_PROFILE_ID = 'main'; // the first profile, and the one a pre-profiles draft becomes
export const PROFILE_ID_RE = /^[a-z0-9]{1,24}$/;
export const SHARED_ID_RE = /^[a-f0-9]{24}$/; // what the server calls a shared profile
export const MAX_COLLABORATORS = 5; // people besides the owner, counting invitations not yet answered
const MAX_PROFILE_NAME = 60;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function newProfileId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join('');
}

const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

/**
 * Builds a valid workspace, `{ profiles: [{ id, name, resume }], favoriteTemplates: [id] }`, from untrusted input.
 * Favorite templates are the person's own starred ones: known ids only, each once, in the order they were starred.
 * A lone resume (what drafts were before profiles existed) becomes the main profile.
 * Which profile is open is each device's own choice, so it isn't part of this.
 */
export function normalizeWorkspace(input) {
  const src = isObject(input) ? input : {};
  const items = Array.isArray(src.profiles) ? src.profiles.slice(0, MAX_PROFILES) : [{ id: MAIN_PROFILE_ID, resume: src }];
  const seen = new Set();
  const seenShared = new Set();
  const profiles = [];
  for (const item of items) {
    const profile = isObject(item) ? item : {};
    let id = typeof profile.id === 'string' && PROFILE_ID_RE.test(profile.id) && !seen.has(profile.id) ? profile.id : null;
    while (!id || seen.has(id)) id = newProfileId();
    seen.add(id);
    // A profile that several people edit is kept in one place on the server. The workspace only points at it (`sharedId`),
    // and one workspace points at each shared profile once.
    const sharedId = typeof profile.sharedId === 'string' && SHARED_ID_RE.test(profile.sharedId) && !seenShared.has(profile.sharedId) ? profile.sharedId : null;
    if (sharedId) seenShared.add(sharedId);
    profiles.push({
      id,
      name: typeof profile.name === 'string' ? profile.name.slice(0, MAX_PROFILE_NAME).trim() : '',
      resume: normalizeResume(profile.resume),
      ...(sharedId ? { sharedId } : {}),
    });
  }
  if (!profiles.length) profiles.push({ id: MAIN_PROFILE_ID, name: '', resume: emptyResume() });
  const known = new Set(TEMPLATES.map((t) => t.id));
  const favoriteTemplates = [...new Set(Array.isArray(src.favoriteTemplates) ? src.favoriteTemplates : [])].filter((id) => known.has(id));
  return { profiles, favoriteTemplates };
}
