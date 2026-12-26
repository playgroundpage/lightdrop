// Plays a message on this phone's motor.
import { PAUSE, frame, split } from './buzz.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Timers fire a few ms late, which would blur the message, so wake early and
    wait out the rest. */
async function until(t) {
  const wait = t - performance.now();
  if (wait > 8) await sleep(wait - 8);
  while (performance.now() < t);
}

export class Buzzer {
  /** Call straight from a tap, or the browser refuses. */
  constructor(rate) {
    this.rate = rate;
    if (!navigator.vibrate(rate.on)) {
      throw new Error('The browser refused to vibrate. Check that vibration is on in the phone’s settings.');
    }
    this.seen = () => { if (!document.hidden) this.wake?.(); };
    document.addEventListener('visibilitychange', this.seen);
  }

  /** Runs until stopped. Calls `onframe` as each frame starts. */
  async play(bytes, onframe) {
    const chunks = split(bytes);
    await sleep(700);
    for (let seq = 0; !this.stopped; seq = (seq + 1) % 256) {
      if (document.hidden) {
        await new Promise((wake) => { this.wake = wake; });
        seq--;
        continue;
      }
      onframe(seq, chunks.length);
      let t = performance.now() + 20;
      for (const gap of [0, ...frame(chunks, seq, this.rate)]) {
        t += gap;
        await until(t);
        if (this.stopped || document.hidden) break;
        navigator.vibrate(this.rate.on);
      }
      await sleep(this.rate.on + PAUSE);
    }
  }

  stop() {
    this.stopped = true;
    this.wake?.();
    document.removeEventListener('visibilitychange', this.seen);
    navigator.vibrate(0);
  }
}
