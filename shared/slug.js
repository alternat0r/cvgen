// Rules for custom link addresses (cvgen.example/r/ann-lee). The server enforces them,
// and the editor uses the same code to tell people what's wrong before they try.
//
// Random addresses (16 characters) also satisfy SLUG_RE, so one pattern covers both.

export const SLUG_RE = /^(?=.{3,30}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Words that would look official or collide with the site's own paths.
export const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'auth', 'about', 'account', 'cvgen', 'help', 'home', 'login', 'logout', 'me', 'new',
  'pdf', 'privacy', 'public', 'root', 'settings', 'shared', 'signin', 'signup', 'static', 'support', 'terms', 'www',
]);

/** "Zażółć Kowalski!" becomes "zazolc-kowalski": a starting point for a custom address. */
export function slugify(text) {
  return String(text ?? '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 30)
    .replace(/-+$/, '');
}

/** Why a custom address can't be used, or '' if it can. */
export function slugProblem(slug) {
  if (typeof slug !== 'string' || slug.length < 3) return 'Use at least 3 characters.';
  if (slug.length > 30) return 'Use 30 characters or fewer.';
  if (!/^[a-z0-9-]+$/.test(slug)) return 'Use only lowercase letters, numbers and hyphens.';
  if (slug.startsWith('-') || slug.endsWith('-') || slug.includes('--')) return 'Hyphens can only go between words.';
  if (RESERVED_SLUGS.has(slug)) return 'That address is reserved. Please pick another.';
  return '';
}
