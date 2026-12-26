// Runs beside the microphone and turns sound into band levels.
import { Bands } from './buzz.js';

registerProcessor('listen', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bands = new Bands(sampleRate);
    this.batch = [];
    this.port.onmessage = ({ data }) => { this.out = data; };
  }

  process([input]) {
    if (input[0] && this.out) {
      this.bands.push(input[0], (v) => this.batch.push(v));
      if (this.batch.length >= 10) {
        this.out.postMessage({ hopMs: this.bands.hopMs, levels: this.batch });
        this.batch = [];
      }
    }
    return true;
  }
});
