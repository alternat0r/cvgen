import { CONTACT_LIMITS, validateContact } from '/shared/contact.js';

// The contact form on the About page. It posts to this site's own server, which passes the message on.

const form = document.getElementById('contact-form');
const status = document.getElementById('contact-status');
const sendButton = document.getElementById('contact-send');
const counter = document.getElementById('contact-count');
const fields = { name: form.elements.name, email: form.elements.email, message: form.elements.message };

function say(text, kind = '') {
  status.textContent = text;
  status.className = `contact-status${kind ? ` is-${kind}` : ''}`;
}

function updateCount() {
  const length = fields.message.value.length;
  counter.textContent = length > CONTACT_LIMITS.message * 0.8 ? `${length} / ${CONTACT_LIMITS.message}` : '';
}
fields.message.addEventListener('input', updateCount);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { value, errors } = validateContact({ name: fields.name.value, email: fields.email.value, message: fields.message.value });
  const problem = Object.entries(errors)[0];
  if (problem) {
    say(problem[1], 'error');
    fields[problem[0]].focus();
    return;
  }

  sendButton.disabled = true;
  say('Sending…');
  try {
    const response = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...value, contact_hp: form.elements.contact_hp.value }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      form.reset();
      updateCount();
      say('Thank you. Your message has been sent.', 'ok');
    } else if (response.status === 429) {
      say(data.error ?? 'Please wait a little before sending another message.', 'error');
    } else {
      say(data.error ?? 'Your message couldn’t be sent right now. Please try again later.', 'error');
    }
  } catch {
    say('Couldn’t reach the server. Check your connection and try again. Your message is still here.', 'error');
  } finally {
    sendButton.disabled = false;
  }
});
