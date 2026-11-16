import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { createGoogleAuth } from '../server/auth.js';

const store = createStore(':memory:');
let server;
let base;
before(async () => {
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf: {}, rateLimits: false }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  store.close();
});

let counter = 0;
/** A signed-in person, the way Google sign-in makes them. */
function person(email, { verified = true, name = 'Person' } = {}) {
  const user = store.upsertUser({ sub: `collab-${++counter}`, email, name: `${name} ${counter}`, emailVerified: verified });
  return { user, cookie: `cvgen_session=${store.createSession(user.id)}` };
}
const call = (who, method, path, body) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(who ? { cookie: who.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const doc = (name) => ({ basics: { name, title: 'Engineer' }, experience: [{ company: 'Acme', role: 'Dev' }] });

/** An owner with a shared profile. */
async function shared(ownerEmail = `owner${counter + 1}@example.com`) {
  const owner = person(ownerEmail, { name: 'Owner' });
  const res = await call(owner, 'POST', '/api/shared', { name: 'Backend', resume: doc('Ada') });
  assert.equal(res.status, 201);
  return { owner, id: (await res.json()).id };
}
/** Invites `email` and has `who` accept, which is how somebody becomes an editor. */
async function addEditor(owner, id, who) {
  const invite = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: who.user.email })).json();
  const accepted = await call(who, 'POST', `/api/invitations/${invite.id}/accept`);
  assert.equal(accepted.status, 200);
}

test('google sign-in records whether Google vouched for the email address', async () => {
  const google = createGoogleAuth({ clientId: 'c', clientSecret: 's', publicUrl: 'http://app.test', endpoints: { authorize: 'https://g.test/a', token: 'http://127.0.0.1:1/t' } });
  const { pending } = google.begin();
  const make = async (claims) => {
    const payload = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'c', sub: 'x', nonce: pending.nonce, exp: Math.floor(Date.now() / 1000) + 600, ...claims })).toString('base64url');
    const fake = createGoogleAuth({
      clientId: 'c',
      clientSecret: 's',
      publicUrl: 'http://app.test',
      endpoints: { authorize: 'https://g.test/a', token: 'http://token.test/t' },
    });
    const real = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ id_token: `h.${payload}.s` }) });
    try {
      return await fake.finish({ code: 'x', pending });
    } finally {
      globalThis.fetch = real;
    }
  };
  assert.equal((await make({ email: 'a@example.com', email_verified: true })).emailVerified, true);
  assert.equal((await make({ email: 'a@example.com', email_verified: 'true' })).emailVerified, true);
  assert.equal((await make({ email: 'a@example.com', email_verified: false })).emailVerified, false);
  assert.equal((await make({ email: 'a@example.com' })).emailVerified, false, 'no claim means not verified');
  assert.equal((await make({ email_verified: true })).emailVerified, false, 'no email at all');
  assert.equal((await make({ email: 'a@example.com', email_verified: 'yes' })).emailVerified, false, 'only a real yes counts');
});

test('creating a shared profile needs an account, and the owner sees it', async () => {
  assert.equal((await call(null, 'POST', '/api/shared', { resume: doc('x') })).status, 401);
  const { owner, id } = await shared();
  const me = await (await call(owner, 'GET', '/api/me')).json();
  assert.equal(me.shared.length, 1);
  assert.equal(me.shared[0].id, id);
  assert.equal(me.shared[0].role, 'owner');
  assert.equal(me.shared[0].resume.basics.name, 'Ada');
  assert.equal(me.shared[0].revision, 1);
});

test('a stranger gets "not found" for everything: reading, saving, inviting, leaving, deleting', async () => {
  const { id } = await shared();
  const stranger = person('stranger@example.com');
  const missing = 'a'.repeat(24);
  for (const target of [id, missing]) {
    assert.equal((await call(stranger, 'GET', `/api/shared/${target}`)).status, 404, 'read');
    assert.equal((await call(stranger, 'PUT', `/api/shared/${target}`, { baseRevision: 1, resume: doc('Mallory') })).status, 404, 'save');
    assert.equal((await call(stranger, 'POST', `/api/shared/${target}/invites`, { email: 'me@example.com' })).status, 404, 'invite');
    assert.equal((await call(stranger, 'DELETE', `/api/shared/${target}`)).status, 404, 'unshare');
    assert.equal((await call(stranger, 'DELETE', `/api/shared/${target}/members/${stranger.user.id}`)).status, 404, 'leave');
  }
  assert.equal((await call(null, 'GET', `/api/shared/${id}`)).status, 401);
  assert.equal((await call(stranger, 'GET', '/api/shared/not-an-id')).status, 404);
  assert.equal((await call(stranger, 'GET', '/api/shared/..%2F..%2Fapi%2Fme')).status, 404);
  assert.deepEqual((await (await call(stranger, 'GET', '/api/me')).json()).shared, []);
});

test('only an invited Google email can join: the address must match, and Google must have verified it', async () => {
  const { owner, id } = await shared();
  const invite = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'Friend@Example.com' })).json();
  assert.equal(invite.email, 'friend@example.com', 'kept in lower case');

  const wrong = person('someone-else@example.com');
  assert.equal((await call(wrong, 'POST', `/api/invitations/${invite.id}/accept`)).status, 404);
  assert.deepEqual((await (await call(wrong, 'GET', '/api/me')).json()).invitations, [], 'not even shown');
  assert.equal((await call(wrong, 'GET', `/api/shared/${id}`)).status, 404);

  // The right address, but Google never vouched for it.
  const unverified = person('friend@example.com', { verified: false });
  assert.deepEqual((await (await call(unverified, 'GET', '/api/me')).json()).invitations, []);
  assert.equal((await call(unverified, 'POST', `/api/invitations/${invite.id}/accept`)).status, 404);
  assert.equal((await call(unverified, 'GET', `/api/shared/${id}`)).status, 404);

  // Near misses: plus-addressing and dots are different addresses, on purpose.
  for (const email of ['friend+x@example.com', 'frie.nd@example.com', 'friend@example.org', 'xfriend@example.com']) {
    const near = person(email);
    assert.equal((await call(near, 'POST', `/api/invitations/${invite.id}/accept`)).status, 404, email);
  }

  const friend = person('FRIEND@example.com'); // Google may report any capitals
  const seen = (await (await call(friend, 'GET', '/api/me')).json()).invitations;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].ownerEmail, owner.user.email);
  assert.equal((await call(friend, 'GET', `/api/shared/${id}`)).status, 404, 'an invitation alone gives no access');
  assert.equal((await call(friend, 'POST', `/api/invitations/${invite.id}/accept`)).status, 200);
  assert.equal((await call(friend, 'GET', `/api/shared/${id}`)).status, 200);
  assert.equal((await call(friend, 'POST', `/api/invitations/${invite.id}/accept`)).status, 404, 'an invitation works once');
});

test('an editor can read and change the document; the owner and other members see it', async () => {
  const { owner, id } = await shared();
  const friend = person('editor1@example.com');
  await addEditor(owner, id, friend);
  const read = await (await call(friend, 'GET', `/api/shared/${id}`)).json();
  assert.equal(read.role, 'editor');
  assert.equal(read.revision, 1);
  assert.equal(read.owner.email, owner.user.email);
  assert.deepEqual(read.invites, [], 'editors don’t see invitations');
  assert.equal(read.members.length, 1);

  const saved = await call(friend, 'PUT', `/api/shared/${id}`, { baseRevision: 1, name: 'Renamed', resume: doc('Ada Lovelace') });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).revision, 2);
  const seen = await (await call(owner, 'GET', `/api/shared/${id}`)).json();
  assert.equal(seen.resume.basics.name, 'Ada Lovelace');
  assert.equal(seen.name, 'Renamed');
  assert.match(seen.updatedBy, /^Person/);
  assert.equal(seen.members[0].email, 'editor1@example.com');
});

test('saving from an out-of-date copy is refused with the latest version, never overwriting it', async () => {
  const { owner, id } = await shared();
  const friend = person('editor2@example.com');
  await addEditor(owner, id, friend);
  assert.equal((await call(owner, 'PUT', `/api/shared/${id}`, { baseRevision: 1, resume: doc('Owner edit') })).status, 200);
  const stale = await call(friend, 'PUT', `/api/shared/${id}`, { baseRevision: 1, resume: doc('Friend edit') });
  assert.equal(stale.status, 409);
  const { current } = await stale.json();
  assert.equal(current.revision, 2);
  assert.equal(current.resume.basics.name, 'Owner edit');
  assert.equal((await (await call(owner, 'GET', `/api/shared/${id}`)).json()).resume.basics.name, 'Owner edit');
  for (const bad of [0, -1, 1.5, '1', null, undefined]) {
    assert.equal((await call(owner, 'PUT', `/api/shared/${id}`, { baseRevision: bad, resume: doc('x') })).status, 400, String(bad));
  }
});

test('only the owner can invite, stop sharing or remove others; an editor can leave', async () => {
  const { owner, id } = await shared();
  const friend = person('editor3@example.com');
  const other = person('editor4@example.com');
  await addEditor(owner, id, friend);
  await addEditor(owner, id, other);

  assert.equal((await call(friend, 'POST', `/api/shared/${id}/invites`, { email: 'new@example.com' })).status, 403);
  assert.equal((await call(friend, 'DELETE', `/api/shared/${id}`)).status, 403);
  assert.equal((await call(friend, 'DELETE', `/api/shared/${id}/members/${other.user.id}`)).status, 404, 'can’t remove someone else');
  assert.equal((await call(friend, 'DELETE', `/api/shared/${id}/members/${owner.user.id}`)).status, 404, 'can’t remove the owner');
  assert.equal((await call(owner, 'DELETE', `/api/shared/${id}/members/${owner.user.id}`)).status, 404, 'the owner can’t be removed either');

  assert.equal((await call(friend, 'DELETE', `/api/shared/${id}/members/${friend.user.id}`)).status, 204, 'leaving');
  assert.equal((await call(friend, 'GET', `/api/shared/${id}`)).status, 404);
  assert.equal((await call(owner, 'DELETE', `/api/shared/${id}/members/${other.user.id}`)).status, 204, 'the owner removes someone');
  assert.equal((await call(other, 'PUT', `/api/shared/${id}`, { baseRevision: 1, resume: doc('x') })).status, 404, 'and they can no longer save');
});

test('stopping sharing removes everyone’s access and the shared copy', async () => {
  const { owner, id } = await shared();
  const friend = person('editor5@example.com');
  await addEditor(owner, id, friend);
  const pending = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'later@example.com' })).json();
  assert.equal((await call(owner, 'DELETE', `/api/shared/${id}`)).status, 204);
  assert.equal((await call(friend, 'GET', `/api/shared/${id}`)).status, 404);
  assert.equal((await call(owner, 'GET', `/api/shared/${id}`)).status, 404);
  const late = person('later@example.com');
  assert.equal((await call(late, 'POST', `/api/invitations/${pending.id}/accept`)).status, 404, 'a waiting invitation is void too');
});

test('invitations: validated, one per address, withdrawable, declinable, capped, refused for the owner themself', async () => {
  const { owner, id } = await shared('boss@example.com');
  for (const bad of ['', 'nope', 'a@b', '<x>@example.com', 'a@@example.com', 'a b@example.com', 'a@example.com, b@example.com', 'a'.repeat(300) + '@example.com', 123, null, ['a@example.com']]) {
    assert.equal((await call(owner, 'POST', `/api/shared/${id}/invites`, { email: bad })).status, 422, JSON.stringify(bad).slice(0, 30));
  }
  assert.equal((await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'BOSS@example.com' })).status, 422, 'yourself');

  const first = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'dup@example.com' })).json();
  const again = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'DUP@example.com' })).json();
  assert.equal(first.id, again.id, 'asking twice is the same invitation');
  assert.equal((await (await call(owner, 'GET', `/api/shared/${id}`)).json()).invites.length, 1);

  assert.equal((await call(owner, 'DELETE', `/api/shared/${id}/invites/${first.id}`)).status, 204);
  const invitee = person('dup@example.com');
  assert.equal((await call(invitee, 'POST', `/api/invitations/${first.id}/accept`)).status, 404, 'withdrawn');

  const second = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'dec@example.com' })).json();
  const decliner = person('dec@example.com');
  assert.equal((await call(decliner, 'POST', `/api/invitations/${second.id}/decline`)).status, 204);
  assert.equal((await call(decliner, 'POST', `/api/invitations/${second.id}/accept`)).status, 404, 'declined');

  for (let i = 0; i < 5; i++) assert.equal((await call(owner, 'POST', `/api/shared/${id}/invites`, { email: `cap${i}@example.com` })).status, 201, `invite ${i + 1}`);
  const over = await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'cap6@example.com' });
  assert.equal(over.status, 403);
  assert.match((await over.json()).error, /up to 5/);

  const member = person('cap0@example.com');
  assert.equal((await call(member, 'GET', '/api/me').then((r) => r.json())).invitations.length, 1);
  const already = await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'cap0@example.com' });
  assert.equal(already.status, 201, 'a pending one can be sent again');
});

test('someone who already has access cannot be invited again', async () => {
  const { owner, id } = await shared();
  const friend = person('twice@example.com');
  await addEditor(owner, id, friend);
  assert.equal((await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'twice@example.com' })).status, 409);
});

test('expired invitations do nothing', async () => {
  const { owner, id } = await shared();
  const invite = await (await call(owner, 'POST', `/api/shared/${id}/invites`, { email: 'slow@example.com' })).json();
  const realNow = Date.now;
  Date.now = () => realNow() + 31 * 24 * 3_600_000;
  try {
    // New sessions, because the old ones would have expired along with the invitation.
    const slow = person('slow@example.com');
    const ownerLater = { cookie: `cvgen_session=${store.createSession(owner.user.id)}` };
    assert.equal((await call(slow, 'POST', `/api/invitations/${invite.id}/accept`)).status, 404);
    assert.deepEqual((await (await call(slow, 'GET', '/api/me')).json()).invitations, []);
    assert.deepEqual((await (await call(ownerLater, 'GET', `/api/shared/${id}`)).json()).invites, []);
  } finally {
    Date.now = realNow;
  }
});

test('what is saved is cleaned like every other document, and the name is plain text', async () => {
  const { owner, id } = await shared();
  const res = await call(owner, 'PUT', `/api/shared/${id}`, {
    baseRevision: 1,
    name: `  <b>${'x'.repeat(200)}</b>  `,
    resume: { basics: { name: 'Ada', photo: 'javascript:alert(1)', email: 'x'.repeat(5000) }, settings: { template: 'nope', accent: 'red' }, __proto__: { polluted: true } },
  });
  assert.equal(res.status, 200);
  const saved = await (await call(owner, 'GET', `/api/shared/${id}`)).json();
  assert.equal(saved.resume.basics.photo, '');
  assert.equal(saved.resume.settings.template, 'classic');
  assert.ok(saved.name.length <= 60);
  assert.ok(saved.resume.basics.email.length < 500);
  assert.equal({}.polluted, undefined);
});

test('the polling shortcut leaves out the content when nothing changed', async () => {
  const { owner, id } = await shared();
  const same = await (await call(owner, 'GET', `/api/shared/${id}?since=1`)).json();
  assert.equal(same.unchanged, true);
  assert.equal(same.resume, undefined);
  assert.equal(same.revision, 1);
  const changed = await (await call(owner, 'GET', `/api/shared/${id}?since=0`)).json();
  assert.ok(changed.resume);
});

test('a template from a plan someone doesn’t have can be kept, but not newly chosen', async () => {
  const owner = person('premium@example.com');
  store.setPlan(owner.user.id, 'premium');
  const made = await call(owner, 'POST', '/api/shared', { name: 'Creative', resume: { basics: { name: 'Ada' }, settings: { template: 'atlas' } } });
  assert.equal(made.status, 201);
  const id = (await made.json()).id;
  const free = person('free-editor@example.com');
  await addEditor(owner, id, free);

  const keep = await call(free, 'PUT', `/api/shared/${id}`, { baseRevision: 1, resume: { basics: { name: 'Edited' }, settings: { template: 'atlas' } } });
  assert.equal(keep.status, 200, 'editing a document that already uses it');
  const choose = await call(free, 'PUT', `/api/shared/${id}`, { baseRevision: 2, resume: { basics: { name: 'Edited' }, settings: { template: 'gradient' } } });
  assert.equal(choose.status, 403, 'choosing another premium template');
  assert.equal((await choose.json()).code, 'premium_required');
  assert.equal((await call(free, 'PUT', `/api/shared/${id}`, { baseRevision: 2, resume: { basics: { name: 'Edited' }, settings: { template: 'classic' } } })).status, 200, 'a free one is fine');

  const freeOwner = person('free-owner@example.com');
  assert.equal((await call(freeOwner, 'POST', '/api/shared', { resume: { settings: { template: 'atlas' } } })).status, 403);
});

test('a person can own up to ten shared profiles', async () => {
  const owner = person('many@example.com');
  for (let i = 0; i < 10; i++) assert.equal((await call(owner, 'POST', '/api/shared', { resume: doc(`P${i}`) })).status, 201);
  assert.equal((await call(owner, 'POST', '/api/shared', { resume: doc('one more') })).status, 403);
});

test('the account draft keeps only a pointer to a shared profile, and drops pointers a person has no right to', async () => {
  const { owner, id } = await shared();
  const friend = person('pointer@example.com');
  await addEditor(owner, id, friend);
  const stranger = person('intruder@example.com');
  const workspace = (sharedId) => ({
    data: { profiles: [{ id: 'main', name: 'Mine', resume: doc('Private') }, { id: 'p2', name: 'Copy attempt', resume: doc('Smuggled'), sharedId }] },
    baseRevision: 0,
  });

  assert.equal((await call(friend, 'PUT', '/api/me/draft', workspace(id))).status, 200);
  const stored = (await (await call(friend, 'GET', '/api/me')).json()).draft.data.profiles;
  assert.equal(stored.length, 2);
  assert.equal(stored[1].sharedId, id);
  assert.equal(stored[1].name, '');
  assert.equal(stored[1].resume.basics.name, '', 'no content is copied into the draft');
  assert.equal(stored[0].resume.basics.name, 'Private');
  // And it can't be used to change the shared profile.
  assert.equal((await (await call(owner, 'GET', `/api/shared/${id}`)).json()).resume.basics.name, 'Ada');

  assert.equal((await call(stranger, 'PUT', '/api/me/draft', workspace(id))).status, 200);
  const strangers = (await (await call(stranger, 'GET', '/api/me')).json()).draft.data.profiles;
  assert.deepEqual(strangers.map((p) => p.id), ['main'], 'the pointer was dropped');
  assert.equal(strangers[0].sharedId, undefined);
});

test('profiles other people own do not use up a free account’s two profiles', async () => {
  const { owner, id } = await shared();
  const free = person('free@example.com');
  await addEditor(owner, id, free);
  const profiles = [
    { id: 'main', name: 'One', resume: doc('One') },
    { id: 'two', name: 'Two', resume: doc('Two') },
    { id: 'three', name: '', resume: doc(''), sharedId: id },
  ];
  assert.equal((await call(free, 'PUT', '/api/me/draft', { data: { profiles }, baseRevision: 0 })).status, 200);
  const four = [...profiles, { id: 'four', name: 'Four', resume: doc('Four') }];
  assert.equal((await call(free, 'PUT', '/api/me/draft', { data: { profiles: four }, baseRevision: 1 })).status, 403, 'a third of their own is over the limit');
});

test('deleting an account takes its shared profiles with it, and leaves other people’s alone', async () => {
  const { owner, id } = await shared();
  const friend = person('leaver@example.com');
  await addEditor(owner, id, friend);
  const { owner: other, id: otherId } = await shared();
  await addEditor(other, otherId, friend);

  assert.equal((await call(owner, 'DELETE', '/api/me')).status, 204);
  assert.equal((await call(friend, 'GET', `/api/shared/${id}`)).status, 404, 'the owner’s profile is gone');
  assert.equal((await call(friend, 'GET', `/api/shared/${otherId}`)).status, 200, 'someone else’s is not');

  assert.equal((await call(friend, 'DELETE', '/api/me')).status, 204);
  const left = await (await call(other, 'GET', `/api/shared/${otherId}`)).json();
  assert.deepEqual(left.members, [], 'their membership went with them');
  assert.equal(left.resume.basics.name, 'Ada', 'and the document stayed');
});

test('the lists a person gets contain only their own profiles and invitations', async () => {
  const a = await shared();
  const b = await shared();
  const meA = await (await call(a.owner, 'GET', '/api/me')).json();
  const meB = await (await call(b.owner, 'GET', '/api/me')).json();
  assert.deepEqual(meA.shared.map((s) => s.id), [a.id]);
  assert.deepEqual(meB.shared.map((s) => s.id), [b.id]);
  await call(a.owner, 'POST', `/api/shared/${a.id}/invites`, { email: b.owner.user.email });
  assert.equal((await (await call(b.owner, 'GET', '/api/me')).json()).invitations.length, 1, 'only the invited one sees it');
  assert.equal((await (await call(a.owner, 'GET', '/api/me')).json()).invitations.length, 0);
});
