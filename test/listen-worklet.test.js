import test from 'node:test';
import assert from 'node:assert/strict';

test('full-scale samples are detected before a fast input is averaged', async () => {
  let Tap;
  const blocks = [];
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage: (block) => blocks.push(block) };
  };
  globalThis.registerProcessor = (_, processor) => { Tap = processor; };
  globalThis.sampleRate = 96000;
  globalThis.currentFrame = 0;
  await import('../public/listen-worklet.js');
  const tap = new Tap({ processorOptions: { every: 2 } });
  const pcm = new Float32Array(9600);
  pcm.set([1, -1, 1, -1]);
  tap.process([[pcm.subarray(0, 1)]]);
  globalThis.currentFrame = 1;
  tap.process([[pcm.subarray(1)]]);
  globalThis.currentFrame = 9600;
  tap.process([[pcm.fill(0)]]);
  assert.ok(blocks[0].pcm.every((v) => v === 0));
  assert.deepEqual(blocks.map((b) => b.clipped), [true, false]);
});

test('a gap discards the partial block, downsampling sum and clip history', async () => {
  let Tap;
  const blocks = [];
  globalThis.AudioWorkletProcessor = class { port = { postMessage: (b) => blocks.push(b) }; };
  globalThis.registerProcessor = (_, processor) => { Tap = processor; };
  await import('../public/listen-worklet.js?gap');
  for (const rate of [16000, 96000]) {
    for (const disconnected of [false, true]) {
      blocks.length = 0;
      globalThis.sampleRate = rate;
      const tap = new Tap({ processorOptions: { every: Math.ceil(rate / 48000) } });
      // Leave 40 ms in the block, plus one unpaired sample on a fast input.
      globalThis.currentFrame = rate;
      const old = new Float32Array(rate * 0.04 + Number(rate > 48000)).fill(0.4);
      old[old.length - 1] = 1;
      tap.process([[old]]);
      globalThis.currentFrame += old.length;
      if (disconnected) tap.process([[]]);
      globalThis.currentFrame = rate * 1.4;
      const fresh = new Float32Array(rate / 10).fill(0.25);
      fresh[0] = 1;
      tap.process([[fresh]]);
      assert.deepEqual(blocks.map((b) => b.channel), ['display', 'share']);
      const [local, b] = blocks;
      assert.equal(local.clipped, true);
      assert.equal(b.frame, rate * 1.5);
      assert.equal(b.first, rate * 1.4);
      assert.equal(b.clipped, false);
      assert.equal(b.pcm[0], rate === 16000 ? 1 : 0.625);
      assert.ok(b.pcm.subarray(1).every((x) => x === 0.25));
    }
  }
});
