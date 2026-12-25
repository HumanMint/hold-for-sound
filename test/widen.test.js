import test from 'node:test';
import assert from 'node:assert/strict';
import { widen, LATE_S } from '../public/widen.js';
import { status, steady } from '../public/status.js';

const T0 = 1_800_000_000_000;
// A window as follow() gives it at a poll `s` seconds in, for sound heard from `from` to `to` seconds in.
const win = (s, from, to, more = {}) => ({ hex: 'abc123', startS: from - s, endS: to - s, path: [{ t: 0, heardAt: 1, x: 1000, y: 0 }], ...more });
const at = (s) => T0 + s * 1000;

// The page's side, as app.js does it: a poll every 5 s widens what follow() gives, and the banner is
// worked out every second in between.
function page(timing) {
  const kept = new Map();
  let windows = [];
  let shown = null;
  return {
    poll(s, audible) {
      windows = widen(audible, at(s), timing, kept);
      return windows;
    },
    banner(s, dataAt) {
      shown = steady(status(windows, at(s), dataAt), at(s), shown, dataAt);
      return shown;
    },
  };
}

test('a window widened for a late feed holds to its widened end after the prediction drops it', () => {
  const timing = { offsets: { abc123: 15 }, lag: null };
  const p = page(timing);
  // Heard from 40 s to 73.7 s by the prediction; the feed has run 15 s late, so to 88.7 s.
  let announced = null;
  for (let s = 40; s <= 100; s++) {
    if (s % 5 === 0) p.poll(s, s < 73.7 ? [win(s, 40, 73.7)] : []); // gone from the prediction once its own end passes
    const b = p.banner(s, at(Math.floor(s / 5) * 5));
    if (s === 70) announced = b.until;
    if (s < 88.7) assert.equal(b.state, 'hold', `still holding at ${s} s`);
  }
  assert.equal(announced, at(88.7));
});

test('a newer window for the same aircraft never ends before the widened end announced', () => {
  const timing = { offsets: { abc123: 15 }, lag: null };
  const kept = new Map();
  assert.equal(widen([win(60, 40, 73.7)], at(60), timing, kept)[0].end, at(88.7));
  timing.offsets = {}; // the measurement is dropped
  const [w] = widen([win(65, 40, 74)], at(65), timing, kept);
  assert.equal(w.end, at(88.7));
  assert.equal(w.start, at(40));
  // Once that end has passed, nothing of it is kept.
  assert.deepEqual(widen([], at(89), timing, kept), []);
  assert.equal(kept.size, 0);
});

test('a kept window is re-timed to each poll, path and all', () => {
  const kept = new Map();
  widen([win(70, 40, 73.7)], at(70), { offsets: { abc123: 15 }, lag: null }, kept);
  const [w] = widen([], at(75), { offsets: {}, lag: null }, kept);
  assert.equal(w.end, at(88.7));
  assert.ok(Math.abs(w.endS - -1.3) < 1e-9);
  assert.equal(w.path[0].t, -5);
  assert.equal(w.path[0].heardAt, -4);
});

test('a window is widened only outwards, and by LATE_S at most', () => {
  const kept = new Map();
  const [late] = widen([win(0, 10, 20)], at(0), { offsets: { abc123: 40 }, lag: null }, kept);
  assert.deepEqual([late.start, late.end], [at(10), at(20 + LATE_S)]);
  kept.clear();
  const [early] = widen([win(0, 10, 20)], at(0), { offsets: {}, lag: -6 }, kept);
  assert.deepEqual([early.start, early.end], [at(4), at(20)]);
  assert.equal(kept.size, 0); // nothing was added to its end
});

test('an estimate is not widened, by its own offset or the lag', () => {
  const kept = new Map();
  for (const mark of [{ lost: true }, { lost: true, unsure: true }]) {
    const [w] = widen([win(0, 10, 20, mark)], at(0), { offsets: { abc123: 10 }, lag: 8 }, kept);
    assert.deepEqual([w.start, w.end], [at(10), at(20)]);
  }
  assert.equal(kept.size, 0);
});

test('an aircraft whose window turns unsure still holds to the widened end announced', () => {
  const kept = new Map();
  widen([win(60, 40, 73.7)], at(60), { offsets: { abc123: 15 }, lag: null }, kept);
  const ws = widen([win(65, 65, 80, { lost: true, unsure: true, path: [] })], at(65), { offsets: { abc123: 15 }, lag: null }, kept);
  assert.equal(ws.length, 1);
  assert.equal(ws[0].unsure, undefined);
  assert.equal(status(ws, at(85), at(65)).state, 'hold');
});

test('a changed setting hides what is no longer audible, and keeps what the feed is late by', () => {
  const timing = { offsets: {}, lag: 15 };
  const kept = new Map();
  const ends = (list) => list.map((w) => [w.hex, w.end]);
  widen([win(60, 40, 200, { hex: 'still1' }), win(60, 40, 64, { hex: 'passed' })], at(60), timing, kept);
  assert.deepEqual(ends(widen([], at(65), timing, kept, true)), [['passed', at(79)]], 'inaudible now, and one already past');
  assert.deepEqual(ends(widen([], at(70), timing, kept)), [['passed', at(79)]], 'and it stays hidden');
  // Audible again, for less long, and with nothing known of the feed any more: late by as much as it was.
  assert.deepEqual(ends(widen([win(75, 70, 100, { hex: 'still1' })], at(75), { offsets: {} }, kept).filter((w) => w.hex === 'still1')), [['still1', at(115)]]);
  // One the prediction let go of just before the end it last gave.
  const ended = new Map();
  widen([win(60, 40, 67)], at(60), timing, ended);
  widen([], at(65), timing, ended);
  assert.deepEqual(ends(widen([], at(65), timing, ended, true)), [['abc123', at(82)]]);
  // One due to go on for minutes that then turned away: its old end is no lateness of the feed.
  const turned = new Map();
  widen([win(70, 40, 500)], at(70), timing, turned);
  widen([win(75, 40, 78)], at(75), timing, turned);
  assert.deepEqual(widen([], at(80), timing, turned, true), []);
});

test('a changed setting that leaves an aircraft audible leaves its announced end, whatever is known of the feed by then', () => {
  for (const more of [{}, { lost: true }, { unsure: true }]) {
    const kept = new Map();
    widen([win(60, 40, 90)], at(60), { offsets: {}, lag: 15 }, kept);
    const [w] = widen([win(65, 40, 90, more)], at(65), { offsets: {}, lag: null }, kept, true);
    assert.equal(w.end, at(105), JSON.stringify(more));
  }
});
