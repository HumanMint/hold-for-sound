import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createCore } from '../public/listen-core.js';
import { createSynth } from '../public/synth.js';
import { predict } from '../public/predict.js';
import { open, saved, jet, sky, SITE } from './fixtures/page.mjs';

const RATE = 16000;
const rotor = jet(1, { t: 'R44', category: 'A7', gs: 0, alt_baro: 1000 });
const hover = predict(rotor, SITE, { loss: 0, floor: -Infinity });

// Run the banner and the listening engine together. The feed can be missing an aircraft
// that the microphone has heard for minutes, or reporting one that makes no sound here.
async function listen(t, rows, version = { open, createCore }) {
  const page = await version.open(t, { saved: saved(), answer: () => sky(rows()) });
  const core = version.createCore({
    load: () => null, save() {},
    send: (name, detail) => page.doc.dispatchEvent(new CustomEvent(name, { detail })),
  });
  page.doc.addEventListener('hfs:update', (e) => core.update(e.detail));
  core.update(page.events.findLast(([name]) => name === 'update')[1]);
  core.begin('mic', RATE);
  return { page, core };
}

for (const [description, from, delay, generator] of [
  ['after five minutes of hovering', 30, 310],
  ['when the helicopter was already hovering at microphone startup', 0, 180],
  ['after a generator has raised the background', 30, 310, true],
]) {
  test(`a late helicopter report stays on Hold ${description}`, async (t) => {
    let first = Infinity;
    const { page, core } = await listen(t, () => Date.now() >= first ? [rotor] : []);
    let evidence;
    page.doc.addEventListener('hfs:audibility', (e) => { evidence = e.detail; });
    const start = page.now();
    first = start + (from + delay) * 1000;
    const voice = createSynth({ background: 40, fan: generator ? { db: 60, from: start + from * 1000 } : null });
    for (let s = 0; s < from + delay + 50; s++) {
      const tracks = !generator && s >= from ? [hover] : [];
      const pcm = voice.render(tracks, page.now(), page.now(), 1);
      await page.tick(1);
      core.hear(pcm, page.now());
      if (page.now() === first) {
        const { ready, background, rise, noise } = core.ear.status();
        assert.ok(ready && background > -45 && rise < 1 && !noise, 'the ordinary detector has adapted');
        assert.equal(core.feed.windows[0].hex, rotor.hex);
      }
      if (page.now() >= first) assert.equal(page.said().word, 'Hold', `at second ${s + 1}`);
    }
    assert.deepEqual(evidence.both, [rotor.hex], 'the original quiet checks both passed');
    assert.deepEqual(evidence.hexes, [], 'the aircraft row cannot say Not heard either');
  });
}

test('relearning cannot turn a louder room into quiet, but another mic place has its own background', async (t) => {
  let rows = [];
  const { page, core } = await listen(t, () => rows);
  const room = createSynth({ background: 40, fan: { from: page.now() + 25_000, db: 55 } });
  for (let s = 0; s < 140; s++) {
    if (s === 30) {
      core.again();
      rows = [rotor];
    }
    if (s === 85) await page.change('env', 'indoors');
    const pcm = room.render([], page.now(), page.now(), 1);
    await page.tick(1);
    core.hear(pcm, page.now());
    if (s === 84) assert.equal(page.said().word, 'Hold');
  }
  assert.equal(page.said().word, 'Heads up');
  assert.equal(page.events.findLast(([name]) => name === 'status')[1].notHeard, rotor.hex);
});

test('a raised background cannot skip confirmation of quiet after a clap', async (t) => {
  let s = 0;
  const page = await open(t, {
    saved: saved(),
    answer: () => sky([jet(-2.05 - 0.041 * s, { t: 'R44', category: 'A7', alt_baro: 1000, gs: 80 })]),
  });
  // The plain rule found quiet at 20 s. A clap delayed the other until 44 s. The background
  // check keeps the hold to the predicted end, but the ten seconds from 44 still have to run.
  while (page.said().word === 'Hold' && s < 60) {
    s++;
    await page.tick(1);
    const list = (from) => s >= from ? [rotor.hex] : [];
    await page.send('hfs:audibility', { at: page.now(), hexes: [], both: list(44), plain: list(20) });
  }
  assert.equal(s, 54);
});

// HFS_COMPARE=<directory containing the earlier version> node --test test/hover.test.js
// Run both pages on the same sound, flight reports and slider moves. Each has its own
// listening engine, flight predictions, redraws and confirmation waits.
if (process.env.HFS_COMPARE) test('the banner never warns less on the same inputs', async (t) => {
  const prior = (path) => import(pathToFileURL(join(process.env.HFS_COMPARE, path)));
  const base = { open: (await prior('test/fixtures/page.mjs')).open, createCore: (await prior('public/listen-core.js')).createCore };
  let weaker = 0, stronger = 0, seconds = 0, dips = 0;
  const words = ['Clear', 'Heads up', 'Hold'];
  async function run(t, seed, version) {
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const pick = (n) => Math.floor(n * random());
    const background = 30 + pick(22);
    const start = 25 + pick(30);
    const first = start + 180 + pick(120);
    const end = first + 55 + pick(45);
    let s = 0;
    const { page, core } = await listen(t, () => s < first || s >= end ? [] : [rotor], version);
    const sound = pick(3);
    const fan = { db: background + 4 + pick(16), from: page.now() + start * 1000 };
    const voice = createSynth({ background, fan: sound === 1 ? fan : null, seed });
    const states = [];
    let clip = 0;
    for (s = 1; s <= 440; s++) {
      if (pick(65) === 0) await page.change('floor', String(pick(3) ? 35 + pick(21) : 65));
      if (pick(80) === 0) clip = pick(4) ? 1 : 5 + pick(75);
      const tracks = sound === 2 && s >= start && s < end ? [hover] : [];
      const pcm = voice.render(tracks, page.now(), page.now(), 1);
      for (let b = 0; b < 10; b++) {
        const part = pcm.subarray(b * RATE / 10, (b + 1) * RATE / 10);
        if (clip > 0) {
          for (let i = 0; i < (clip === 1 ? 40 : part.length); i++) part[i] = (i >> 3) & 1 ? 1 : -1;
          clip--;
        }
        await page.advance(100);
        core.hear(part, page.now());
        const word = page.said().word;
        const rank = words.indexOf(word);
        assert.ok(rank >= 0, word);
        states.push(rank);
      }
    }
    return states;
  }
  for (let i = 1; i <= 20; i++) {
    let before, after;
    await t.test(`earlier ${i}`, async (t) => { before = await run(t, 71237 * i, base); });
    await t.test(`current ${i}`, async (t) => { after = await run(t, 71237 * i); });
    for (let b = 0; b < before.length; b++) {
      if (after[b] < before[b]) {
        dips++;
        t.diagnostic(`run ${i}, ${(b + 1) / 10} s: ${words[before[b]]} became ${words[after[b]]}`);
      }
      if ((b + 1) % 10) continue;
      if (after[b] < before[b]) weaker++;
      if (after[b] > before[b]) stronger++;
      seconds++;
    }
  }
  t.diagnostic(`${seconds} seconds, ${weaker} weaker, ${stronger} stronger. ${dips} weaker tenths.`);
  assert.equal(dips, 0);
  assert.ok(stronger > 0);
});

test('a helicopter stays on Hold through a clipped partial block and a 64 ms input gap', async (t) => {
  const { page, core } = await listen(t, () => [rotor]);
  const start = page.now();
  let Tap;
  const deliver = (b) => core.hear(b.pcm, start + b.frame / 16, b.clipped, false, b.channel);
  Object.assign(globalThis, {
    AudioWorkletProcessor: class { port = { postMessage: deliver }; },
    registerProcessor: (_, processor) => { Tap = processor; },
    sampleRate: RATE, currentFrame: 0,
  });
  t.after(() => {
    for (const key of ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentFrame']) delete globalThis[key];
  });
  await import('../public/listen-worklet.js?hover');
  const tap = new Tap({ processorOptions: { every: 1 } });
  const room = createSynth({ sampleRate: RATE, background: 40, seed: 66 }).render([], start, start, 62);
  room.fill(1, 28_032 * 16 + 60, 28_032 * 16 + 62);
  for (let ms = 0; ms < 61_000; ms += 8) {
    globalThis.currentFrame = ms * 16;
    await page.advance(8);
    tap.process([ms >= 28_040 && ms < 28_104 ? [] : [room.subarray(ms * 16, ms * 16 + 128)]]);
    if (page.said().word !== 'Hold') break;
  }
  assert.equal(page.now() - start, 60_264);
  assert.equal(page.said().word, 'Heads up');
  assert.equal(page.events.findLast(([name]) => name === 'status')[1].notHeard, rotor.hex);
});
