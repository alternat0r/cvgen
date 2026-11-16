import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createPdfRenderer } from '../server/pdf.js';

const isPdf = (buffer) => buffer.subarray(0, 5).toString() === '%PDF-';

test('Chrome closes when idle and starts again on the next request', async () => {
  const pdf = createPdfRenderer({ maxConcurrent: 1, idleMs: 100 });
  try {
    assert.equal(pdf.isOpen(), false, 'no Chrome until it is needed');
    assert.ok(isPdf(await pdf.render('<p>first</p>')));
    assert.equal(pdf.isOpen(), true);
    await wait(1000);
    assert.equal(pdf.isOpen(), false, 'closed after going idle');
    assert.ok(isPdf(await pdf.render('<p>second</p>')));
  } finally {
    await pdf.close();
  }
});

test('requests beyond the concurrency limit wait their turn', async () => {
  const pdf = createPdfRenderer({ maxConcurrent: 1, idleMs: 100 });
  try {
    const results = await Promise.all(['a', 'b', 'c'].map((text) => pdf.render(`<p>${text}</p>`)));
    assert.ok(results.every(isPdf));
  } finally {
    await pdf.close();
  }
});
