// Shows a message as colours on this screen, or blinks it on the flashlight.
import { colour, frame, split } from './glow.js';
import { $ } from './ui.js';

const LEAD = 1; // seconds before the first frame, for exposure to settle

/** Gives the value to show at each moment, frame after frame. */
class Script {
  constructor(bytes, rate, onframe) {
    Object.assign(this, { rate, onframe, message: split(bytes, rate), seq: -1, begin: performance.now() / 1000 + LEAD });
  }

  at(now) {
    const n = Math.floor((now / 1000 - this.begin) / this.rate.each);
    if (n < 0) return null;
    const seq = Math.floor(n / this.rate.symbols);
    if (seq !== this.seq) {
      this.seq = seq;
      this.values = frame(this.message, seq % 256, this.rate);
      this.onframe(seq, this.message.chunks.length);
    }
    return this.values[n % this.rate.symbols];
  }
}

export class Lamp {
  constructor(rate) {
    this.rate = rate;
    $('glow').hidden = false;
    this.show([0.5, 0.5]);
  }

  show(value) {
    $('glow-face').style.backgroundColor = `rgb(${colour(value).join(' ')})`;
  }

  /** Runs until stopped. Calls `onframe` as each frame starts. */
  play(bytes, onframe) {
    const script = new Script(bytes, this.rate, onframe);
    let last = null;
    const next = () => {
      if (this.stopped) return;
      requestAnimationFrame(next);
      const value = script.at(performance.now());
      if (value && value !== last) this.show(last = value);
    };
    next();
    return new Promise(() => {});
  }

  stop() {
    this.stopped = true;
    $('glow').hidden = true;
  }
}

const NONE = 'This browser cannot switch a flashlight here. Choose Screen instead.';

export class Torch {
  constructor(rate) {
    this.rate = rate;
  }

  async play(bytes, onframe) {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'environment' } } });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError'
        ? 'The flashlight is part of the camera, and the camera is blocked. Allow it for this site in your browser’s settings, then try again.'
        : e.name === 'NotReadableError' ? 'The camera is busy, and the flashlight with it. Close other apps that use it, then try again.' : NONE);
    }
    if (this.stopped) return this.stop();
    this.track = this.stream.getVideoTracks()[0];
    // Some browsers have a flashlight and do not say so. Trying is the only test.
    await this.set(true);
    if (!this.track.getCapabilities?.().torch && !this.track.getSettings().torch) throw new Error(NONE);
    await this.set(false);
    const script = new Script(bytes, this.rate, onframe);
    let count = 0;
    let late = 0;
    let last = null;
    await new Promise((_, reject) => {
      this.tick = setInterval(() => {
        const value = script.at(performance.now());
        if (!value || value === last) return;
        last = value;
        count++;
        if (this.busy) late++;
        if (count === 40 && late > 12) reject(new Error('This flashlight switches too slowly to carry a message. Choose Screen instead.'));
        this.want = value[0] === 1;
        if (!this.busy) this.follow().catch(() => reject(new Error('The flashlight stopped. Another app may be using the camera.')));
      }, 4);
      this.track.onended = () => reject(new Error('The flashlight stopped. Another app may be using the camera.'));
    });
  }

  set(on) {
    return this.track.applyConstraints({ advanced: [{ torch: on }] });
  }

  /** Switches to what is wanted now, skipping anything missed meanwhile. */
  async follow() {
    this.busy = true;
    try {
      while (!this.stopped && this.is !== this.want) {
        const on = this.want;
        await this.set(on);
        this.is = on;
      }
    } finally {
      this.busy = false;
    }
  }

  stop() {
    this.stopped = true;
    clearInterval(this.tick);
    // Stopping the camera also turns the light off.
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  }
}
