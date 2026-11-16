// Sends a message to one Telegram chat through a bot. The bot token is a secret: it is only used to build the
// request address and is never logged, returned to the browser, or included in an error.

export class TelegramError extends Error {}

const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

/**
 * Returns `{ send(text) }`, or null if the token or chat id is missing or malformed, so that a typo turns the
 * feature off with a warning instead of sending requests that can only fail.
 * `apiBase` and `fetchImpl` exist so that tests can stand in for Telegram.
 */
export function createTelegramNotifier({ token, chatId, apiBase = 'https://api.telegram.org', fetchImpl = fetch } = {}) {
  if (!token || !chatId) return null;
  if (!TOKEN_RE.test(token) || !CHAT_RE.test(String(chatId))) {
    console.warn('Contact form is off: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID doesn’t look right.');
    return null;
  }
  const url = `${apiBase}/bot${token}/sendMessage`;

  return {
    async send(text) {
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // No parse_mode: the text is delivered exactly as written.
          body: JSON.stringify({ chat_id: String(chatId), text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(8000),
        });
      } catch (error) {
        // The error's own message can contain the address, and so the token. Only its kind is kept.
        throw new TelegramError(`could not reach Telegram (${error?.name ?? 'error'})`);
      }
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.ok !== true) {
        const reason = typeof body.description === 'string' ? body.description.replaceAll(token, '[token]').slice(0, 200) : 'no reason given';
        throw new TelegramError(`Telegram answered ${response.status}: ${reason}`);
      }
    },
  };
}
