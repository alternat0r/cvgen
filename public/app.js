import {
  ACCENTS,
  BASICS_FIELDS,
  CUSTOM_SECTION,
  customKey,
  DOC_TYPES,
  MAIN_PROFILE_ID,
  MAX_COLLABORATORS,
  MAX_CUSTOM_SECTIONS,
  MAX_PROFILES,
  PAPERS,
  PHOTO_SHAPES,
  WATERMARK_DEFAULTS,
  WATERMARK_FONTS,
  WATERMARK_LAYOUTS,
  WATERMARK_MAX_TEXT,
  WATERMARK_RANGES,
  SECTIONS,
  TEMPLATE_GROUPS,
  TEMPLATES,
  emptyCustomSection,
  effectiveSectionOrder,
  emptyEntry,
  emptyResume,
  isCustomKey,
  newProfileId,
  normalizeResume,
  normalizeWorkspace,
  pageLayoutOf,
} from '/shared/schema.js';
import { documentTitle, renderResumeBody, renderResumeDocument } from '/shared/render.js';
import { mergeDocuments } from '/shared/merge.js';
import { EXAMPLE } from '/example.js';
import { decideMerge } from '/sync.js';
import { exportFileName, toMarkdown, toPlainText } from '/shared/export.js';
import { MAX_IMPORT_CHARS, parseMarkdownResume } from '/shared/import.js';
import { slugProblem, slugify } from '/shared/slug.js';
import { encodePasswordHeader, passwordProblem, suggestPassword } from '/shared/linkPassword.js';
import { PLANS, isPremiumTemplate } from '/shared/plans.js';

const WORKSPACE_KEY = 'cvgen.workspace.v2';
// Before profiles existed there was one draft and one link. They become the main profile.
const OLD_DRAFT_KEY = 'cvgen.draft.v1';
const OLD_LINK_KEY = 'cvgen.link.v1';
const SYNC_KEY = 'cvgen.sync.v1';
const SYNC_DELAY_MS = 1500;
const SYNC_RETRY_MS = 15_000;
const PX_PER_MM = 96 / 25.4;
// Set in the GitHub Pages build (scripts/build-static.mjs) to the version. There is no server: no accounts, links or
// payments, so everything is unlocked and the browser's print dialog makes the PDF.
const STATIC = document.documentElement.dataset.static;

const $ = (id) => document.getElementById(id);

/** Builds DOM from data. User text only ever goes in through textContent or .value. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list' && key !== 'form') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/* ---------- State and persistence ---------- */

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function freshResume() {
  return emptyResume(); // A4 unless the person picks another size
}

/**
 * What this browser remembers about a profile that several people edit: which version it last agreed with the server
 * (`revision`, and `base`, kept only while there are edits the server hasn't seen) and who is on it.
 */
function readSharedMeta(raw, id) {
  const text = (value, max = 120) => (typeof value === 'string' ? value.slice(0, max) : '');
  const meta = raw && typeof raw === 'object' && raw.id === id ? raw : {};
  return {
    id,
    role: meta.role === 'owner' ? 'owner' : 'editor',
    revision: Number.isInteger(meta.revision) && meta.revision > 0 ? meta.revision : 0,
    ownerName: text(meta.ownerName),
    ownerEmail: text(meta.ownerEmail, 254),
    updatedBy: text(meta.updatedBy),
    updatedAt: text(meta.updatedAt, 40),
    members: Array.isArray(meta.members) ? meta.members.slice(0, 20).map((m) => ({ id: text(m?.id, 64), name: text(m?.name), email: text(m?.email, 254) })) : [],
    invites: Array.isArray(meta.invites) ? meta.invites.slice(0, 20).map((i) => ({ id: text(i?.id, 64), email: text(i?.email, 254) })) : [],
    dirty: meta.dirty === true && typeof meta.base === 'string',
    base: typeof meta.base === 'string' && meta.dirty === true ? meta.base : null,
  };
}

/**
 * Everything this browser holds: the profiles, which one is open, and each profile's
 * link. A link is { slug, publishedJson, editToken? }. Links in an account need no token.
 */
function loadWorkspace() {
  const saved = readJson(WORKSPACE_KEY);
  if (saved && Array.isArray(saved.profiles)) {
    const { profiles, favoriteTemplates } = normalizeWorkspace(saved);
    const byId = new Map(saved.profiles.map((p) => [p?.id, p]));
    for (const profile of profiles) {
      const link = byId.get(profile.id)?.link;
      profile.link = link && typeof link.slug === 'string' ? link : null;
      profile.shared = profile.sharedId ? readSharedMeta(byId.get(profile.id)?.shared, profile.sharedId) : null;
    }
    return { profiles, favorites: favoriteTemplates, activeId: profiles.some((p) => p.id === saved.activeId) ? saved.activeId : profiles[0].id };
  }
  const oldDraft = readJson(OLD_DRAFT_KEY);
  const oldLink = readJson(OLD_LINK_KEY);
  return {
    profiles: [
      {
        id: MAIN_PROFILE_ID,
        name: '',
        resume: oldDraft ? normalizeResume(oldDraft) : freshResume(),
        link: oldLink && typeof oldLink.slug === 'string' ? oldLink : null,
      },
    ],
    favorites: [],
    activeId: MAIN_PROFILE_ID,
  };
}

let profiles;
let activeId;
let favorites; // the template ids this person has starred
({ profiles, activeId, favorites } = loadWorkspace());
const activeProfile = () => profiles.find((p) => p.id === activeId);
let resume = activeProfile().resume; // always the open profile's document
let link = activeProfile().link; // and its link
const openCards = new Set(['basics']);

let account = null; // { id, email, name, plan, planExpiresAt } while signed in
let upgradeUrl = null; // where “Upgrade” leads, if Premium is sold somewhere other than here
let payments = null; // { price } when Premium can be bought in the editor (through Stripe)
// What the current plan includes. The server enforces all of it, so this only decides what to show.
const plan = () => (STATIC ? PLANS.premium : (PLANS[account?.plan] ?? PLANS.free));
let serverLinks = []; // every link the account owns
let otherLinks = []; // the ones that belong to no profile here
let sync = readJson(SYNC_KEY); // { userId, revision, dirty }: this browser's last save to an account
let invitations = []; // invitations to edit someone else's profile, waiting for an answer
const shownInvitations = new Set(); // invitations already put in front of this person

const profileLabel = (profile) => profile.name.trim() || profile.resume.basics.name.trim() || 'Untitled profile';

function selectProfile(id) {
  activeId = id;
  resume = activeProfile().resume;
  link = activeProfile().link;
}

function setResume(next) {
  activeProfile().resume = next;
  resume = next;
}

function setLinkOf(profile, value) {
  profile.link = value;
  if (profile.id === activeId) link = value;
}

const setStatus = (text) => {
  $('save-state').textContent = text;
};

let saveTimer;
let savePending = false;
function writeDraft(failure = 'Couldn’t save your draft in this browser. Storage may be full; try a smaller photo or fewer profiles.') {
  clearTimeout(saveTimer);
  savePending = false;
  try {
    const storable = (p) => (p.shared ? { ...p, shared: { ...p.shared, base: p.shared.dirty ? p.shared.base : null } } : p);
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ activeId, profiles: profiles.map(storable), favoriteTemplates: favorites }));
    localStorage.removeItem(OLD_DRAFT_KEY);
    localStorage.removeItem(OLD_LINK_KEY);
    if (!account) setStatus('Saved in this browser');
  } catch {
    setStatus('');
    toast(failure);
  }
}

function persist() {
  clearTimeout(saveTimer);
  savePending = true;
  saveTimer = setTimeout(writeDraft, 300);
}

function saveSyncRecord() {
  try {
    if (sync) localStorage.setItem(SYNC_KEY, JSON.stringify(sync));
    else localStorage.removeItem(SYNC_KEY);
  } catch {
    // Without the record, the next sign-in asks which version to keep. Nothing is lost.
  }
}

function saveLink() {
  writeDraft('Couldn’t save your link details in this browser, so you may not be able to edit the link later.');
}

/** Call after any data change. */
function changed() {
  persist();
  schedulePreview();
  lastEditAt = Date.now();
  const open = activeProfile();
  if (open?.shared && JSON.stringify(sharedDoc(open)) !== (open.shared.base ?? '')) {
    open.shared.dirty = true;
    if (open.shared.base === null) open.shared.base = JSON.stringify(sharedDoc(open));
    if (account) {
      setStatus('Saving…');
      scheduleSharedPush(open);
    }
  }
  // Edits to a shared profile live on the server's copy of it. The account draft only holds a pointer, so it is only
  // saved when something in it changed (another profile, a favourite).
  if (open?.shared && draftJson() === lastDraftJson) return;
  // Also while a session has expired, so that the next sign-in can't discard these edits.
  if (sync && !sync.dirty) {
    sync.dirty = true;
    saveSyncRecord();
  }
  if (account) {
    setStatus('Saving…');
    scheduleSync(SYNC_DELAY_MS);
  }
}

let toastTimer;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 5000);
}

const hasContent = (r) => JSON.stringify(normalizeResume({ ...r, docType: 'resume', settings: {} })) !== JSON.stringify(emptyResume());
const workspaceHasContent = () => profiles.length > 1 || profiles.some((p) => p.name.trim() || hasContent(p.resume));

/* ---------- Form ---------- */

function fieldControl(fieldDef, source, idPrefix, onInput) {
  const id = `${idPrefix}-${fieldDef.key}`;
  const common = {
    id,
    name: id,
    value: source[fieldDef.key] ?? '',
    maxLength: fieldDef.max,
    placeholder: fieldDef.placeholder,
    oninput: (event) => {
      source[fieldDef.key] = event.target.value;
      onInput?.();
      changed();
    },
  };
  const control =
    fieldDef.type === 'textarea'
      ? el('textarea', { ...common, rows: 4 })
      : el('input', { ...common, type: fieldDef.inputType === 'url' ? 'text' : (fieldDef.inputType ?? 'text'), inputMode: fieldDef.inputType === 'url' ? 'url' : undefined, autocomplete: fieldDef.autocomplete ?? 'off' });
  return el('div', { className: `field${fieldDef.wide ? ' wide' : ''}` }, el('label', { htmlFor: id }, fieldDef.label), control);
}

/** A collapsible card. With a `sectionKey` it's a section: it carries a handle for dragging it to another place. */
function card(id, title, body, count, sectionKey = null) {
  const handle = sectionKey
    ? el(
        'button',
        {
          type: 'button',
          className: 'drag-handle',
          'data-focus-key': `drag:${sectionKey}`,
          title: 'Drag to reorder',
          ariaLabel: `Move the ${title} section. Drag it, or press the up or down arrow key.`,
          // A click here must not open or close the card.
          onclick: (event) => event.preventDefault(),
          onkeydown: (event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            moveSection(sectionKey, event.key === 'ArrowUp' ? -1 : 1);
          },
        },
        el('span', { ariaHidden: 'true' }, '⋮⋮'),
      )
    : null;
  const details = el(
    'details',
    {
      className: 'card',
      open: openCards.has(id),
      ontoggle: (event) => (event.target.open ? openCards.add(id) : openCards.delete(id)),
      ...(sectionKey ? { 'data-section-key': sectionKey } : {}),
    },
    el('summary', {}, handle, el('span', { className: 'card-title' }, title, count ? el('span', { className: 'count' }, String(count)) : null)),
    el('div', { className: 'card-body' }, ...body),
  );
  return details;
}

function photoField() {
  const photo = resume.basics.photo;
  const input = el('input', {
    type: 'file',
    id: 'photo-input',
    accept: 'image/png,image/jpeg,image/webp',
    className: 'visually-hidden',
    onchange: async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        resume.basics.photo = await shrinkPhoto(file);
        changed();
        renderForm();
      } catch {
        toast('That image couldn’t be read. Please try a JPEG or PNG.');
      }
    },
  });
  return el(
    'div',
    { className: 'field wide' },
    el('span', { className: 'field-label' }, 'Photo (optional)'),
    el(
      'div',
      { className: 'photo-row' },
      photo ? el('img', { className: 'photo-thumb', src: photo, alt: 'Your photo' }) : null,
      input,
      el('label', { htmlFor: 'photo-input', className: 'btn' }, photo ? 'Replace photo' : 'Add photo'),
      photo
        ? el('button', {
            type: 'button',
            className: 'link-btn',
            onclick: () => {
              resume.basics.photo = '';
              changed();
              renderForm();
            },
          }, 'Remove')
        : null,
    ),
    el('p', { className: 'field-hint' }, 'Common in much of Europe and Asia, but usually left out in the US and UK.'),
  );
}

async function shrinkPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const size = Math.min(bitmap.width, bitmap.height);
  const canvas = el('canvas', { width: 320, height: 320 });
  canvas
    .getContext('2d')
    .drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 320, 320);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

function entryCard(sectionKey, entry, index, entries, section = SECTIONS[sectionKey]) {
  const name = el('span', { className: 'entry-name' });
  const updateName = () => {
    const label = entry[section.label]?.trim();
    name.textContent = label || 'New entry';
    name.classList.toggle('is-empty', !label);
  };
  updateName();

  const move = (delta) => {
    entries.splice(index + delta, 0, entries.splice(index, 1)[0]);
    changed();
    renderForm();
  };
  const remove = () => {
    const filled = Object.values(entry).some((value) => value.trim());
    if (filled && !confirm(`Delete “${entry[section.label]?.trim() || 'this entry'}”?`)) return;
    entries.splice(index, 1);
    changed();
    renderForm();
  };

  return el(
    'div',
    { className: 'entry-card' },
    el(
      'div',
      { className: 'entry-bar' },
      name,
      el('button', { type: 'button', className: 'icon-btn', title: 'Move up', ariaLabel: 'Move up', disabled: index === 0, onclick: () => move(-1) }, '↑'),
      el('button', { type: 'button', className: 'icon-btn', title: 'Move down', ariaLabel: 'Move down', disabled: index === entries.length - 1, onclick: () => move(1) }, '↓'),
      el('button', { type: 'button', className: 'icon-btn', title: 'Delete', ariaLabel: 'Delete entry', onclick: remove }, '✕'),
    ),
    el('div', { className: 'fields' }, ...section.fields.map((f) => fieldControl(f, entry, `${sectionKey}-${index}`, f.key === section.label ? updateName : null))),
  );
}

function sectionCard(sectionKey) {
  const section = SECTIONS[sectionKey];
  const entries = resume[sectionKey];
  return card(
    sectionKey,
    section.title,
    [
      ...entries.map((entry, index) => entryCard(sectionKey, entry, index, entries)),
      el('button', {
        type: 'button',
        className: 'btn add-btn',
        onclick: () => {
          entries.push(emptyEntry(sectionKey));
          openCards.add(sectionKey);
          changed();
          renderForm();
          document.getElementById(`${sectionKey}-${entries.length - 1}-${section.fields[0].key}`)?.focus();
        },
      }, `+ ${section.add}`),
    ],
    entries.length,
    sectionKey,
  );
}

/** A section the person made: a name, and entries that share the fields in CUSTOM_SECTION. */
function customSectionCard(custom) {
  const customs = resume.customSections;
  const key = `custom-${custom.id}`;
  const updateHeading = () => {
    details.querySelector('.card-title').firstChild.textContent = custom.title.trim() || 'New section';
  };
  const remove = () => {
    const filled = custom.title.trim() || custom.entries.some((entry) => Object.values(entry).some((value) => value.trim()));
    if (filled && !confirm(`Delete the section “${custom.title.trim() || 'New section'}” and everything in it?`)) return;
    customs.splice(customs.indexOf(custom), 1);
    changed();
    renderForm();
  };
  const details = card(
    key,
    custom.title.trim() || 'New section',
    [
      el('div', { className: 'fields' }, fieldControl({ key: 'title', label: 'Section name', max: 60, wide: true, placeholder: 'Achievements' }, custom, key, updateHeading)),
      ...custom.entries.map((entry, i) => entryCard(key, entry, i, custom.entries, CUSTOM_SECTION)),
      el('button', {
        type: 'button',
        className: 'btn add-btn',
        onclick: () => {
          custom.entries.push(Object.fromEntries(CUSTOM_SECTION.fields.map((f) => [f.key, ''])));
          openCards.add(key);
          changed();
          renderForm();
          document.getElementById(`${key}-${custom.entries.length - 1}-title`)?.focus();
        },
      }, `+ ${CUSTOM_SECTION.add}`),
      el(
        'div',
        { className: 'section-tools' },
        el('button', { type: 'button', className: 'btn btn-danger', onclick: remove }, 'Delete section'),
      ),
    ],
    custom.entries.length,
    customKey(custom.id),
  );
  return details;
}

/** Saves a new order for the sections of the document type being edited. */
function setSectionOrder(keys) {
  resume.sectionOrder[resume.docType] = keys;
  changed();
  renderForm();
}

function moveSection(key, delta) {
  const order = effectiveSectionOrder(resume);
  const from = order.indexOf(key);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= order.length) return;
  order.splice(to, 0, order.splice(from, 1)[0]);
  setSectionOrder(order);
}

/**
 * Drag and drop for the section cards, done with pointer events so that a finger works as well as a mouse. While a
 * card is held, every card folds up to its title bar, so any place in the list is within reach. The held card follows
 * the pointer, and the others make room as it passes them. Releasing keeps the new order.
 */
function enableSorting(list, scroller, onDrop) {
  let drag = null;
  const cards = () => [...list.children].filter((node) => node.dataset.sectionKey);

  const update = () => {
    const { item } = drag;
    item.style.transform = '';
    const others = cards().filter((node) => node !== item);
    // The card goes after every other card whose middle the pointer has passed.
    const index = others.filter((node) => {
      const box = node.getBoundingClientRect();
      return box.top + box.height / 2 < drag.y;
    }).length;
    if (cards().indexOf(item) !== index) list.insertBefore(item, others[index] ?? null);
    const box = item.getBoundingClientRect();
    item.style.transform = `translateY(${drag.y - (box.top + box.height / 2)}px)`;
  };

  // Near the top or bottom edge, the editor scrolls so that far-away places can be reached.
  const tick = () => {
    if (!drag) return;
    const edge = 56;
    const box = scroller.getBoundingClientRect();
    const speed = drag.y < box.top + edge ? -(box.top + edge - drag.y) / 4 : drag.y > box.bottom - edge ? (drag.y - (box.bottom - edge)) / 4 : 0;
    if (speed) {
      scroller.scrollTop += speed;
      update();
    }
    drag.frame = requestAnimationFrame(tick);
  };

  const finish = (cancelled) => {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    const { item, startKeys } = drag;
    drag = null;
    item.style.transform = '';
    item.classList.remove('is-dragging');
    list.classList.remove('is-sorting');
    const keys = cards().map((node) => node.dataset.sectionKey);
    if (cancelled || keys.join() === startKeys.join()) {
      if (keys.join() !== startKeys.join()) renderForm(); // put everything back
      return;
    }
    onDrop(keys);
  };

  list.addEventListener('pointerdown', (event) => {
    const grip = event.target.closest('.drag-handle');
    if (!grip || drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    const item = grip.closest('[data-section-key]');
    // Capturing on the list, which stays put, keeps the drag going while cards are moved around inside it.
    list.setPointerCapture(event.pointerId);
    drag = { item, y: event.clientY, startKeys: cards().map((node) => node.dataset.sectionKey), frame: 0 };
    list.classList.add('is-sorting');
    item.classList.add('is-dragging');
    update();
    drag.frame = requestAnimationFrame(tick);
  });
  list.addEventListener('pointermove', (event) => {
    if (!drag) return;
    drag.y = event.clientY;
    update();
  });
  list.addEventListener('pointerup', () => finish(false));
  list.addEventListener('pointercancel', () => finish(true));
}

function addSectionControl() {
  const customs = resume.customSections;
  if (customs.length >= MAX_CUSTOM_SECTIONS) {
    return el('p', { className: 'field-hint add-section-hint' }, `You can have up to ${MAX_CUSTOM_SECTIONS} custom sections.`);
  }
  return el(
    'div',
    { className: 'add-section' },
    el('button', {
      type: 'button',
      className: 'btn add-btn',
      onclick: () => {
        const custom = emptyCustomSection();
        customs.push(custom);
        openCards.add(`custom-${custom.id}`);
        changed();
        renderForm();
        document.getElementById(`custom-${custom.id}-title`)?.focus();
      },
    }, '+ Add custom section'),
    el('p', { className: 'field-hint' }, 'Your own section, such as Achievements or Volunteering. It starts after the others, and can be dragged anywhere.'),
  );
}

function choiceGroup(label, options, current, onPick) {
  return el(
    'div',
    { className: 'field wide' },
    el('span', { className: 'field-label' }, label),
    el(
      'div',
      { className: 'choices', role: 'group', ariaLabel: label },
      ...options.map(([value, text]) =>
        el('button', { type: 'button', className: 'choice', 'data-focus-key': `${label}:${value}`, 'aria-pressed': String(value === current), onclick: () => onPick(value) }, text),
      ),
    ),
  );
}

/* ---------- Template picker ---------- */

let thumbnailStyles = null;

function getThumbnailStyles() {
  if (!thumbnailStyles) {
    thumbnailStyles = new CSSStyleSheet();
    // text-align inherits across the shadow boundary from the button, so it needs resetting here.
    thumbnailStyles.replaceSync(`${resumeCss}\n.sheet { width: 210mm; max-width: none; margin: 0; box-shadow: none; text-align: left; }
a { pointer-events: none; }`);
  }
  return thumbnailStyles;
}

function templateThumbnail(template) {
  const render = el('span', { className: 'template-render', inert: true });
  // A shadow root keeps template styles away from the app's, and unlike an iframe it doesn't reload when moved.
  const shadow = render.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [getThumbnailStyles()];
  shadow.innerHTML = renderResumeBody(
    normalizeResume({ ...EXAMPLE, docType: resume.docType, settings: { template: template.id, accent: resume.settings.accent, paper: 'a4', photoShape: resume.settings.photoShape } }),
  );
  return render;
}

/** Fills the picker the first time it's visible, so a closed Design card costs nothing. */
/** One template: its thumbnail as the choice button, with a star beside it to mark it as a favorite. */
function templateItem(template, starKey) {
  const locked = isPremiumTemplate(template.id) && !plan().premiumTemplates;
  const starred = favorites.includes(template.id);
  return el(
    'div',
    { className: 'template-item' },
    el(
      'button',
      {
        type: 'button',
        className: 'template-choice',
        'data-focus-key': `template:${template.id}`,
        'aria-pressed': String(template.id === resume.settings.template),
        onclick: () => {
          if (locked && template.id !== resume.settings.template) {
            showUpgrade(`${template.label} is a Premium template.`);
            return;
          }
          resume.settings.template = template.id;
          changed();
          renderForm();
        },
      },
      el('span', { className: 'template-thumb', 'aria-hidden': 'true' }, templateThumbnail(template)),
      el('span', { className: 'template-name' }, template.label),
      template.layout === 'single' ? null : el('span', { className: 'template-note' }, '2 columns'),
      locked ? el('span', { className: 'premium-tag' }, 'Premium') : null,
    ),
    el(
      'button',
      {
        type: 'button',
        className: `star-btn${starred ? ' is-starred' : ''}`,
        'data-focus-key': `${starKey}:${template.id}`,
        'aria-pressed': String(starred),
        'aria-label': `Favorite: ${template.label}`,
        title: starred ? 'Remove from favorites' : 'Add to favorites',
        onclick: () => toggleFavorite(template.id),
      },
      starred ? '★' : '☆',
    ),
  );
}

function toggleFavorite(id) {
  favorites = favorites.includes(id) ? favorites.filter((f) => f !== id) : [...favorites, id];
  changed();
  renderForm();
}

/** Fills the picker the first time it's visible, so a closed Design card costs nothing. */
function fillTemplatePicker() {
  const picker = $('template-picker');
  if (!picker || !resumeCss || picker.hasChildNodes() || !picker.closest('details').open) return;
  const group = (title, label, templates, starKey) =>
    el(
      'div',
      { className: 'template-group' },
      el('p', { className: 'template-group-title' }, title),
      el('div', { className: 'template-grid', role: 'group', ariaLabel: `${label} templates` }, ...templates.map((template) => templateItem(template, starKey))),
    );
  const starred = favorites.map((id) => TEMPLATES.find((t) => t.id === id)).filter(Boolean);
  picker.append(
    ...(starred.length ? [group('★ Favorites', 'Favorite', starred, 'fstar')] : []),
    ...TEMPLATE_GROUPS.map((name) => group(name, name, TEMPLATES.filter((template) => template.group === name), 'star')),
  );
}

function designCard() {
  const { settings } = resume;
  const apply = (key) => (value) => {
    settings[key] = value;
    changed();
    renderForm();
  };
  const isCustom = !ACCENTS.includes(settings.accent);
  const details = card('design', 'Design', [
    el(
      'div',
      { className: 'fields' },
      el(
        'div',
        { className: 'field wide' },
        el('span', { className: 'field-label' }, 'Template'),
        el('div', { id: 'template-picker' }),
        el('p', { className: 'field-hint' }, 'Single-column templates are the safest choice for automated application systems (ATS).'),
      ),
      el(
        'div',
        { className: 'field wide' },
        el('span', { className: 'field-label' }, 'Accent colour'),
        el(
          'div',
          { className: 'swatches', role: 'group', ariaLabel: 'Accent colour' },
          ...ACCENTS.map((color) => {
            const swatch = el('button', { type: 'button', className: 'swatch', ariaLabel: `Colour ${color}`, 'data-focus-key': `accent:${color}`, 'aria-pressed': String(color === settings.accent), onclick: () => apply('accent')(color) });
            swatch.style.background = color;
            return swatch;
          }),
          el(
            'label',
            { className: 'custom-color' },
            'Custom',
            el('input', {
              type: 'color',
              value: isCustom ? settings.accent : '#444444',
              oninput: (event) => {
                settings.accent = event.target.value;
                changed();
              },
              onchange: () => renderForm(),
            }),
          ),
        ),
      ),
      choiceGroup('Paper size', Object.entries(PAPERS).map(([id, p]) => [id, p.label]), settings.paper, apply('paper')),
      resume.basics.photo ? choiceGroup('Photo shape', Object.entries(PHOTO_SHAPES).map(([id, p]) => [id, p.label]), settings.photoShape, apply('photoShape')) : null,
    ),
  ]);
  details.addEventListener('toggle', fillTemplatePicker);
  return details;
}

/** One slider with its current value beside the label. It updates the preview as it moves, without redrawing the form. */
function rangeField(label, source, key) {
  const { min, max, unit } = WATERMARK_RANGES[key];
  const id = `wm-${key}`;
  const output = el('output', { className: 'range-value', htmlFor: id }, `${source[key]}${unit}`);
  const input = el('input', {
    type: 'range',
    id,
    min: String(min),
    max: String(max),
    step: '1',
    value: String(source[key]),
    oninput: (event) => {
      source[key] = Number(event.target.value);
      output.textContent = `${source[key]}${unit}`;
      changed();
    },
  });
  return el('div', { className: 'field wide range-field' }, el('label', { htmlFor: id }, label, output), input);
}

function watermarkCard() {
  const wm = (resume.settings.watermark ??= { ...WATERMARK_DEFAULTS });
  const apply = (key) => (value) => {
    if (key === 'reset') Object.assign(wm, { ...WATERMARK_DEFAULTS, enabled: wm.enabled, text: wm.text });
    else wm[key] = value;
    changed();
    renderForm();
  };
  const toggle = (label, key) =>
    el('button', { type: 'button', className: 'choice', 'data-focus-key': `wm:${key}`, 'aria-pressed': String(wm[key]), onclick: () => apply(key)(!wm[key]) }, label);
  const isCustom = !['#888888', '#bbbbbb', '#444444', '#c0392b', ...ACCENTS].includes(wm.color);
  const swatchColors = ['#888888', '#bbbbbb', '#444444', '#c0392b', ...ACCENTS];

  const controls = wm.enabled
    ? [
        el(
          'div',
          { className: 'field wide' },
          el('label', { htmlFor: 'wm-text' }, 'Text'),
          el('input', {
            id: 'wm-text',
            name: 'wm-text',
            type: 'text',
            value: wm.text,
            maxLength: WATERMARK_MAX_TEXT,
            placeholder: 'DRAFT, CONFIDENTIAL, your name…',
            autocomplete: 'off',
            oninput: (event) => {
              wm.text = event.target.value;
              changed();
            },
          }),
        ),
        choiceGroup('Layout', Object.entries(WATERMARK_LAYOUTS).map(([id, l]) => [id, l.label]), wm.layout, apply('layout')),
        choiceGroup('Font', Object.entries(WATERMARK_FONTS).map(([id, f]) => [id, f.label]), wm.font, apply('font')),
        el('div', { className: 'field wide' }, el('span', { className: 'field-label' }, 'Style'), el('div', { className: 'choices', role: 'group', ariaLabel: 'Style' }, toggle('Bold', 'bold'), toggle('Italic', 'italic'))),
        el(
          'div',
          { className: 'field wide' },
          el('span', { className: 'field-label' }, 'Colour'),
          el(
            'div',
            { className: 'swatches', role: 'group', ariaLabel: 'Watermark colour' },
            ...swatchColors.map((color) => {
              const swatch = el('button', { type: 'button', className: 'swatch', ariaLabel: `Colour ${color}`, 'data-focus-key': `wmcolor:${color}`, 'aria-pressed': String(color === wm.color), onclick: () => apply('color')(color) });
              swatch.style.background = color;
              return swatch;
            }),
            el(
              'label',
              { className: 'custom-color' },
              'Custom',
              el('input', {
                type: 'color',
                value: isCustom ? wm.color : '#888888',
                oninput: (event) => {
                  wm.color = event.target.value;
                  changed();
                },
                onchange: () => renderForm(),
              }),
            ),
          ),
        ),
        rangeField('Size', wm, 'size'),
        rangeField('Opacity', wm, 'opacity'),
        rangeField('Rotation', wm, 'rotation'),
        rangeField('Letter spacing', wm, 'spacing'),
        ...(wm.layout === 'tile'
          ? [rangeField('Space between repeats', wm, 'gap')]
          : [rangeField('Move across', wm, 'offsetX'), rangeField('Move down', wm, 'offsetY')]),
        el(
          'div',
          { className: 'field wide' },
          el('button', { type: 'button', className: 'link-btn', onclick: () => apply('reset')(null) }, 'Reset the style'),
        ),
      ]
    : [];

  const details = card('watermark', 'Watermark', [
    el(
      'div',
      { className: 'fields' },
      el(
        'label',
        { className: 'field wide switch-row' },
        el('input', {
          type: 'checkbox',
          checked: wm.enabled,
          'data-focus-key': 'wm:enabled',
          onchange: (event) => {
            wm.enabled = event.target.checked;
            if (wm.enabled && !wm.text.trim()) wm.text = WATERMARK_DEFAULTS.text;
            changed();
            renderForm();
          },
        }),
        ' Show a watermark on every page',
      ),
      ...controls,
    ),
  ]);
  return details;
}

function renderForm() {
  const form = $('form');
  const scroller = form.closest('.editor');
  const scrollTop = scroller.scrollTop;
  const focusKey = document.activeElement?.dataset?.focusKey;
  const customs = new Map(resume.customSections.map((custom) => [customKey(custom.id), custom]));
  const sectionList = el(
    'div',
    { className: 'section-list' },
    ...effectiveSectionOrder(resume).map((key) => (isCustomKey(key) ? customSectionCard(customs.get(key)) : sectionCard(key))),
  );
  form.replaceChildren(
    designCard(),
    watermarkCard(),
    card('basics', 'Personal details', [
      el('div', { className: 'fields' }, ...BASICS_FIELDS.map((f) => fieldControl(f, resume.basics, 'basics')), photoField()),
    ]),
    el('p', { className: 'field-hint sections-hint' }, 'Drag ⋮⋮ to put your sections in a different order. The summary always comes first.'),
    sectionList,
    addSectionControl(),
  );
  enableSorting(sectionList, scroller, setSectionOrder);
  fillTemplatePicker();
  // Keeps keyboard users in place after picking a template, colour or paper size.
  if (focusKey) (form.querySelector(`[data-focus-key="${focusKey}"]`) ?? form.querySelector(`[data-focus-key="${focusKey.replace(/^fstar:/, 'star:')}"]`))?.focus();
  scroller.scrollTop = scrollTop;
}

/* ---------- Theme ---------- */

const THEME_KEY = 'cvgen.theme';

function renderThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const button = $('theme-btn');
  button.textContent = dark ? '☀︎' : '☾︎';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  button.title = label;
  button.setAttribute('aria-label', label);
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // The choice still applies until the page is closed.
  }
  renderThemeButton();
  layoutPreview();
}

function renderDocType() {
  $('doc-type').replaceChildren(
    ...Object.entries(DOC_TYPES).map(([id, type]) =>
      el('button', {
        type: 'button',
        'aria-pressed': String(id === resume.docType),
        onclick: () => {
          if (resume.docType === id) return;
          resume.docType = id;
          changed();
          renderDocType();
          renderForm();
        },
      }, type.label),
    ),
  );
  $('type-hint').textContent = DOC_TYPES[resume.docType].hint;
  document.title = `${DOC_TYPES[resume.docType].label} builder – CV Gen`;
}

/* ---------- Premium ---------- */

/** Explains what Premium adds. Opened when something the plan doesn't include is tried. */
function showUpgrade(message = '') {
  const dialog = $('upgrade-dialog');
  const buyUrl = !payments && typeof upgradeUrl === 'string' && upgradeUrl.startsWith('https://') ? upgradeUrl : null;
  const owned = account?.plan === 'premium';
  $('upgrade-content').replaceChildren(
    ...[
      el('h2', { id: 'upgrade-title' }, 'Premium'),
      message ? el('p', {}, message) : null,
      el(
        'ul',
        { className: 'premium-list' },
        el('li', {}, `Up to ${PLANS.premium.maxProfiles} profiles (the ${PLANS.free.label} plan has ${PLANS.free.maxProfiles})`),
        el('li', {}, 'Creative templates, including Atlas'),
        el('li', {}, `A custom link address, like ${location.host}/r/your-name`),
        el('li', {}, 'No “Made with CV Gen” line on your PDFs and pages'),
      ),
      payments ? el('p', {}, `One payment of ${payments.price}. No subscription, and it unlocks everything on your account for good. Paid securely on Stripe’s page; we never see your card.`) : null,
      account || !payments ? null : el('p', { className: 'muted' }, 'Premium belongs to an account, so you sign in with Google first, then pay.'),
      el(
        'div',
        { className: 'dialog-actions' },
        owned
          ? el('span', { className: 'muted' }, 'Your account has Premium.')
          : payments
            ? el('button', { type: 'button', id: 'buy-btn', className: 'btn btn-primary', onclick: buyPremium }, account ? `Upgrade for ${payments.price}` : 'Sign in to upgrade')
            : buyUrl
              ? el('a', { className: 'btn btn-primary', href: buyUrl, target: '_blank', rel: 'noopener' }, 'Upgrade')
              : el('span', { className: 'muted' }, 'Premium isn’t available to buy yet.'),
        el('span', { className: 'spacer' }),
        el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Close'),
      ),
    ].filter(Boolean),
  );
  if (!dialog.open) dialog.showModal();
}

/** Goes to Stripe's payment page. Signed-out people sign in first, because Premium belongs to an account. */
async function buyPremium() {
  if (!account) {
    location.href = '/auth/google';
    return;
  }
  const button = $('buy-btn');
  button.disabled = true;
  try {
    const { url } = await (await api('POST', '/api/checkout')).json();
    location.href = url;
  } catch (error) {
    button.disabled = false;
    toast(error.message);
  }
}

/** After paying, Stripe sends the person back here, but it's Stripe's own message to the server that unlocks Premium. This waits for it. */
async function waitForPremium() {
  toast('Thank you! Unlocking Premium…');
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const me = await fetchMe();
      if (me.user?.plan === 'premium') {
        account = me.user;
        renderAccount();
        toast('Premium is unlocked. Thank you!');
        return;
      }
    } catch {
      // Try again.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  toast('Your payment is being confirmed. Premium will appear here within a few minutes; refresh this page to check.');
}

/** Plan limits get the upgrade dialog. Everything else is a short message. */
function reportError(error) {
  if (error.data?.code === 'premium_required') showUpgrade(error.message);
  else toast(error.message);
}

/* ---------- Profiles ---------- */

function renderProfileBar() {
  // Profiles belong to an account. Signed out, the bar stays out of the way, unless this browser already holds
  // several (made before this rule), which would otherwise be out of reach.
  $('profile-bar').hidden = !STATIC && !account && profiles.length <= 1;
  const select = $('profile-select');
  select.replaceChildren(...profiles.map((p) => el('option', { value: p.id, selected: p.id === activeId }, p.sharedId ? `${profileLabel(p)} 👥` : profileLabel(p))));
  select.value = activeId;
}

function switchProfile(id) {
  if (id === activeId || !profiles.some((p) => p.id === id)) return;
  selectProfile(id);
  writeDraft(); // remembers which profile is open, and flushes anything still unsaved
  showProfile();
}

function addProfile({ copy = false } = {}) {
  if (ownedProfiles().length >= plan().maxProfiles) {
    if (plan().maxProfiles < MAX_PROFILES) showUpgrade(`The ${plan().label} plan includes ${plan().maxProfiles} profiles.`);
    else toast(`You can have up to ${MAX_PROFILES} profiles.`);
    return;
  }
  const source = activeProfile();
  const next = copy
    ? { id: newProfileId(), name: `${profileLabel(source)} copy`.slice(0, 60), resume: normalizeResume(source.resume), link: null } // a copy is the person's own, never shared
    : {
        id: newProfileId(),
        name: `Profile ${profiles.length + 1}`,
        // A new profile starts empty but keeps the look the person has chosen.
        resume: { ...freshResume(), docType: resume.docType, settings: { ...resume.settings } },
        link: null,
      };
  profiles.push(next);
  selectProfile(next.id);
  changed();
  showProfile();
}

async function deleteProfile(id) {
  const target = profiles.find((p) => p.id === id);
  if (!target || (profiles.length === 1 && !target.sharedId)) return;
  const hasLink = Boolean(target.link);
  if (target.sharedId) {
    const owner = ownsShared(target);
    if (!confirm(owner
      ? `Delete “${profileLabel(target)}”? This also stops sharing it, so everyone you invited loses access.${hasLink ? ' Its link will stop working too.' : ''} This can’t be undone.`
      : `Leave “${profileLabel(target)}”? It will be removed from your list. The others keep editing it.`)) return;
    try {
      if (owner) await api('DELETE', `/api/shared/${target.sharedId}`);
      else await leaveShared(target);
    } catch (error) {
      toast(error.message);
      return;
    }
    clearTimeout(sharedTimers.get(target.sharedId));
    if (hasLink) {
      try {
        await removeLinkOnServer(target.link);
      } catch (error) {
        toast(error.message);
      }
    }
    profiles = profiles.filter((p) => p !== target);
    if (!profiles.length) profiles.push({ id: newProfileId(), name: '', resume: freshResume(), link: null });
    if (activeId === id) selectProfile(profiles[0].id);
    serverLinks = serverLinks.filter((l) => l.slug !== target.link?.slug);
    changed();
    saveLink();
    showProfile();
    renderProfilesDialog();
    return;
  }
  const warning = hasLink
    ? `Delete “${profileLabel(target)}”? Its link will also stop working. This can’t be undone.`
    : `Delete “${profileLabel(target)}”? This can’t be undone.`;
  if (!confirm(warning)) return;
  if (hasLink) {
    try {
      await removeLinkOnServer(target.link);
    } catch (error) {
      toast(error.message);
      return;
    }
  }
  const index = profiles.indexOf(target);
  profiles = profiles.filter((p) => p !== target);
  if (activeId === id) selectProfile(profiles[Math.min(index, profiles.length - 1)].id);
  serverLinks = serverLinks.filter((l) => l.slug !== target.link?.slug);
  changed();
  saveLink();
  showProfile();
  renderProfilesDialog();
}

function renderProfilesDialog() {
  const dialog = $('profiles-dialog');
  $('profiles-content').replaceChildren(
    el('h2', { id: 'profiles-title' }, 'Your profiles'),
    el('p', { className: 'muted' }, `Keep a separate resume or CV for each kind of role. Each profile has its own details${STATIC ? ' and design' : ', design and link'}.`),
    STATIC ? '' : el('p', { className: 'muted' }, `${ownedProfiles().length} of ${plan().maxProfiles} profiles on the ${plan().label} plan.${profiles.length > ownedProfiles().length ? ' Profiles other people own aren’t counted.' : ''}`),
    el(
      'ul',
      { className: 'profile-list' },
      ...profiles.map((profile) =>
        el(
          'li',
          { className: 'profile-row' },
          profile.sharedId ? el('span', { className: 'badge', title: ownsShared(profile) ? 'You share this profile' : `Shared by ${profile.shared?.ownerName || profile.shared?.ownerEmail || 'its owner'}` }, '👥') : null,
          el('input', {
            value: profile.name,
            maxLength: 60,
            placeholder: profile.resume.basics.name.trim() || 'Untitled profile',
            ariaLabel: 'Profile name',
            oninput: (event) => {
              profile.name = event.target.value;
              changed();
              renderProfileBar();
            },
          }),
          el('button', { type: 'button', className: 'btn', disabled: profile.id === activeId, onclick: () => { switchProfile(profile.id); renderProfilesDialog(); } }, profile.id === activeId ? 'Open' : 'Switch to'),
          el('button', { type: 'button', className: 'btn btn-danger', disabled: profiles.length === 1 && !profile.sharedId, title: profiles.length === 1 && !profile.sharedId ? 'You need at least one profile' : undefined, onclick: () => deleteProfile(profile.id) }, profile.sharedId && !ownsShared(profile) ? 'Leave' : 'Delete'),
        ),
      ),
    ),
    el(
      'div',
      { className: 'dialog-actions' },
      el('button', { type: 'button', className: 'btn btn-primary', onclick: () => { addProfile(); renderProfilesDialog(); } }, 'New profile'),
      el('button', { type: 'button', className: 'btn', onclick: () => { addProfile({ copy: true }); renderProfilesDialog(); } }, 'Duplicate current'),
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Close'),
    ),
  );
}

/* ---------- Preview ---------- */

const frame = $('preview-frame');
let resumeCss = '';
let frameReady = false;
let previewTimer;

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 120);
}

function updatePreview() {
  if (!frameReady) return;
  const doc = frame.contentDocument;
  // Content is escaped by the renderer, and the sandbox blocks scripts regardless.
  doc.body.innerHTML = renderResumeBody(resume, { placeholder: true, branding: plan().branding });
  for (const link of doc.querySelectorAll('a')) link.tabIndex = -1; // not reachable by keyboard either: they don't open from here
  layoutPreview();
}

const PAGE_GAP_PX = 18;
const PAGE_SHADOW = '0 1px 3px rgb(0 0 0 / 0.14), 0 10px 28px rgb(0 0 0 / 0.1)';

/**
 * Lays the document out as separate sheets of paper, the way the PDF will be cut.
 * Headings, entries and skill groups that wouldn't fit at the bottom of a page move
 * whole to the next one, and every page keeps the same top and bottom margin.
 * Returns the page count and the height of all pages with the gaps between them.
 */
function paginate(doc, paper) {
  const sheet = doc.querySelector('.sheet');
  const pageH = paper.heightMm * PX_PER_MM;
  const layout = pageLayoutOf(resume.settings.template);
  const margin = layout.padYMm * PX_PER_MM;
  const printable = pageH - margin * 2;
  const stride = pageH + PAGE_GAP_PX;
  const top = (node) => node.getBoundingClientRect().top;
  const bottom = (node) => node.getBoundingClientRect().bottom;

  const queue = [...sheet.querySelectorAll('.head, .sec > h2, .sec > p, .sec > ul > li, .entry, .skill, .made-with')];
  for (let i = 0; i < queue.length; i++) {
    const unit = queue[i];
    const height = bottom(unit) - top(unit);
    if (height > printable) {
      // Too tall for any page, so its parts are placed instead.
      queue.splice(i + 1, 0, ...unit.querySelectorAll(':scope > *, :scope > ul > li'));
      continue;
    }
    // A heading travels with whatever follows it, unless it's a side label (the Minimal template).
    const heading = unit.previousElementSibling?.matches('h2') && getComputedStyle(unit.parentElement).display !== 'grid' ? unit.previousElementSibling : null;
    const anchor = heading ?? unit;
    const start = top(anchor);
    const page = Math.max(0, Math.floor((start - margin) / stride));
    const limit = page * stride + margin + printable;
    if (bottom(unit) <= limit + 0.5) continue;

    const target = (page + 1) * stride + margin;
    const spacer = doc.createElement('div');
    spacer.className = 'page-spacer';
    spacer.style.height = `${Math.max(0, target - start)}px`;
    anchor.before(spacer);
    // Margins around the spacer can shift things slightly, so one correction pass follows.
    const off = target - top(anchor);
    if (Math.abs(off) > 0.5) spacer.style.height = `${Math.max(0, target - start + off)}px`;
  }

  const contentEnd = bottom(sheet) - margin;
  const pages = Math.max(1, Math.floor((contentEnd - margin - 0.01) / stride) + 1);
  const totalH = pages * pageH + (pages - 1) * PAGE_GAP_PX;
  doc.body.querySelectorAll('.page-bg, .page-cover, .page-wm').forEach((node) => node.remove());
  // Backgrounds that run the full height of a template (a side column, say) must not show
  // in the page margins or between sheets, so each seam is painted over.
  for (let k = 0; k < pages - 1; k++) {
    const cover = doc.createElement('div');
    cover.className = 'page-cover';
    // On a full-bleed page the margins belong to the design, so only the gap is painted over.
    cover.style.cssText = layout.bleed
      ? `top:${k * stride + pageH}px;height:${PAGE_GAP_PX}px;background:var(--gap)`
      : `top:${k * stride + pageH - margin}px;height:${margin * 2 + PAGE_GAP_PX}px;background:linear-gradient(#fff ${margin}px,var(--gap) ${margin}px ${margin + PAGE_GAP_PX}px,#fff ${margin + PAGE_GAP_PX}px)`;
    doc.body.append(cover);
  }
  for (let k = 0; k < pages; k++) {
    const bg = doc.createElement('div');
    bg.className = 'page-bg';
    bg.style.cssText = `top:${k * stride}px;height:${pageH}px;box-shadow:${PAGE_SHADOW}`;
    doc.body.prepend(bg);
  }
  // The watermark is repeated on every page, as it will be when printed.
  const watermark = sheet.querySelector(':scope > .watermark');
  if (watermark) {
    for (let k = 0; k < pages; k++) {
      const copy = watermark.cloneNode(true);
      copy.classList.add('page-wm');
      copy.style.top = `${k * stride}px`;
      copy.style.height = `${pageH}px`;
      doc.body.append(copy);
    }
  }
  doc.body.style.height = `${totalH}px`;
  return { pages, totalH };
}

function layoutPreview() {
  if (!frameReady) return;
  const paper = PAPERS[resume.settings.paper];
  const pageW = Math.ceil(paper.widthMm * PX_PER_MM);
  const available = $('preview-stage').clientWidth;
  if (!available) return; // hidden on mobile while editing

  frame.style.width = `${pageW}px`;
  const doc = frame.contentDocument;
  doc.querySelectorAll('.page-spacer').forEach((node) => node.remove());
  doc.documentElement.style.setProperty('--gap', getComputedStyle(document.documentElement).getPropertyValue('--stage').trim() || '#e6e4de');
  const { pages, totalH } = paginate(doc, paper);

  const scale = Math.min(1, available / pageW);
  frame.style.height = `${totalH}px`;
  frame.style.transform = `scale(${scale})`;
  const page = $('preview-page');
  page.style.width = `${pageW * scale}px`;
  page.style.height = `${totalH * scale}px`;

  const count = $('page-count');
  const tooLong = resume.docType === 'resume' && pages > 2;
  count.textContent = tooLong
    ? `${paper.label} · ${pages} pages: resumes usually work best at 1–2`
    : `${paper.label} · ${pages} page${pages === 1 ? '' : 's'}`;
  count.classList.toggle('is-warning', tooLong);
}

function initPreview() {
  frame.addEventListener('load', () => {
    frameReady = true;
    updatePreview();
  }, { once: true });
  frame.srcdoc = renderResumeDocument(resume, { css: resumeCss, placeholder: true, bodyClass: 'is-preview', branding: plan().branding });
  new ResizeObserver(layoutPreview).observe($('preview-stage'));
}

/* ---------- API ---------- */

async function api(method, url, body, token, extraHeaders = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('Couldn’t reach the server. Check your connection and try again.'), { status: 0 });
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  throw Object.assign(new Error(data.error ?? 'Something went wrong. Please try again.'), { status: response.status, data });
}

/* ---------- Account sync ---------- */

/** What the account stores: the profiles without their links, which the server tracks itself. */
const workspaceOf = (list) =>
  normalizeWorkspace({
    profiles: list.map((p) => (p.sharedId ? { id: p.id, name: '', resume: null, sharedId: p.sharedId } : p)),
    favoriteTemplates: favorites,
  });
const draftJson = () => JSON.stringify(workspaceOf(profiles));
let lastDraftJson = ''; // what the account was last known to hold, so edits that only touch shared profiles can skip it

let syncTimer;
let syncing = false;
let syncPaused = false; // while the user is choosing between two versions
let failureShown = false;

function scheduleSync(delay) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushDraft, delay);
}

async function pushDraft() {
  if (!account || syncPaused) return;
  if (syncing) {
    scheduleSync(500);
    return;
  }
  clearTimeout(syncTimer);
  syncing = true;
  const snapshot = draftJson();
  try {
    const response = await api('PUT', '/api/me/draft', { data: JSON.parse(snapshot), baseRevision: sync.revision });
    sync.revision = (await response.json()).revision;
    lastDraftJson = snapshot;
    failureShown = false;
    if (draftJson() === snapshot) {
      sync.dirty = false;
      setStatus('Saved to your account');
    } else {
      scheduleSync(SYNC_DELAY_MS); // edited while this save was in flight
    }
    saveSyncRecord();
  } catch (error) {
    if (error.status === 401) {
      sessionExpired();
    } else if (error.status === 409) {
      await resolveConflict(error.data.current);
    } else if (error.status === 403 && error.data?.code === 'profile_limit') {
      // Retrying can't help. The next edit tries again, and so does deleting a profile.
      setStatus('Not saved to your account yet');
      if (!failureShown) showUpgrade(error.message);
      failureShown = true;
    } else {
      setStatus('Not saved to your account yet');
      if (!failureShown) toast('Couldn’t save to your account. Your edits are safe in this browser, and saving will keep retrying.');
      failureShown = true;
      scheduleSync(SYNC_RETRY_MS);
    }
  } finally {
    syncing = false;
  }
}

function sessionExpired() {
  account = null;
  clearTimeout(syncTimer);
  renderAccount();
  setStatus('Saved in this browser');
  toast('You’ve been signed out. Sign in again to keep saving to your account.');
}

/** Shows `server` as the current draft. */
function adoptDraft(server) {
  const incomingWorkspace = normalizeWorkspace(server.data);
  const incoming = incomingWorkspace.profiles;
  favorites = incomingWorkspace.favoriteTemplates;
  const known = new Map(profiles.map((p) => [p.id, p]));
  const knownShared = new Map(profiles.filter((p) => p.sharedId).map((p) => [p.sharedId, p]));
  profiles = incoming.map((p) => {
    const link = known.get(p.id)?.link ?? null;
    if (!p.sharedId) return { ...p, link };
    // The account only holds a pointer. The content and its bookkeeping are what this browser already has, or are
    // fetched next (see applyShared).
    const keep = knownShared.get(p.sharedId);
    return { ...p, name: keep?.name ?? '', resume: keep?.resume ?? p.resume, shared: keep?.shared ?? readSharedMeta(null, p.sharedId), link: null };
  });
  if (!profiles.some((p) => p.id === activeId)) activeId = profiles[0].id;
  selectProfile(activeId);
  attachLinks();
  sync = { userId: account.id, revision: server.revision, dirty: false };
  lastDraftJson = draftJson();
  saveSyncRecord();
  writeDraft();
  setStatus('Saved to your account');
  showProfile();
}

function askWhichVersion(server) {
  return new Promise((resolve) => {
    const dialog = $('conflict-dialog');
    const pick = (choice) => () => {
      dialog.close();
      resolve(choice);
    };
    const describe = (list) => `${list.length} ${list.length === 1 ? 'profile' : 'profiles'} (${list.map(profileLabel).join(', ')})`;
    $('conflict-content').replaceChildren(
      el('h2', { id: 'conflict-title' }, 'Which version do you want to keep?'),
      el('p', {}, 'Your account and this browser have different versions. The one you don’t choose will be replaced.'),
      el('p', { className: 'choice-note' }, `Account version: ${describe(normalizeWorkspace(server.data).profiles)}, saved ${new Date(server.updatedAt).toLocaleString()}`),
      el('p', { className: 'choice-note' }, `This browser’s version: ${describe(profiles)}`),
      el(
        'div',
        { className: 'dialog-actions' },
        el('button', { type: 'button', className: 'btn btn-primary', onclick: pick('account') }, 'Use account version'),
        el('button', { type: 'button', className: 'btn', onclick: pick('local') }, 'Use this browser’s version'),
      ),
    );
    dialog.showModal();
  });
}

async function resolveConflict(server) {
  if (JSON.stringify(normalizeWorkspace(server.data)) === draftJson()) {
    adoptDraft(server);
    return;
  }
  syncPaused = true;
  const choice = await askWhichVersion(server);
  syncPaused = false;
  if (choice === 'account') {
    adoptDraft(server);
  } else {
    sync = { userId: account.id, revision: server.revision, dirty: true };
    saveSyncRecord();
    setStatus('Saving…');
    scheduleSync(0);
  }
}

/** Gives each profile the account link that belongs to it. Links that belong to none go in `otherLinks`. */
function attachLinks() {
  const used = new Set();
  for (const profile of profiles) {
    // A link still holding its token couldn't be moved into the account, so it stays in use here.
    if (profile.link?.editToken) {
      used.add(profile.link.slug);
      continue;
    }
    // Links made before profiles existed have no profile, and go with the main one.
    const match =
      serverLinks.find((l) => l.profileId === profile.id && !used.has(l.slug)) ??
      (profile.id === MAIN_PROFILE_ID ? serverLinks.find((l) => !l.profileId && !used.has(l.slug)) : undefined);
    if (match) used.add(match.slug);
    profile.link = match
      ? { slug: match.slug, publishedJson: match.publishedJson, protected: Boolean(match.protected), archiveProtection: match.archiveProtection !== false }
      : null;
  }
  otherLinks = serverLinks.filter((l) => !used.has(l.slug));
  link = activeProfile().link;
  saveLink();
}

function applyLinks(links) {
  serverLinks = links;
  attachLinks();
}

/** Shows whichever profile is open: after switching, or after the profiles were replaced. */
function showProfile() {
  renderProfileBar();
  schedulePreview();
  renderDocType();
  renderForm();
}

function freshWorkspace() {
  const fresh = freshResume();
  fresh.docType = resume.docType;
  fresh.settings = resume.settings;
  profiles = [{ id: MAIN_PROFILE_ID, name: '', resume: fresh, link: null }];
  favorites = [];
  selectProfile(MAIN_PROFILE_ID);
}

function wipeLocalData() {
  clearTimeout(syncTimer);
  account = null;
  sync = null;
  serverLinks = [];
  otherLinks = [];
  saveSyncRecord();
  freshWorkspace();
  localStorage.removeItem(WORKSPACE_KEY);
  savePending = false;
  setStatus('');
  showProfile();
  renderAccount();
}

async function fetchMe() {
  return (await api('GET', '/api/me')).json();
}

/** Runs on page load: finds out who is signed in and reconciles the two drafts. */
async function connectAccount() {
  let me = await fetchMe();
  googleEnabled = me.googleEnabled;
  upgradeUrl = typeof me.upgradeUrl === 'string' ? me.upgradeUrl : null;
  payments = me.payments && typeof me.payments.price === 'string' ? me.payments : null;
  if (!me.user) {
    renderAccount();
    return;
  }

  // Another person's draft must never carry into this account. Their saved copy is in their own account.
  if (sync && sync.userId !== me.user.id) {
    sync = null;
    saveSyncRecord();
    freshWorkspace();
    writeDraft();
    showProfile();
  }

  // Links made while signed out move into the account, each staying with its profile.
  let claimed = false;
  for (const profile of profiles.filter((p) => p.link?.editToken)) {
    try {
      await api('POST', '/api/me/links/claim', { slug: profile.link.slug, editToken: profile.link.editToken, profileId: profile.id });
      setLinkOf(profile, null);
      claimed = true;
    } catch (error) {
      if (error.status === 0) throw error;
      if (error.status === 404) setLinkOf(profile, null);
    }
  }
  if (claimed) {
    saveLink();
    me = await fetchMe();
  }

  account = me.user;
  renderAccount();
  const serverWorkspace = me.draft ? normalizeWorkspace(me.draft.data) : null;
  applyLinks(me.links);
  invitations = me.invitations ?? [];

  const serverRevision = me.draft?.revision ?? 0;
  const action = decideMerge({
    localJson: draftJson(),
    localHasContent: workspaceHasContent(),
    serverJson: serverWorkspace ? JSON.stringify(serverWorkspace) : null,
    serverRevision,
    sync,
  });
  if (action === 'pull') {
    adoptDraft(me.draft);
  } else if (action === 'conflict') {
    await resolveConflict(me.draft);
  } else {
    sync = { userId: account.id, revision: serverRevision, dirty: action === 'push' };
    saveSyncRecord();
    if (action === 'push') {
      setStatus('Saving…');
      await pushDraft();
    } else {
      setStatus('Saved to your account');
    }
  }
  lastDraftJson = serverWorkspace ? JSON.stringify(serverWorkspace) : lastDraftJson;
  applyShared(me.shared ?? []);
  offerInvitations();
}

/** When returning to this tab, picks up anything saved on another device. */
async function refreshFromAccount() {
  if (!account || syncing || syncPaused) return;
  try {
    const me = await fetchMe();
    if (!me.user) {
      sessionExpired();
      return;
    }
    invitations = me.invitations ?? [];
    if (me.user.plan !== account.plan || me.user.planExpiresAt !== account.planExpiresAt) {
      account = me.user; // bought or changed in another tab or by the owner
      renderAccount();
    }
    applyLinks(me.links);
    // The account's list first, so that pointers to shared profiles line up before their content is applied.
    if (!sync.dirty && me.draft && me.draft.revision !== sync.revision) adoptDraft(me.draft);
    // Shared profiles stay up to date even while the account draft has edits waiting.
    applyShared(me.shared ?? []);
    offerInvitations();
  } catch {
    // Offline for now. The next return to this tab tries again.
  }
}

/* ---------- Working on a profile together ---------- */

const SHARED_SAVE_MS = 1200; // pause after typing before a shared profile is saved
const SHARED_POLL_MS = 12_000; // how often the open shared profile asks whether someone else changed it
const TYPING_QUIET_MS = 4000; // someone else's changes wait for a pause in typing, so they never fight the cursor
let lastEditAt = 0;
const sharedTimers = new Map();
const sharedBusy = new Set();

/** What a shared profile holds: its name and its document. */
const sharedDoc = (profile) => ({ name: profile.name.trim(), resume: normalizeResume(profile.resume) });
const ownsShared = (profile) => profile.shared?.role === 'owner';
/** Profiles other people own don't count against this person's plan. */
const ownedProfiles = () => profiles.filter((p) => !p.sharedId || ownsShared(p));

function scheduleSharedPush(profile, delay = SHARED_SAVE_MS) {
  clearTimeout(sharedTimers.get(profile.sharedId));
  sharedTimers.set(profile.sharedId, setTimeout(() => pushShared(profile), delay));
}

function putServerDocument(profile, server) {
  const meta = profile.shared;
  profile.name = server.name ?? '';
  profile.resume = normalizeResume(server.resume);
  if (profile.id === activeId) resume = profile.resume;
  meta.revision = server.revision;
  meta.base = JSON.stringify({ name: profile.name.trim(), resume: profile.resume });
  meta.dirty = false;
}

function putPeople(profile, server) {
  const meta = profile.shared;
  meta.role = server.role === 'owner' ? 'owner' : 'editor';
  meta.ownerName = server.owner?.name ?? '';
  meta.ownerEmail = server.owner?.email ?? '';
  meta.updatedBy = server.updatedBy ?? '';
  meta.updatedAt = server.updatedAt ?? '';
  meta.members = (server.members ?? []).map((m) => ({ id: m.id, name: m.name, email: m.email }));
  meta.invites = (server.invites ?? []).map((i) => ({ id: i.id, email: i.email }));
}

/** Redraws what shows a shared profile's content, unless someone is in the middle of typing. */
function showSharedChange(profile) {
  if (profile.id !== activeId) {
    renderProfileBar();
    return;
  }
  renderProfileBar();
  schedulePreview();
  renderDocType();
  renderForm();
}

/** A profile this person can no longer open (they were removed, or it was unshared) leaves their list. */
function lostAccess(profile) {
  const label = profileLabel(profile);
  clearTimeout(sharedTimers.get(profile.sharedId));
  profiles = profiles.filter((p) => p !== profile);
  if (!profiles.length) profiles.push({ id: newProfileId(), name: '', resume: freshResume(), link: null });
  if (!profiles.some((p) => p.id === activeId)) selectProfile(profiles[0].id);
  changed();
  writeDraft();
  showProfile();
  if ($('collab-dialog').open) $('collab-dialog').close();
  toast(`You no longer have access to “${label}”. It has been removed from your list.`);
}

/** Brings the profiles this person works on with others in line with what the server holds. */
function applyShared(list) {
  const byId = new Map(list.map((s) => [s.id, s]));
  let redraw = false;
  let added = false;
  for (const profile of [...profiles]) {
    if (!profile.sharedId) continue;
    const server = byId.get(profile.sharedId);
    if (!server) {
      if (account) lostAccess(profile);
      continue;
    }
    profile.shared ??= readSharedMeta(null, profile.sharedId);
    putPeople(profile, server);
    if (profile.shared.dirty) {
      scheduleSharedPush(profile, 0); // there are unsaved edits: saving them merges with whatever changed
    } else if (profile.shared.revision !== server.revision) {
      putServerDocument(profile, server);
      redraw = true;
    }
  }
  const have = new Set(profiles.map((p) => p.sharedId).filter(Boolean));
  for (const server of list) {
    if (have.has(server.id)) continue;
    // Someone just accepted an invitation, here or on another device: the profile joins this person's list.
    const profile = { id: newProfileId(), name: '', resume: freshResume(), sharedId: server.id, shared: readSharedMeta(null, server.id), link: null };
    putPeople(profile, server);
    putServerDocument(profile, server);
    profiles.push(profile);
    added = true;
  }
  if (added) {
    changed(); // the account draft gains a pointer to it
    redraw = true;
  }
  writeDraft();
  if (redraw) showSharedChange(activeProfile());
  else renderProfileBar();
  if ($('collab-dialog').open) renderCollab();
}

async function pushShared(profile) {
  const meta = profile.shared;
  if (!account || !meta || !profiles.includes(profile)) return;
  if (sharedBusy.has(profile.sharedId)) {
    scheduleSharedPush(profile, 600);
    return;
  }
  sharedBusy.add(profile.sharedId);
  const snapshotDoc = sharedDoc(profile);
  const snapshot = JSON.stringify(snapshotDoc);
  try {
    const response = await api('PUT', `/api/shared/${profile.sharedId}`, { baseRevision: meta.revision, ...snapshotDoc });
    meta.revision = (await response.json()).revision;
    meta.base = snapshot;
    failureShown = false;
    if (JSON.stringify(sharedDoc(profile)) === snapshot) {
      meta.dirty = false;
      if (profile.id === activeId) setStatus('Saved to your account');
    } else {
      scheduleSharedPush(profile); // edited while this was being saved
    }
    persist();
  } catch (error) {
    if (error.status === 401) {
      sessionExpired();
    } else if (error.status === 404) {
      lostAccess(profile);
    } else if (error.status === 409) {
      mergeShared(profile, error.data.current);
    } else if (error.status === 403 && error.data?.code === 'premium_required') {
      setStatus('Not saved yet');
      reportError(error);
    } else {
      setStatus('Not saved to your account yet');
      if (!failureShown) toast('Couldn’t save the shared profile. Your edits are safe in this browser, and saving will keep retrying.');
      failureShown = true;
      scheduleSharedPush(profile, SYNC_RETRY_MS);
    }
  } finally {
    sharedBusy.delete(profile.sharedId);
  }
}

/** Someone else saved first. Their changes and mine are combined, and the result is saved. */
function mergeShared(profile, current) {
  const meta = profile.shared;
  const theirs = { name: current.name ?? '', resume: normalizeResume(current.resume) };
  const base = meta.base ? JSON.parse(meta.base) : theirs;
  const { value, overridden } = mergeDocuments(base, sharedDoc(profile), theirs);
  profile.name = value.name;
  profile.resume = normalizeResume(value.resume);
  if (profile.id === activeId) resume = profile.resume;
  putPeople(profile, current);
  meta.revision = current.revision;
  meta.base = JSON.stringify(theirs);
  meta.dirty = JSON.stringify(sharedDoc(profile)) !== meta.base;
  if (overridden) toast(`Combined with changes from ${current.updatedBy || 'a collaborator'}. Where you both changed the same thing, your version was kept.`);
  else if (meta.dirty) toast(`Combined with changes from ${current.updatedBy || 'a collaborator'}.`);
  persist();
  showSharedChange(profile);
  if (meta.dirty) scheduleSharedPush(profile, 0);
}

/** Asks whether someone else changed the open shared profile, and shows their changes if so. */
async function pollShared() {
  const profile = activeProfile();
  if (!account || document.hidden || !profile?.shared || syncPaused || sharedBusy.has(profile.sharedId)) return;
  try {
    const response = await api('GET', `/api/shared/${profile.sharedId}?since=${profile.shared.revision}`);
    const server = await response.json();
    if (profile !== activeProfile() || !profiles.includes(profile)) return;
    putPeople(profile, server);
    if (!server.unchanged) {
      if (profile.shared.dirty) {
        scheduleSharedPush(profile, 0); // merged on save
      } else if (Date.now() - lastEditAt > TYPING_QUIET_MS) {
        putServerDocument(profile, server);
        persist();
        showSharedChange(profile);
      }
    }
    if ($('collab-dialog').open) renderCollab();
  } catch (error) {
    if (error.status === 404) lostAccess(profile);
    else if (error.status === 401) sessionExpired();
  }
}

/** The owner turns a profile into one that invited people can edit too. */
async function shareProfile(profile) {
  if (!profile.name.trim()) profile.name = profileLabel(profile).slice(0, 60); // invitations name it by what the owner sees
  const doc = sharedDoc(profile);
  const { id } = await (await api('POST', '/api/shared', doc)).json();
  profile.sharedId = id;
  profile.shared = readSharedMeta(null, id);
  profile.shared.role = 'owner';
  const server = await (await api('GET', `/api/shared/${id}`)).json();
  putPeople(profile, server);
  putServerDocument(profile, server);
  changed(); // the account draft now points at it
  writeDraft();
  renderProfileBar();
}

/** The owner stops sharing: others lose access at once, and this person keeps the profile as their own. */
async function stopSharing(profile) {
  await api('DELETE', `/api/shared/${profile.sharedId}`);
  clearTimeout(sharedTimers.get(profile.sharedId));
  delete profile.sharedId;
  profile.shared = null;
  changed();
  writeDraft();
  renderProfileBar();
}

async function leaveShared(profile) {
  await api('DELETE', `/api/shared/${profile.sharedId}/members/${account.id}`);
}

const when = (iso) => {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : '';
};

function renderCollab() {
  const dialog = $('collab-dialog');
  const profile = activeProfile();
  const meta = profile.shared;
  const content = $('collab-content');
  const close = el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Close');
  const fail = (error) => toast(error.message);

  if (!account) {
    content.replaceChildren(el('h2', { id: 'collab-title' }, 'Collaborate'), el('p', {}, 'Sign in with Google to work on a profile together with other people.'), el('div', { className: 'dialog-actions' }, close));
    return;
  }

  if (!meta) {
    content.replaceChildren(
      el('h2', { id: 'collab-title' }, 'Collaborate on this profile'),
      el('p', {}, `Invite other people to edit “${profileLabel(profile)}” with you. Changes show up for everyone within seconds, and edits made at the same time are combined.`),
      el('ul', { className: 'plain-list' },
        el('li', {}, 'Only the people you invite can open it, by signing in with Google using the exact email address you invited.'),
        el('li', {}, 'They can edit this profile. They can’t invite others, create its share link or delete it, and you can remove them whenever you like.'),
        el('li', {}, 'Your other profiles stay private.'),
      ),
      el('div', { className: 'dialog-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          onclick: async (event) => {
            event.currentTarget.disabled = true;
            try {
              await shareProfile(profile);
            } catch (error) {
              reportError(error);
            }
            renderCollab();
          },
        }, 'Start collaborating'),
        el('span', { className: 'spacer' }),
        close,
      ),
    );
    return;
  }

  const owner = ownsShared(profile);
  const person = (name, email, role, action) =>
    el('li', { className: 'person-row' }, el('span', { className: 'person-name' }, name || email, name ? el('span', { className: 'muted' }, ` ${email}`) : null), el('span', { className: 'person-role' }, role), action ?? null);
  const input = el('input', { type: 'email', id: 'invite-email', name: 'invite-email', placeholder: 'name@gmail.com', autocomplete: 'off', maxLength: 254, ariaLabel: 'Google account email address to invite' });
  const sendInvite = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    try {
      await api('POST', `/api/shared/${profile.sharedId}/invites`, { email: input.value });
      const server = await (await api('GET', `/api/shared/${profile.sharedId}`)).json();
      putPeople(profile, server);
      writeDraft();
      renderCollab();
      toast('Invitation saved. Ask them to sign in with that Google account; they will see it straight away.');
    } catch (error) {
      button.disabled = false;
      toast(error.message);
    }
  };

  content.replaceChildren(
    ...[
      el('h2', { id: 'collab-title' }, `Collaborators on “${profileLabel(profile)}”`),
      el('ul', { className: 'person-list' },
        person(meta.ownerName, meta.ownerEmail, 'Owner'),
        ...meta.members.map((m) =>
          person(m.name, m.email, 'Can edit',
            owner || m.id === account.id
              ? el('button', {
                  type: 'button',
                  className: 'link-btn',
                  onclick: async () => {
                    if (!confirm(m.id === account.id ? 'Leave this profile? It will be removed from your list.' : `Remove ${m.email}? They will lose access straight away.`)) return;
                    try {
                      if (m.id === account.id) {
                        await leaveShared(profile);
                        lostLocally(profile);
                      } else {
                        await api('DELETE', `/api/shared/${profile.sharedId}/members/${m.id}`);
                        meta.members = meta.members.filter((x) => x.id !== m.id);
                        renderCollab();
                      }
                    } catch (error) {
                      fail(error);
                    }
                  },
                }, m.id === account.id ? 'Leave' : 'Remove')
              : null,
          ),
        ),
        ...meta.invites.map((i) =>
          person('', i.email, 'Invited, not accepted yet',
            el('button', {
              type: 'button',
              className: 'link-btn',
              onclick: async () => {
                try {
                  await api('DELETE', `/api/shared/${profile.sharedId}/invites/${i.id}`);
                  meta.invites = meta.invites.filter((x) => x.id !== i.id);
                  renderCollab();
                } catch (error) {
                  fail(error);
                }
              },
            }, 'Withdraw'),
          ),
        ),
      ),
      meta.updatedBy ? el('p', { className: 'muted' }, `Last change by ${meta.updatedBy}, ${when(meta.updatedAt)}.`) : null,
      owner
        ? el('form', { className: 'invite-form', onsubmit: sendInvite },
            el('label', { htmlFor: 'invite-email' }, 'Invite by Google account email'),
            el('div', { className: 'invite-row' }, input, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Invite')),
            el('p', { className: 'field-hint' }, `Up to ${MAX_COLLABORATORS} people. Only someone signed in with Google using exactly this address can accept; it expires after 30 days. They can edit this profile but can’t invite others, create its link or delete it.`),
          )
        : el('p', { className: 'muted' }, 'You can edit this profile. Only the owner can invite people, create its share link or delete it.'),
      el('div', { className: 'dialog-actions' },
        owner
          ? el('button', {
              type: 'button',
              className: 'btn btn-danger',
              onclick: async () => {
                if (!confirm('Stop sharing? Everyone you invited loses access straight away. You keep the profile.')) return;
                try {
                  await stopSharing(profile);
                  renderCollab();
                } catch (error) {
                  fail(error);
                }
              },
            }, 'Stop sharing')
          : null,
        el('span', { className: 'spacer' }),
        close,
      ),
    ].filter(Boolean),
  );
}

/** Removes a profile from this person's list after they left it. */
function lostLocally(profile) {
  clearTimeout(sharedTimers.get(profile.sharedId));
  profiles = profiles.filter((p) => p !== profile);
  if (!profiles.length) profiles.push({ id: newProfileId(), name: '', resume: freshResume(), link: null });
  if (!profiles.some((p) => p.id === activeId)) selectProfile(profiles[0].id);
  changed();
  writeDraft();
  showProfile();
  $('collab-dialog').close();
  renderProfilesDialog();
  toast('You left the profile.');
}

function openCollab() {
  renderCollab();
  const dialog = $('collab-dialog');
  if (!dialog.open) dialog.showModal();
}

/** Invitations waiting for this person's answer. Shown once when they arrive, and again from the account window. */
function offerInvitations() {
  const fresh = invitations.filter((i) => !shownInvitations.has(i.id));
  if (!fresh.length) return;
  for (const invite of fresh) shownInvitations.add(invite.id);
  renderInvitations();
  const dialog = $('invites-dialog');
  if (!dialog.open) dialog.showModal();
}

function renderInvitations() {
  const dialog = $('invites-dialog');
  const answer = (invite, accept) => async (event) => {
    event.currentTarget.disabled = true;
    try {
      if (accept) {
        const { sharedId } = await (await api('POST', `/api/invitations/${invite.id}/accept`)).json();
        invitations = invitations.filter((i) => i.id !== invite.id);
        applyShared((await fetchMe()).shared);
        const joined = profiles.find((p) => p.sharedId === sharedId);
        if (joined) switchProfile(joined.id);
        toast(`You can now edit “${invite.profileName || 'Untitled profile'}”.`);
      } else {
        await api('POST', `/api/invitations/${invite.id}/decline`);
        invitations = invitations.filter((i) => i.id !== invite.id);
      }
    } catch (error) {
      invitations = invitations.filter((i) => i.id !== invite.id || error.status !== 404);
      toast(error.message);
    }
    if (invitations.length) renderInvitations();
    else dialog.close();
  };
  $('invites-content').replaceChildren(
    el('h2', { id: 'invites-title' }, invitations.length === 1 ? 'You’ve been invited to edit a profile' : 'You’ve been invited to edit profiles'),
    ...(invitations.length
      ? [
          el('ul', { className: 'person-list' },
            ...invitations.map((invite) =>
              el('li', { className: 'person-row' },
                el('span', { className: 'person-name' }, `“${invite.profileName || 'Untitled profile'}”`, el('span', { className: 'muted' }, ` from ${invite.ownerName || invite.ownerEmail} (${invite.ownerEmail})`)),
                el('button', { type: 'button', className: 'btn btn-primary', onclick: answer(invite, true) }, 'Accept'),
                el('button', { type: 'button', className: 'btn', onclick: answer(invite, false) }, 'Decline'),
              ),
            ),
          ),
          el('p', { className: 'field-hint' }, 'Accepting lets you see and edit that profile with the others on it. You can leave it at any time.'),
        ]
      : [el('p', {}, 'No invitations are waiting.')]),
    el('div', { className: 'dialog-actions' }, el('span', { className: 'spacer' }), el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Close')),
  );
}

let googleEnabled = false;

let renderedPlan = null;

function renderAccount() {
  $('account-btn').hidden = !account;
  $('sign-in').hidden = Boolean(account) || !googleEnabled;
  // Locks, limits and the branding line all depend on the plan, so they're redrawn when it changes.
  renderProfileBar();
  const planId = account?.plan ?? 'free';
  if (planId !== renderedPlan) {
    renderedPlan = planId;
    renderForm();
    schedulePreview();
  }
}

async function signOut() {
  const dialog = $('account-dialog');
  dialog.close();
  if (sync?.dirty) await pushDraft();
  if (sync?.dirty && !confirm('Your latest edits couldn’t be saved to your account. Signing out will remove them from this browser. Sign out anyway?')) return;
  try {
    await api('POST', '/api/auth/logout');
  } catch (error) {
    toast(error.message);
    return;
  }
  wipeLocalData();
  toast('You’re signed out, and your draft was removed from this browser.');
}

async function deleteAccount() {
  if (!confirm('Delete your account? This permanently removes all your saved profiles and takes all your links offline. It can’t be undone.')) return;
  try {
    await api('DELETE', '/api/me');
  } catch (error) {
    toast(error.message);
    return;
  }
  $('account-dialog').close();
  wipeLocalData();
  toast('Your account and saved data were deleted.');
}

function renderAccountDialog() {
  $('account-content').replaceChildren(
    el('h2', { id: 'account-title' }, 'Your account'),
    el('p', { className: 'account-email' }, account.email || account.name),
    el(
      'p',
      { className: 'muted' },
      account.plan === 'premium' && account.planExpiresAt
        ? `${plan().label} plan, until ${new Date(account.planExpiresAt).toLocaleDateString()}.`
        : `${plan().label} plan.`,
    ),
    el('p', { className: 'muted' }, 'Your profiles save to this account automatically, so you can continue on any device where you sign in.'),
    el(
      'div',
      { className: 'dialog-actions' },
      account.plan === 'premium' ? null : el('button', { type: 'button', className: 'btn', onclick: () => showUpgrade() }, 'See Premium'),
      invitations.length ? el('button', { type: 'button', className: 'btn btn-primary', onclick: () => { $('account-dialog').close(); renderInvitations(); $('invites-dialog').showModal(); } }, `Invitations (${invitations.length})`) : null,
      account.isAdmin ? el('a', { className: 'btn', href: '/admin' }, 'Admin') : null,
      el('button', { type: 'button', className: 'btn', onclick: signOut }, 'Sign out'),
      el('button', { type: 'button', className: 'btn btn-danger', onclick: deleteAccount }, 'Delete account'),
      el('span', { className: 'spacer' }),
      el('button', { type: 'button', className: 'btn', onclick: () => $('account-dialog').close() }, 'Close'),
    ),
  );
}

/** Without a server, the PDF comes from the browser's print dialog, using the same page the server would render. */
function printDocument() {
  if (!resumeCss) {
    toast('The page is still loading. Try again in a moment.');
    return;
  }
  $('print-frame')?.remove();
  const current = normalizeResume(resume);
  const target = el('iframe', { id: 'print-frame', className: 'print-frame', title: 'Printing', tabIndex: -1, ariaHidden: 'true' });
  target.setAttribute('sandbox', 'allow-same-origin allow-modals'); // no scripts; modals are needed to print
  target.addEventListener('load', () => {
    const title = document.title;
    document.title = documentTitle(current); // the suggested file name
    target.contentWindow.focus();
    target.contentWindow.print();
    setTimeout(() => {
      document.title = title;
    }, 1000);
  }, { once: true });
  target.srcdoc = renderResumeDocument(current, { css: resumeCss });
  toast('Choose “Save as PDF”, and turn off “Headers and footers”.');
  document.body.append(target);
}

async function downloadPdf() {
  if (STATIC) {
    printDocument();
    return;
  }
  const button = $('pdf-btn');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Preparing…';
  try {
    const response = await api('POST', '/api/pdf', resume);
    const url = URL.createObjectURL(await response.blob());
    const anchor = el('a', { href: url, download: `${documentTitle(resume)}.pdf` });
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (error) {
    reportError(error);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

/* ---------- Import dialog ---------- */

const IMPORT_EXAMPLE = `# Jane Doe
**Software Engineer**
jane@example.com · +44 20 7946 0123 · London

## Summary
Engineer who likes small teams.

## Experience
### Senior Engineer
*Acme Ltd · London* · 2021 – Present
- Built the billing system
- Mentored four engineers

## Skills
- **Languages:** Go, TypeScript`;

/** Brings in a resume or CV written in Markdown, pasted as text. It's read here in the browser, and nothing is uploaded. */
function renderImport() {
  const dialog = $('import-dialog');
  const canAddProfile = Boolean(STATIC || account) || profiles.length > 1;
  const roomForProfile = profiles.length < plan().maxProfiles;
  const hasWork = hasContent(resume);
  let parsed = null;
  let timer;

  const text = el('textarea', {
    id: 'import-text',
    className: 'import-text',
    rows: 11,
    spellcheck: false,
    autocomplete: 'off',
    placeholder: IMPORT_EXAMPLE,
    ariaLabel: 'Resume in Markdown',
    maxLength: MAX_IMPORT_CHARS,
  });
  const report = el('div', { className: 'import-report', role: 'status', ariaLive: 'polite' });
  const modeName = 'import-mode';
  const mode = (value, checked, label, note, disabled = false) =>
    el(
      'label',
      { className: `address-choice${disabled ? ' is-locked' : ''}` },
      el('input', { type: 'radio', name: modeName, value, checked, disabled }),
      el('span', {}, el('strong', {}, label), el('span', { className: 'muted' }, note)),
    );
  const chosenMode = () => (canAddProfile ? dialog.querySelector(`input[name="${modeName}"]:checked`)?.value ?? 'replace' : 'replace');
  const importButton = el('button', { type: 'button', className: 'btn btn-primary', disabled: true, onclick: () => doImport() }, 'Import');

  const show = () => {
    const value = text.value;
    if (!value.trim()) {
      parsed = null;
      report.replaceChildren(el('p', { className: 'muted' }, 'Paste your Markdown above. What was understood will be listed here before anything changes.'));
      importButton.disabled = true;
      return;
    }
    parsed = parseMarkdownResume(value, { docType: resume.docType });
    const { found, sections, notes, isEmpty, docType } = parsed.report;
    if (isEmpty) {
      report.replaceChildren(el('p', { className: 'is-warning' }, 'Nothing was recognised yet. Start with your name as a # heading, then a ## heading for each section, such as Experience or Education.'));
      importButton.disabled = true;
      return;
    }
    const line = (label, detail = '') => el('li', {}, el('span', { className: 'tick', ariaHidden: 'true' }, '✓'), el('strong', {}, label), detail ? el('span', { className: 'muted' }, ` ${detail}`) : null);
    report.replaceChildren(
      ...[
        el('p', { className: 'import-heading' }, 'Found:'),
        el(
          'ul',
          {},
          ...[
            found.name ? line('Name', parsed.resume.basics.name) : null,
            found.title ? line('Title', parsed.resume.basics.title) : null,
            found.contacts ? line('Contact details', String(found.contacts)) : null,
            found.summary ? line('Summary') : null,
            ...sections.map((section) => line(section.label, `${section.count} ${section.count === 1 ? 'entry' : 'entries'}${section.custom ? ' (your own section)' : ''}`)),
          ].filter(Boolean),
        ),
        docType === 'cv' ? el('p', { className: 'muted' }, 'This has CV sections, so it will open as a CV.') : null,
        ...notes.map((note) => el('p', { className: 'is-warning' }, note)),
      ].filter(Boolean),
    );
    importButton.disabled = false;
  };
  text.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(show, 200);
  });
  show();

  function doImport() {
    if (!parsed || parsed.report.isEmpty) return;
    const target = chosenMode();
    if (target === 'replace' && hasWork && !confirm(`Replace what’s in “${profileLabel(activeProfile())}” with this? Its design and photo stay, but its text is overwritten.`)) return;
    if (target === 'new' && !roomForProfile) {
      showUpgrade(`The ${plan().label} plan includes ${plan().maxProfiles} profiles.`);
      return;
    }
    // What the person has chosen for the look of the document stays, and so does their photo.
    const incoming = normalizeResume({
      ...parsed.resume,
      settings: { ...resume.settings },
      basics: { ...parsed.resume.basics, photo: resume.basics.photo },
    });
    if (target === 'new') {
      const profile = { id: newProfileId(), name: incoming.basics.name ? `${incoming.basics.name} (imported)`.slice(0, 60) : 'Imported profile', resume: incoming, link: null };
      profiles.push(profile);
      selectProfile(profile.id);
      changed();
      showProfile();
    } else {
      setResume(incoming);
      changed();
      renderDocType();
      renderForm();
    }
    const count = parsed.report.sections.length;
    dialog.close();
    toast(`Imported ${count} ${count === 1 ? 'section' : 'sections'}. Please check each one${parsed.report.notes.length ? ', as some content was left out' : ''}.`);
  }

  $('import-content').replaceChildren(
    ...[
      el('h2', { id: 'import-title' }, 'Import from Markdown'),
      el('p', { className: 'muted' }, 'Paste a resume or CV written in Markdown: one exported from here, or written in another editor. It’s read right here in your browser, and nothing is uploaded.'),
      text,
      report,
      canAddProfile
        ? el(
            'div',
            { className: 'address-picker' },
            mode('new', hasWork && roomForProfile, 'Add as a new profile', roomForProfile ? 'Keeps what you have now.' : `The ${plan().label} plan holds ${plan().maxProfiles} profiles.`, !roomForProfile),
            mode('replace', !(hasWork && roomForProfile), `Replace “${profileLabel(activeProfile())}”`, 'Overwrites its text. The design and photo stay.'),
          )
        : hasWork
          ? el('p', { className: 'muted' }, 'This replaces what you’ve entered so far. The design and photo stay.')
          : null,
      el('div', { className: 'dialog-actions' }, importButton, el('span', { className: 'spacer' }), el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Cancel')),
    ].filter(Boolean),
  );
  dialog.showModal();
  text.focus();
}

/* ---------- Export dialog ---------- */

const EXPORTS = [
  { ext: 'md', label: 'Markdown', mime: 'text/markdown', note: 'Headings and bullets, for GitHub, Notion or a README.', build: toMarkdown, copy: true },
  {
    ext: 'html',
    label: 'HTML',
    mime: 'text/html',
    note: 'One web page with this template’s design. Opens in any browser.',
    build: (r) => renderResumeDocument(r, { css: resumeCss, branding: plan().branding }),
  },
  { ext: 'txt', label: 'Plain text', mime: 'text/plain', note: 'No formatting, for application forms and email.', build: toPlainText, copy: true },
];

function downloadExport(format) {
  const current = normalizeResume(resume);
  const blob = new Blob([format.build(current)], { type: `${format.mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: exportFileName(current, format.ext) }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function copyExport(format, button) {
  try {
    await navigator.clipboard.writeText(format.build(normalizeResume(resume)));
    button.textContent = 'Copied';
    setTimeout(() => {
      button.textContent = 'Copy';
    }, 2000);
  } catch {
    toast('Couldn’t copy automatically. Use Download instead.');
  }
}

function renderExport() {
  const dialog = $('export-dialog');
  $('export-content').replaceChildren(
    el('h2', { id: 'export-title' }, 'Export'),
    el('p', { className: 'muted' }, `Saves “${profileLabel(activeProfile())}” as a file you can keep or reuse. For a document to send, use Download PDF. A Markdown file can be brought back with Import Markdown.`),
    el(
      'ul',
      { className: 'export-list' },
      ...EXPORTS.map((format) => {
        const copyButton = format.copy ? el('button', { type: 'button', className: 'btn', onclick: (event) => copyExport(format, event.currentTarget) }, 'Copy') : null;
        return el(
          'li',
          { className: 'export-row' },
          el('div', { className: 'export-text' }, el('strong', {}, `${format.label} (.${format.ext})`), el('span', { className: 'muted' }, format.note)),
          copyButton,
          el('button', { type: 'button', className: 'btn btn-primary', onclick: () => downloadExport(format) }, 'Download'),
        );
      }),
    ),
    el('div', { className: 'dialog-actions' }, el('span', { className: 'spacer' }), el('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Close')),
  );
}

/* ---------- Share dialog ---------- */

const linkUrl = () => `${location.origin}/r/${link.slug}`;
const isStale = () => link && link.publishedJson !== JSON.stringify(normalizeResume(resume));

function closeButton() {
  return el('button', { type: 'button', className: 'btn', onclick: () => $('share-dialog').close() }, 'Close');
}

function busyButton(props, label, work) {
  const button = el('button', {
    type: 'button',
    ...props,
    onclick: async () => {
      button.disabled = true;
      try {
        await work();
      } catch (error) {
        reportError(error);
      } finally {
        button.disabled = false;
      }
    },
  }, label);
  return button;
}

async function createLink(customSlug = null, password = null) {
  const target = activeProfile();
  const body = normalizeResume(target.resume);
  const address = customSlug ? `&slug=${encodeURIComponent(customSlug)}` : '';
  // The password travels in a header, never in the address.
  const headers = password ? { 'X-Link-Password': encodePasswordHeader(password) } : {};
  const response = await api('POST', `/api/resumes?profile=${target.id}${address}`, body, undefined, headers);
  const { slug, editToken, protected: locked } = await response.json();
  setLinkOf(target, { slug, publishedJson: JSON.stringify(body), protected: Boolean(locked), archiveProtection: true, ...(account ? {} : { editToken }) });
  saveLink();
  renderShare();
}

async function updateLink() {
  const target = activeProfile();
  const body = normalizeResume(target.resume);
  try {
    await api('PUT', `/api/resumes/${target.link.slug}`, body, target.link.editToken);
  } catch (error) {
    if (error.status === 404) {
      setLinkOf(target, null);
      saveLink();
      renderShare();
      throw new Error('That link no longer exists. You can create a new one.');
    }
    throw error;
  }
  target.link.publishedJson = JSON.stringify(body);
  saveLink();
  renderShare();
}

async function deleteLink() {
  if (!confirm('Delete this link? Anyone who has it will no longer be able to open your resume. This can’t be undone.')) return;
  await removeLinkOnServer(activeProfile().link);
  setLinkOf(activeProfile(), null);
  saveLink();
  renderShare();
}

/** Turns the "press Open first" step on or off for the open profile's link. */
async function setArchiveProtection(enabled) {
  const target = activeProfile();
  const response = await api('PUT', `/api/resumes/${target.link.slug}/archive-protection`, { enabled }, target.link.editToken);
  target.link.archiveProtection = (await response.json()).archiveProtection;
  saveLink();
  renderShare();
  toast(target.link.archiveProtection ? 'Visitors will press “Open” first, which keeps web archives out.' : 'The link now opens straight away, so web archives can save it.');
}

/** Sets, changes or (with null) removes the password on the open profile's link. */
async function setLinkPassword(password) {
  const target = activeProfile();
  const response = await api('PUT', `/api/resumes/${target.link.slug}/password`, { password }, target.link.editToken);
  target.link.protected = (await response.json()).protected;
  saveLink();
  renderShare();
  toast(target.link.protected ? 'Password saved. Share it separately from the link.' : 'Password removed. Anyone with the link can open it.');
}

/** Moves the open profile's link to a custom address, or to a new random one if `slug` is null. */
async function changeAddress(slug) {
  const target = activeProfile();
  const old = target.link.slug;
  const response = await api('POST', `/api/resumes/${old}/address`, { slug }, target.link.editToken);
  const { slug: next } = await response.json();
  target.link.slug = next;
  serverLinks = serverLinks.map((l) => (l.slug === old ? { ...l, slug: next } : l));
  saveLink();
  renderShare();
  toast(next === old ? 'That’s already the address.' : 'Address changed. The old address no longer works.');
}

/** A link that's already gone counts as removed. */
async function removeLinkOnServer(target) {
  try {
    await api('DELETE', `/api/resumes/${target.slug}`, null, target.editToken);
  } catch (error) {
    if (error.status !== 404) throw error;
  }
}

function otherLinksList() {
  if (!otherLinks.length) return null;
  return el(
    'div',
    { className: 'other-links' },
    el('h3', {}, 'Other links in your account'),
    ...otherLinks.map((other) =>
      el(
        'div',
        { className: 'other-link' },
        el('a', { href: `/r/${other.slug}`, target: '_blank', rel: 'noopener' }, `${other.protected ? '🔒 ' : ''}${location.host}/r/${other.slug}`),
        busyButton({ className: 'link-btn' }, 'Delete', async () => {
          if (!confirm('Delete this link? Anyone who has it will no longer be able to open it. This can’t be undone.')) return;
          try {
            await api('DELETE', `/api/resumes/${other.slug}`);
          } catch (error) {
            if (error.status !== 404) throw error;
          }
          otherLinks = otherLinks.filter((item) => item.slug !== other.slug);
          renderShare();
        }),
      ),
    ),
  );
}

/**
 * Lets someone choose between a random address and one made from a name. `value()` is the custom
 * address, null for random, and throws an Error saying what's wrong if the custom one can't be used.
 */
function addressPicker({ custom = false, current = '' } = {}) {
  const allowed = plan().customAddress;
  const useCustom = custom && allowed;
  const group = `address-${Math.random().toString(36).slice(2, 8)}`;
  const input = el('input', {
    value: current || slugify(resume.basics.name),
    maxLength: 30,
    placeholder: 'your-name',
    ariaLabel: 'Custom address',
    autocomplete: 'off',
    spellcheck: false,
    disabled: !useCustom,
  });
  const hint = el('p', { className: 'field-hint' });
  const radio = (value, checked, label, note, locked = false) =>
    el(
      'label',
      { className: `address-choice${locked ? ' is-locked' : ''}` },
      el('input', {
        type: 'radio',
        name: group,
        value,
        checked,
        disabled: locked,
        onchange: () => {
          input.disabled = value !== 'custom';
          showHint();
          if (!input.disabled) input.focus();
        },
      }),
      el('span', {}, el('strong', {}, label, locked ? el('span', { className: 'premium-tag' }, 'Premium') : null), el('span', { className: 'muted' }, note)),
    );
  const isCustom = () => !input.disabled;
  let availability = null; // true or false once the server has answered for what's typed, otherwise null
  let checkTimer;
  let checkId = 0;
  const say = (text, kind = '') => {
    hint.textContent = text;
    hint.className = `field-hint${kind ? ` is-${kind}` : ''}`;
  };
  /** Explains problems at once, then asks the server whether the name is free once typing pauses. */
  function showHint() {
    clearTimeout(checkTimer);
    checkId += 1;
    availability = null;
    const value = input.value;
    if (!isCustom() || !value) return say('');
    const problem = slugProblem(value);
    if (problem) return say(problem, 'error');
    if (value === current) return say('This is your current address.');
    say('Checking…');
    const id = checkId;
    checkTimer = setTimeout(async () => {
      try {
        const result = await (await api('GET', `/api/slug-check?slug=${encodeURIComponent(value)}`)).json();
        if (id !== checkId) return; // typed on since
        availability = result.available;
        say(result.available ? 'Available' : result.problem || 'That address is already taken.', result.available ? 'ok' : 'error');
      } catch {
        if (id === checkId) say(''); // can't tell. Creating the link checks again.
      }
    }, 350);
  }
  input.addEventListener('input', () => {
    // Spaces and capitals are fixed as people type, so “Ann Lee” becomes ann-lee.
    const cleaned = input.value.toLowerCase().replace(/\s+/g, '-');
    if (cleaned !== input.value) input.value = cleaned;
    showHint();
  });

  const node = el(
    'div',
    { className: 'address-picker' },
    radio('random', !useCustom, 'Random address', 'Can’t be guessed. Best if you only want people you send it to to see it.'),
    radio('custom', useCustom, 'Custom address', 'Easy to read and remember, but anyone can find it by trying the name.', !allowed),
    allowed ? null : el('button', { type: 'button', className: 'link-btn address-upgrade', onclick: () => showUpgrade('Custom addresses are part of Premium.') }, 'See what Premium includes'),
    el('div', { className: 'address-input' }, el('span', { className: 'muted' }, `${location.host}/r/`), input),
    hint,
  );
  showHint();
  return {
    node,
    value() {
      if (!isCustom()) return null;
      const problem = slugProblem(input.value);
      if (problem) throw new Error(problem);
      if (availability === false) throw new Error('That address is already taken. Please pick another.');
      return input.value;
    },
  };
}

/**
 * A password field with Show and Suggest buttons. `value()` is the password, or null when the box isn't
 * ticked. With `always` there's no tick box. It throws an Error saying what's wrong if the password can't be used.
 */
function passwordPicker({ always = false, label = 'Protect with a password', note = 'People must enter it to open the link. Give it to them separately, not in the same message.' } = {}) {
  const box = el('input', { type: 'checkbox', id: `pw-${Math.random().toString(36).slice(2, 8)}` });
  const input = el('input', { type: 'password', maxLength: 64, autocomplete: 'new-password', spellcheck: false, ariaLabel: 'Link password', placeholder: 'At least 6 characters' });
  const hint = el('p', { className: 'field-hint' });
  const row = el(
    'div',
    { className: 'password-row', hidden: !always },
    input,
    el('button', {
      type: 'button',
      className: 'btn',
      onclick: (event) => {
        input.type = input.type === 'password' ? 'text' : 'password';
        event.currentTarget.textContent = input.type === 'password' ? 'Show' : 'Hide';
      },
    }, 'Show'),
    el('button', {
      type: 'button',
      className: 'btn',
      onclick: (event) => {
        input.value = suggestPassword();
        input.type = 'text'; // shown, so it can be read out and passed on
        event.currentTarget.previousSibling.textContent = 'Hide';
        hint.textContent = 'Suggested. Make a note of it: it can’t be shown again once saved.';
        hint.className = 'field-hint';
      },
    }, 'Suggest'),
    hint,
  );
  input.addEventListener('input', () => {
    const problem = input.value ? passwordProblem(input.value) : '';
    hint.textContent = problem;
    hint.className = `field-hint${problem ? ' is-error' : ''}`;
  });
  box.addEventListener('change', () => {
    row.hidden = !box.checked;
    if (box.checked) input.focus();
  });

  const node = el(
    'div',
    { className: 'password-picker' },
    always ? null : el('label', { className: 'address-choice' }, box, el('span', {}, el('strong', {}, label), el('span', { className: 'muted' }, note))),
    row,
  );
  return {
    node,
    value() {
      if (!always && !box.checked) return null;
      const problem = passwordProblem(input.value);
      if (problem) throw new Error(problem);
      return input.value;
    },
  };
}

function renderShare() {
  const content = $('share-content');
  if (!link) {
    const picker = addressPicker();
    const password = passwordPicker();
    content.replaceChildren(
      ...[
        el('h2', { id: 'share-title' }, 'Share with a link'),
        el('p', {}, 'Creates a web page of your document that works on any device, with a PDF download.'),
        el('p', { className: 'muted' }, 'Anyone with the link can see everything on it, including your email and phone, unless you add a password. Visitors press an “Open” button first, which keeps web archives and bots from saving it. It’s hidden from search engines, and you can delete it at any time.'),
        picker.node,
        password.node,
        el('div', { className: 'dialog-actions' }, busyButton({ className: 'btn btn-primary' }, 'Create link', () => createLink(picker.value(), password.value())), closeButton()),
        otherLinksList(),
      ].filter(Boolean),
    );
    return;
  }

  const url = linkUrl();
  const stale = isStale();
  const input = el('input', { value: url, readOnly: true, ariaLabel: 'Your link', onfocus: (event) => event.target.select() });
  const isRandom = /^[a-z2-9]{16}$/.test(link.slug);
  const picker = addressPicker({ custom: !isRandom, current: isRandom ? '' : link.slug });
  const password = passwordPicker({ always: true });
  content.replaceChildren(
    ...[
      el('h2', { id: 'share-title' }, 'Your link'),
      el(
        'div',
        { className: 'link-row' },
        input,
        el('button', {
          type: 'button',
          className: 'btn',
          onclick: async (event) => {
            try {
              await navigator.clipboard.writeText(url);
              event.target.textContent = 'Copied';
            } catch {
              input.focus();
              toast('Couldn’t copy automatically. The link is selected, so copy it from there.');
            }
          },
        }, 'Copy'),
      ),
      el(
        'p',
        { className: `link-status${stale ? ' is-stale' : ''}` },
        stale ? 'You have edits that aren’t on this link yet.' : 'This link shows your latest edits.',
      ),
      link.protected ? el('p', { className: 'link-locked' }, el('span', { ariaHidden: 'true' }, '🔒 '), 'Password protected. Anyone opening the link is asked for it.') : null,
      el(
        'label',
        { className: 'address-choice archive-switch' },
        el('input', {
          type: 'checkbox',
          checked: link.archiveProtection !== false,
          disabled: Boolean(link.protected),
          onchange: async (event) => {
            const box = event.currentTarget;
            box.disabled = true;
            try {
              await setArchiveProtection(box.checked);
            } catch (error) {
              box.checked = !box.checked; // it didn't save, so the box goes back
              box.disabled = false;
              reportError(error);
            }
          },
        }),
        el(
          'span',
          {},
          el('strong', {}, 'Keep web archives out'),
          el('span', { className: 'muted' }, link.protected
            ? 'The password already does this: archives can’t get past it.'
            : 'Visitors press an “Open” button first, so web archives and bots only ever see the button. Turn this off only if you want the page to open straight away.'),
        ),
      ),
      el('p', { className: 'muted' }, link.editToken ? 'You can only update or delete this link from this browser.' : 'You can update or delete this link wherever you’re signed in.'),
      el(
        'div',
        { className: 'dialog-actions' },
        stale ? busyButton({ className: 'btn btn-primary' }, 'Update link', updateLink) : null,
        el('a', { className: 'btn', href: url, target: '_blank', rel: 'noopener' }, 'Open'),
        busyButton({ className: 'btn btn-danger' }, 'Delete link', deleteLink),
        el('span', { className: 'spacer' }),
        closeButton(),
      ),
      el(
        'details',
        { className: 'change-address' },
        el('summary', {}, link.protected ? 'Change or remove the password' : 'Add a password'),
        el('p', { className: 'muted' }, link.protected
          ? 'A new password replaces the old one, and anyone who had unlocked the link has to enter it again. The current password can’t be shown, because only a scrambled copy is kept.'
          : 'Then people must enter it to open this link or its PDF. Give it to them separately from the link.'),
        password.node,
        el(
          'div',
          { className: 'dialog-actions' },
          busyButton({ className: 'btn' }, link.protected ? 'Save new password' : 'Add password', () => setLinkPassword(password.value())),
          link.protected
            ? busyButton({ className: 'btn btn-danger' }, 'Remove password', async () => {
                if (!confirm('Remove the password? Anyone with the link will be able to open it.')) return;
                await setLinkPassword(null);
              })
            : null,
        ),
      ),
      el(
        'details',
        { className: 'change-address' },
        el('summary', {}, 'Change address'),
        el('p', { className: 'muted' }, 'The old address stops working straight away, so anyone who has it will need the new one.'),
        picker.node,
        el('div', { className: 'dialog-actions' }, busyButton({ className: 'btn' }, 'Change address', () => changeAddress(picker.value()))),
      ),
      otherLinksList(),
    ].filter(Boolean),
  );
}

/* ---------- Page wiring ---------- */

function setView(view) {
  document.body.dataset.view = view;
  document.querySelectorAll('[data-view-btn]').forEach((button) => {
    button.setAttribute('aria-current', String(button.dataset.viewBtn === view));
  });
  if (view === 'preview') layoutPreview();
}

function replaceDraft(next) {
  setResume(next);
  changed();
  renderDocType();
  renderForm();
}

/**
 * Shows the About page in a dialog. Its text stays in one place (the page itself), which is fetched the first time.
 * The button is still a normal link, so opening it in a new tab works, and it's the fallback if loading fails.
 */
async function openAbout(event) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  const href = event.currentTarget.getAttribute('href');
  const content = $('about-content');
  if (!content.hasChildNodes()) {
    try {
      const response = await fetch(href);
      if (!response.ok) throw new Error();
      const page = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('.doc-page');
      if (content.hasChildNodes()) return; // pressed twice while loading
      for (const script of page.querySelectorAll('script')) script.remove();
      content.append(document.adoptNode(page));
      // Only the server's page has the contact form. Its script looks for the form, so it loads after it's here.
      if (page.querySelector('#contact-form')) await import('/contact.js');
    } catch {
      location.href = href;
      return;
    }
  }
  const dialog = $('about-dialog');
  if (dialog.open) return;
  dialog.showModal();
  dialog.scrollTop = 0;
}

async function connect() {
  if (STATIC) return;
  try {
    await connectAccount();
  } catch {
    // Offline: the app keeps working from this browser, and retries when back online.
  }
}

async function start() {
  renderThemeButton();
  $('theme-btn').addEventListener('click', toggleTheme);
  renderProfileBar();
  $('profile-select').addEventListener('change', (event) => switchProfile(event.target.value));
  $('collab-btn').addEventListener('click', openCollab);
  if (!STATIC) setInterval(pollShared, SHARED_POLL_MS);
  $('profiles-btn').addEventListener('click', () => {
    renderProfilesDialog();
    $('profiles-dialog').showModal();
  });
  renderDocType();
  renderForm();
  setView('edit');

  document.querySelectorAll('[data-view-btn]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.viewBtn));
  });
  $('form').addEventListener('submit', (event) => event.preventDefault());
  $('about-btn').addEventListener('click', openAbout);
  $('about-close').addEventListener('click', () => $('about-dialog').close());
  // Links within the dialog scroll it, without changing the address.
  $('about-content').addEventListener('click', (event) => {
    const anchor = event.target.closest('a[href^="#"]');
    if (!anchor) return;
    event.preventDefault();
    $('about-content').querySelector(anchor.getAttribute('href'))?.scrollIntoView();
  });

  // Leaving for Google, or closing the tab, mustn't lose the last few keystrokes.
  // Only when something is unsaved: an idle old tab must not overwrite a newer draft.
  window.addEventListener('pagehide', () => {
    if (savePending) writeDraft();
  });
  $('account-btn').addEventListener('click', () => {
    renderAccountDialog();
    $('account-dialog').showModal();
  });
  // The choice between versions can't be skipped, because saving is paused until it's made.
  $('conflict-dialog').addEventListener('cancel', (event) => event.preventDefault());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshFromAccount();
      pollShared();
    }
  });
  window.addEventListener('online', () => {
    if (account) scheduleSync(0);
    else connect();
  });

  const authResult = new URLSearchParams(location.search).get('auth');
  if (authResult) {
    history.replaceState(null, '', location.pathname);
    if (authResult === 'error') toast('Google sign-in didn’t work. Please try again.');
    else if (authResult === 'banned') toast('This account has been suspended and can’t sign in.');
  }
  const premiumResult = new URLSearchParams(location.search).get('premium');
  if (premiumResult) history.replaceState(null, '', location.pathname);
  connect().then(() => {
    if (premiumResult === 'thanks') waitForPremium();
    else if (premiumResult === 'cancelled') toast('Payment cancelled. You haven’t been charged.');
  });
  const showVersion = (version) => {
    $('version').textContent = `CV Gen v${version}`;
    $('version').hidden = false;
  };
  if (STATIC) showVersion(STATIC);
  else {
    fetch('/api/version')
      .then((r) => r.json())
      .then(({ version }) => showVersion(version))
      .catch(() => {});
  }

  $('pdf-btn').addEventListener('click', downloadPdf);
  $('share-btn').addEventListener('click', () => {
    if (activeProfile().sharedId && !ownsShared(activeProfile())) {
      toast('Only the owner of a shared profile can create its share link. You can still download the PDF.');
      return;
    }
    renderShare();
    $('share-dialog').showModal();
  });
  $('import-btn').addEventListener('click', renderImport);
  $('export-btn').addEventListener('click', () => {
    if (!resumeCss) {
      toast('The page is still loading. Try again in a moment.');
      return;
    }
    renderExport();
    $('export-dialog').showModal();
  });
  $('example-btn').addEventListener('click', () => {
    if (hasContent(resume) && !confirm('Replace what you’ve entered with the example?')) return;
    replaceDraft(normalizeResume({ ...EXAMPLE, docType: resume.docType, settings: resume.settings }));
  });
  $('clear-btn').addEventListener('click', () => {
    if (hasContent(resume) && !confirm(`Clear everything you’ve entered?${STATIC ? '' : ' Any existing link stays online until you delete it.'}`)) return;
    const fresh = emptyResume();
    fresh.docType = resume.docType;
    fresh.settings = resume.settings;
    replaceDraft(fresh);
  });

  try {
    const response = await fetch('/shared/resume.css');
    if (!response.ok) throw new Error();
    resumeCss = await response.text();
    initPreview();
    fillTemplatePicker();
  } catch {
    toast('The preview couldn’t load. Please refresh the page.');
  }
}

start();
