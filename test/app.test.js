import test from 'node:test';
import assert from 'node:assert/strict';
import { open, saved, sky, jet } from './fixtures/page.mjs';

// What the page says over time, from app.js itself on a page with nothing real in it (fixtures/page.mjs).

// A public server's answers: one kept for 10 s, and its age and what is left of it as each request comes.
const cached = (rows, every = 10) => {
  let hit = null;
  return () => {
    const now = Date.now();
    if (!hit || now - hit.at >= every * 1000) hit = { at: now, ac: rows(now) };
    return sky(hit.ac, { every, age: (now - hit.at) / 1000 + 1, left: every - (now - hit.at) / 1000, weather: { at: now } });
  };
};
// A jet that flies over the set at 250 kt, reported where it is.
const over = (km, from = Date.now()) => (now) => [jet(km - 0.1286 * ((now - from) / 1000))];

test('a hold that has ended is kept up until flight data newer than its end, not only another poll', async (t) => {
  const start = Date.parse('2026-12-25T12:00:00Z');
  const page = await open(t, { saved: saved(), answer: cached(over(8, start)) });
  let last = page.said();
  let due = 0;
  let clearAt = 0;
  for (let s = 0; s < 240 && !clearAt; s++) {
    await page.tick(1);
    const said = page.said();
    if (last.state === 'hold' && said.what === 'checking it is quiet' && !due) due = page.now();
    if (due && said.state !== 'hold') clearAt = page.now();
    last = said;
  }
  assert.ok(due && clearAt, 'it held, checked, and ended');
  assert.equal(last.state, 'clear');
  const update = page.events.findLast(([name, d]) => name === 'update' && d.at <= clearAt)[1];
  assert.ok(update.dataAt >= due - 1000, `cleared on data ${(due - update.dataAt) / 1000} s older than the end of the hold`);
  assert.ok(clearAt - due <= 17_000, `${(clearAt - due) / 1000} s`);
});
