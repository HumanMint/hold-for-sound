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
  tap.process([[pcm.subarray(1)]]);
  tap.process([[pcm.fill(0)]]);
  assert.ok(blocks[0].pcm.every((v) => v === 0));
  assert.deepEqual(blocks.map((b) => b.clipped), [true, false]);
});
