import { createHmac, timingSafeEqual } from 'node:crypto';

// Talks to Stripe over its plain HTTP API, so no extra package is needed. Only two things are used:
// Checkout (Stripe's own payment page, so card details never touch this server) and webhooks (how Stripe tells us
// that a payment went through). Card numbers are never seen, stored or logged here.

const API = 'https://api.stripe.com/v1';
const WEBHOOK_TOLERANCE_SECONDS = 300;

/** Stripe wants nested form fields written as a[b][c]=value. */
function formEncode(fields) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined && value !== null) params.append(key, String(value));
  return params;
}

/**
 * Checks the `Stripe-Signature` header against the exact bytes Stripe sent, using the webhook's signing secret.
 * Returns the event, or null if the signature is wrong, malformed or too old (which stops replays).
 */
export function verifyWebhook(rawBody, header, secret, { now = Date.now(), toleranceSeconds = WEBHOOK_TOLERANCE_SECONDS } = {}) {
  if (!secret || !Buffer.isBuffer(rawBody) || typeof header !== 'string') return null;
  const parts = header.split(',').map((part) => part.trim().split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!/^\d+$/.test(timestamp ?? '') || signatures.length === 0) return null;
  if (Math.abs(now / 1000 - Number(timestamp)) > toleranceSeconds) return null;

  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  const matches = signatures.some((signature) => {
    const given = Buffer.from(signature, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) return null;
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
}

/** For tests and for anyone building a test event: the header Stripe would send for this body. */
export function signWebhook(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

/**
 * `secretKey` and `webhookSecret` come from the environment. Without both, payments are off.
 * `priceCents` is the one-time price. `fetchImpl` is replaceable for tests.
 */
export function createStripe({ secretKey, webhookSecret, priceCents, currency = 'usd', productName = 'CV Gen Premium', fetchImpl = fetch }) {
  if (!secretKey || !webhookSecret) return null;
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(secretKey)) {
    console.warn('Payments are off: STRIPE_SECRET_KEY doesn’t look like a Stripe secret key.');
    return null;
  }
  if (!/^whsec_\S+$/.test(webhookSecret)) {
    console.warn('Payments are off: STRIPE_WEBHOOK_SECRET doesn’t look like a webhook signing secret (it starts with whsec_).');
    return null;
  }

  return {
    live: secretKey.includes('_live_'),
    priceCents,
    currency,

    /** Starts a payment page for one account. Returns the address to send the person to. */
    async createCheckout({ userId, email, successUrl, cancelUrl }) {
      const response = await fetchImpl(`${API}/checkout/sessions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formEncode({
          mode: 'payment',
          success_url: successUrl,
          cancel_url: cancelUrl,
          client_reference_id: userId,
          customer_email: email || undefined, // so that the receipt goes to the right place
          'line_items[0][quantity]': 1,
          'line_items[0][price_data][currency]': currency,
          'line_items[0][price_data][unit_amount]': priceCents,
          'line_items[0][price_data][product_data][name]': productName,
          // Marks the payment as ours, in case the same Stripe account is used for anything else.
          'metadata[app]': 'cvgen',
          'metadata[user_id]': userId,
          'payment_intent_data[metadata][app]': 'cvgen',
          'payment_intent_data[metadata][user_id]': userId,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.url !== 'string' || !body.url.startsWith('https://')) {
        // Stripe's message says what is wrong with the account or key. It holds nothing secret.
        throw new Error(`Stripe refused to start a payment (${response.status}): ${body.error?.message ?? 'no reason given'}`);
      }
      return body.url;
    },

    /** The event if it's genuinely from Stripe, otherwise null. */
    readEvent(rawBody, header) {
      return verifyWebhook(rawBody, header, webhookSecret);
    },
  };
}
