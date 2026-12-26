// Makes the sound of one frame at a time, off the page's own thread.
import { RATES, frame, split } from './tone.js';
import * as melody from './melody.js';

let job;
self.onmessage = ({ data }) => {
  let song;
  if (data.bytes) {
    const rate = RATES.find((r) => r.id === data.rate);
    job = { rate, message: split(data.bytes, rate), sampleRate: data.sampleRate };
    // Quiet data plays under a tune, which the page repeats.
    if (rate.soft) song = melody.song(data.sampleRate);
  }
  const { rate, message, sampleRate } = job;
  const music = rate.band === 'music';
  const sound = (music ? melody.frame : frame)(message, data.seq, rate, sampleRate);
  const seconds = music ? rate.time : sound.length / sampleRate;
  postMessage({ seq: data.seq, chunks: message.chunks.length, sound, seconds, song }, [sound.buffer, ...(song ? [song.buffer] : [])]);
};
