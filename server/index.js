import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { createApp } = await import('./app.js');
const { createGoogleAuth } = await import('./auth.js');
const { createPdfRenderer } = await import('./pdf.js');
const { createStore } = await import('./store.js');
const { createStripe } = await import('./stripe.js');
const { PREMIUM_PRICE } = await import('../shared/plans.js');
const { createTelegramNotifier } = await import('./telegram.js');

const port = Number(process.env.PORT ?? 3000);
// Set to 127.0.0.1 behind a reverse proxy, so the app can't be reached directly.
const host = process.env.HOST || undefined;
const dbPath = process.env.DB_PATH ?? fileURLToPath(new URL('../data/resumes.db', import.meta.url));
// Number of reverse proxies in front of the app, so rate limits see real client IPs.
const trustProxy = Number(process.env.TRUST_PROXY ?? 0);
// Only for containers that cannot provide Chrome's sandbox.
const launchArgs = process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
const publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');

const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = process.env;
let google = null;
if (clientId && clientSecret) {
  google = createGoogleAuth({ clientId, clientSecret, publicUrl });
} else if (clientId || clientSecret) {
  console.warn('Google sign-in is off: set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
}

const store = createStore(dbPath);
// For small servers. PDF_IDLE_SECONDS closes Chrome after that long without a PDF request.
const pdf = createPdfRenderer({
  launchArgs,
  maxConcurrent: Number(process.env.PDF_MAX_CONCURRENT ?? 2),
  idleMs: Number(process.env.PDF_IDLE_SECONDS ?? 0) * 1000,
});
// Seconds that browsers and CDNs may reuse JS and CSS. Keep at 0 during development.
const staticMaxAge = Number(process.env.STATIC_MAX_AGE ?? 0);
// Where the "Upgrade" button leads. Leave it unset until Premium can be bought: the editor then says it isn't available yet.
const upgradeUrl = /^https:\/\//.test(process.env.UPGRADE_URL ?? '') ? process.env.UPGRADE_URL : null;
// The contact form needs a Telegram bot. Without both settings the form isn't offered at all.
const contact = createTelegramNotifier({ token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID });
// Premium payments through Stripe. Without both settings, nothing can be bought and the editor says so.
const stripe = createStripe({
  secretKey: process.env.STRIPE_SECRET_KEY,
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  priceCents: PREMIUM_PRICE.cents,
  currency: PREMIUM_PRICE.currency,
});
if (!stripe && (process.env.STRIPE_SECRET_KEY || process.env.STRIPE_WEBHOOK_SECRET)) {
  console.warn('Payments are off: set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.');
}
const server = createApp({ store, pdf, google, publicUrl, trustProxy, staticMaxAge, upgradeUrl, contactEmail: process.env.CONTACT_EMAIL, contact, stripe }).listen(port, host, () => {
  console.log(`CV Gen running at http://localhost:${port}`);
  console.log(`Payments: ${stripe ? `on (${stripe.live ? 'LIVE' : 'test mode'}, ${PREMIUM_PRICE.label}; webhook ${publicUrl}/api/stripe/webhook)` : 'off'}`);
  console.log(`Contact form: ${contact ? 'on' : 'off'}`);
  console.log(`Google sign-in: ${google ? `on (callback ${publicUrl}/auth/google/callback)` : 'off'}`);
});

async function shutdown() {
  server.close();
  await pdf.close();
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
