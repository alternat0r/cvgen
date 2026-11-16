// Passwords on share links. A password is never stored: only a salted, deliberately slow hash of it. Once someone has
// entered it correctly they get a cookie for that one link, which stops working if the password is changed or removed.

import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const KEY_LENGTH = 32;
const SCRYPT = { N: 16384, r: 8, p: 1 };
export const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000;

const derive = (password, salt) =>
  new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, SCRYPT, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** Turns a password into text that is safe to keep: "s1$<salt>$<hash>". The same password gives a different result each time. */
export async function hashLinkPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFKC'), salt);
  return `s1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Whether `password` is the one a stored hash was made from. Anything malformed simply doesn't match. */
export async function checkLinkPassword(password, stored) {
  const [version, salt, hash] = String(stored ?? '').split('$');
  if (version !== 's1' || !salt || !hash || typeof password !== 'string' || password.length > 1000) return false;
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length !== KEY_LENGTH) return false;
  const actual = await derive(password.normalize('NFKC'), Buffer.from(salt, 'base64url'));
  return timingSafeEqual(actual, expected);
}

// The cookie proves a password was entered. It's signed with the stored hash, so it only works for this link, and
// changing the password (which changes the hash) ends every unlock at once.
const sign = (stored, slug, expires) => createHmac('sha256', stored).update(`${slug}.${expires}`).digest('base64url');

export function makeUnlockToken(stored, slug, now = Date.now()) {
  const expires = now + UNLOCK_TTL_MS;
  return `${expires}.${sign(stored, slug, expires)}`;
}

export function unlockTokenValid(token, stored, slug, now = Date.now()) {
  if (!stored || typeof token !== 'string') return false;
  const [expires, signature, ...extra] = token.split('.');
  if (extra.length || !/^\d{10,16}$/.test(expires ?? '') || Number(expires) <= now || Number(expires) > now + UNLOCK_TTL_MS + 60_000) return false;
  const expected = Buffer.from(sign(stored, slug, expires));
  const given = Buffer.from(signature ?? '');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
