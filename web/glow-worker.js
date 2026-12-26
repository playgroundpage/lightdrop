// Finds the light in each camera picture, reads frames, rebuilds the message.
import { Eye, Listener, RATES, READINGS } from './glow.js';
import { Assembler } from './tone.js';

const eye = new Eye();
const listeners = Array.from({ length: READINGS }, () => new Listener());
const whole = new Assembler();

self.onmessage = ({ data: { t, px, w, h } }) => {
  eye.push(new Uint8ClampedArray(px), w, h).forEach((rgb, i) => {
    for (const f of listeners[i].push(t, rgb)) {
      const before = whole.have;
      const bytes = whole.add(f);
      // Several readings of one light often agree. Report each part once.
      if (whole.have === before && !bytes) continue;
      const { time } = RATES.find((r) => r.name === f.rate);
      postMessage({ have: whole.have, chunks: whole.chunks, left: (whole.chunks - whole.have) * time, bytes });
    }
  });
  postMessage({ level: Math.max(...listeners.map((l) => l.level)), spot: eye.spot });
};
