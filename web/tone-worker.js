// Looks for frames in the sound and rebuilds the message.
import { Assembler, Listener, RATES } from './tone.js';

self.onmessage = ({ data: port }) => {
  const whole = new Assembler();
  let listener;
  let n = 0;
  port.onmessage = ({ data: { rate, pairs } }) => {
    listener ??= new Listener(rate);
    for (const f of listener.push(pairs)) {
      const bytes = whole.add(f);
      const { time } = RATES.find((r) => r.name === f.rate);
      postMessage({ have: whole.have, chunks: whole.chunks, left: (whole.chunks - whole.have) * time, bytes });
    }
    if (++n % 2 === 0) postMessage({ level: listener.level });
  };
};
