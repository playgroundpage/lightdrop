// Runs beside the microphone and keeps only the two bands messages use.
import { BANDS, Tuner } from './tone.js';

registerProcessor('listen', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bands = Object.keys(BANDS).filter((b) => sampleRate >= BANDS[b].least)
      .map((band) => ({ band, tuner: new Tuner(sampleRate, band), batch: [] }));
    this.port.onmessage = ({ data }) => { this.out = data; };
  }

  process([input]) {
    if (input[0] && this.out) {
      for (const b of this.bands) {
        b.batch.push(...b.tuner.push(input[0]));
        if (b.batch.length < 1200) continue;
        const pairs = Float32Array.from(b.batch);
        this.out.postMessage({ band: b.band, rate: b.tuner.rate, pairs }, [pairs.buffer]);
        b.batch = [];
      }
    }
    return true;
  }
});
