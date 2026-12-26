// Looks for frames in the band levels and rebuilds the message.
import { Assembler, Listener } from './buzz.js';

self.onmessage = ({ data: port }) => {
  const whole = new Assembler();
  let listener;
  let n = 0;
  port.onmessage = ({ data: { hopMs, levels } }) => {
    listener ??= new Listener(hopMs);
    for (const v of levels) {
      for (const f of listener.push(v)) {
        const bytes = whole.add(f);
        postMessage({ have: whole.frames.size, chunks: whole.chunks, rate: f.rate, bytes });
      }
    }
    if (++n % 4 === 0) postMessage({ level: listener.level });
  };
};
