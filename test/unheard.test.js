import test from 'node:test';
import assert from 'node:assert/strict';
import { quiet, unheard, notHeard } from '../public/unheard.js';
import { status } from '../public/status.js';

const win = { hex: 'rotor1', category: 'A7', start: 0, end: 100_000 };
const sample = (at, extra = {}) => ({ status: { at, ready: true, signal: true, rise: 0, heard: [], ...extra } });
function run(known, from = 0, to = 20_000, windows = [win]) {
  let ids;
  for (let now = from; now <= to; now += 1000) ids = unheard(known, windows, now, sample(now));
  return ids;
}

test('waits for 20 seconds of quiet after the audible start, including sound travel', () => {
  const known = new Map();
  assert.deepEqual(run(known, 0, 19_000), []);
  assert.deepEqual(run(known, 20_000, 20_000), ['rotor1']);
  const later = { ...win, start: 10_000 };
  assert.deepEqual(run(new Map(), 0, 29_000, [later]), []);
});

test('a rise, noise or any attribution restores and latches the hold for this window, even if it goes for a while', () => {
  for (const rise of [{ rise: 3 }, { noise: true }, { heard: [{ hex: 'other' }] }]) {
    const known = new Map();
    run(known);
    assert.deepEqual(unheard(known, [win], 21_000, sample(21_000, rise)), []);
    assert.deepEqual(run(known, 22_000, 60_000), []);
    unheard(known, [], 61_000, sample(61_000)); // the warning level moved, and moved back
    assert.deepEqual(run(known, 62_000, 99_000), []);
  }
});

test('demo, stale, startup, missing signal, missing audio and interrupted listening give no negative evidence', () => {
  for (const bad of [
    { ...sample(21_000), demo: true }, { ...sample(21_000), stale: true },
    sample(21_000, { ready: false }), sample(21_000, { signal: false }), sample(21_000, { at: null, ready: false, clipping: true }),
    sample(21_000, { rise: null }), sample(18_000), sample(22_000), null,
  ]) {
    const known = new Map();
    run(known);
    assert.deepEqual(unheard(known, [win], 21_000, bad), []);
    assert.deepEqual(run(known, 22_000, 41_000), []);
  }
  const known = new Map();
  run(known);
  assert.deepEqual(unheard(known, [win], 24_000, sample(24_000)), []);
});

test('a sound lasts through a gap and relearning as overlapping predictions move the end', () => {
  const known = new Map();
  unheard(known, [{ ...win, end: 8000 }], 0, sample(0, { rise: 5 }));
  for (let at = 1000; at <= 6000; at += 1000) unheard(known, [win], at, sample(at, { clipping: true }));
  const windows = [{ ...win, start: 9000 }];
  unheard(known, windows, 10_000, sample(10_000, { ready: false }));
  assert.deepEqual(run(known, 25_000, 50_000, windows), []);
});

test('clean sound counts during the clipping warning, even across a listening gap', () => {
  for (const sound of [{ rise: 3 }, { noise: true }, { heard: [{ hex: 'other' }] }]) {
    const known = new Map();
    unheard(known, [win], 1000, sample(1000, { clipping: true, ...sound }));
    unheard(known, [win], 2000, null);
    assert.deepEqual(run(known, 6000, 30_000), []);
  }
});

test('a clap is not a sound heard, though its warning is still up', () => {
  const known = new Map();
  const next = [{ ...win, start: 1500 }];
  for (const at of [1000, 2000, 3000]) unheard(known, next, at, sample(at, { clipping: true }));
  assert.deepEqual(run(known, 4000, 21_000, next), []);
  assert.deepEqual(run(known, 22_000, 22_000, next), ['rotor1']);
});

test('a window missing from one flight update keeps what was heard in it, and no quiet survives one the microphone sees gone', () => {
  const heard = new Map();
  unheard(heard, [win], 1000, sample(1000, { rise: 4 }));
  unheard(heard, [], 2000);
  unheard(heard, [], 2100, sample(2100));
  assert.deepEqual(unheard(heard, [win], 2200), []);
  assert.deepEqual(run(heard, 3000, 60_000), []);
  const known = new Map();
  run(known);
  unheard(known, [], 21_000, sample(21_000));
  assert.deepEqual(run(known, 22_000, 41_000), []);
});

test('the next window for the same helicopter inherits neither quiet nor sound', () => {
  for (const start of [72_450, 72_800]) for (const rise of [0, 4]) {
    const known = new Map();
    run(known, 50_000, 71_000);
    unheard(known, [{ ...win, end: 72_450 }], 72_000, sample(72_000, { rise }));
    const next = [{ ...win, start }];
    assert.deepEqual(run(known, 73_000, 92_000, next), []);
    assert.deepEqual(run(known, 93_000, 93_000, next), ['rotor1']);
  }
});

test('from one reading to the next a helicopter is the same one, and any gap starts again', () => {
  const rule = (known, from, to, windows = [win], extra) => {
    let ids;
    for (let now = from; now <= to; now += 1000) ids = quiet(known, windows, now, sample(now, extra));
    return ids;
  };
  const next = [{ ...win, start: 20_600 }];
  for (const [rise, want] of [[0, ['rotor1']], [4, []]]) {
    const known = new Map();
    rule(known, 0, 20_000, [{ ...win, end: 20_100 }], { rise });
    assert.deepEqual(rule(known, 21_000, 60_000, next), want);
  }
  for (const gap of [(known) => quiet(known, [], 21_000, sample(21_000)), (known) => quiet(known, [win], 21_000, null), () => {}]) {
    const known = new Map();
    rule(known, 0, 20_000);
    gap(known);
    assert.deepEqual(rule(known, 23_000, 42_000), []);
    assert.deepEqual(rule(known, 43_000, 43_000), ['rotor1']);
  }
});

test('never downgrades estimates, uncertain windows, jets or future windows', () => {
  for (const w of [{ ...win, lost: true }, { ...win, unsure: true }, { ...win, category: 'A3' }, { ...win, start: 50_000 }]) {
    assert.deepEqual(run(new Map(), 0, 40_000, [w]), []);
    assert.deepEqual(notHeard([w], { at: 20_000, hexes: ['rotor1'] }, 20_000), [w]);
  }
});

test('downgrade means heads-up, another hold wins, old feed stays unknown and evidence expires', () => {
  const evidence = { at: 20_000, hexes: ['rotor1'] };
  const windows = notHeard([win], evidence, 20_000);
  assert.equal(status(windows, 20_000, 20_000).state, 'soon');
  assert.equal(status(windows, 50_000, 0).state, '');
  assert.equal(status([...windows, { ...win, hex: 'jet001', category: 'A3' }], 20_000, 20_000).state, 'hold');
  assert.equal(status(notHeard([win], evidence, 22_001), 22_001, 22_001).state, 'hold');
  assert.equal(status(notHeard([win], evidence, 19_000), 19_000, 19_000).state, 'hold');
  assert.equal(win.notHeard, undefined);
});
