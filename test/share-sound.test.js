import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createShare } from '../public/share-core.js';
import { createCore } from '../public/listen-core.js';
import { createSynth } from '../public/synth.js';
import { untrimmed } from '../public/listen-view.js';
import { open, saved, jet, sky } from './fixtures/page.mjs';

const frames = readFileSync(new URL('fixtures/lax.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const site = { lat: 33.938, lon: -118.44, elevM: 5, name: 'Set', runways: [
  { airport: 'KLAX', elevM: 34.1376, ends: [{ id: '6L', lat: 33.949119, lon: -118.431187 }, { id: '24R', lat: 33.952112, lon: -118.401954 }] },
  { airport: 'KLAX', elevM: 32.9184, ends: [{ id: '6R', lat: 33.94682, lon: -118.434693 }, { id: '24L', lat: 33.95047, lon: -118.399063 }] },
  { airport: 'KLAX', elevM: 36.2712, ends: [{ id: '7L', lat: 33.935556, lon: -118.422089 }, { id: '25R', lat: 33.939881, lon: -118.379794 }] },
  { airport: 'KLAX', elevM: 35.9664, ends: [{ id: '7R', lat: 33.933659, lon: -118.419074 }, { id: '25L', lat: 33.937371, lon: -118.3827 }] },
] };
function random(seed) {
  return (n) => Math.floor((seed = seed * 16807 % 2147483647) * n / 2147483647);
}

const hover = jet(1, { t: 'R44', category: 'A7', gs: 0, alt_baro: 1000 });

// The same flight reports, settings and samples in each pair. Change only the input gain
// before sharing. Capture the actual batches, including the time of every status change.
async function run(t, { lax, since, gain, seed = 1, offset = 0, seconds, again, restart, vary }) {
  let start;
  const answer = () => {
    start ??= Date.now();
    const elapsed = Date.now() - start;
    if (!lax) return sky(elapsed >= 50_000 ? [hover] : []);
    const at = frames[0].at + offset + elapsed;
    const frame = frames.findLast((f) => f.at <= at);
    return sky(frame.ac, { age: (at - frame.at) / 1000, every: 0 });
  };
  const page = await open(t, { saved: lax ? { ...saved(), site, env: 'indoors', floor: '35' } : saved(), answer });
  const events = [];
  const pick = random(seed);
  const send = (name, detail) => {
    // Keep settings identical in the randomized runs. Tuning from stored passes is shared separately.
    if (vary && name === 'hfs:tune') return;
    page.doc.dispatchEvent(new CustomEvent(name, { detail }));
  };
  const core = createCore({ load: () => null, save() {}, send, report: (d) => send('hfs:heard', d) });
  const share = createShare({
    post: async (text) => events.push(...JSON.parse(text).events),
    announce(id, at) {
      send('hfs:share', { id, since: at });
      core.share?.(at, (d) => share.heard(d));
    },
  });
  if (!core.share) page.doc.addEventListener('hfs:heard', (e) => share.heard(e.detail));
  page.doc.addEventListener('hfs:update', (e) => core.update(e.detail));
  for (const name of ['update', 'status', 'tune']) page.doc.addEventListener('hfs:' + name, (e) => share[name](e.detail));
  const feed = page.events.findLast(([name]) => name === 'update')[1];
  core.update(feed);
  share.update(feed);
  share.status(page.events.findLast(([name]) => name === 'status')[1]);
  core.begin('mic', 16000);
  const voice = createSynth({ background: lax ? 39 : 55, seed });
  for (let ms = 250; ms <= seconds * 1000; ms += 250) {
    const f = core.feed;
    if (ms - 250 < since && since < ms) {
      await page.advance(since - ms + 250);
      share.start();
      await page.advance(ms - since);
    } else await page.advance(250);
    const pcm = voice.render(lax ? untrimmed(f.tracks, f.trim) : [], f.at, page.now() - 250, 0.25);
    if (gain && ms - 250 < since && (vary || !lax || ms > since - 8000)) {
      const n = Math.min(pcm.length, (since - ms + 250) * 16);
      const factor = 10 ** ((vary ? pick(61) - 30 : gain) / 20);
      for (let i = 0; i < n; i++) pcm[i] *= factor;
      if (vary && !pick(20)) pcm.fill(1, 0, Math.min(16, n));
      if (vary && ms === 10_000) send('hfs:timing', { lag: pick(2) ? -15 : 15 });
    }
    core.hear(pcm, page.now());
    if (ms === since) share.start();
    if (again && ms === since) core.again();
    if (restart && ms === restart) {
      await share.flush();
      share.stop();
      share.start();
    }
    await page.settle();
  }
  await share.flush();
  share.stop();
  return { events, state: page.said().state };
}

async function compare(t, options) {
  let normal, changed;
  await t.test('ordinary input', async (t) => { normal = await run(t, { ...options, gain: 0 }); });
  await t.test('different gain before sharing', async (t) => { changed = await run(t, options); });
  const statuses = (r) => r.events.filter((e) => e.k === 'status');
  const readings = (r) => r.events.filter((e) => e.k === 'mic').map(({ at, heard, expected }) => ({ at, heard, expected }));
  assert.ok(statuses(normal).length && readings(normal).length);
  assert.deepEqual(statuses(normal), statuses(changed));
  assert.deepEqual(readings(normal), readings(changed));
  // Compare each record separately so a spectrogram cannot bury the first difference.
  assert.equal(normal.events.length, changed.events.length);
  normal.events.forEach((e, i) => assert.deepEqual(e, changed.events[i], e.k + ' at ' + e.at));
  return [normal, changed];
}

test('a loudness fit spanning the switch cannot affect a shared pass or status', async (t) => {
  await compare(t, { lax: true, since: 54_000, seconds: 95, gain: 15 });
});

test('relearning keeps the lowest background local and sharing never downgrades the hover', async (t) => {
  const [normal, changed] = await compare(t, { since: 40_000, seconds: 130, gain: -15, again: true });
  assert.deepEqual([normal.state, changed.state], ['soon', 'hold']);
  assert.equal(normal.events.findLast((e) => e.k === 'status').state, 'hold');
});

// Increase HFS_SOUND_PAIRS for a longer sweep of the replay and quiet hovers.
test('identical sound after consent gives identical batches through clips, partial blocks and restarts', async (t) => {
  const pick = random(132);
  for (let i = 0; i < Number(process.env.HFS_SOUND_PAIRS ?? 4); i++) {
    const since = 20_000 + pick(40_000);
    const options = {
      vary: true, lax: i % 2 === 0, seed: 1 + pick(100000), offset: pick(260_000),
      seconds: 120, since, gain: true, restart: i % 3 === 0 ? 75_000 : null,
    };
    await t.test('seed ' + options.seed, (t) => compare(t, options));
  }
});
