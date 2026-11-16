// Shared link pages sit behind an "Open" button, so that web archives and bots only ever see the button. A visitor
// presses it once. These helpers do the same, so a test can read a shared page the way a person would.

/** The cookie a visitor gets by pressing "Open" on a shared link, or '' if the link has no such step. */
export async function openCookie(url) {
  const { origin, pathname } = new URL(url);
  const slug = pathname.split('/')[2];
  if (!slug) return '';
  const first = await fetch(`${origin}/r/${slug}`, { redirect: 'manual' });
  if (first.status !== 200 || !(await first.text()).includes('name="open" value="1"')) return '';
  const pressed = await fetch(`${origin}/r/${slug}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'open=1',
  });
  return pressed.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
}

/** fetch() for a shared link's address, after pressing "Open" first if the link asks for it. */
export async function openFetch(url, init = {}) {
  const cookie = await openCookie(url);
  const headers = { ...(init.headers ?? {}) };
  if (cookie) headers.cookie = [headers.cookie, cookie].filter(Boolean).join('; ');
  return fetch(url, { redirect: 'manual', ...init, headers });
}
