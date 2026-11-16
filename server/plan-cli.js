// Gives an account a plan by hand, until payments exist. Run it where the database is:
//
//   npm run plan -- someone@gmail.com premium        premium with no end date
//   npm run plan -- someone@gmail.com premium 30     premium for 30 days
//   npm run plan -- someone@gmail.com free           back to free (nothing is deleted)
//   npm run plan -- someone@gmail.com                shows the current plan
//
// The person must have signed in once, so that the account exists.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { createStore } = await import('./store.js');
const { planIdOf } = await import('../shared/plans.js');

const [email, plan, days] = process.argv.slice(2);
const usage = 'Usage: npm run plan -- <email> [free|premium] [days]';
if (!email || (plan && !['free', 'premium'].includes(plan)) || (days !== undefined && !/^[1-9]\d{0,4}$/.test(days))) {
  console.error(usage);
  process.exit(1);
}
if (days !== undefined && plan !== 'premium') {
  console.error('A number of days only applies to premium.');
  process.exit(1);
}

const dbPath = process.env.DB_PATH ?? fileURLToPath(new URL('../data/resumes.db', import.meta.url));
const store = createStore(dbPath);
try {
  const user = store.findUserByEmail(email);
  if (!user) {
    console.error(`No account with the email ${email}. They need to sign in once first.`);
    process.exit(1);
  }
  if (plan) {
    const expiresAt = days ? new Date(Date.now() + Number(days) * 86_400_000).toISOString() : null;
    store.setPlan(user.id, plan, expiresAt);
  }
  const now = store.findUserByEmail(email);
  const effective = planIdOf(now);
  console.log(`${now.email}: ${effective}${now.plan === 'premium' && now.planExpiresAt ? ` (until ${now.planExpiresAt})` : ''}`);
  if (now.plan === 'premium' && effective === 'free') console.log('Premium has ended, so this account is on the free plan.');
} finally {
  store.close();
}
