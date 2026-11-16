import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { openFetch } from './helpers.js';
import { entitlementsOf, isPremiumTemplate, PLANS, planIdOf, templateAllowed } from '../shared/plans.js';
import { MAX_PROFILES, TEMPLATES } from '../shared/schema.js';

const store = createStore(':memory:');
const rendered = []; // the HTML the PDF renderer was given
let server;
let base;

before(async () => {
  const pdf = { render: async (html) => (rendered.push(html), Buffer.from('%PDF')) };
  const app = createApp({ store, pdf, rateLimits: false, upgradeUrl: 'https://pay.example/upgrade' });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  store.close();
});

let counter = 0;
/** A signed-in account on the given plan. Returns a `call` that acts as that account. */
function account(plan = 'free', expiresAt = null) {
  counter += 1;
  const user = store.upsertUser({ sub: `plan-user-${counter}`, email: `plan${counter}@example.com`, name: 'Plan Tester' });
  if (plan !== 'free') store.setPlan(user.id, plan, expiresAt);
  const cookie = `cvgen_session=${store.createSession(user.id)}`;
  return { user, call: caller(cookie) };
}
const caller = (cookie) => (method, path, body, token) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const anon = caller(null);
const doc = (name = 'Ann Lee', template = 'classic') => ({ basics: { name }, settings: { template } });
const workspace = (count) => ({ profiles: Array.from({ length: count }, (_, i) => ({ id: `p${i}`, resume: {} })) });
const premiumTemplate = TEMPLATES.find((t) => isPremiumTemplate(t.id)).id;
const freeTemplate = TEMPLATES.find((t) => !isPremiumTemplate(t.id)).id;

/* ---------- The rules themselves ---------- */

test('a plan is premium only until its end date, and anything unreadable counts as free', () => {
  const now = Date.parse('2030-01-01T00:00:00Z');
  assert.equal(planIdOf(null, now), 'free');
  assert.equal(planIdOf({ plan: 'free' }, now), 'free');
  assert.equal(planIdOf({ plan: 'premium' }, now), 'premium', 'no end date means no end');
  assert.equal(planIdOf({ plan: 'premium', planExpiresAt: '2030-06-01T00:00:00Z' }, now), 'premium');
  assert.equal(planIdOf({ plan: 'premium', planExpiresAt: '2029-12-31T23:59:59Z' }, now), 'free');
  assert.equal(planIdOf({ plan: 'premium', planExpiresAt: 'not a date' }, now), 'free');
  assert.equal(planIdOf({ plan: 'gold' }, now), 'free', 'an unknown plan grants nothing');
});

test('every plan has a full set of limits, and premium is never worse than free', () => {
  const keys = ['maxProfiles', 'premiumTemplates', 'customAddress', 'branding'];
  for (const plan of Object.values(PLANS)) assert.deepEqual(Object.keys(plan).filter((k) => k !== 'label').sort(), [...keys].sort());
  assert.ok(PLANS.free.maxProfiles >= 1);
  assert.ok(PLANS.premium.maxProfiles >= PLANS.free.maxProfiles);
  assert.ok(PLANS.premium.maxProfiles <= MAX_PROFILES, 'the storage limit still applies');
  assert.equal(entitlementsOf('nonsense'), PLANS.free);
});

test('only the Creative templates are premium, and the others stay available to everyone', () => {
  assert.ok(isPremiumTemplate('atlas'));
  assert.ok(!isPremiumTemplate('classic'));
  assert.ok(!isPremiumTemplate('does-not-exist'));
  assert.ok(templateAllowed('free', 'classic'));
  assert.ok(!templateAllowed('free', 'atlas'));
  assert.ok(templateAllowed('premium', 'atlas'));
  assert.ok(TEMPLATES.some((t) => !isPremiumTemplate(t.id)), 'free users always have templates');
});

/* ---------- What the app tells the editor ---------- */

test('the editor is told the plan and where to upgrade', async () => {
  const free = account();
  const premium = account('premium');
  const expired = account('premium', '2020-01-01T00:00:00Z');
  const info = async (who) => (await (await who.call('GET', '/api/me')).json());

  assert.equal((await info(free)).user.plan, 'free');
  assert.equal((await info(premium)).user.plan, 'premium');
  assert.equal((await info(expired)).user.plan, 'free', 'an ended plan shows as free');
  assert.equal((await info(expired)).user.planExpiresAt, '2020-01-01T00:00:00Z');
  assert.equal((await info(free)).upgradeUrl, 'https://pay.example/upgrade');
  assert.equal((await (await anon('GET', '/api/me')).json()).user, null);
});

/* ---------- Templates ---------- */

test('premium templates are refused for PDFs and links on the free plan, with a clear reason', async () => {
  const free = account();
  for (const who of [free.call, anon]) {
    const pdf = await who('POST', '/api/pdf', doc('Ann', premiumTemplate));
    assert.equal(pdf.status, 403);
    const body = await pdf.json();
    assert.equal(body.code, 'premium_required');
    assert.match(body.error, /Premium template/);
    assert.equal((await who('POST', '/api/resumes', doc('Ann', premiumTemplate))).status, 403);
  }
  assert.equal((await free.call('POST', '/api/pdf', doc('Ann', freeTemplate))).status, 200);
  assert.equal((await free.call('POST', '/api/resumes', doc('Ann', freeTemplate))).status, 201);
});

test('premium accounts can use every template', async () => {
  const premium = account('premium');
  assert.equal((await premium.call('POST', '/api/pdf', doc('Ann', premiumTemplate))).status, 200);
  assert.equal((await premium.call('POST', '/api/resumes', doc('Ann', premiumTemplate))).status, 201);
});

test('a link can’t be switched to a premium template by a free account, but stays up', async () => {
  const free = account();
  const { slug } = await (await free.call('POST', '/api/resumes', doc('Ann', freeTemplate))).json();
  assert.equal((await free.call('PUT', `/api/resumes/${slug}`, doc('Ann', premiumTemplate))).status, 403);
  assert.equal((await openFetch(`${base}/r/${slug}`)).status, 200);
});

test('when premium ends, existing premium links keep working and can be changed back', async () => {
  const user = account('premium');
  const { slug } = await (await user.call('POST', '/api/resumes', doc('Ann', premiumTemplate))).json();
  store.setPlan(user.user.id, 'free');

  const page = await openFetch(`${base}/r/${slug}`);
  assert.equal(page.status, 200, 'nothing is taken offline');
  assert.ok((await page.text()).includes(`tpl-${premiumTemplate}`));
  assert.equal((await user.call('PUT', `/api/resumes/${slug}`, doc('Ann', premiumTemplate))).status, 403);
  assert.equal((await user.call('PUT', `/api/resumes/${slug}`, doc('Ann', freeTemplate))).status, 200);
});

/* ---------- Custom addresses ---------- */

test('custom addresses are premium: refused with a reason on free, allowed on premium', async () => {
  const free = account();
  for (const who of [free.call, anon]) {
    const res = await who('POST', '/api/resumes?slug=plan-free-try', doc());
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'premium_required');
  }
  assert.equal((await openFetch(`${base}/r/plan-free-try`)).status, 404, 'nothing was created');

  const premium = account('premium');
  assert.equal((await premium.call('POST', '/api/resumes?slug=plan-premium-ok', doc())).status, 201);
});

test('a free account can’t move a link to a custom address, but can go back to a random one', async () => {
  const user = account('premium');
  const { slug } = await (await user.call('POST', '/api/resumes?slug=plan-moving', doc())).json();
  store.setPlan(user.user.id, 'free');

  const custom = await user.call('POST', `/api/resumes/${slug}/address`, { slug: 'plan-moved' });
  assert.equal(custom.status, 403);
  assert.equal((await openFetch(`${base}/r/plan-moving`)).status, 200, 'the existing address still works');

  const random = await user.call('POST', `/api/resumes/${slug}/address`, { slug: null });
  assert.equal(random.status, 200);
  assert.match((await random.json()).slug, /^[a-z2-9]{16}$/);
});

test('premium is checked before the name, so a free user learns nothing about taken names from creating', async () => {
  const premium = account('premium');
  await premium.call('POST', '/api/resumes?slug=plan-taken', doc());
  const free = account();
  const res = await free.call('POST', '/api/resumes?slug=plan-taken', doc());
  assert.equal(res.status, 403, 'the same answer whether or not the name is free');
});

/* ---------- Profiles ---------- */

test('the free plan holds as many profiles as the plan table says, and no more', async () => {
  const limit = PLANS.free.maxProfiles;
  const free = account();
  const save = (count, baseRevision) => free.call('PUT', '/api/me/draft', { data: workspace(count), baseRevision });

  assert.equal((await save(limit, 0)).status, 200);
  const over = await save(limit + 1, 1);
  assert.equal(over.status, 403);
  const body = await over.json();
  assert.equal(body.code, 'profile_limit');
  assert.equal(body.limit, limit);
  assert.equal((await free.call('GET', '/api/me').then((r) => r.json())).draft.data.profiles.length, limit, 'the refused save changed nothing');
});

test('premium holds many more profiles', async () => {
  const premium = account('premium');
  const res = await premium.call('PUT', '/api/me/draft', { data: workspace(PLANS.premium.maxProfiles), baseRevision: 0 });
  assert.equal(res.status, 200);
});

test('after premium ends nothing is deleted: extra profiles stay, can be edited and removed, but not added to', async () => {
  const user = account('premium');
  const total = PLANS.free.maxProfiles + 2;
  assert.equal((await user.call('PUT', '/api/me/draft', { data: workspace(total), baseRevision: 0 })).status, 200);
  store.setPlan(user.user.id, 'free');

  const saved = async () => (await (await user.call('GET', '/api/me')).json()).draft;
  assert.equal((await saved()).data.profiles.length, total, 'all of them are still there');

  assert.equal((await user.call('PUT', '/api/me/draft', { data: workspace(total), baseRevision: 1 })).status, 200, 'editing is fine');
  assert.equal((await user.call('PUT', '/api/me/draft', { data: workspace(total + 1), baseRevision: 2 })).status, 403, 'adding is not');
  assert.equal((await user.call('PUT', '/api/me/draft', { data: workspace(total - 1), baseRevision: 2 })).status, 200, 'deleting is fine');
  assert.equal((await saved()).data.profiles.length, total - 1);
});

/* ---------- Branding ---------- */

test('free PDFs carry the branding line and premium PDFs do not', async () => {
  const free = account();
  const premium = account('premium');
  rendered.length = 0;
  await free.call('POST', '/api/pdf', doc());
  await anon('POST', '/api/pdf', doc());
  await premium.call('POST', '/api/pdf', doc());
  assert.deepEqual(rendered.map((html) => html.includes('Made with CV Gen')), [true, true, false]);
});

test('public pages and their PDFs follow the plan of the account that owns the link', async () => {
  const free = account();
  const premium = account('premium');
  const slugOf = async (who) => (await (await who('POST', '/api/resumes', doc())).json()).slug;
  const freeLink = await slugOf(free.call);
  const premiumLink = await slugOf(premium.call);
  const anonLink = await slugOf(anon);

  const branded = async (slug) => (await (await openFetch(`${base}/r/${slug}`)).text()).includes('Made with CV Gen');
  assert.equal(await branded(freeLink), true);
  assert.equal(await branded(anonLink), true, 'a link made without an account has no plan');
  assert.equal(await branded(premiumLink), false);

  rendered.length = 0;
  await openFetch(`${base}/r/${premiumLink}/pdf`);
  await openFetch(`${base}/r/${freeLink}/pdf`);
  assert.deepEqual(rendered.map((html) => html.includes('Made with CV Gen')), [false, true]);

  store.setPlan(premium.user.id, 'free');
  assert.equal(await branded(premiumLink), true, 'it follows the plan as it is now');
});

/* ---------- Storage and the command-line tool ---------- */

test('an older database gains the plan columns, and its accounts start on the free plan', async () => {
  const { default: Database } = await import('better-sqlite3');
  const dir = mkdtempSync(join(tmpdir(), 'cvgen-plan-'));
  const file = join(dir, 'old.db');
  const old = new Database(file);
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO users VALUES ('u1', 'sub1', 'old@example.com', 'Old User', 't');`);
  old.close();

  for (let i = 0; i < 2; i++) {
    const migrated = createStore(file);
    assert.equal(migrated.findUserByEmail('OLD@example.com').plan, 'free');
    migrated.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

test('the plan tool grants, shows and removes premium, and refuses bad input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cvgen-plan-'));
  const file = join(dir, 'cli.db');
  const seeded = createStore(file);
  seeded.upsertUser({ sub: 'cli-sub', email: 'person@example.com', name: 'Person' });
  seeded.close();

  const cli = fileURLToPath(new URL('../server/plan-cli.js', import.meta.url));
  const run = (...args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [cli, ...args], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (error) {
      return { code: error.status, out: String(error.stderr) };
    }
  };

  assert.match(run('person@example.com').out, /person@example.com: free/);
  assert.match(run('PERSON@example.com', 'premium').out, /: premium\n/);
  assert.match(run('person@example.com', 'premium', '30').out, /premium \(until 20\d\d-/);
  assert.match(run('person@example.com', 'free').out, /: free\n/);

  assert.equal(run('nobody@example.com', 'premium').code, 1);
  assert.equal(run('person@example.com', 'gold').code, 1);
  assert.equal(run('person@example.com', 'premium', '0').code, 1);
  assert.equal(run('person@example.com', 'premium', 'soon').code, 1);
  assert.equal(run('person@example.com', 'free', '30').code, 1);
  assert.equal(run().code, 1);

  const check = createStore(file);
  assert.equal(check.findUserByEmail('person@example.com').plan, 'free');
  check.close();
  rmSync(dir, { recursive: true, force: true });
});
