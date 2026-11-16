import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { createStripe, signWebhook, verifyWebhook } from '../server/stripe.js';

const SECRET = 'sk_test_abc123';
const WEBHOOK = 'whsec_testsecret';

const store = createStore(':memory:');
const calls = [];
let stripeAnswer = { ok: true, status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1' } };
const fetchImpl = async (url, init) => {
  calls.push({ url, init });
  return { ok: stripeAnswer.ok, status: stripeAnswer.status, json: async () => stripeAnswer.body };
};
const stripe = createStripe({ secretKey: SECRET, webhookSecret: WEBHOOK, priceCents: 200, fetchImpl });

let server;
let base;
before(async () => {
  server = await new Promise((resolve) => {
    const s = createApp({ store, pdf: {}, rateLimits: false, stripe, publicUrl: 'https://cvgen.example' }).listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  store.close();
});

let counter = 0;
const signedIn = () => {
  const user = store.upsertUser({ sub: `stripe-${++counter}`, email: `buyer${counter}@example.test`, name: 'Buyer' });
  return { user, cookie: `__Host-cvgen_session=${store.createSession(user.id)}` };
};
const plan = (user) => store.getSessionUser(store.createSession(user.id)).plan;

const send = (event, { secret = WEBHOOK, timestamp, header } = {}) => {
  const raw = Buffer.from(JSON.stringify(event));
  return fetch(`${base}/api/stripe/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': header ?? signWebhook(raw, secret, timestamp) },
    body: raw,
  });
};
const paid = (user, extra = {}) => ({
  id: `evt_${Math.random()}`,
  type: 'checkout.session.completed',
  data: { object: { id: `cs_${Math.random()}`, payment_status: 'paid', payment_intent: `pi_${Math.random()}`, amount_total: 200, currency: 'usd', metadata: { app: 'cvgen', user_id: user.id }, client_reference_id: user.id, ...extra } },
});

test('payments are off without both keys, and a wrong-looking key is refused rather than used', () => {
  assert.equal(createStripe({ secretKey: SECRET }), null);
  assert.equal(createStripe({ webhookSecret: WEBHOOK }), null);
  assert.equal(createStripe({ secretKey: 'not-a-key', webhookSecret: WEBHOOK }), null);
  assert.equal(createStripe({ secretKey: SECRET, webhookSecret: 'oops' }), null);
});

test('webhook signatures: right one passes; wrong secret, altered body, old timestamp and junk are all refused', () => {
  const raw = Buffer.from('{"type":"x"}');
  const now = Date.now();
  const good = signWebhook(raw, WEBHOOK, Math.floor(now / 1000));
  assert.deepEqual(verifyWebhook(raw, good, WEBHOOK, { now }), { type: 'x' });
  assert.equal(verifyWebhook(raw, signWebhook(raw, 'whsec_other', Math.floor(now / 1000)), WEBHOOK, { now }), null);
  assert.equal(verifyWebhook(Buffer.from('{"type":"y"}'), good, WEBHOOK, { now }), null);
  assert.equal(verifyWebhook(raw, signWebhook(raw, WEBHOOK, Math.floor(now / 1000) - 3600), WEBHOOK, { now }), null, 'replay of an old message');
  for (const junk of ['', 'garbage', 't=abc,v1=00', 't=1', 'v1=00']) assert.equal(verifyWebhook(raw, junk, WEBHOOK, { now }), null, junk);
  assert.equal(verifyWebhook(raw, undefined, WEBHOOK, { now }), null);
  assert.equal(verifyWebhook('text', good, WEBHOOK, { now }), null, 'must be the raw bytes');
});

test('the editor is told payments are on, with the price, and Premium costs US$2', async () => {
  const me = await (await fetch(`${base}/api/me`)).json();
  assert.deepEqual(me.payments, { price: 'US$2' });
});

test('starting a payment needs an account, and sends Stripe the right amount, account and return addresses', async () => {
  assert.equal((await fetch(`${base}/api/checkout`, { method: 'POST' })).status, 401);

  const { user, cookie } = signedIn();
  calls.length = 0;
  const res = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { url: 'https://checkout.stripe.com/c/pay/cs_test_1' });

  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(init.headers.Authorization, `Bearer ${SECRET}`);
  const form = new URLSearchParams(init.body);
  assert.equal(form.get('mode'), 'payment', 'one payment, not a subscription');
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '200');
  assert.equal(form.get('line_items[0][price_data][currency]'), 'usd');
  assert.equal(form.get('client_reference_id'), user.id);
  assert.equal(form.get('metadata[user_id]'), user.id);
  assert.equal(form.get('success_url'), 'https://cvgen.example/?premium=thanks');
  assert.equal(form.get('cancel_url'), 'https://cvgen.example/?premium=cancelled');
});

test('a payment that Stripe confirms unlocks Premium for good, and a repeat message changes nothing', async () => {
  const { user } = signedIn();
  assert.equal(plan(user), 'free');
  const event = paid(user);
  assert.equal((await send(event)).status, 200);
  assert.equal(plan(user), 'premium');
  assert.equal(store.getSessionUser(store.createSession(user.id)).planExpiresAt, null, 'no end date');
  assert.equal((await send(event)).status, 200, 'Stripe retries; that must be fine');
  assert.equal(plan(user), 'premium');
});

test('nothing is granted without a valid signature, for unpaid sessions, for other products, or for unknown accounts', async () => {
  const { user } = signedIn();
  assert.equal((await send(paid(user), { secret: 'whsec_wrong' })).status, 400);
  assert.equal((await send(paid(user), { header: 'nonsense' })).status, 400);
  assert.equal((await fetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
  assert.equal((await send(paid(user), { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status, 400);
  assert.equal(plan(user), 'free');

  assert.equal((await send(paid(user, { payment_status: 'unpaid' }))).status, 200);
  assert.equal((await send(paid(user, { metadata: { user_id: user.id } }))).status, 200, 'not tagged as ours');
  assert.equal((await send(paid(user, { metadata: { app: 'other', user_id: user.id } }))).status, 200);
  assert.equal(plan(user), 'free');

  const ghost = { id: 'no-such-user' };
  assert.equal((await send(paid(ghost))).status, 200);
});

test('a payment confirmed later (a slower payment method) unlocks Premium then', async () => {
  const { user } = signedIn();
  const late = paid(user);
  late.type = 'checkout.session.async_payment_succeeded';
  await send(late);
  assert.equal(plan(user), 'premium');
});

test('a full refund takes Premium back; a partial one does not; unknown payments are ignored', async () => {
  const { user } = signedIn();
  const event = paid(user);
  await send(event);
  const intent = event.data.object.payment_intent;

  await send({ id: 'evt_p', type: 'charge.refunded', data: { object: { refunded: false, payment_intent: intent } } });
  assert.equal(plan(user), 'premium', 'partly refunded');

  await send({ id: 'evt_u', type: 'charge.refunded', data: { object: { refunded: true, payment_intent: 'pi_unknown' } } });
  assert.equal(plan(user), 'premium', 'not one of ours');

  await send({ id: 'evt_f', type: 'charge.refunded', data: { object: { refunded: true, payment_intent: intent } } });
  assert.equal(plan(user), 'free');
});

test('someone who already has Premium for good is not asked to pay again', async () => {
  const { user, cookie } = signedIn();
  await send(paid(user));
  const res = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 409);
});

test('if Stripe fails, the person gets a plain message that holds nothing from Stripe or the key', async () => {
  const { cookie } = signedIn();
  stripeAnswer = { ok: false, status: 401, body: { error: { message: `Invalid API Key provided: ${SECRET}` } } };
  const res = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { cookie } });
  stripeAnswer = { ok: true, status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1' } };
  assert.equal(res.status, 502);
  const text = JSON.stringify(await res.json());
  assert.ok(!text.includes('sk_test') && !text.includes('Invalid API Key'));
});

test('an address that isn’t Stripe’s own is never handed to the browser', async () => {
  const { cookie } = signedIn();
  stripeAnswer = { ok: true, status: 200, body: { url: 'http://evil.example/' } };
  const res = await fetch(`${base}/api/checkout`, { method: 'POST', headers: { cookie } });
  stripeAnswer = { ok: true, status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1' } };
  assert.equal(res.status, 502);
});

test('without payments set up, buying is unavailable and the webhook does not exist', async () => {
  const bare = await new Promise((resolve) => {
    const s = createApp({ store, pdf: {}, rateLimits: false }).listen(0, () => resolve(s));
  });
  try {
    const url = `http://127.0.0.1:${bare.address().port}`;
    const cookie = signedIn().cookie.replace('__Host-', ''); // this app has no https address, so its cookie has no prefix
    assert.equal((await fetch(`${url}/api/checkout`, { method: 'POST', headers: { cookie } })).status, 404);
    assert.equal((await fetch(`${url}/api/stripe/webhook`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await (await fetch(`${url}/api/me`)).json()).payments, null);
  } finally {
    bare.close();
  }
});
