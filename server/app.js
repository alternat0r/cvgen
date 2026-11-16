import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { PROFILE_ID_RE, SHARED_ID_RE, emptyResume, normalizeResume, normalizeWorkspace } from '../shared/schema.js';
import { documentTitle, esc, renderResumeDocument } from '../shared/render.js';
import { PdfBusyError } from './pdf.js';
import { formatContactMessage, validateContact } from '../shared/contact.js';
import { passwordProblem } from '../shared/linkPassword.js';
import { slugProblem } from '../shared/slug.js';
import { PREMIUM_PRICE, entitlementsOf, planIdOf, templateAllowed } from '../shared/plans.js';
import { TEMPLATES } from '../shared/schema.js';
import { UNLOCK_TTL_MS, checkLinkPassword, hashLinkPassword, makeUnlockToken, unlockTokenValid } from './linkPassword.js';
import { SESSION_TTL_MS, SLUG_RE } from './store.js';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const { version } = JSON.parse(readFileSync(path('../package.json'), 'utf8'));
const resumeCss = readFileSync(path('../shared/resume.css'), 'utf8');

const EDITOR_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PUBLIC_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// no-transform stops CDNs rewriting pages. Cloudflare's email obfuscation, for one,
// would hide addresses on resumes behind a script that the CSP rightly blocks.
const NO_TRANSFORM_PRIVATE = 'private, no-cache, no-transform';

// Asks search engines and archives not to list, keep or show a copy. Some archives ignore this, which is why share
// links also sit behind a button (see below), but it is honoured by the ones that listen.
const NO_COPIES = 'noindex, nofollow, noarchive, nosnippet, noimageindex';

// Archiving services and site-copying tools. They are refused on share links, whatever else they send.
const ARCHIVER_RE = /ia_archiver|archive\.org|wayback|heritrix|archive-?it|archivebot|archiveteam|special_archiver|webrecorder|conifer|perma\.cc|permacc|pywb|httrack|wget|webcopier|teleport ?pro|siteSucker/i;

// The one account that may administer the service. It must be a Google-verified address, so nobody can get in by
// merely typing this address as their own.
export const ADMIN_EMAIL = 'alternator99@gmail.com';

function limiter(limit, windowMinutes) {
  return rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment and try again.' },
  });
}

/** "Zażółć Kowalski – Resume" → ASCII fallback plus RFC 5987 name for modern clients. */
function attachmentHeader(title) {
  const ascii =
    title
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'resume';
  return `attachment; filename="${ascii}.pdf"; filename*=UTF-8''${encodeURIComponent(title)}.pdf`;
}

function readCookie(req, name) {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** `google` is optional: without it the app works as before, with no sign-in. */
export function createApp({ store, pdf, google = null, publicUrl = null, trustProxy = false, rateLimits = true, staticMaxAge = 0, upgradeUrl = null, contactEmail = null, contact = null, stripe = null, adminEmail = ADMIN_EMAIL }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  const limit = (max, minutes) => (rateLimits ? limiter(max, minutes) : (_req, _res, next) => next());
  const pdfLimit = limit(10, 1);
  const writeLimit = limit(30, 10);
  const autosaveLimit = limit(120, 1);
  const authLimit = limit(30, 5);
  const slugCheckLimit = limit(60, 1);
  const inviteLimit = limit(20, 60); // invitations sent, per IP address
  const sharedSaveLimit = limit(150, 1); // every keystroke pause of every editor is one save
  const contactLimit = limit(5, 10); // per IP address: a person has little reason to write more often than this
  const contactJson = express.json({ limit: '16kb' });
  const unlockLimit = limit(10, 10); // password attempts on share links, per IP address
  const gateLimit = limit(60, 10); // pressing "Open" on share links, per IP address (offices share one)
  const formBody = express.urlencoded({ extended: false, limit: '4kb' });
  const json = express.json({ limit: '2mb' });
  const workspaceJson = express.json({ limit: '12mb' }); // up to 20 profiles, each possibly with a photo
  const profileIdOf = (value) => (typeof value === 'string' && PROFILE_ID_RE.test(value) ? value : null);

  // __Host- makes browsers refuse these cookies unless they're Secure and host-only.
  const secure = Boolean(publicUrl?.startsWith('https://'));
  const SESSION_COOKIE = secure ? '__Host-cvgen_session' : 'cvgen_session';
  const OAUTH_COOKIE = secure ? '__Host-cvgen_oauth' : 'cvgen_oauth';
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };

  const sessionToken = (req) => readCookie(req, SESSION_COOKIE);
  const currentUser = (req) => store.getSessionUser(sessionToken(req));

  const isAdmin = (user) => Boolean(user?.emailVerified) && user.email.toLowerCase() === adminEmail.toLowerCase();

  // Plans. Every limit is checked here, so the editor's locks are a convenience and not the protection.
  const planOf = (req, user = currentUser(req)) => planIdOf(user);
  const premiumRequired = (res, message) => res.status(403).json({ error: message, code: 'premium_required' });
  /** Answers with an error and returns true if the template belongs to a plan this person doesn't have. */
  const refuseTemplate = (req, res, resume) => {
    if (templateAllowed(planOf(req), resume.settings.template)) return false;
    const label = TEMPLATES.find((t) => t.id === resume.settings.template)?.label ?? 'That template';
    premiumRequired(res, `${label} is a Premium template. Choose another template, or upgrade.`);
    return true;
  };

  /* ---------- Allowances: keeping spam out without needing an account ---------- */

  // Short limits per address (above) stop bursts, but they are forgotten on restart and a slow trickle gets past them.
  // These daily allowances are kept in the database. They are keyed by a keyed hash of the address, so the address
  // itself is never stored, and the rows are deleted after a day. Signed-in people are counted by account instead,
  // with a larger allowance, so an office or a shared connection doesn't use up each other's.
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const ALLOWANCES = {
    link: { anonymous: { max: 5, windowMs: DAY }, signedIn: { max: 60, windowMs: DAY }, what: 'share links' },
    pdf: { anonymous: { max: 60, windowMs: HOUR }, signedIn: { max: 300, windowMs: HOUR }, what: 'PDF downloads' },
  };
  const allowanceKey = store.secret('allowance');
  const visitorId = (req) => {
    const user = currentUser(req);
    return user ? { who: `u:${user.id}`, tier: 'signedIn' } : { who: `ip:${createHmac('sha256', allowanceKey).update(String(req.ip)).digest('base64url')}`, tier: 'anonymous' };
  };
  /** Spends one use. If there is none left, answers 429 and returns false. */
  const spendAllowance = (req, res, kind) => {
    if (!rateLimits) return true;
    const { who, tier } = visitorId(req);
    const { max, windowMs, what } = { ...ALLOWANCES[kind][tier], what: ALLOWANCES[kind].what };
    if (store.spend(kind, who, max, windowMs)) return true;
    const when = windowMs >= DAY ? 'tomorrow' : 'in an hour';
    res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
    res.status(429).json({
      error: tier === 'anonymous'
        ? `You’ve reached today’s limit for ${what} without an account. Sign in with Google to keep going, or try again ${when}.`
        : `You’ve reached the limit for ${what}. Please try again ${when}.`,
      code: 'allowance',
    });
    return false;
  };

  const requireUser = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) return res.status(401).json({ error: 'Please sign in again.' });
    next();
  };
  // Anyone else gets the same answer as for a page that doesn't exist, so the admin area isn't advertised.
  const requireAdmin = (req, res, next) => {
    req.user = currentUser(req);
    if (!isAdmin(req.user)) return res.status(404).json({ error: 'Not found.' });
    res.set('Cache-Control', 'no-store');
    next();
  };

  // Second layer against cross-site requests, on top of SameSite cookies.
  const publicOrigin = publicUrl ? new URL(publicUrl).origin : null;
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (req.method === 'GET' || req.method === 'HEAD' || !origin) return next();
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      // Falls through to the rejection below.
    }
    if (origin === publicOrigin || host === req.get('host')) return next();
    res.status(403).json({ error: 'Cross-site request refused.' });
  });

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': EDITOR_CSP,
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      ...(secure ? { 'Strict-Transport-Security': 'max-age=15552000' } : {}), // 180 days, this host only
    });
    next();
  });

  const sendPdf = async (res, resume, branding = false) => {
    const buffer = await pdf.render(renderResumeDocument(resume, { css: resumeCss, branding }));
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': attachmentHeader(documentTitle(resume)),
      'Cache-Control': 'no-store',
    });
    res.end(buffer);
    store.count('pdf');
  };

  const requireLink = (req, res, next) => {
    if (!SLUG_RE.test(req.params.slug)) return res.status(404).json({ error: 'Link not found.' });
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    const result = store.authorize(req.params.slug, token, currentUser(req)?.id);
    if (result === 'missing') return res.status(404).json({ error: 'Link not found.' });
    if (result === 'denied') return res.status(403).json({ error: 'Not allowed to change this link.' });
    next();
  };

  const readPublishable = (req, res) => {
    const resume = normalizeResume(req.body);
    if (!resume.basics.name.trim()) {
      res.status(422).json({ error: 'Add your name before creating a link.' });
      return null;
    }
    return resume;
  };

  /* ---------- Contact form ---------- */

  // One-way: a message is passed on to the owner through `contact` (Telegram). Nothing is stored here. A hidden field
  // that only a bot fills in is answered as if it worked, so bots learn nothing. A ceiling on messages per hour, across
  // everyone, keeps a flood from reaching the owner even if it comes from many addresses.
  const MESSAGES_PER_HOUR = 40;
  const recentMessages = [];
  const withinHourlyCeiling = () => {
    const cutoff = Date.now() - 3_600_000;
    while (recentMessages.length && recentMessages[0] < cutoff) recentMessages.shift();
    if (recentMessages.length >= MESSAGES_PER_HOUR) return false;
    recentMessages.push(Date.now());
    return true;
  };

  app.post('/api/contact', contactLimit, contactJson, async (req, res) => {
    if (!contact) return res.status(404).json({ error: 'Not found.' });
    res.set('Cache-Control', 'no-store');
    if (typeof req.body?.contact_hp === 'string' && req.body.contact_hp !== '') return res.json({ ok: true });

    const { value, errors } = validateContact(req.body);
    if (Object.keys(errors).length) return res.status(422).json({ error: Object.values(errors)[0], errors });
    if (!withinHourlyCeiling()) {
      return res.status(429).json({ error: 'We’re getting a lot of messages right now. Please try again a little later.' });
    }
    try {
      await contact.send(formatContactMessage(value));
    } catch (error) {
      console.error('Contact message could not be sent:', error.message); // never includes the message or the token
      return res.status(502).json({ error: 'Your message couldn’t be sent right now. Please try again later.' });
    }
    res.json({ ok: true });
  });

  // Lets the editor say "taken" while someone types. Creating the link still checks again, and that check is the real one.
  app.get('/api/slug-check', slugCheckLimit, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const problem = slugProblem(req.query.slug);
    if (problem) return res.json({ available: false, problem });
    res.json({ available: !store.has(req.query.slug) });
  });

  app.get('/api/version', (_req, res) => res.json({ version }));

  app.post('/api/pdf', pdfLimit, json, async (req, res) => {
    const resume = normalizeResume(req.body);
    if (refuseTemplate(req, res, resume)) return;
    if (!spendAllowance(req, res, 'pdf')) return;
    await sendPdf(res, resume, entitlementsOf(planOf(req)).branding);
  });

  app.post('/api/resumes', writeLimit, json, async (req, res) => {
    const resume = readPublishable(req, res);
    if (!resume) return;
    if (refuseTemplate(req, res, resume)) return;
    // A custom address is optional. Without one, the link gets a random, unguessable address.
    const custom = req.query.slug === undefined ? null : req.query.slug;
    if (custom !== null) {
      if (!entitlementsOf(planOf(req)).customAddress) return premiumRequired(res, 'Custom addresses are part of Premium.');
      const problem = slugProblem(custom);
      if (problem) return res.status(422).json({ error: problem });
    }
    // Checked before the password is hashed, which is the costly part.
    if (!spendAllowance(req, res, 'link')) return;
    // A password comes in a header, never in the address, so it doesn't end up in logs or history. It's encoded
    // (base64url of its UTF-8 text) because a header can't carry spaces at its ends or characters beyond Latin-1.
    const encoded = req.get('x-link-password');
    let passwordHash = null;
    if (encoded) {
      if (!/^[A-Za-z0-9_-]{1,400}$/.test(encoded)) return res.status(422).json({ error: 'Invalid request.' });
      const password = Buffer.from(encoded, 'base64url').toString('utf8');
      const problem = passwordProblem(password);
      if (problem) return res.status(422).json({ error: problem });
      passwordHash = await hashLinkPassword(password);
    }
    const created = store.create(resume, currentUser(req)?.id ?? null, profileIdOf(req.query.profile), custom, passwordHash);
    if (!created) return res.status(409).json({ error: 'That address is already taken. Please pick another.' });
    store.count('link');
    res.status(201).json({ slug: created.slug, editToken: created.editToken, path: `/r/${created.slug}`, protected: Boolean(passwordHash), archiveProtection: true });
  });

  /* ---------- Google sign-in ---------- */

  app.get('/auth/google', authLimit, (_req, res) => {
    if (!google) return notFoundPage(res);
    const { url, pending } = google.begin();
    res.cookie(OAUTH_COOKIE, JSON.stringify(pending), { ...cookieOptions, maxAge: 10 * 60_000 });
    res.redirect(url);
  });

  app.get('/auth/google/callback', authLimit, async (req, res) => {
    if (!google) return notFoundPage(res);
    res.clearCookie(OAUTH_COOKIE, cookieOptions);
    let pending = null;
    try {
      pending = JSON.parse(readCookie(req, OAUTH_COOKIE));
    } catch {
      // Handled by the state check below.
    }
    // The state check stops another site from signing a visitor into its own account.
    if (!pending?.state || req.query.state !== pending.state) return res.redirect('/?auth=error');
    if (req.query.error) return res.redirect(req.query.error === 'access_denied' ? '/?auth=cancelled' : '/?auth=error');
    if (typeof req.query.code !== 'string') return res.redirect('/?auth=error');

    try {
      const identity = await google.finish({ code: req.query.code, pending });
      const user = store.upsertUser(identity);
      if (user.bannedAt) return res.redirect('/?auth=banned');
      store.touchUser(user.id);
      store.deleteSession(sessionToken(req));
      res.cookie(SESSION_COOKIE, store.createSession(user.id), { ...cookieOptions, maxAge: SESSION_TTL_MS });
      res.redirect('/');
    } catch (error) {
      console.error('Google sign-in failed:', error.message);
      res.redirect('/?auth=error');
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    store.deleteSession(sessionToken(req));
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  /* ---------- Premium payments (Stripe) ---------- */

  // Premium is bought on Stripe's own page. Nothing is granted when the person comes back from it, because anyone can
  // type that address: it's only granted when Stripe itself reports the payment, with a signature only it can make.
  const checkoutLimit = limit(10, 10);
  app.post('/api/checkout', checkoutLimit, requireUser, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!stripe) return res.status(404).json({ error: 'Premium isn’t available to buy yet.' });
    if (planOf(req, req.user) === 'premium' && !req.user.planExpiresAt) {
      return res.status(409).json({ error: 'Your account already has Premium for good.' });
    }
    const base = publicUrl ?? `${req.protocol}://${req.get('host')}`;
    try {
      const url = await stripe.createCheckout({
        userId: req.user.id,
        email: req.user.email,
        successUrl: `${base}/?premium=thanks`,
        cancelUrl: `${base}/?premium=cancelled`,
      });
      res.json({ url });
    } catch (error) {
      console.error(error.message); // Stripe's reason; never holds the key
      res.status(502).json({ error: 'The payment page couldn’t be opened right now. Please try again in a moment.' });
    }
  });

  // Stripe sends its signature with the exact bytes of the body, so this is read raw, before anything parses it.
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
    if (!stripe) return res.status(404).end();
    const event = stripe.readEvent(req.body, req.get('stripe-signature'));
    if (!event) return res.status(400).json({ error: 'Bad signature.' });

    const object = event.data?.object ?? {};
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      // Only payments made through this app. Card payments are 'paid' at once; others may be 'unpaid' until later.
      if (object.metadata?.app === 'cvgen' && object.payment_status === 'paid' && typeof object.id === 'string') {
        const userId = object.metadata.user_id ?? object.client_reference_id;
        const outcome = store.recordPayment({
          sessionId: object.id,
          userId: String(userId),
          paymentIntent: typeof object.payment_intent === 'string' ? object.payment_intent : null,
          amount: Number(object.amount_total) || 0,
          currency: String(object.currency ?? ''),
        });
        console.log(`Payment ${object.id}: ${outcome}`);
      }
    } else if (event.type === 'charge.refunded') {
      // Only a full refund takes Premium back; a partial one leaves it.
      if (object.refunded === true && typeof object.payment_intent === 'string') {
        const userId = store.refundPayment(object.payment_intent);
        if (userId) console.log(`Payment refunded: Premium removed from account ${userId}`);
      }
    }
    res.json({ received: true });
  });

  /* ---------- Signed-in user's data ---------- */

  app.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user) store.touchUser(user.id);
    res.json({
      googleEnabled: Boolean(google),
      upgradeUrl,
      payments: stripe ? { price: PREMIUM_PRICE.label } : null,
      user: user && { id: user.id, email: user.email, name: user.name, plan: planOf(req, user), planExpiresAt: user.planExpiresAt, emailVerified: Boolean(user.emailVerified), isAdmin: isAdmin(user) },
      draft: user ? store.getDraft(user.id) : null,
      links: user ? store.listLinks(user.id) : [],
      shared: user ? store.listSharedFor(user.id) : [],
      invitations: user ? store.invitationsFor(user) : [],
    });
  });

  app.put('/api/me/draft', autosaveLimit, requireUser, workspaceJson, (req, res) => {
    const { data, baseRevision } = req.body ?? {};
    if (!Number.isInteger(baseRevision) || baseRevision < 0) return res.status(400).json({ error: 'Invalid request.' });
    const workspace = normalizeWorkspace(data);
    // A profile that points at a shared one is kept only if this person may open that shared profile, and what is stored
    // is just the pointer: its content lives in the shared profile, so a draft can never copy or change it.
    workspace.profiles = workspace.profiles
      .filter((p) => !p.sharedId || store.sharedRoleOf(p.sharedId, req.user.id))
      .map((p) => (p.sharedId ? { id: p.id, name: '', resume: emptyResume(), sharedId: p.sharedId } : p));
    if (!workspace.profiles.length) workspace.profiles.push({ id: 'main', name: '', resume: emptyResume() });
    // Profiles can't be added beyond the plan's limit. Someone who already has more (after a plan ends, say) can still
    // edit and delete them, and nothing is removed. Profiles that other people own don't count against this person.
    const limit = entitlementsOf(planOf(req)).maxProfiles;
    const ownCount = (list) => list.filter((p) => !p.sharedId || store.sharedOwnerOf(p.sharedId) === req.user.id).length;
    const before = store.getDraft(req.user.id);
    const had = before ? ownCount(normalizeWorkspace(before.data).profiles) : 0;
    const have = ownCount(workspace.profiles);
    if (have > limit && have > had) {
      return res.status(403).json({ error: `Your plan includes ${limit} profiles. Delete some, or upgrade to save more.`, code: 'profile_limit', limit });
    }
    const result = store.saveDraft(req.user.id, workspace, baseRevision);
    if (result.conflict) {
      return res.status(409).json({ error: 'This draft changed somewhere else.', current: result.current });
    }
    res.json({ revision: result.revision });
  });

  /* ---------- Working on a profile together ---------- */

  // Only people the owner invited by email can open a shared profile, and only by signing in with the Google account
  // whose verified email is exactly that address and accepting. Everything else answers "not found", so nobody can
  // tell a profile they can't open from one that doesn't exist.
  const sharedIdOf = (req, res, next) => {
    if (!SHARED_ID_RE.test(req.params.id)) return res.status(404).json({ error: 'Profile not found.' });
    next();
  };
  const noSuchProfile = (res) => res.status(404).json({ error: 'Profile not found.' });
  const EMAIL_RE = /^[^\s<>"'@,;]{1,64}@[^\s<>"'@,;]{1,190}\.[^\s<>"'@,;]{2,63}$/;
  const cleanName = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

  app.post('/api/shared', writeLimit, requireUser, json, (req, res) => {
    const resume = normalizeResume(req.body?.resume);
    if (refuseTemplate(req, res, resume)) return;
    const created = store.createShared(req.user.id, cleanName(req.body?.name), resume);
    if (!created) return res.status(403).json({ error: 'You can share up to 10 profiles at once. Stop sharing one first.' });
    res.status(201).json(created);
  });

  // `?since=<revision>` asks only whether anything changed: the content is left out if it hasn't.
  app.get('/api/shared/:id', autosaveLimit, requireUser, sharedIdOf, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const shared = store.getShared(req.params.id, req.user.id);
    if (!shared) return noSuchProfile(res);
    if (Number(req.query.since) === shared.revision) {
      const { resume, ...light } = shared;
      return res.json({ ...light, unchanged: true });
    }
    res.json(shared);
  });

  app.put('/api/shared/:id', sharedSaveLimit, requireUser, sharedIdOf, json, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { baseRevision } = req.body ?? {};
    if (!Number.isInteger(baseRevision) || baseRevision < 1) return res.status(400).json({ error: 'Invalid request.' });
    const resume = normalizeResume(req.body?.resume);
    // Anyone with access may edit, but picking a template their plan doesn't include is still refused. Keeping the
    // template someone else chose is fine.
    const existing = store.getShared(req.params.id, req.user.id);
    if (!existing) return noSuchProfile(res);
    if (resume.settings.template !== existing.resume.settings.template && refuseTemplate(req, res, resume)) return;
    const result = store.saveShared(req.params.id, req.user.id, { baseRevision, name: cleanName(req.body?.name), resume });
    if (result === 'denied') return noSuchProfile(res);
    if (result.conflict) return res.status(409).json({ error: 'This profile was changed by someone else.', current: result.current });
    res.json({ revision: result.revision });
  });

  // The owner stops sharing. Everyone else loses access at once. The owner keeps their own copy in their browser.
  app.delete('/api/shared/:id', writeLimit, requireUser, sharedIdOf, (req, res) => {
    const role = store.sharedRoleOf(req.params.id, req.user.id);
    if (!role) return noSuchProfile(res);
    if (role !== 'owner') return res.status(403).json({ error: 'Only the owner can stop sharing a profile. You can leave it instead.' });
    store.unshare(req.params.id, req.user.id);
    res.status(204).end();
  });

  app.post('/api/shared/:id/invites', inviteLimit, requireUser, sharedIdOf, json, (req, res) => {
    const role = store.sharedRoleOf(req.params.id, req.user.id);
    if (!role) return noSuchProfile(res);
    if (role !== 'owner') return res.status(403).json({ error: 'Only the owner can invite people.' });
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (!EMAIL_RE.test(email) || email.length > 254) return res.status(422).json({ error: 'Enter the Google account email address of the person to invite.' });
    const { result, invitation, max } = store.invite(req.params.id, req.user.id, email);
    if (result === 'self') return res.status(422).json({ error: 'That’s your own address: you already have access.' });
    if (result === 'member') return res.status(409).json({ error: 'That person already has access.' });
    if (result === 'limit') return res.status(403).json({ error: `A profile can be shared with up to ${max} people, counting invitations not yet answered.` });
    if (result !== 'ok') return noSuchProfile(res);
    res.status(201).json(invitation);
  });

  app.delete('/api/shared/:id/invites/:inviteId', writeLimit, requireUser, sharedIdOf, (req, res) => {
    if (!store.revokeInvite(req.params.id, req.user.id, req.params.inviteId)) return noSuchProfile(res);
    res.status(204).end();
  });

  // The owner removes someone, or someone leaves. The id is the person's account id.
  app.delete('/api/shared/:id/members/:userId', writeLimit, requireUser, sharedIdOf, (req, res) => {
    if (!store.sharedRoleOf(req.params.id, req.user.id)) return noSuchProfile(res);
    if (!store.removeMember(req.params.id, req.user.id, req.params.userId)) return res.status(404).json({ error: 'That person isn’t on this profile.' });
    res.status(204).end();
  });

  app.post('/api/invitations/:inviteId/accept', writeLimit, requireUser, (req, res) => {
    const { result, sharedId } = store.acceptInvitation(req.params.inviteId, req.user);
    if (result !== 'ok') return res.status(404).json({ error: 'This invitation isn’t available. It may have expired or been withdrawn.' });
    res.json({ sharedId });
  });

  app.post('/api/invitations/:inviteId/decline', writeLimit, requireUser, (req, res) => {
    if (!store.declineInvitation(req.params.inviteId, req.user)) return res.status(404).json({ error: 'This invitation isn’t available.' });
    res.status(204).end();
  });

  app.post('/api/me/links/claim', writeLimit, requireUser, json, (req, res) => {
    const { slug, editToken, profileId } = req.body ?? {};
    if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof editToken !== 'string') {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    const result = store.claim(slug, editToken, req.user.id, profileIdOf(profileId));
    if (result === 'missing') return res.status(404).json({ error: 'Link not found.' });
    if (result === 'denied') return res.status(403).json({ error: 'Not allowed to change this link.' });
    res.status(204).end();
  });

  /* ---------- Administration ---------- */

  const adminLimit = limit(120, 1);
  const adminJson = express.json({ limit: '2kb' });
  const adminView = (user) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    plan: planIdOf(user),
    planExpiresAt: user.planExpiresAt,
    banned: Boolean(user.bannedAt),
    bannedAt: user.bannedAt,
    links: user.links,
    createdAt: user.createdAt,
    isAdmin: isAdmin(user),
  });
  const adminPage = readFileSync(path('./admin.html'), 'utf8');
  const adminScript = readFileSync(path('./admin.js'), 'utf8');
  // The files carry no data, but they are only handed to the admin all the same.
  const adminAsset = (type, body) => [adminLimit, requireAdmin, (_req, res) => res.type(type).send(body)];
  app.get('/admin', ...adminAsset('html', adminPage));
  app.get('/admin.js', ...adminAsset('js', adminScript));

  app.get('/api/admin/users', adminLimit, requireAdmin, (req, res) => {
    const page = Math.max(0, Number.parseInt(req.query.page, 10) || 0);
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    const PAGE_SIZE = 25;
    const { users, matching } = store.listUsers({ query, limit: PAGE_SIZE, offset: page * PAGE_SIZE });
    res.json({ users: users.map(adminView), matching, page, pageSize: PAGE_SIZE, totals: store.userTotals() });
  });

  // Daily totals for the last 14 days (up to 90 with ?days=), and how many accounts were seen in the last day, week and month.
  app.get('/api/admin/stats', adminLimit, requireAdmin, (req, res) => {
    const days = Math.min(90, Math.max(1, Number.parseInt(req.query.days, 10) || 14));
    res.json(store.stats(days));
  });

  // `{ "plan": "premium" }` for good, `{ "plan": "premium", "days": 30 }` for a while, `{ "plan": "free" }` to end it.
  app.put('/api/admin/users/:id/plan', adminLimit, requireAdmin, adminJson, (req, res) => {
    const { plan, days } = req.body ?? {};
    if (plan !== 'free' && plan !== 'premium') return res.status(422).json({ error: 'Choose free or premium.' });
    if (days !== undefined && days !== null && (plan !== 'premium' || !Number.isInteger(days) || days < 1 || days > 36_500)) {
      return res.status(422).json({ error: 'Days must be a whole number from 1 to 36500, and only applies to premium.' });
    }
    if (!store.findUserById(req.params.id)) return res.status(404).json({ error: 'No such account.' });
    store.setPlan(req.params.id, plan, days ? new Date(Date.now() + days * 86_400_000).toISOString() : null);
    console.log(`Admin set account ${req.params.id} to ${plan}${days ? ` for ${days} days` : ''}`);
    res.json({ user: adminView(store.findUserById(req.params.id)) });
  });

  // `{ "banned": true }` signs the account out everywhere and stops it signing in. `{ "banned": false }` lifts that.
  app.put('/api/admin/users/:id/ban', adminLimit, requireAdmin, adminJson, (req, res) => {
    if (typeof req.body?.banned !== 'boolean') return res.status(422).json({ error: 'Invalid request.' });
    const target = store.findUserById(req.params.id);
    if (!target) return res.status(404).json({ error: 'No such account.' });
    if (req.body.banned && isAdmin(target)) return res.status(409).json({ error: 'The admin account can’t be banned.' });
    store.setBanned(target.id, req.body.banned);
    console.log(`Admin ${req.body.banned ? 'banned' : 'unbanned'} account ${target.id}`);
    res.json({ user: adminView(store.findUserById(target.id)) });
  });

  app.delete('/api/me', writeLimit, requireUser, (req, res) => {
    store.deleteUser(req.user.id);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  app.put('/api/resumes/:slug', writeLimit, requireLink, json, (req, res) => {
    const resume = readPublishable(req, res);
    if (!resume) return;
    if (refuseTemplate(req, res, resume)) return;
    store.update(req.params.slug, resume);
    res.json({ slug: req.params.slug, path: `/r/${req.params.slug}` });
  });

  // `{ "slug": "ann-lee" }` picks a custom address, and `{ "slug": null }` a new random one.
  // The old address stops working straight away.
  app.post('/api/resumes/:slug/address', writeLimit, requireLink, json, (req, res) => {
    const wanted = req.body?.slug ?? null;
    if (wanted !== null) {
      if (!entitlementsOf(planOf(req)).customAddress) return premiumRequired(res, 'Custom addresses are part of Premium.');
      const problem = slugProblem(wanted);
      if (problem) return res.status(422).json({ error: problem });
    }
    if (wanted === req.params.slug) return res.json({ slug: wanted, path: `/r/${wanted}` });
    const slug = store.rename(req.params.slug, wanted);
    if (!slug) return res.status(409).json({ error: 'That address is already taken. Please pick another.' });
    res.json({ slug, path: `/r/${slug}` });
  });

  // `{ "password": "..." }` sets or changes the password, and `{ "password": null }` removes it. Changing or removing
  // it ends every unlock that was already given.
  app.put('/api/resumes/:slug/password', writeLimit, requireLink, json, async (req, res) => {
    const password = req.body?.password ?? null;
    if (password === null) {
      store.setPasswordHash(req.params.slug, null);
      return res.json({ protected: false });
    }
    const problem = passwordProblem(password);
    if (problem) return res.status(422).json({ error: problem });
    store.setPasswordHash(req.params.slug, await hashLinkPassword(password));
    res.json({ protected: true });
  });

  // `{ "enabled": true }` makes visitors press "Open" before a link shows anything, and `{ "enabled": false }` removes the step.
  app.put('/api/resumes/:slug/archive-protection', writeLimit, requireLink, json, (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(422).json({ error: 'Invalid request.' });
    store.setArchiveProtection(req.params.slug, req.body.enabled);
    res.json({ archiveProtection: req.body.enabled });
  });

  app.delete('/api/resumes/:slug', writeLimit, requireLink, (req, res) => {
    store.delete(req.params.slug);
    res.status(204).end();
  });

  // A public page carries the branding line unless the account that owns it is on a plan without it.
  // Links made without signing in belong to no plan, so they carry it.
  const brandingFor = (slug) => entitlementsOf(planIdOf(store.ownerPlanOf(slug))).branding;

  const publicHeaders = (res) =>
    res.set({
      'Content-Security-Policy': PUBLIC_CSP,
      'X-Robots-Tag': NO_COPIES,
      'Cache-Control': NO_TRANSFORM_PRIVATE,
    });

  const notFoundPage = (res) =>
    res
      .status(404)
      .type('html')
      .send(
        '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found</title>' +
          '<body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 20px">' +
          '<h1 style="font-size:1.4rem">This resume link doesn’t exist</h1>' +
          '<p>It may have been removed by its owner, or the address may be incomplete.</p><p><a href="/">Create your own resume</a></p>',
      );

  /* ---------- Who may see a share link ---------- */

  const unlockCookie = (slug) => `cvgen_link_${slug}`;
  const PROMPT_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
  const gateSecret = store.secret('open-link');

  // Web archives and copying tools are turned away from share links before anything else happens.
  const refuseArchivers = (req, res, next) => {
    if (!ARCHIVER_RE.test(req.get('user-agent') ?? '')) return next();
    res
      .status(403)
      .set({ 'X-Robots-Tag': NO_COPIES, 'Cache-Control': 'private, no-store' })
      .type('html')
      .send('<!DOCTYPE html><meta charset="utf-8"><meta name="robots" content="noindex, nofollow, noarchive"><title>Not available</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:15vh auto;padding:0 20px"><h1 style="font-size:1.35rem">Archiving isn’t allowed</h1><p>Shared resumes are private, so web archives and copying tools can’t save them.</p>');
  };
  app.use('/r', refuseArchivers);

  // robots.txt asks the archives that read it to stay out. It is a request, not a lock: the button below is the lock.
  app.get('/robots.txt', (_req, res) => {
    res
      .type('text/plain')
      .set('Cache-Control', 'public, max-age=3600')
      .send(
        [
          '# Shared resumes are private. Please don\'t archive them.',
          ...['ia_archiver', 'archive.org_bot', 'special_archiver', 'Heritrix', 'ArchiveBot', 'Wayback'].flatMap((agent) => [`User-agent: ${agent}`, 'Disallow: /r/', '']),
          'User-agent: *',
          'Allow: /',
          '',
        ].join('\n'),
      );
  });

  // What a visitor must do before a link shows its content: enter its password, or, if it has none, press "Open".
  // A cookie for that one link then keeps it open for a while. The password wins when there is one.
  const accessKey = (link) => (link.passwordHash ? link.passwordHash : link.archiveProtection ? gateSecret : null);

  // The link's owner is never asked, and nor is anyone who already has been.
  const mayView = (req, slug, link) => {
    const key = accessKey(link);
    return !key || unlockTokenValid(readCookie(req, unlockCookie(slug)), key, slug) || store.authorize(slug, null, currentUser(req)?.id) === 'ok';
  };

  const promptHead = (title) =>
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="${NO_COPIES}"><title>${title}</title></head>` +
    '<body style="font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:14vh auto;padding:0 20px;color:#1d1d1f">';
  const buttonStyle = 'padding:10px 18px;font:inherit;font-weight:600;color:#fff;background:#1f4e5f;border:0;border-radius:8px;cursor:pointer';
  const promptHeaders = { 'Content-Security-Policy': PROMPT_CSP, 'X-Robots-Tag': NO_COPIES, 'Cache-Control': 'private, no-store, no-transform' };

  /** Asks for the password. It shows nothing about whose document this is. */
  const passwordPage = (res, slug, { wrong = false } = {}) =>
    res
      .status(wrong ? 401 : 200)
      .set(promptHeaders)
      .type('html')
      .send(
        promptHead('Password needed') +
          '<h1 style="font-size:1.35rem">This link is protected</h1>' +
          '<p>Enter the password you were given to open it.</p>' +
          (wrong ? '<p role="alert" style="color:#a4262c;font-weight:600">That password isn’t right. Please try again.</p>' : '') +
          `<form method="post" action="/r/${slug}" style="display:flex;gap:8px;flex-wrap:wrap">` +
          '<input type="password" name="password" required autofocus autocomplete="off" maxlength="200" aria-label="Password" style="flex:1;min-width:12rem;padding:10px;font:inherit;border:1px solid #8a8a92;border-radius:8px">' +
          `<button type="submit" style="${buttonStyle}">Open</button>` +
          '</form></body></html>',
      );

  /** The button every link without a password shows first. Nothing about the document is on it. */
  const openPage = (res, slug) =>
    res
      .status(200)
      .set(promptHeaders)
      .type('html')
      .send(
        promptHead('Open the resume') +
          '<h1 style="font-size:1.35rem">Someone shared a resume with you</h1>' +
          '<p>Press the button to open it.</p>' +
          `<form method="post" action="/r/${slug}"><input type="hidden" name="open" value="1"><button type="submit" style="${buttonStyle}">Open resume</button></form>` +
          '<p style="margin-top:28px;font-size:.85rem;color:#62626a">This step keeps web archives and automated tools from saving private details.</p></body></html>',
      );

  app.get('/r/:slug', (req, res) => {
    publicHeaders(res);
    const link = SLUG_RE.test(req.params.slug) ? store.getForViewing(req.params.slug) : null;
    if (!link) return notFoundPage(res);
    if (!mayView(req, req.params.slug, link)) return link.passwordHash ? passwordPage(res, req.params.slug) : openPage(res, req.params.slug);
    if (accessKey(link)) res.set('Cache-Control', 'private, no-store, no-transform'); // a page behind a step is never kept by a cache
    const before = `<nav class="public-bar"><a href="/">Make your own</a><a class="pdf-btn" href="/r/${req.params.slug}/pdf">Download PDF</a></nav>`;
    res.type('html').send(renderResumeDocument(link.resume, { css: resumeCss, before, branding: brandingFor(req.params.slug) }));
  });

  // Runs a rate limiter by hand, for the one case (wrong passwords) that needs a stricter limit than the rest.
  const passesLimit = (limiter, req, res) =>
    new Promise((resolve) => {
      res.once('finish', () => resolve(false));
      limiter(req, res, () => resolve(true));
    });

  app.post('/r/:slug', gateLimit, formBody, async (req, res) => {
    const slug = req.params.slug;
    const link = SLUG_RE.test(slug) ? store.getForViewing(slug) : null;
    if (!link) return notFoundPage(res);
    const key = accessKey(link);
    if (!key) return res.redirect(303, `/r/${slug}`);

    if (link.passwordHash) {
      if (!(await passesLimit(unlockLimit, req, res))) return; // too many guesses: the limiter has answered
      if (!(await checkLinkPassword(req.body?.password, link.passwordHash))) return passwordPage(res, slug, { wrong: true });
    } else if (req.body?.open !== '1') {
      return openPage(res, slug);
    }
    // The cookie covers this one link, and is only sent to its address.
    res.cookie(unlockCookie(slug), makeUnlockToken(key, slug), { httpOnly: true, sameSite: 'lax', secure, path: `/r/${slug}`, maxAge: UNLOCK_TTL_MS });
    res.redirect(303, `/r/${slug}`);
  });

  app.get('/r/:slug/pdf', pdfLimit, async (req, res) => {
    publicHeaders(res);
    const link = SLUG_RE.test(req.params.slug) ? store.getForViewing(req.params.slug) : null;
    if (!link) return notFoundPage(res);
    if (!mayView(req, req.params.slug, link)) return res.redirect(302, `/r/${req.params.slug}`);
    if (!spendAllowance(req, res, 'pdf')) return;
    await sendPdf(res, link.resume, brandingFor(req.params.slug));
  });

  const staticOptions = {
    setHeaders: (res, file) => {
      // HTML always revalidates, so that a new deployment shows up straight away.
      const maxAge = file.endsWith('.html') ? 0 : staticMaxAge;
      res.set('Cache-Control', `public, max-age=${maxAge}, no-transform`);
    },
  };
  // The About and privacy page. It's built once, with the version and a contact address filled in. The address is
  // optional, and is only used if it looks like an email address.
  const validContact = typeof contactEmail === 'string' && /^[^\s<>"'@]+@[^\s<>"'@]+\.[^\s<>"'@]+$/.test(contactEmail) ? contactEmail : null;
  const emailHtml = validContact ? `<a href="mailto:${esc(validContact)}">${esc(validContact)}</a>` : '';
  const contactHtml =
    emailHtml && contact ? `${emailHtml}, or use the form below.`
      : emailHtml || (contact ? 'use the form below.' : 'contact details haven’t been published yet.');
  // Parts of the page that only make sense when the contact form is switched on sit between these markers.
  const withContactParts = (html) =>
    html.replace(/<!--if:contact-->([\s\S]*?)<!--\/if:contact-->/g, (_all, inner) => (contact ? inner : ''));
  const aboutPage = withContactParts(readFileSync(path('./about.html'), 'utf8'))
    .replaceAll('{{VERSION}}', () => esc(version))
    .replaceAll('{{CONTACT}}', () => contactHtml);
  app.get('/about', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=0, no-transform').type('html').send(aboutPage);
  });
  app.get('/privacy', (_req, res) => res.redirect('/about#privacy')); // an address to give Google's consent screen

  app.use('/shared', express.static(path('../shared'), staticOptions));
  app.use(express.static(path('../public'), staticOptions));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((_req, res) => notFoundPage(res));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That resume is too large. Try a smaller photo.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    if (err instanceof PdfBusyError) {
      store.count('pdf_busy');
      return res.status(503).json({ error: 'The PDF service is busy. Please try again shortly.' });
    }
    store.count('error');
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return app;
}
