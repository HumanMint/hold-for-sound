// Runs on the audio thread: hands the microphone's samples to listen.js a tenth of a second at a
// time. Each message has mono samples, their first frame, the frame just past the end, and whether
// the original input clipped. The frame numbers are on the audio clock (see createClock in
// listen-view.js). Nothing is played: the node has no output.

import { clipDetector } from './clipping.js';

class Blocks {
  constructor(every) {
    // The engine takes up to 48 kHz. A faster device (96 or 192 kHz) is cut down by averaging `every`
    // samples into one, which is filter enough for a band that stops at 4 kHz.
    this.every = every;
    this.size = Math.round(sampleRate / this.every / 10);
    this.block = new Float32Array(this.size);
    this.fill = this.sum = this.count = 0;
    this.full = clipDetector(sampleRate);
    this.clipped = false;
  }

  push(input, port, channel) {
    for (let i = 0; i < input.length; i++) {
      if (!this.fill && !this.count) this.first = currentFrame + i;
      if (this.full(input[i])) this.clipped = true;
      this.sum += input[i];
      if (++this.count < this.every) continue;
      this.block[this.fill++] = this.sum / this.every;
      this.sum = this.count = 0;
      if (this.fill < this.size) continue;
      port.postMessage({ channel, pcm: this.block, first: this.first, frame: currentFrame + i + 1, clipped: this.clipped }, [this.block.buffer]);
      this.clipped = false;
      this.block = new Float32Array(this.size);
      this.fill = 0;
    }
  }
}

class Tap extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.display = new Blocks(processorOptions.every);
    this.shared = this.display;
    this.next = null;
  }

  process([[input]]) {
    // Keep the display's original sample count and clip history across a gap. Even
    // shifting a reading by part of a block can change when quiet releases a Hold.
    // Sharing must discard the partial block, average and clip history. Only after
    // the first gap do the two need separate blocks.
    if (this.next != null && (!input || currentFrame !== this.next)) {
      this.shared = new Blocks(this.display.every);
      this.next = null;
    }
    if (!input) return true;
    this.next = currentFrame + input.length;
    if (this.shared === this.display) this.display.push(input, this.port, 'both');
    else {
      this.display.push(input, this.port, 'display');
      this.shared.push(input, this.port, 'share');
    }
    return true;
  }
}
registerProcessor('hfs-tap', Tap);
