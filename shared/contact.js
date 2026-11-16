// What a contact message may contain. The server checks every message with this, and the form uses the same
// code to point out a problem before anything is sent.

export const CONTACT_LIMITS = { name: 80, email: 120, message: 2000, messageMin: 10 };

const EMAIL_RE = /^[^\s<>"'@]+@[^\s<>"'@]+\.[^\s<>"'@]+$/;

// Control characters, and the invisible marks that can make text read in a misleading order.
const UNSAFE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;

function oneLine(value, max) {
  return String(value ?? '').replace(UNSAFE_RE, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function paragraphs(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(UNSAFE_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/**
 * Cleans a contact message and says what is wrong with it. `value` is always safe to use, and `errors` is empty
 * when the message can be sent. Anything that isn't a string counts as empty.
 */
export function validateContact(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const value = {
    name: oneLine(typeof source.name === 'string' ? source.name : '', CONTACT_LIMITS.name),
    email: oneLine(typeof source.email === 'string' ? source.email : '', CONTACT_LIMITS.email),
    message: paragraphs(typeof source.message === 'string' ? source.message : '', CONTACT_LIMITS.message),
  };
  const errors = {};
  if (value.message.length < CONTACT_LIMITS.messageMin) {
    errors.message = value.message ? `Please write a little more (at least ${CONTACT_LIMITS.messageMin} characters).` : 'Please write a message.';
  }
  if (value.email && !EMAIL_RE.test(value.email)) errors.email = 'That doesn’t look like an email address.';
  return { value, errors };
}

/** The text that reaches Telegram. It is sent as plain text, so nothing in it can act as formatting. */
export function formatContactMessage({ name, email, message }) {
  return `📩 CV Gen contact form\n\nFrom: ${name || '(no name)'}\nEmail: ${email || '(not given)'}\n\n${message}`;
}
