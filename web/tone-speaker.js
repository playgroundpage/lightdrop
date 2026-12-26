// Makes the sound of one frame at a time, off the page's own thread.
import { RATES, frame, split } from './tone.js';

let job;
self.onmessage = ({ data }) => {
  if (data.bytes) {
    const rate = RATES.find((r) => r.name === data.rate);
    job = { rate, message: split(data.bytes, rate), sampleRate: data.sampleRate };
  }
  const sound = frame(job.message, data.seq, job.rate, job.sampleRate);
  postMessage({ seq: data.seq, chunks: job.message.chunks.length, sound }, [sound.buffer]);
};
