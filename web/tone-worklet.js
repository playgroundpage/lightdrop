// Runs beside the microphone and keeps only the band near 19 kHz.
import { Tuner } from './tone.js';

registerProcessor('listen', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.tuner = new Tuner(sampleRate);
    this.batch = [];
    this.port.onmessage = ({ data }) => { this.out = data; };
  }

  process([input]) {
    if (input[0] && this.out) {
      this.batch.push(...this.tuner.push(input[0]));
      if (this.batch.length >= 1200) {
        const pairs = Float32Array.from(this.batch);
        this.out.postMessage({ rate: this.tuner.rate, pairs }, [pairs.buffer]);
        this.batch = [];
      }
    }
    return true;
  }
});
