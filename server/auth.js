import { createHash, randomBytes } from 'node:crypto';

const GOOGLE_ENDPOINTS = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
};
const VALID_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

const random = () => randomBytes(32).toString('base64url');

export class GoogleAuthError extends Error {}

/** Google sign-in using the OAuth 2.0 authorization code flow with PKCE. */
export function createGoogleAuth({ clientId, clientSecret, publicUrl, endpoints = GOOGLE_ENDPOINTS }) {
  const redirectUri = `${publicUrl}/auth/google/callback`;

  return {
    /** Returns where to send the browser, and the secrets to remember until it comes back. */
    begin() {
      const pending = { state: random(), nonce: random(), verifier: random() };
      const url = new URL(endpoints.authorize);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      return { url: url.href, pending };
    },

    /** Swaps the code for the verified identity of the Google user. */
    async finish({ code, pending }) {
      const response = await fetch(endpoints.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          code_verifier: pending.verifier,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new GoogleAuthError(`Token exchange failed with status ${response.status}`);
      const { id_token: idToken } = await response.json();
      return readIdToken(idToken, { clientId, nonce: pending.nonce });
    },
  };
}

/**
 * Checks the ID token's claims. Its signature isn't checked because the token
 * came straight from Google's token endpoint over TLS, which OpenID Connect
 * Core 3.1.3.7 accepts in place of signature validation. Never use this for a
 * token received from a browser.
 */
function readIdToken(idToken, { clientId, nonce }) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    throw new GoogleAuthError('Malformed ID token');
  }
  if (!VALID_ISSUERS.has(claims.iss)) throw new GoogleAuthError('Wrong issuer');
  if (claims.aud !== clientId) throw new GoogleAuthError('Wrong audience');
  if (claims.nonce !== nonce) throw new GoogleAuthError('Wrong nonce');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) throw new GoogleAuthError('Expired token');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new GoogleAuthError('Missing subject');
  return {
    sub: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    name: typeof claims.name === 'string' ? claims.name : '',
    // Only an address Google itself vouches for can be matched to an invitation. The claim is a boolean, or the text "true".
    emailVerified: typeof claims.email === 'string' && (claims.email_verified === true || claims.email_verified === 'true'),
  };
}
