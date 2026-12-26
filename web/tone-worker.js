// Looks for frames in every band and rebuilds the message.
import { Assembler, Listener, RATES } from './tone.js';
import * as melody from './melody.js';

self.onmessage = ({ data: port }) => {
  const whole = new Assembler();
  const listeners = {};
  let n = 0;
  port.onmessage = ({ data: { band, rate, pairs } }) => {
    listeners[band] ??= band === 'music' ? new melody.Listener(rate) : new Listener(rate, band);
    for (const f of listeners[band].push(pairs)) {
      const bytes = whole.add(f);
      const { time } = RATES.find((r) => r.id === f.rate);
      postMessage({ have: whole.have, chunks: whole.chunks, left: (whole.chunks - whole.have) * time, bytes });
    }
    if (++n % 4 === 0) postMessage({ level: Math.max(...Object.values(listeners).map((l) => l.level)) });
  };
};
