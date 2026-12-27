import test from 'node:test';
import assert from 'node:assert/strict';
import { holds, status, steady, caution, staleAfter, STALE_MS, SETTLE_MS, CONFIRM_MS } from '../public/status.js';

const NOW = 1_000_000;
// A window that starts `from` seconds from now and ends `to` seconds from now.
const win = (hex, from, to) => ({ hex, start: NOW + from * 1000, end: NOW + to * 1000 });

test('overlapping windows run together into one hold, and finished ones are dropped', () => {
  const got = holds([win('gone', -60, -5), win('a', -10, 30), win('b', 20, 90), win('c', 200, 260)], NOW);
  assert.deepEqual(got.map((h) => [h.first.hex, (h.start - NOW) / 1000, (h.end - NOW) / 1000]), [['a', -10, 90], ['c', 200, 260]]);
});

test('a short window inside a long one does not cut the hold short', () => {
  const [hold] = holds([win('long', 0, 120), win('short', 10, 40)], NOW);
  assert.equal(hold.end, NOW + 120_000);
});

test('audible now is a hold that counts down to its end, with the next one after it', () => {
  const got = status([win('a', -10, 30), win('b', 200, 260)], NOW, NOW);
  assert.equal(got.state, 'hold');
  assert.equal(got.until, NOW + 30_000);
  assert.equal(got.current.first.hex, 'a');
  assert.equal(got.next.first.hex, 'b');
});

test('an aircraft within a minute is a heads up, and further out it is clear', () => {
  assert.deepEqual(
    [59, 61].map((s) => status([win('a', s, s + 30)], NOW, NOW).state),
    ['soon', 'clear'],
  );
  assert.equal(status([win('a', 61, 91)], NOW, NOW).until, NOW + 61_000);
});

test('a small correction can swap the first aircraft without passing the warning to an unrelated one', () => {
  const show = (windows, was) => caution(status(windows, NOW, NOW), NOW, was, []);
  const first = show([win('a', 59, 90), win('b', 61, 95)]);
  const swapped = show([win('b', 62, 95), win('a', 63, 90)], first);
  assert.equal(swapped.state, 'soon');
  assert.equal(swapped.until, NOW + 62_000);
  assert.equal(show([win('b', 62, 95)], swapped).state, 'clear');
});

test('only a pass that started can extend the check, and a new hold or stale data always takes over', () => {
  const hold = caution(status([win('a', -3, 1), win('b', 0.5, 2)], NOW, NOW), NOW, null, []);
  const clear = status([], NOW + 200, NOW + 200);
  assert.equal(caution(clear, NOW + 200, hold, ['b']).state, 'clear');
  const checking = caution(clear, NOW + 200, hold, ['a']);
  assert.equal(checking.state, 'hold');
  assert.equal(caution(status([], NOW, 0), NOW, checking, ['a']).state, '');
  const back = caution(status([win('c', 2, 30)], NOW + 3000, NOW), NOW + 3000, checking, ['a']);
  assert.deepEqual([...back.group.keys()], ['c']);
  assert.equal(back.until, NOW + 30_000);
  assert.equal(back.checking, undefined);
});

test('the same correction every poll cannot renew Heads up, even with a short dip under a minute', () => {
  let was;
  for (let t = 0; t <= 900_000; t += 1000) {
    const now = NOW + t;
    const start = t < 5000 ? 58_960 : t - t % 5000 + 64_960;
    const predict = (at) => caution(status([win('a', start / 1000, start / 1000 + 20)], at, at), at, was, []);
    was = predict(now);
    assert.equal(was.state, t < 10_000 ? 'soon' : 'clear', `at ${t} ms`);
    if (t % 5000 === 4000) {
      was = predict(now + 999);
      assert.equal(was.state, 'soon');
    }
  }
});

test('each participant gets at most twenty seconds from its own end', () => {
  const a = win('a', -1, 1);
  const b = win('b', 0, 7);
  const both = caution(status([a, b], NOW, NOW), NOW, null, []);
  const last = caution(status([b], NOW + 1000, NOW), NOW + 1000, both, []);
  const clear = status([], NOW + 7000, NOW);
  const fading = caution(clear, NOW + 7000, last, ['a']);
  assert.equal(fading.until, NOW + 1000 + CONFIRM_MS);
  const over = caution(clear, NOW + 21_000, fading, ['a']);
  assert.equal(over.state, 'clear');
  assert.equal(caution(clear, NOW + 21_000, over, ['b']).until, NOW + 7000 + CONFIRM_MS);
});

test('nothing predicted is clear with no countdown', () => {
  assert.deepEqual(status([], NOW, NOW), { state: 'clear', until: null, next: undefined });
});

test('old flight data is never clear, whatever was predicted', () => {
  const last = NOW - STALE_MS - 1;
  assert.equal(status([], NOW, last).state, '');
  assert.equal(status([win('a', -10, 30)], NOW, last).state, '');
  assert.equal(status([], NOW, 0).state, ''); // no data yet
  assert.equal(status([], NOW, NOW - STALE_MS).state, 'clear'); // right at the limit still counts
  // A night with no flight data from 02:00 on: No data every second of 6 h 17 min, whatever came before.
  let shown = steady(status([win('a', -5, 30)], NOW, NOW), NOW, null, NOW);
  assert.equal(shown.state, 'hold');
  const seen = new Set();
  for (let s = 21; s <= 6 * 3600 + 17 * 60; s++) seen.add((shown = steady(status([win('a', -5, 30)], NOW + s * 1000, NOW), NOW + s * 1000, shown, NOW)).state);
  assert.deepEqual([...seen], ['']);
});

test('a quiet sky kept for a minute is trusted for 80 s, one kept 30 s for 40 s, and nothing else for more than 20 s', () => {
  assert.equal(staleAfter(), STALE_MS); // no `every`: a recording, or a server from before it
  assert.equal(staleAfter(4), STALE_MS); // local: 4 s
  assert.equal(staleAfter(10), STALE_MS); // public, busy: 10 s
  assert.equal(staleAfter(60), 80_000); // public, quiet: a minute
  assert.equal(staleAfter(30), 40_000); // public, quiet beside a runway: 30 s
  assert.equal(status([], NOW, NOW - 37_000, staleAfter(30)).state, 'clear');
  assert.equal(status([], NOW, NOW - 40_001, staleAfter(30)).state, '', 'an unseen takeoff cannot hide behind a 30 s answer for long');
  // The page polls every 5 s, so a minute's answer is replaced when it is 60 to 65 s old, after the
  // feed's own second or two of delay: it never reads as no data while that works.
  assert.equal(status([], NOW, NOW - 67_000, staleAfter(60)).state, 'clear');
  assert.equal(status([], NOW, NOW - 80_001, staleAfter(60)).state, '');
  assert.equal(status([], NOW, NOW - 21_000, staleAfter(10)).state, '');
  assert.equal(status([win('a', -10, 30)], NOW, NOW - 70_000, staleAfter(60)).state, 'hold');
});

test('a hold that stops well before it was due is kept up for 10 s before it is called clear', () => {
  const holding = status([win('a', -10, 60)], NOW, NOW);
  // The aircraft drops out of the predictions a second later, 59 s early.
  let shown = steady(status([], NOW + 1000, NOW + 1000), NOW + 1000, holding);
  assert.deepEqual([shown.state, shown.checking, shown.until, shown.current.first.hex], ['hold', true, NOW + 1000 + SETTLE_MS, 'a']);
  shown = steady(status([], NOW + 9000, NOW + 9000), NOW + 9000, shown);
  assert.equal(shown.state, 'hold'); // still waiting, and the wait does not start again
  assert.equal(shown.until, NOW + 1000 + SETTLE_MS);
  shown = steady(status([], NOW + 11_000, NOW + 11_000), NOW + 11_000, shown);
  assert.equal(shown.state, 'clear');
  assert.equal(steady(status([], NOW + 12_000, NOW + 12_000), NOW + 12_000, shown).state, 'clear'); // and it stays clear
});

test('a hold that stops early is kept up until newer flight data agrees too, not only for 10 s', () => {
  const holding = status([win('a', -10, 60)], NOW, NOW);
  const dataAt = NOW - 1000; // the answer that dropped the aircraft, kept by the server for 10 s
  let shown = steady(status([], NOW, dataAt), NOW, holding, dataAt);
  assert.equal(shown.until, NOW + CONFIRM_MS);
  shown = steady(status([], NOW + 10_500, dataAt), NOW + 10_500, shown, dataAt);
  assert.equal(shown.state, 'hold', 'the same answer again is not a second opinion');
  assert.equal(steady(status([], NOW + 11_000, NOW + 9000), NOW + 11_000, shown, NOW + 9000).state, 'clear');
});

test('a hold that ends on time is called clear once newer flight data agrees, and one that comes back carries on', () => {
  const holding = status([win('a', -10, 2)], NOW, NOW);
  // The data that timed its end arrived before it ended, so the first second after it is not clear yet.
  const waiting = steady(status([], NOW + 2500, NOW), NOW + 2500, holding, NOW);
  assert.deepEqual([waiting.state, waiting.checking, waiting.early], ['hold', true, false]);
  assert.equal(steady(status([], NOW + 5000, NOW + 5000), NOW + 5000, waiting, NOW + 5000).state, 'clear'); // a newer poll agrees
  assert.equal(steady(status([], NOW + 12_000, NOW + 1900), NOW + 12_000, waiting, NOW + 1900).state, 'hold'); // a poll that ran on an answer from before the end agrees to nothing
  // Or none comes. A 10 s answer is then no longer trusted; one kept longer is, and does not hold it up for ever.
  const last = 2500 + CONFIRM_MS;
  assert.equal(steady(status([], NOW + last, NOW), NOW + last, waiting, NOW).state, '');
  assert.equal(steady(status([], NOW + last - 1, NOW, staleAfter(60)), NOW + last - 1, waiting, NOW).state, 'hold');
  assert.equal(steady(status([], NOW + last, NOW, staleAfter(60)), NOW + last, waiting, NOW).state, 'clear');
  assert.equal(steady(status([win('a', -10, 4)], NOW + 3000, NOW + 3000), NOW + 3000, waiting, NOW + 3000).checking, undefined); // it was not over
  const long = status([win('a', -10, 60)], NOW, NOW);
  const checking = steady(status([], NOW + 1000, NOW + 1000), NOW + 1000, long);
  const back = steady(status([win('a', -10, 50)], NOW + 5000, NOW + 5000), NOW + 5000, checking);
  assert.deepEqual([back.state, back.checking, back.until], ['hold', undefined, NOW + 50_000]); // the aircraft is back
  assert.equal(steady(status([], NOW + 1000, 0), NOW + 1000, long).state, ''); // no data is never smoothed over
});

test('a check that has begun is waited out, though the hold comes back for a moment and then ends on time', () => {
  const run = (sky) => {
    let shown = null;
    for (let s = 0; s <= 30; s += 0.5) {
      const now = NOW + s * 1000;
      shown = steady(status(sky(s), now, now), now, shown, now);
      if (shown.state !== 'hold') return s;
    }
  };
  const w = win('a', -30, 8);
  assert.equal(run(() => [w]), 8);
  assert.equal(run((s) => (s < 2 ? [w] : [])), 12);
  assert.equal(run((s) => (s < 2 || s === 4 ? [w] : [])), 14.5); // gone early again: from then
  assert.equal(run((s) => (s < 2 || s >= 6 ? [w] : [])), 12);
  assert.equal(run((s) => (s < 2 || s >= 6 ? [win('a', -30, 20)] : [])), 20); // long over by then
});

test('a hold back for a moment near its end still waits for the flight data the check was waiting for', () => {
  // Due to end at 5 s, it stops at 3 s, is back at 4 s with its end now at 4.5 s, and the data then reaches 4.8 s.
  let shown = null;
  const at = (s, windows, data) => (shown = steady(status(windows, NOW + s * 1000, NOW + data * 1000), NOW + s * 1000, shown, NOW + data * 1000)).state;
  assert.equal(at(0, [win('a', -30, 5)], 0), 'hold');
  assert.equal(at(3, [], 0), 'hold');
  assert.equal(at(4, [win('a', -30, 4.5)], 0), 'hold');
  assert.equal(at(8, [], 4.8), 'hold');
  assert.equal(at(9, [], 5), 'clear');
});

test('an aircraft the page lost track of before it had passed is neither a hold nor clear', () => {
  const lost = { ...win('lost', -100, 60), unsure: true, lost: true };
  const got = status([lost], NOW, NOW);
  assert.deepEqual([got.state, got.unsure.hex, got.until], ['soon', 'lost', null]);
  // A real aircraft still decides: a hold is a hold, and one coming is counted down to.
  assert.equal(status([lost, win('a', -5, 30)], NOW, NOW).state, 'hold');
  const coming = status([lost, win('a', 40, 70)], NOW, NOW);
  assert.deepEqual([coming.state, coming.unsure.hex, coming.until, coming.next.first.hex], ['soon', 'lost', NOW + 40_000, 'a']);
  // It is never itself a hold, and it is over when its window is.
  assert.deepEqual(holds([lost], NOW), []);
  assert.equal(status([lost], NOW + 61_000, NOW + 61_000).state, 'clear');
  assert.equal(status([lost], NOW, 0).state, ''); // and old data is still no data
});
