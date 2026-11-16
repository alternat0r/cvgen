// Rules for the password someone can put on a share link. The server enforces them, and the editor uses the same
// code to say what's wrong before anything is sent.

export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 64;

/** Why a link password can't be used, or '' if it can. Spaces are allowed, but a password can't be only spaces. */
export function passwordProblem(password) {
  if (typeof password !== 'string') return 'Enter a password.';
  if (!password.trim()) return 'Enter a password.';
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use ${PASSWORD_MAX} characters or fewer.`;
  return '';
}

// Letters and digits that can't be mistaken for each other when read aloud or typed from a message.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A random password that's easy to pass on, like "k7mx-q3pt-9wfn", made from the browser's secure random numbers. */
export function suggestPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const letters = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${letters.slice(0, 4)}-${letters.slice(4, 8)}-${letters.slice(8, 12)}`;
}

/** A password as it travels in a header: base64url of its UTF-8 text, so spaces and any language survive. */
export function encodePasswordHeader(password) {
  let binary = '';
  for (const byte of new TextEncoder().encode(password)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
