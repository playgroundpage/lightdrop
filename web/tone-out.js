// Plays a message on this device's speaker.
import { BANDS, chime } from './tone.js';

const AHEAD = 4; // seconds of sound kept ready

export class Speaker {
  /** Call straight from a tap, or the browser keeps it silent. */
  constructor(rate) {
    this.rate = rate;
    // On iPhones, play even when the ring switch is on silent.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    this.audio = new AudioContext();
    this.audio.resume();
    if (this.audio.sampleRate < BANDS[rate.band].least) {
      this.stop();
      throw new Error('The sound output cannot play tones this high. Disconnect Bluetooth headphones or speakers, or choose Audible.');
    }
    this.gain = this.audio.createGain();
    this.gain.connect(this.audio.destination);
    this.seen = () => { if (!document.hidden) this.audio.resume(); };
    document.addEventListener('visibilitychange', this.seen);
  }

  /** Runs until stopped. Calls `onframe` as each frame starts. */
  play(bytes, onframe) {
    return new Promise((_, reject) => {
      if (this.stopped) return;
      const { audio, rate } = this;
      const worker = this.worker = new Worker(new URL('./tone-speaker.js', import.meta.url), { type: 'module' });
      const queue = [];
      let next = 0;
      let seq = 0;
      let busy = true;
      /** Lines up a sound after the last one. Returns when it starts. */
      const add = (sound) => {
        const buffer = audio.createBuffer(1, sound.length, audio.sampleRate);
        buffer.copyToChannel(sound, 0);
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(this.gain);
        const at = Math.max(next, audio.currentTime + 0.1);
        source.start(at);
        next = at + buffer.duration;
        return at;
      };
      worker.onerror = () => reject(new Error('The sound could not be made. Reload the page and try again.'));
      worker.onmessage = ({ data }) => {
        busy = false;
        if (!next && rate.band === 'heard') add(chime(audio.sampleRate));
        queue.push({ at: add(data.sound), seq: data.seq, of: data.chunks });
        more();
      };
      const more = () => {
        while (queue.length && queue[0].at <= audio.currentTime) {
          const f = queue.shift();
          onframe(f.seq, f.of);
        }
        if (busy || next - audio.currentTime > Math.max(AHEAD, rate.time)) return;
        busy = true;
        worker.postMessage({ seq });
        seq = (seq + 1) % 65_536;
      };
      worker.postMessage({ bytes, rate: rate.id, sampleRate: audio.sampleRate, seq: seq++ });
      this.tick = setInterval(more, 100);
    });
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.tick);
    this.worker?.terminate();
    document.removeEventListener('visibilitychange', this.seen);
    // Fade out: a sudden end is an audible click.
    this.gain?.gain.setTargetAtTime(0, this.audio.currentTime, 0.01);
    setTimeout(() => this.audio.close(), 80);
    if (navigator.audioSession) navigator.audioSession.type = 'auto';
  }
}
