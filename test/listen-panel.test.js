import test from 'node:test';
import assert from 'node:assert/strict';
import { open, SITE, jet } from './fixtures/page.mjs';
import { syntheticEnvelope } from './fixtures/acoustic.mjs';
import { predict } from '../public/predict.js';
import { createSynth } from '../public/synth.js';
import { MIC_FRESH_MS } from '../public/unheard.js';

// Run the panel with a microphone we can mute or leave silent between messages.
// Keep the chart off screen: the words must change even without a draw.
async function listening(t) {
  const page = await open(t, {});
  const part = (s) => page.$('listen').querySelector(s);
  const readings = part('.tried ul');
  readings.append = (node) => readings.insertBefore(node, null);
  part('canvas').getContext = () => ({});
  page.doc.fonts = { ready: Promise.resolve() };
  const track = { muted: false, getSettings: () => ({}) };
  const port = {};
  const sampleRate = 16000;
  navigator.mediaDevices = {
    addEventListener() {}, enumerateDevices: async () => [],
    getUserMedia: async () => ({ getAudioTracks: () => [track] }),
  };
  matchMedia = () => ({ matches: true, addEventListener() {} });
  const browser = {
    window: globalThis, devicePixelRatio: 1, getComputedStyle: () => ({}),
    ResizeObserver: class { observe() {} }, IntersectionObserver: class { observe() {} },
    AudioWorkletNode: class { port = port; },
    AudioContext: class {
      sampleRate = sampleRate;
      get currentTime() { return (page.now() - start) / 1000; }
      state = 'running';
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() { return { connect() {} }; }
      async resume() {}
    },
  };
  Object.assign(globalThis, browser);
  t.after(() => {
    for (const key of Object.keys(browser)) delete globalThis[key];
  });
  await import(`../public/listen.js?panel=${t.name}`);
  let reading;
  page.doc.addEventListener('hfs:heard', (e) => (reading = e.detail.status));
  const voice = createSynth({ sampleRate, background: 50 });
  const start = page.now();
  const head = () => part('.head').textContent;
  const update = (tracks, age = 0) => page.send('hfs:update', { at: page.now(), dataAt: page.now() - age, site: SITE, env: 'outdoors', tracks, floor: 60, trim: {}, windows: [], aircraft: [] });
  for (let s = 0; s < 75; s++) {
    const row = jet((55 - s) * 250 * 0.5144 / 1000);
    const tracks = [syntheticEnvelope(predict(row, SITE, { loss: 0, floor: -Infinity }))];
    if (s % 5 === 0) await update(tracks);
    if (s === 0) await part('.go').onclick();
    const pcm = voice.render(tracks, page.now(), page.now(), 1);
    await page.tick(1);
    const deliver = (early = 0, channel = 'both') => {
      const frame = (page.now() - start) * sampleRate / 1000;
      port.onmessage({ data: { pcm, frame, first: frame - pcm.length - early, channel } });
    };
    deliver();
    if (head() === 'Hearing TST1') return { page, track, head, reading, readings, deliver, poll: (age) => update(tracks, age) };
  }
  assert.fail('The pass never matched');
}

test('mute clears a named match immediately without another sample or poll', async (t) => {
  const { page, track, head, deliver } = await listening(t);
  track.muted = true;
  track.onmute();
  assert.equal(head(), 'No microphone signal');
  await page.tick(1);
  deliver();
  assert.equal(head(), 'No microphone signal');
});

test('a stalled microphone loses its match on the same deadline as the banner', async (t) => {
  const { page, head, reading, readings, poll, deliver } = await listening(t);
  await poll();
  await page.advance(Math.floor(reading.at + MIC_FRESH_MS) - page.now());
  assert.equal(head(), 'Hearing TST1');
  await page.advance(1);
  assert.equal(head(), 'No microphone signal');
  assert.equal(readings.children.length, 3);
  assert.ok(readings.children.every((line) => line.textContent.endsWith('—')));
  await poll();
  assert.equal(head(), 'No microphone signal');
  deliver();
  assert.equal(head(), 'Hearing TST1', 'fresh audio can match again');
});

for (const stalled of [false, true]) {
  test(`fresh flight data cannot revive a match with a ${stalled ? 'stalled' : 'running'} microphone`, async (t) => {
    const { page, head, reading, readings, poll, deliver } = await listening(t);
    await poll(19_900);
    assert.equal(head(), 'Hearing TST1');
    await page.advance(101);
    if (!stalled) {
      await page.send('hfs:status', { state: '' });
      assert.equal(head(), 'Noise');
    }
    // The gap can fall entirely between audio blocks, even between panel redraws.
    await page.advance(49);
    await poll();
    await page.send('hfs:status', { state: 'clear' });
    assert.equal(head(), 'Listening');
    assert.equal(readings.children.length, 3, 'no previous aircraft candidates');
    assert.ok(readings.children.every((line) => !line.textContent.endsWith('—')), 'levels still available');
    await poll();
    assert.equal(head(), 'Listening');
    if (stalled) {
      await page.advance(Math.floor(reading.at + MIC_FRESH_MS) + 1 - page.now());
      assert.equal(head(), 'No microphone signal');
    } else {
      await page.advance(850);
      deliver();
      assert.equal(head(), 'Hearing TST1', 'a new reading can match again');
    }
  });
}

test('a sharing session gets a fresh detector while the listening panel keeps its match', async (t) => {
  const { page, head, deliver } = await listening(t);
  const reports = [];
  page.doc.addEventListener('hfs:measurement', ({ detail }) => reports.push(detail));
  const since = page.now();
  await page.send('hfs:share', { id: 'active', since });
  assert.equal(head(), 'Hearing TST1');
  for (let i = 0; i < 3; i++) {
    await page.tick(1);
    deliver();
  }
  assert.ok(reports.length);
  assert.ok(reports.every((d) => d.since === since && !d.status.ready && d.status.heard.length === 0));
  await page.send('hfs:share', { id: null });
  reports.length = 0;
  await page.tick(1);
  deliver();
  assert.deepEqual(reports, []);
});

test('a late block with a first frame before the switch never enters a shared measurement', async (t) => {
  const { page, deliver } = await listening(t);
  const reports = [];
  page.doc.addEventListener('hfs:measurement', ({ detail }) => reports.push(detail));
  const since = page.now();
  await page.send('hfs:share', { id: 'active', since });
  await page.tick(1);
  deliver(640);
  for (let i = 0; i < 2; i++) {
    await page.tick(1);
    deliver();
  }
  assert.ok(reports.length);
  assert.ok(reports[0].columns[0].at >= since + 1125);
});

test('separate blocks after a gap reach only their own detector', async (t) => {
  const { page, deliver } = await listening(t);
  const local = [];
  const shared = [];
  page.doc.addEventListener('hfs:heard', (e) => local.push(e.detail));
  page.doc.addEventListener('hfs:measurement', (e) => shared.push(e.detail));
  await page.send('hfs:share', { id: 'active', since: page.now() });
  for (let i = 0; i < 3; i++) {
    await page.tick(1);
    deliver(0, 'display');
  }
  assert.ok(local.length);
  assert.equal(shared.length, 0);
  local.length = 0;
  for (let i = 0; i < 3; i++) {
    await page.tick(1);
    deliver(0, 'share');
  }
  assert.ok(shared.length);
  assert.equal(local.length, 0);
});
