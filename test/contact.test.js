import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { createStore } from '../server/store.js';
import { createTelegramNotifier } from '../server/telegram.js';
import { CONTACT_LIMITS, formatContactMessage, validateContact } from '../shared/contact.js';

const TOKEN = '123456789:AAHsecretTOKENvalue_abcdefghijklmnop';
const CHAT_ID = '-1001234567890';

// A stand-in for Telegram that records what it is sent, and can be told to fail.
let telegramRequests = [];
let telegramReply = { status: 200, body: { ok: true, result: {} } };
const fakeTelegram = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    telegramRequests.push({ url: req.url, body: body ? JSON.parse(body) : null });
    res.writeHead(telegramReply.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(telegramReply.body));
  });
});

const store = createStore(':memory:');
const servers = [];
let apiBase;
let base;

const startApp = async (options = {}) => {
  const contact = options.contact === undefined ? createTelegramNotifier({ token: TOKEN, chatId: CHAT_ID, apiBase }) : options.contact;
  const app = createApp({ store, pdf: {}, rateLimits: false, ...options, contact });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};

before(async () => {
  await new Promise((resolve) => {
    fakeTelegram.listen(0, '127.0.0.1', resolve);
  });
  apiBase = `http://127.0.0.1:${fakeTelegram.address().port}`;
  base = await startApp();
});

after(() => {
  for (const server of servers) server.close();
  fakeTelegram.close();
  store.close();
});

beforeEach(() => {
  telegramRequests = [];
  telegramReply = { status: 200, body: { ok: true, result: {} } };
});

const post = (url, body, headers = {}) =>
  fetch(`${url}/api/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const valid = { name: 'Ann Lee', email: 'ann@example.com', message: 'Hello, I have a question about the Atlas template.' };

/* ---------- Cleaning and checking ---------- */

test('a message needs real text, and an email address if given must look like one', () => {
  assert.deepEqual(validateContact({ message: '' }).errors, { message: 'Please write a message.' });
  assert.match(validateContact({ message: 'too short' }).errors.message, /at least 10/);
  assert.deepEqual(validateContact(valid).errors, {});
  assert.deepEqual(Object.keys(validateContact({ ...valid, email: 'not-an-email' }).errors), ['email']);
  assert.deepEqual(validateContact({ message: valid.message }).errors, {}, 'name and email are optional');
});

test('anything that is not text counts as empty, so odd input can’t get through', () => {
  for (const input of [null, undefined, 'text', 5, [], { message: 123 }, { message: ['a very long message here'] }, { message: { toString: () => 'long enough message' } }]) {
    const { value, errors } = validateContact(input);
    assert.equal(typeof value.message, 'string');
    assert.ok(errors.message, JSON.stringify(input));
  }
});

test('text is cleaned: limits, control characters, hidden direction marks and runs of blank lines', () => {
  const { value } = validateContact({
    name: `  Ann\u0000\n\tLee‮  ${'x'.repeat(200)}`,
    email: ` ann@example.com​ `,
    message: `Line one\r\n\r\n\r\n\r\nLine two\u0007‮evil   \n${'y'.repeat(5000)}`,
  });
  assert.ok(value.name.startsWith('Ann Lee x') && value.name.length <= CONTACT_LIMITS.name);
  assert.ok(!/[\u0000-\u001F‮]/.test(value.name));
  assert.equal(value.email, 'ann@example.com');
  assert.ok(value.message.startsWith('Line one\n\nLine two'));
  assert.ok(value.message.length <= CONTACT_LIMITS.message);
  assert.ok(!/[\u0007‮]/.test(value.message));
  assert.ok(!value.message.includes('\r'));
});

test('the Telegram text is plain, and keeps what was written', () => {
  const text = formatContactMessage({ name: '', email: '', message: '<b>hi</b> *there* _x_ [link](http://x.test)' });
  assert.ok(text.includes('From: (no name)') && text.includes('Email: (not given)'));
  assert.ok(text.endsWith('<b>hi</b> *there* _x_ [link](http://x.test)'));
  assert.ok(text.length < 4096, 'within Telegram’s limit even at the longest allowed');
  const longest = formatContactMessage({ name: 'n'.repeat(80), email: 'e'.repeat(120), message: 'm'.repeat(2000) });
  assert.ok(longest.length < 4096);
});

/* ---------- Sending ---------- */

test('a valid message is forwarded to the chat, as plain text, and answered with success', async () => {
  const res = await post(base, valid);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(telegramRequests.length, 1);
  const [request] = telegramRequests;
  assert.equal(request.url, `/bot${TOKEN}/sendMessage`);
  assert.equal(request.body.chat_id, CHAT_ID);
  assert.equal(request.body.parse_mode, undefined, 'no formatting mode, so nothing in the text can act as markup');
  assert.ok(request.body.text.includes('From: Ann Lee') && request.body.text.includes('Email: ann@example.com'));
  assert.ok(request.body.text.includes(valid.message));
});

test('markup in a message arrives as the plain text it is', async () => {
  await post(base, { message: '<script>alert(1)</script> *bold* `code` [x](javascript:alert(1))' });
  assert.ok(telegramRequests[0].body.text.endsWith('<script>alert(1)</script> *bold* `code` [x](javascript:alert(1))'));
});

test('the answer never contains the token or the chat id', async () => {
  const ok = await (await post(base, valid)).text();
  telegramReply = { status: 401, body: { ok: false, description: `Unauthorized ${TOKEN}` } };
  const failed = await (await post(base, valid)).text();
  for (const text of [ok, failed]) assert.ok(!text.includes(TOKEN) && !text.includes('AAHsecret') && !text.includes(CHAT_ID));
});

test('rejected messages are explained, and nothing reaches Telegram', async () => {
  for (const body of [{}, { message: '' }, { message: 'short' }, { ...valid, email: 'nope' }, { message: ['x'.repeat(30)] }]) {
    const res = await post(base, body);
    assert.equal(res.status, 422, JSON.stringify(body));
    const data = await res.json();
    assert.ok(data.error && data.errors, JSON.stringify(body));
  }
  assert.equal(telegramRequests.length, 0);
});

test('broken or oversized requests are refused', async () => {
  assert.equal((await post(base, '{not json')).status, 400);
  assert.equal((await post(base, JSON.stringify({ message: 'x'.repeat(40_000) }))).status, 413);
  assert.equal(telegramRequests.length, 0);
});

test('a message longer than allowed is shortened, not refused', async () => {
  const res = await post(base, { message: 'word '.repeat(1000) });
  assert.equal(res.status, 200);
  assert.ok(telegramRequests[0].body.text.length < 4096);
});

/* ---------- Bots and floods ---------- */

test('a hidden field that only a bot fills in gets a success answer, but sends nothing', async () => {
  const res = await post(base, { ...valid, contact_hp: 'http://spam.example' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(telegramRequests.length, 0);
  assert.equal((await post(base, { ...valid, contact_hp: '' })).status, 200);
  assert.equal(telegramRequests.length, 1, 'an empty hidden field is a normal message');
});

test('one address can only send a few messages in a short time', async () => {
  const strict = await startApp({ rateLimits: true });
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await post(strict, valid)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
  assert.equal(telegramRequests.length, 5);
});

test('there is also a ceiling across everyone, so a flood from many addresses stops too', async () => {
  const app = await startApp();
  let sent = 0;
  let stopped = 0;
  for (let i = 0; i < 45; i++) {
    const status = (await post(app, valid)).status;
    if (status === 200) sent++;
    if (status === 429) stopped++;
  }
  assert.equal(sent, 40);
  assert.equal(stopped, 5);
  assert.equal(telegramRequests.length, 40);
});

test('messages from another website are refused', async () => {
  const res = await post(base, valid, { Origin: 'https://evil.test' });
  assert.equal(res.status, 403);
  assert.equal(telegramRequests.length, 0);
});

/* ---------- When Telegram fails ---------- */

test('if Telegram refuses, the person is told to try later, and the log has the reason but not the secrets', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  telegramReply = { status: 400, body: { ok: false, description: `Bad Request: chat not found (${TOKEN})` } };
  const res = await post(base, valid);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /try again later/);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /chat not found/);
  assert.ok(!logged[0].includes(TOKEN) && !logged[0].includes('AAHsecret'));
  assert.ok(!logged[0].includes('Hello, I have a question'), 'the message itself isn’t logged');
});

test('if Telegram can’t be reached, the answer is the same and nothing secret is logged', async (t) => {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  const unreachable = await startApp({ contact: createTelegramNotifier({ token: TOKEN, chatId: CHAT_ID, apiBase: 'http://127.0.0.1:1' }) });
  const res = await post(unreachable, valid);
  assert.equal(res.status, 502);
  assert.ok(logged.length === 1 && !logged[0].includes(TOKEN) && !logged[0].includes('AAHsecret') && !logged[0].includes('127.0.0.1:1'));
});

test('a reply that isn’t from Telegram is treated as a failure', async () => {
  telegramReply = { status: 200, body: { nonsense: true } };
  assert.equal((await post(base, valid)).status, 502);
});

/* ---------- Switching it on ---------- */

test('the notifier is off unless both settings are present and well formed', () => {
  const quiet = (fn) => {
    const original = console.warn;
    console.warn = () => {};
    try {
      return fn();
    } finally {
      console.warn = original;
    }
  };
  assert.equal(createTelegramNotifier({}), null);
  assert.equal(createTelegramNotifier({ token: TOKEN }), null);
  assert.equal(createTelegramNotifier({ chatId: CHAT_ID }), null);
  assert.equal(quiet(() => createTelegramNotifier({ token: 'not-a-token', chatId: CHAT_ID })), null);
  assert.equal(quiet(() => createTelegramNotifier({ token: TOKEN, chatId: 'abc def' })), null);
  assert.ok(createTelegramNotifier({ token: TOKEN, chatId: '12345' }));
  assert.ok(createTelegramNotifier({ token: TOKEN, chatId: '@my_channel' }));
});

test('without a notifier the endpoint doesn’t exist, and the About page has no form', async () => {
  const off = await startApp({ contact: null });
  assert.equal((await post(off, valid)).status, 404);
  const page = await (await fetch(`${off}/about`)).text();
  assert.ok(!page.includes('contact-form') && !page.includes('/contact.js') && !page.includes('Telegram'));
  assert.ok(!page.includes('<!--if:contact-->') && !page.includes('{{'));
  assert.equal(telegramRequests.length, 0);
});

test('with a notifier the About page offers the form and tells people where messages go', async () => {
  const page = await (await fetch(`${base}/about`)).text();
  assert.ok(page.includes('id="contact-form"') && page.includes('src="/contact.js"'));
  for (const name of ['name', 'email', 'message', 'contact_hp']) assert.ok(page.includes(`name="${name}"`), name);
  assert.ok(page.includes('Telegram'), 'the privacy policy says who delivers the messages');
  assert.ok(page.includes('use the form below'));
  assert.ok(!page.includes('<!--') && !page.includes('{{'));
  assert.ok(!page.includes(TOKEN) && !page.includes(CHAT_ID));
});

test('the contact line reads well with an email address, with the form, with both, and with neither', async () => {
  const both = await startApp({ contactEmail: 'hi@example.org' });
  assert.ok((await (await fetch(`${both}/about`)).text()).includes('<a href="mailto:hi@example.org">hi@example.org</a>, or use the form below.'));
  const emailOnly = await startApp({ contactEmail: 'hi@example.org', contact: null });
  const emailOnlyPage = await (await fetch(`${emailOnly}/about`)).text();
  assert.ok(emailOnlyPage.includes('mailto:hi@example.org') && !emailOnlyPage.includes('form below'));
  const neither = await startApp({ contact: null });
  assert.ok((await (await fetch(`${neither}/about`)).text()).includes('haven’t been published yet'));
});

test('the form script and shared rules are served, and only talk to this site', async () => {
  const script = await (await fetch(`${base}/contact.js`)).text();
  assert.ok(script.includes("fetch('/api/contact'"));
  assert.ok(!/fetch\(\s*['"`]https?:/.test(script));
  assert.equal((await fetch(`${base}/shared/contact.js`)).status, 200);
});
