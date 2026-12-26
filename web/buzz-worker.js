// Looks for frames in the band levels and rebuilds the message.
import { Assembler, Listener, RATES, frameTime } from './buzz.js';

self.onmessage = ({ data: port }) => {
  const whole = new Assembler();
  let listener;
  let n = 0;
  port.onmessage = ({ data: { hopMs, levels } }) => {
    listener ??= new Listener(hopMs);
    for (const v of levels) {
      for (const f of listener.push(v)) {
        const bytes = whole.add(f);
        const time = frameTime(RATES.find((r) => r.name === f.rate)) / 1000;
        const have = Math.min(whole.frames.size, whole.chunks);
        postMessage({ have, chunks: whole.chunks, left: (whole.chunks - have) * time, bytes });
      }
    }
    if (++n % 4 === 0) postMessage({ level: listener.level });
  };
};
