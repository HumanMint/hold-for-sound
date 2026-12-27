// Runs on the audio thread: hands the microphone's samples to listen.js a tenth of a second at a
// time. Each message has mono samples, their first frame, the frame just past the end, and whether
// the original input clipped. The frame numbers are on the audio clock (see createClock in
// listen-view.js). Nothing is played: the node has no output.

import { clipDetector } from './clipping.js';

class Tap extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    // The engine takes up to 48 kHz. A faster device (96 or 192 kHz) is cut down by averaging `every`
    // samples into one, which is filter enough for a band that stops at 4 kHz.
    this.every = processorOptions.every;
    this.size = Math.round(sampleRate / this.every / 10);
    this.block = new Float32Array(this.size);
    this.reset();
  }

  reset() {
    this.fill = this.sum = this.count = 0;
    this.full = clipDetector(sampleRate);
    this.clipped = false;
    this.next = null;
  }

  process([[input]]) {
    // Never date a partial block by when the input came back. Even a single sample
    // left in the average or clip detector could be from before sharing began.
    if (this.next != null && (!input || currentFrame !== this.next)) this.reset();
    if (!input) return true;
    this.next = currentFrame + input.length;
    for (let i = 0; i < input.length; i++) {
      if (!this.fill && !this.count) this.first = currentFrame + i;
      if (this.full(input[i])) this.clipped = true;
      this.sum += input[i];
      if (++this.count < this.every) continue;
      this.block[this.fill++] = this.sum / this.every;
      this.sum = this.count = 0;
      if (this.fill < this.size) continue;
      this.port.postMessage({ pcm: this.block, first: this.first, frame: currentFrame + i + 1, clipped: this.clipped }, [this.block.buffer]);
      this.clipped = false;
      this.block = new Float32Array(this.size);
      this.fill = 0;
    }
    return true;
  }
}
registerProcessor('hfs-tap', Tap);
