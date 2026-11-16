import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { MAX_COLLABORATORS } from '../shared/schema.js';

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 symbols, no look-alikes
const SLUG_LENGTH = 16; // 80 bits: links are the only access control, so they must be unguessable
// Random slugs are 16 characters from the alphabet above. Custom ones (see shared/slug.js) are looser, so this covers both.
export { SLUG_RE } from '../shared/slug.js';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const hashToken = (token) => createHash('sha256').update(token).digest();
const now = () => new Date().toISOString();

function newSlug() {
  return Array.from(randomBytes(SLUG_LENGTH), (b) => SLUG_ALPHABET[b % 32]).join('');
}

/** Published resumes, accounts, sessions and saved drafts. Secret tokens are only stored hashed. */
export function createStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS resumes (
      slug TEXT PRIMARY KEY,
      token_hash BLOB NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      google_sub TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash BLOB PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS drafts (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  // Databases created before accounts existed have no owner column.
  if (!db.pragma('table_info(resumes)').some((column) => column.name === 'user_id')) {
    db.exec('ALTER TABLE resumes ADD COLUMN user_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS resumes_user ON resumes(user_id)');
  // Accounts made before plans existed are on the free plan. A premium plan may have an end date (ISO text).
  const userColumns = db.pragma('table_info(users)').map((column) => column.name);
  if (!userColumns.includes('plan')) db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free'");
  if (!userColumns.includes('plan_expires_at')) db.exec('ALTER TABLE users ADD COLUMN plan_expires_at TEXT');
  // Whether Google vouched for the email address. Invitations to collaborate only ever match a verified address.
  // Accounts from before this was recorded count as unverified until the person signs in again.
  if (!userColumns.includes('email_verified')) db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  // A banned account can't sign in and its sessions stop working. Nothing it owns is deleted, so a ban can be lifted.
  if (!userColumns.includes('banned_at')) db.exec('ALTER TABLE users ADD COLUMN banned_at TEXT');
  // When the account was last seen (ISO text), for the admin's activity counts. Only ever the day is needed.
  if (!userColumns.includes('last_seen_at')) db.exec('ALTER TABLE users ADD COLUMN last_seen_at TEXT');
  // Daily totals for the admin: how many PDFs, links and failures there were each day (UTC). Only counts are kept, never who.
  db.exec('CREATE TABLE IF NOT EXISTS daily_stats (day TEXT NOT NULL, metric TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric))');
  const bumpStat = db.prepare('INSERT INTO daily_stats (day, metric, n) VALUES (?, ?, 1) ON CONFLICT(day, metric) DO UPDATE SET n = n + 1');
  const pruneStats = db.prepare('DELETE FROM daily_stats WHERE day < ?');
  const selectStats = db.prepare('SELECT day, metric, n FROM daily_stats WHERE day >= ?');
  const selectSignups = db.prepare('SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY day');
  const countActive = db.prepare('SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= ?');
  const touchSeen = db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR substr(last_seen_at, 1, 10) < ?)');
  const STAT_KEEP_DAYS = 400;
  let prunedOn = '';
  const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
  // Links made before profiles existed belong to no profile.
  if (!db.pragma('table_info(resumes)').some((column) => column.name === 'profile_id')) {
    db.exec('ALTER TABLE resumes ADD COLUMN profile_id TEXT');
  }

  // A link can have a password, kept only as a salted hash. Links made before this have none.
  if (!db.pragma('table_info(resumes)').some((column) => column.name === 'password_hash')) {
    db.exec('ALTER TABLE resumes ADD COLUMN password_hash TEXT');
  }

  // Every link asks visitors to press "Open" before showing anything, so web archives and bots only ever see that
  // button. The owner can turn it off for a link. Links made before this have it on.
  if (!db.pragma('table_info(resumes)').some((column) => column.name === 'archive_protection')) {
    db.exec('ALTER TABLE resumes ADD COLUMN archive_protection INTEGER NOT NULL DEFAULT 1');
  }
  db.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)');

  // Allowances for people who aren't signed in. Each row is one use, keyed by a keyed hash of the visitor's address
  // (never the address itself), and is deleted once it is older than any window that counts it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS allowance_uses (kind TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS allowance_uses_lookup ON allowance_uses(kind, who, at);
  `);
  // One row per Checkout session that was paid for, so a payment that Stripe reports twice is only applied once, and a
  // refund can find the account it belongs to. No card details: only Stripe's reference numbers and the amount.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      payment_intent TEXT,
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      created_at TEXT NOT NULL,
      refunded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS payments_intent ON payments(payment_intent);
  `);
  const insertPayment = db.prepare('INSERT OR IGNORE INTO payments (session_id, user_id, payment_intent, amount, currency, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const selectPaymentByIntent = db.prepare('SELECT session_id, user_id, refunded_at FROM payments WHERE payment_intent = ?');
  const markRefunded = db.prepare('UPDATE payments SET refunded_at = ? WHERE session_id = ?');
  const selectUserExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const countUses =db.prepare('SELECT COUNT(*) AS n FROM allowance_uses WHERE kind = ? AND who = ? AND at > ?');
  const insertUse = db.prepare('INSERT INTO allowance_uses (kind, who, at) VALUES (?, ?, ?)');
  const deleteOldUses = db.prepare('DELETE FROM allowance_uses WHERE at <= ?');
  const LONGEST_WINDOW_MS = 24 * 3_600_000;

  // Profiles that several people edit. The content lives here, not in anyone's private draft. The owner made it;
  // members are people who were invited by email and accepted. An invitation is for one email address and is only
  // ever honoured for an account whose Google-verified email is exactly that address.
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_profiles (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
    CREATE INDEX IF NOT EXISTS shared_owner ON shared_profiles(owner_id);
    CREATE TABLE IF NOT EXISTS profile_members (
      profile_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (profile_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS members_user ON profile_members(user_id);
    CREATE TABLE IF NOT EXISTS profile_invites (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      email TEXT NOT NULL,
      invited_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      UNIQUE (profile_id, email)
    );
    CREATE INDEX IF NOT EXISTS invites_email ON profile_invites(email);
  `);
  const selectShared = db.prepare('SELECT * FROM shared_profiles WHERE id = ?');
  const insertShared = db.prepare('INSERT INTO shared_profiles (id, owner_id, name, data, revision, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?)');
  const updateShared = db.prepare('UPDATE shared_profiles SET name = ?, data = ?, revision = revision + 1, updated_at = ?, updated_by = ? WHERE id = ?');
  const countOwnedShared = db.prepare('SELECT COUNT(*) AS n FROM shared_profiles WHERE owner_id = ?');
  const selectOwnedSharedIds = db.prepare('SELECT id FROM shared_profiles WHERE owner_id = ? ORDER BY created_at, id');
  const selectMemberOf = db.prepare('SELECT profile_id FROM profile_members WHERE user_id = ? ORDER BY added_at, profile_id');
  const selectMember = db.prepare('SELECT 1 FROM profile_members WHERE profile_id = ? AND user_id = ?');
  const selectMembers = db.prepare('SELECT users.id, users.name, users.email FROM profile_members JOIN users ON users.id = profile_members.user_id WHERE profile_members.profile_id = ? ORDER BY profile_members.added_at');
  const countMembers = db.prepare('SELECT COUNT(*) AS n FROM profile_members WHERE profile_id = ?');
  const insertMember = db.prepare('INSERT OR IGNORE INTO profile_members (profile_id, user_id, added_at) VALUES (?, ?, ?)');
  const deleteMember = db.prepare('DELETE FROM profile_members WHERE profile_id = ? AND user_id = ?');
  const selectInvites = db.prepare('SELECT id, email, expires_at AS expiresAt FROM profile_invites WHERE profile_id = ? AND expires_at > ? ORDER BY created_at');
  const countInvites = db.prepare('SELECT COUNT(*) AS n FROM profile_invites WHERE profile_id = ? AND expires_at > ?');
  const selectInviteByEmail = db.prepare('SELECT id FROM profile_invites WHERE profile_id = ? AND email = ?');
  const upsertInvite = db.prepare(`
    INSERT INTO profile_invites (id, profile_id, email, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(profile_id, email) DO UPDATE SET invited_by = excluded.invited_by, expires_at = excluded.expires_at
    RETURNING id, email, expires_at AS expiresAt
  `);
  const selectInvite = db.prepare('SELECT id, profile_id, email, expires_at FROM profile_invites WHERE id = ?');
  const deleteInvite = db.prepare('DELETE FROM profile_invites WHERE id = ?');
  const selectInvitesFor = db.prepare(`
    SELECT profile_invites.id, shared_profiles.name AS profileName, owners.name AS ownerName, owners.email AS ownerEmail, profile_invites.expires_at AS expiresAt
    FROM profile_invites
    JOIN shared_profiles ON shared_profiles.id = profile_invites.profile_id
    JOIN users AS owners ON owners.id = shared_profiles.owner_id
    WHERE profile_invites.email = ? AND profile_invites.expires_at > ?
    ORDER BY profile_invites.created_at
  `);
  const selectUserBrief = db.prepare('SELECT id, name, email FROM users WHERE id = ?');
  const selectMemberByEmail = db.prepare('SELECT users.id FROM profile_members JOIN users ON users.id = profile_members.user_id WHERE profile_members.profile_id = ? AND lower(users.email) = ?');
  const MAX_OWNED_SHARED = 10;
  const INVITE_TTL_MS = 30 * 24 * 3_600_000;

  const insertResume = db.prepare(
    'INSERT INTO resumes (slug, token_hash, data, created_at, updated_at, user_id, profile_id, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const selectResume = db.prepare('SELECT data, password_hash, archive_protection FROM resumes WHERE slug = ?');
  const updateArchiveProtection = db.prepare('UPDATE resumes SET archive_protection = ?, updated_at = ? WHERE slug = ?');
  const selectSetting = db.prepare('SELECT value FROM settings WHERE name = ?');
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (name, value) VALUES (?, ?)');
  const updatePassword = db.prepare('UPDATE resumes SET password_hash = ?, updated_at = ? WHERE slug = ?');
  const selectAccess = db.prepare('SELECT token_hash, user_id FROM resumes WHERE slug = ?');
  const updateResume = db.prepare('UPDATE resumes SET data = ?, updated_at = ? WHERE slug = ?');
  const deleteResume = db.prepare('DELETE FROM resumes WHERE slug = ?');
  const renameResume = db.prepare('UPDATE resumes SET slug = ?, updated_at = ? WHERE slug = ?');
  // Claiming also replaces the edit token with one nobody has, so a copy of the old token (in a backup of someone's
  // browser data, say) stops working once the link belongs to an account.
  const setOwner = db.prepare('UPDATE resumes SET user_id = ?, profile_id = ?, updated_at = ?, token_hash = ? WHERE slug = ?');
  const selectLinks = db.prepare(
    'SELECT slug, data, updated_at, profile_id, password_hash IS NOT NULL AS protected, archive_protection FROM resumes WHERE user_id = ? ORDER BY updated_at DESC, slug',
  );

  const upsertUser = db.prepare(`
    INSERT INTO users (id, google_sub, email, name, created_at, email_verified) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email, name = excluded.name, email_verified = excluded.email_verified
    RETURNING id, email, name, email_verified AS emailVerified, banned_at AS bannedAt
  `);
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const selectSessionUser = db.prepare(`
    SELECT users.id, users.email, users.name, users.plan, users.plan_expires_at AS planExpiresAt, users.email_verified AS emailVerified FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.banned_at IS NULL
  `);
  const selectUserByEmail = db.prepare('SELECT id, email, name, plan, plan_expires_at AS planExpiresAt FROM users WHERE lower(email) = lower(?)');
  const updatePlan = db.prepare('UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?');
  const selectOwnerPlan = db.prepare(`
    SELECT users.plan AS plan, users.plan_expires_at AS planExpiresAt FROM resumes
    LEFT JOIN users ON users.id = resumes.user_id
    WHERE resumes.slug = ?
  `);
  const USER_ROW = `
    SELECT users.id, users.email, users.name, users.plan, users.plan_expires_at AS planExpiresAt, users.banned_at AS bannedAt,
      users.email_verified AS emailVerified, users.created_at AS createdAt,
      (SELECT COUNT(*) FROM resumes WHERE resumes.user_id = users.id) AS links
    FROM users`;
  const selectUserById = db.prepare(`${USER_ROW} WHERE users.id = ?`);
  const searchUsers = db.prepare(`${USER_ROW} WHERE (? = '' OR instr(lower(users.email), ?) > 0 OR instr(lower(users.name), ?) > 0)
    ORDER BY users.created_at DESC, users.id LIMIT ? OFFSET ?`);
  const countSearchedUsers = db.prepare("SELECT COUNT(*) AS n FROM users WHERE (? = '' OR instr(lower(email), ?) > 0 OR instr(lower(name), ?) > 0)");
  const selectUserTotals = db.prepare(`
    SELECT COUNT(*) AS users,
      COALESCE(SUM(plan = 'premium' AND (plan_expires_at IS NULL OR plan_expires_at > ?)), 0) AS premium,
      COALESCE(SUM(banned_at IS NOT NULL), 0) AS banned FROM users`);
  const updateBanned = db.prepare('UPDATE users SET banned_at = ? WHERE id = ?');
  const deleteUserSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const deleteExpiredSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  const selectDraft = db.prepare('SELECT data, revision, updated_at FROM drafts WHERE user_id = ?');
  const upsertDraft = db.prepare(`
    INSERT INTO drafts (user_id, data, revision, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, revision = excluded.revision, updated_at = excluded.updated_at
  `);

  const getDraft = (userId) => {
    const row = selectDraft.get(userId);
    return row ? { data: JSON.parse(row.data), revision: row.revision, updatedAt: row.updated_at } : null;
  };

  const saveDraft = db.transaction((userId, resume, baseRevision) => {
    const current = selectDraft.get(userId)?.revision ?? 0;
    if (current !== baseRevision) return { conflict: true, current: getDraft(userId) };
    const revision = current + 1;
    upsertDraft.run(userId, JSON.stringify(resume), revision, now());
    return { conflict: false, revision };
  });

  const deleteUser = db.transaction((userId) => {
    // Profiles this person owns go, and with them the other people's access. Their own memberships and invitations go too.
    for (const { id } of selectOwnedSharedIds.all(userId)) {
      db.prepare('DELETE FROM profile_members WHERE profile_id = ?').run(id);
      db.prepare('DELETE FROM profile_invites WHERE profile_id = ?').run(id);
      db.prepare('DELETE FROM shared_profiles WHERE id = ?').run(id);
    }
    db.prepare('DELETE FROM profile_members WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM profile_invites WHERE invited_by = ?').run(userId);
    db.prepare('UPDATE shared_profiles SET updated_by = NULL WHERE updated_by = ?').run(userId);
    db.prepare('DELETE FROM resumes WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM drafts WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });

  /** 'owner', 'editor', or null: whether this person may open the profile at all. */
  const roleIn = (row, userId) => {
    if (!row || !userId) return null;
    if (row.owner_id === userId) return 'owner';
    return selectMember.get(row.id, userId) ? 'editor' : null;
  };
  const briefOf = (userId) => (userId ? (selectUserBrief.get(userId) ?? null) : null);
  const describeShared = (row, role) => {
    const owner = briefOf(row.owner_id);
    return {
      id: row.id,
      role,
      name: row.name,
      resume: JSON.parse(row.data).resume,
      revision: row.revision,
      updatedAt: row.updated_at,
      updatedBy: briefOf(row.updated_by)?.name ?? '',
      owner: { id: owner?.id ?? row.owner_id, name: owner?.name ?? '', email: owner?.email ?? '' },
      members: selectMembers.all(row.id),
      invites: role === 'owner' ? selectInvites.all(row.id, Date.now()) : [],
    };
  };
  const normalEmail = (email) => String(email ?? '').trim().toLowerCase();
  // An invitation can be used by an account whose Google-verified email is exactly the invited address.
  const invitationMatches = (invite, user) => Boolean(invite && user?.emailVerified && invite.expires_at > Date.now() && normalEmail(user.email) === invite.email);

  const tokenMatches = (row, token) => Boolean(token) && timingSafeEqual(row.token_hash, hashToken(token));

  return {
    /* ---------- Published links ---------- */

    /** `slug` is a custom address, already validated by the caller. Returns null if someone has it. */
    create(resume, userId = null, profileId = null, slug = null, passwordHash = null) {
      const editToken = randomBytes(32).toString('base64url');
      const time = now();
      const row = [hashToken(editToken), JSON.stringify(resume), time, time, userId, profileId, passwordHash];
      if (slug) {
        try {
          insertResume.run(slug, ...row);
        } catch (error) {
          if (String(error.code).startsWith('SQLITE_CONSTRAINT')) return null;
          throw error;
        }
        return { slug, editToken };
      }
      const random = newSlug();
      insertResume.run(random, ...row);
      return { slug: random, editToken };
    },

    /** Gives a link a new address: a custom one, or a fresh random one if `slug` is null. Null if it's taken. */
    rename(oldSlug, slug = null) {
      const target = slug ?? newSlug();
      try {
        renameResume.run(target, now(), oldSlug);
      } catch (error) {
        if (String(error.code).startsWith('SQLITE_CONSTRAINT')) return null;
        throw error;
      }
      return target;
    },

    /** Whether an address is in use. */
    has(slug) {
      return selectResume.get(slug) !== undefined;
    },

    /** A link's content and its password hash (null if it has none), for deciding whether to show it. */
    getForViewing(slug) {
      const row = selectResume.get(slug);
      return row ? { resume: JSON.parse(row.data), passwordHash: row.password_hash, archiveProtection: row.archive_protection !== 0 } : null;
    },

    /** Turns the "press Open first" step on or off for a link. */
    setArchiveProtection(slug, enabled) {
      updateArchiveProtection.run(enabled ? 1 : 0, now(), slug);
    },

    /** A secret of this server's own, made the first time it's asked for and kept. It signs the "Open" cookies. */
    secret(name) {
      insertSetting.run(name, randomBytes(32).toString('base64url'));
      return selectSetting.get(name).value;
    },

    /**
     * Spends one use of an allowance: `max` uses of `kind` per `windowMs` for `who` (any string; callers pass a keyed
     * hash). Returns true if there was room, false if not. A refused attempt isn't counted, so waiting is enough.
     */
    spend(kind, who, max, windowMs) {
      const time = Date.now();
      return db.transaction(() => {
        if (Math.random() < 0.02) deleteOldUses.run(time - LONGEST_WINDOW_MS);
        if (countUses.get(kind, who, time - windowMs).n >= max) return false;
        insertUse.run(kind, who, time);
        return true;
      })();
    },

    /** How many uses are left; for tests and for telling people when to come back. */
    uses(kind, who, windowMs) {
      return countUses.get(kind, who, Date.now() - windowMs).n;
    },

    /** Sets a link's password hash, or removes the password with null. */
    setPasswordHash(slug, hash) {
      updatePassword.run(hash, now(), slug);
    },

    get(slug) {
      const row = selectResume.get(slug);
      return row ? JSON.parse(row.data) : null;
    },

    /** 'missing' if no such link, 'denied' if neither the token nor the user may change it, otherwise 'ok'. */
    authorize(slug, token, userId = null) {
      const row = selectAccess.get(slug);
      if (!row) return 'missing';
      if (tokenMatches(row, token)) return 'ok';
      return userId && row.user_id === userId ? 'ok' : 'denied';
    },

    update(slug, resume) {
      updateResume.run(JSON.stringify(resume), now(), slug);
    },

    delete(slug) {
      deleteResume.run(slug);
    },

    /** Moves an anonymous link into an account. Proving control takes the link's edit token. */
    claim(slug, token, userId, profileId = null) {
      const row = selectAccess.get(slug);
      if (!row) return 'missing';
      if (!tokenMatches(row, token)) return 'denied';
      if (row.user_id && row.user_id !== userId) return 'denied';
      setOwner.run(userId, profileId, now(), hashToken(randomBytes(32).toString('base64url')), slug);
      return 'ok';
    },

    /** Newest first. The content lets the editor tell which profiles have edits their link doesn't show yet. */
    listLinks(userId) {
      return selectLinks.all(userId).map((row) => ({
        slug: row.slug,
        profileId: row.profile_id,
        updatedAt: row.updated_at,
        publishedJson: row.data,
        protected: Boolean(row.protected),
        archiveProtection: row.archive_protection !== 0,
      }));
    },

    /* ---------- Accounts and sessions ---------- */

    upsertUser({ sub, email, name, emailVerified = false }) {
      return upsertUser.get(randomUUID(), sub, email, name, now(), emailVerified ? 1 : 0);
    },

    createSession(userId) {
      deleteExpiredSessions.run(Date.now());
      const token = randomBytes(32).toString('base64url');
      insertSession.run(hashToken(token), userId, Date.now() + SESSION_TTL_MS);
      return token;
    },

    getSessionUser(token) {
      return token ? (selectSessionUser.get(hashToken(token), Date.now()) ?? null) : null;
    },

    deleteSession(token) {
      if (token) deleteSession.run(hashToken(token));
    },

    /* ---------- Plans ---------- */

    findUserByEmail(email) {
      return selectUserByEmail.get(String(email)) ?? null;
    },

    /** `plan` is 'free' or 'premium'. `expiresAt` is an ISO date, or null for no end. */
    setPlan(userId, plan, expiresAt = null) {
      if (plan !== 'free' && plan !== 'premium') throw new Error(`Unknown plan: ${plan}`);
      updatePlan.run(plan, plan === 'free' ? null : expiresAt, userId);
    },

    /**
     * A paid Checkout session gives the account Premium for good. Returns 'granted', 'duplicate' (already applied)
     * or 'unknown-user' (the account has since been deleted: nothing is granted).
     */
    recordPayment({ sessionId, userId, paymentIntent = null, amount, currency }) {
      return db.transaction(() => {
        if (!selectUserExists.get(userId)) return 'unknown-user';
        if (insertPayment.run(sessionId, userId, paymentIntent, amount, currency, now()).changes === 0) return 'duplicate';
        updatePlan.run('premium', null, userId);
        return 'granted';
      })();
    },

    /** A fully refunded payment takes Premium back. Returns the account's id, or null if it wasn't one of ours. */
    refundPayment(paymentIntent) {
      return db.transaction(() => {
        const row = paymentIntent ? selectPaymentByIntent.get(paymentIntent) : null;
        if (!row || row.refunded_at) return null;
        markRefunded.run(now(), row.session_id);
        updatePlan.run('free', null, row.user_id);
        return row.user_id;
      })();
    },

    /* ---------- Profiles shared between people ---------- */

    /** Turns a profile into a shared one. Null if this person already owns as many as they may. */
    createShared(ownerId, name, resume) {
      if (countOwnedShared.get(ownerId).n >= MAX_OWNED_SHARED) return null;
      const id = randomBytes(12).toString('hex');
      const time = now();
      insertShared.run(id, ownerId, name, JSON.stringify({ resume }), time, time, ownerId);
      return { id, revision: 1 };
    },

    /** The profile as `userId` may see it, or null if they have no access (a missing profile looks the same). */
    getShared(id, userId) {
      const row = selectShared.get(String(id));
      const role = roleIn(row, userId);
      return role ? describeShared(row, role) : null;
    },

    /** Every shared profile this person owns or was invited to. */
    listSharedFor(userId) {
      const ids = [...selectOwnedSharedIds.all(userId).map((r) => r.id), ...selectMemberOf.all(userId).map((r) => r.profile_id)];
      return ids.map((id) => this.getShared(id, userId)).filter(Boolean);
    },

    /** 'owner', 'editor' or null, without loading the content. */
    sharedRoleOf(id, userId) {
      return roleIn(selectShared.get(String(id)), userId);
    },

    /** Just who owns it: used to decide whose profile limit a profile counts against. */
    sharedOwnerOf(id) {
      return selectShared.get(String(id))?.owner_id ?? null;
    },

    /**
     * Saves a new version if it was made from the latest one. Otherwise nothing changes and the latest is returned, so
     * the editor can merge. Returns 'denied' for someone with no access.
     */
    saveShared(id, userId, { baseRevision, name, resume }) {
      return db.transaction(() => {
        const row = selectShared.get(String(id));
        const role = roleIn(row, userId);
        if (!role) return 'denied';
        if (row.revision !== baseRevision) return { conflict: true, current: describeShared(row, role) };
        updateShared.run(name, JSON.stringify({ resume }), now(), userId, row.id);
        return { conflict: false, revision: row.revision + 1 };
      })();
    },

    /** The owner stops sharing: the shared copy is deleted and everyone else loses access. */
    unshare(id, ownerId) {
      return db.transaction(() => {
        const row = selectShared.get(String(id));
        if (!row || row.owner_id !== ownerId) return false;
        db.prepare('DELETE FROM profile_members WHERE profile_id = ?').run(row.id);
        db.prepare('DELETE FROM profile_invites WHERE profile_id = ?').run(row.id);
        db.prepare('DELETE FROM shared_profiles WHERE id = ?').run(row.id);
        return true;
      })();
    },

    /** Owner only. 'ok' with the invitation, or why not: 'denied', 'self', 'member', 'limit'. */
    invite(id, ownerId, email) {
      return db.transaction(() => {
        const row = selectShared.get(String(id));
        if (!row || row.owner_id !== ownerId) return { result: 'denied' };
        const address = normalEmail(email);
        const owner = briefOf(ownerId);
        if (owner && normalEmail(owner.email) === address) return { result: 'self' };
        if (selectMemberByEmail.get(row.id, address)) return { result: 'member' };
        const already = selectInviteByEmail.get(row.id, address);
        if (!already && countMembers.get(row.id).n + countInvites.get(row.id, Date.now()).n >= MAX_COLLABORATORS) return { result: 'limit', max: MAX_COLLABORATORS };
        const time = Date.now();
        const invitation = upsertInvite.get(randomBytes(9).toString('hex'), row.id, address, ownerId, new Date(time).toISOString(), time + INVITE_TTL_MS);
        return { result: 'ok', invitation };
      })();
    },

    revokeInvite(id, ownerId, inviteId) {
      return db.transaction(() => {
        const row = selectShared.get(String(id));
        const invite = selectInvite.get(String(inviteId));
        if (!row || row.owner_id !== ownerId || !invite || invite.profile_id !== row.id) return false;
        deleteInvite.run(invite.id);
        return true;
      })();
    },

    /** The owner removes someone, or a member leaves. The owner can't be removed: they stop sharing instead. */
    removeMember(id, actorId, userId) {
      return db.transaction(() => {
        const row = selectShared.get(String(id));
        if (!row || userId === row.owner_id) return false;
        if (actorId !== row.owner_id && actorId !== userId) return false;
        return deleteMember.run(row.id, userId).changes > 0;
      })();
    },

    /** Invitations waiting for this account: only if Google vouched for its email, and only for exactly that address. */
    invitationsFor(user) {
      if (!user?.emailVerified) return [];
      return selectInvitesFor.all(normalEmail(user.email), Date.now());
    },

    /** Accepting makes the person a member. 'denied' unless the invitation is for their verified email. */
    acceptInvitation(inviteId, user) {
      return db.transaction(() => {
        const invite = selectInvite.get(String(inviteId));
        if (!invitationMatches(invite, user)) return { result: 'denied' };
        if (!selectShared.get(invite.profile_id)) return { result: 'denied' };
        deleteInvite.run(invite.id);
        insertMember.run(invite.profile_id, user.id, now());
        return { result: 'ok', sharedId: invite.profile_id };
      })();
    },

    declineInvitation(inviteId, user) {
      return db.transaction(() => {
        const invite = selectInvite.get(String(inviteId));
        if (!invitationMatches(invite, user)) return false;
        deleteInvite.run(invite.id);
        return true;
      })();
    },

    /** The plan of the account that owns a link, or null values for a link made without signing in. */
    ownerPlanOf(slug) {
      return selectOwnerPlan.get(slug) ?? { plan: null, planExpiresAt: null };
    },

    deleteUser,

    /* ---------- Administration ---------- */

    /** Adds one to today's total for `metric` ('pdf', 'link', 'pdf_busy' or 'error'). */
    count(metric) {
      const today = dayOf();
      bumpStat.run(today, metric);
      if (prunedOn !== today) {
        prunedOn = today;
        pruneStats.run(dayOf(Date.now() - STAT_KEEP_DAYS * 86_400_000));
      }
    },

    /** Records that the account was seen today. Writes at most once a day per account. */
    touchUser(userId) {
      touchSeen.run(now(), userId, dayOf());
    },

    /** Daily totals for the last `days` days (oldest first, days with nothing included as zeros), and activity counts. */
    stats(days = 30) {
      const since = dayOf(Date.now() - (days - 1) * 86_400_000);
      const rows = new Map();
      const row = (day) => rows.get(day) ?? rows.set(day, { day, signups: 0, pdf: 0, link: 0, pdf_busy: 0, error: 0 }).get(day);
      for (const { day, metric, n } of selectStats.all(since)) if (metric in row(day)) row(day)[metric] = n;
      for (const { day, n } of selectSignups.all(since)) row(day).signups = n;
      const series = Array.from({ length: days }, (_, i) => row(dayOf(Date.now() - (days - 1 - i) * 86_400_000)));
      const active = (d) => countActive.get(new Date(Date.now() - d * 86_400_000).toISOString()).n;
      return { series, active: { day: active(1), week: active(7), month: active(30) } };
    },

    findUserById(userId) {
      return selectUserById.get(String(userId)) ?? null;
    },

    /** One page of accounts, newest first, optionally only those whose email or name contains `query`. */
    listUsers({ query = '', limit = 50, offset = 0 } = {}) {
      const q = String(query).trim().toLowerCase();
      return {
        users: searchUsers.all(q, q, q, limit, offset),
        matching: countSearchedUsers.get(q, q, q).n,
      };
    },

    /** Counts across every account. `premium` leaves out plans that have ended. */
    userTotals() {
      return selectUserTotals.get(new Date().toISOString());
    },

    /** Bans or unbans an account. A ban ends its sessions straight away. Returns false if there is no such account. */
    setBanned(userId, banned) {
      return db.transaction(() => {
        if (!selectUserExists.get(userId)) return false;
        updateBanned.run(banned ? now() : null, userId);
        if (banned) deleteUserSessions.run(userId);
        return true;
      })();
    },

    /* ---------- Saved drafts ---------- */

    getDraft,

    /** Saves only if baseRevision is the latest (0 means none yet), so devices can't overwrite each other unseen. */
    saveDraft,

    close() {
      db.close();
    },
  };
}
