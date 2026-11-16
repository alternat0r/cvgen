import puppeteer from 'puppeteer';

const MAX_QUEUED = 20;
const TIMEOUT_MS = 20_000;

export class PdfBusyError extends Error {}

/**
 * Renders resume HTML to PDF with one shared headless Chrome. On small servers,
 * set maxConcurrent to 1 and idleMs so that Chrome only uses memory while needed.
 */
export function createPdfRenderer({ launchArgs = [], maxConcurrent = 2, idleMs = 0 } = {}) {
  let browserPromise = null;
  let idleTimer = null;
  let running = 0;
  const waiting = [];

  function getBrowser() {
    if (!browserPromise) {
      const launching = puppeteer.launch({ headless: true, args: launchArgs });
      browserPromise = launching;
      const forget = () => {
        // Only this browser's own slot: a newer one may already have replaced it.
        if (browserPromise === launching) browserPromise = null;
      };
      launching.then((browser) => browser.on('disconnected', forget), forget);
    }
    return browserPromise;
  }

  async function closeBrowser() {
    const closing = browserPromise;
    browserPromise = null;
    const browser = await closing?.catch(() => null);
    await browser?.close().catch(() => {});
  }

  async function acquire() {
    clearTimeout(idleTimer);
    if (running < maxConcurrent) {
      running += 1;
      return;
    }
    if (waiting.length >= MAX_QUEUED) throw new PdfBusyError('PDF queue is full');
    await new Promise((resolve) => waiting.push(resolve)); // release() hands over its slot
  }

  function release() {
    const next = waiting.shift();
    if (next) {
      next();
      return;
    }
    running -= 1;
    if (running === 0 && idleMs > 0) idleTimer = setTimeout(closeBrowser, idleMs);
  }

  return {
    async render(html) {
      await acquire();
      let page;
      try {
        const browser = await getBrowser();
        page = await browser.newPage();
        page.setDefaultTimeout(TIMEOUT_MS);

        // The HTML holds user content. It is escaped already, but as a second
        // layer Chrome runs no scripts and may not touch the network or disk.
        await page.setJavaScriptEnabled(false);
        await page.setRequestInterception(true);
        page.on('request', (request) => {
          if (request.url().startsWith('data:')) request.continue();
          else request.abort();
        });

        await page.setContent(html, { waitUntil: 'load', timeout: TIMEOUT_MS });
        const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: TIMEOUT_MS });
        return Buffer.from(pdf);
      } finally {
        if (page) await page.close().catch(() => {});
        release();
      }
    },

    /** Whether Chrome is currently running or starting. */
    isOpen: () => browserPromise !== null,

    async close() {
      clearTimeout(idleTimer);
      await closeBrowser();
    },
  };
}
