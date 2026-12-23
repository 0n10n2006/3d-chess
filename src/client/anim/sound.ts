import { onSettings, settings } from '../settings.ts';
import type { SoundName } from './types.ts';

export interface SoundOpts { volume?: number; rate?: number }

// --- Mixer: voices -> dry + reverb -> compressor -> soft clipper -> volume. Works on live and offline contexts alike. ---
interface Mix { ctx: BaseAudioContext; dry: AudioNode; wet: AudioNode; out: GainNode; noise: AudioBuffer }

function noiseBuffer(ctx: BaseAudioContext, seconds: number, channels: number, shape: (k: number) => number) {
  const n = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(channels, n, ctx.sampleRate);
  for (let c = 0; c < channels; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * shape(i / n); }
  return b;
}
export function createMix(ctx: BaseAudioContext): Mix {
  const dry = ctx.createGain(), hall = ctx.createConvolver(), warm = ctx.createBiquadFilter(), comp = ctx.createDynamicsCompressor(), clip = ctx.createWaveShaper(), out = ctx.createGain();
  hall.buffer = noiseBuffer(ctx, 2.2, 2, (k) => Math.min(1, k * 80) * (1 - k) ** 2 * Math.exp(-4.5 * k));
  warm.type = 'lowpass'; warm.frequency.value = 3800;
  comp.threshold.value = -14; comp.ratio.value = 6; comp.attack.value = 0.002; comp.release.value = 0.18; comp.knee.value = 10;
  // The compressor lets the first milliseconds through, so a curve that can never exceed 0.95 catches them.
  const curve = new Float32Array(1025);
  for (let i = 0; i < 1025; i++) curve[i] = 0.95 * Math.tanh((i / 512 - 1) * 1.6);
  clip.curve = curve;
  hall.connect(warm).connect(dry);
  dry.connect(comp).connect(clip).connect(out).connect(ctx.destination);
  return { ctx, dry, wet: hall, out, noise: noiseBuffer(ctx, 2, 1, () => 1) };
}

// --- Building blocks. Times are seconds from the start of the sound. ---
const vary = (x: number, by = 0.06) => x * (1 + (Math.random() * 2 - 1) * by);
class Voice {
  #m: Mix; #bus: GainNode; #t: number; #r: number;
  constructor(m: Mix, at: number, volume: number, rate: number, room: number) {
    this.#m = m; this.#t = at; this.#r = rate;
    this.#bus = m.ctx.createGain();
    this.#bus.gain.value = volume;
    const send = m.ctx.createGain();
    send.gain.value = room;
    this.#bus.connect(m.dry);
    this.#bus.connect(send).connect(m.wet);
  }
  #env(at: number, dur: number, gain: number, attack: number) {
    const g = this.#m.ctx.createGain(), t = this.#t + at / this.#r, d = dur / this.#r, a = Math.min(attack / this.#r, d * 0.8);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + a);
    g.gain.exponentialRampToValueAtTime(gain * 0.001, t + d);
    g.gain.linearRampToValueAtTime(0, t + d + 0.005);
    g.connect(this.#bus);
    return { g, t, end: t + d + 0.01 };
  }
  /** Oscillator gliding from f0 to f1. `cut` puts a closing low-pass on it (brass, strings). */
  tone(at: number, dur: number, f0: number, f1: number, gain: number, o: { type?: OscillatorType; attack?: number; cut?: number; detune?: number } = {}) {
    const { g, t, end } = this.#env(at, dur, gain, o.attack ?? 0.002), osc = this.#m.ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.detune.value = o.detune ?? 0;
    osc.frequency.setValueAtTime(f0 * this.#r, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1 * this.#r, t + (dur * 0.6) / this.#r);
    if (o.cut) {
      const f = this.#m.ctx.createBiquadFilter();
      f.type = 'lowpass'; f.Q.value = 1;
      f.frequency.setValueAtTime(o.cut * 0.35, t);
      f.frequency.linearRampToValueAtTime(o.cut, t + (o.attack ?? 0.002) / this.#r + 0.02);
      f.frequency.exponentialRampToValueAtTime(o.cut * 0.25, end);
      osc.connect(f).connect(g);
    } else osc.connect(g);
    osc.start(t);
    osc.stop(end);
  }
  /** Filtered noise sweeping f0 -> f1. */
  noise(at: number, dur: number, type: BiquadFilterType, f0: number, f1: number, gain: number, o: { q?: number; attack?: number } = {}) {
    const { g, t, end } = this.#env(at, dur, gain, o.attack ?? 0.001), src = this.#m.ctx.createBufferSource(), f = this.#m.ctx.createBiquadFilter();
    src.buffer = this.#m.noise;
    src.loop = true;
    f.type = type; f.Q.value = o.q ?? 0.8;
    f.frequency.setValueAtTime(f0 * this.#r, t);
    f.frequency.exponentialRampToValueAtTime(f1 * this.#r, end);
    src.connect(f).connect(g);
    src.start(t, Math.random() * 1.5);
    src.stop(end);
  }
  /** Struck solid: partials ring together, high ones die first. */
  strike(at: number, dur: number, partials: number[], gain: number) {
    partials.forEach((p, i) => this.tone(at, dur / (1 + i * 0.6), vary(p, 0.025), p, gain / (1 + i * 0.7), { attack: 0.001 }));
  }
}

const WOOD = [185, 402, 745], STONE = [310, 717, 1265, 1930], IRON = [138, 223, 371, 512, 787, 1180];
const chord = (v: Voice, at: number, dur: number, notes: number[], gain: number, cut: number, attack: number) => {
  for (const n of notes) for (const detune of [-7, 6]) v.tone(at, dur, n, n, gain, { type: 'sawtooth', attack, cut, detune: vary(detune, 0.4) });
};
const debris = (v: Voice, from: number, to: number, n: number, gain: number) => {
  for (let i = 0; i < n; i++) {
    const k = Math.random() ** 1.6, f = 900 + Math.random() * 3400;
    v.tone(from + k * (to - from), 0.03 + Math.random() * 0.07, f, f * 0.93, gain * (1 - 0.75 * k) * (0.4 + Math.random() * 0.6));
    if (i % 3 === 0) v.noise(from + k * (to - from), 0.03, 'bandpass', f, f * 0.7, gain * 1.5 * (1 - 0.7 * k), { q: 2 });
  }
};
const crackle = (v: Voice, from: number, to: number, n: number, gain: number) => {
  for (let i = 0; i < n; i++) v.noise(from + Math.random() * (to - from), 0.008 + Math.random() * 0.02, 'bandpass', 1200 + Math.random() * 3500, 900, gain * (0.3 + Math.random()), { q: 1.5 });
};

/** [reverb send, loudness, recipe]. */
const VOICES: Record<SoundName, [number, number, (v: Voice) => void]> = {
  step: [0.12, 1.7, (v) => { v.strike(0, 0.13, WOOD, 0.34); v.noise(0, 0.05, 'lowpass', 1100, 300, 0.5); v.noise(0, 0.012, 'bandpass', 2600, 2000, 0.4); v.tone(0, 0.12, 120, 65, 0.4); }],
  slide: [0.15, 0.55, (v) => {
    v.noise(0, 0.38, 'bandpass', 420, 850, 0.55, { q: 0.9, attack: 0.09 });
    for (let i = 0; i < 9; i++) v.noise(0.03 + i * vary(0.034, 0.2), 0.03, 'bandpass', vary(1500, 0.3), 900, 0.22, { q: 2 });
    v.tone(0, 0.36, 78, 62, 0.28, { attack: 0.08 });
  }],
  gallop: [0.15, 0.85, (v) => {
    [0, 0.085, 0.17, 0.33].forEach((t, i) => {
      const g = [0.6, 0.75, 1, 0.9][i]!;
      v.tone(vary(t, 0.05), 0.12, vary(150), 55, 0.6 * g); v.noise(t, 0.05, 'bandpass', vary(800, 0.15), 350, 0.8 * g, { q: 1.2 }); v.strike(t, 0.06, [vary(430, 0.1), 910], 0.18 * g);
    });
  }],
  whoosh: [0.2, 0.8, (v) => { v.noise(0, 0.5, 'bandpass', vary(260), 1700, 1.1, { q: 1.3, attack: 0.2 }); v.noise(0.04, 0.42, 'highpass', 2500, 5000, 0.12, { attack: 0.18 }); }],
  land: [0.25, 1.1, (v) => { v.tone(0, 0.34, vary(130), 42, 0.95); v.noise(0, 0.1, 'lowpass', 900, 160, 0.9); v.strike(0, 0.16, WOOD, 0.26); v.noise(0.02, 0.2, 'bandpass', 380, 200, 0.25); }],
  hit: [0.3, 1, (v) => {
    v.noise(0, 0.03, 'highpass', 1600, 900, 0.7); v.tone(0, 0.38, vary(175), 44, 1); v.strike(0, 0.24, STONE, 0.42);
    v.noise(0, 0.14, 'lowpass', 1900, 220, 0.9); debris(v, 0.05, 0.3, 5, 0.09);
  }],
  shatter: [0.35, 1, (v) => {
    v.noise(0, 0.05, 'highpass', 2200, 1200, 0.9); v.noise(0, 0.32, 'bandpass', 2600, 700, 0.8, { q: 0.6 }); v.tone(0, 0.4, vary(140), 40, 0.9);
    v.strike(0, 0.2, STONE.map((f) => f * 1.4), 0.3); debris(v, 0.04, 1.05, 24, 0.2);
  }],
  burn: [0.2, 0.75, (v) => {
    v.noise(0, 1.25, 'lowpass', 380, 900, 0.75, { attack: 0.16 }); v.noise(0, 1.1, 'bandpass', 900, 2100, 0.28, { attack: 0.12, q: 0.6 });
    v.tone(0, 0.9, 62, 45, 0.35, { attack: 0.1 }); crackle(v, 0.05, 1.1, 26, 0.5);
  }],
  magic: [0.6, 0.7, (v) => {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => {
      v.tone(i * 0.065, 1.1 - i * 0.07, f, f, 0.17, { attack: 0.006 }); v.tone(i * 0.065, 0.6, f * 2.756, f * 2.756, 0.045); v.tone(i * 0.065, 1, f, f, 0.08, { attack: 0.08, detune: 9 });
    });
    v.noise(0, 1, 'highpass', 5000, 8500, 0.09, { attack: 0.35 }); v.tone(0, 1.2, 130.8, 130.8, 0.16, { attack: 0.2 });
  }],
  castle: [0.5, 1, (v) => {
    v.tone(0, 0.8, vary(98), 33, 1.1); v.noise(0, 0.22, 'lowpass', 1400, 140, 1.1); v.strike(0, 0.95, IRON, 0.3); v.noise(0, 0.03, 'highpass', 1800, 1200, 0.5);
    v.strike(0.17, 0.3, IRON.map((f) => f * 2.3), 0.1); v.noise(0.17, 0.04, 'bandpass', 2300, 1500, 0.35, { q: 2 }); // the bolt drops
    for (let i = 0; i < 5; i++) v.strike(0.26 + i * vary(0.055, 0.2), 0.07, [vary(1900, 0.15), 3100], 0.055 / (1 + i * 0.3));
  }],
  promote: [0.5, 1, (v) => {
    chord(v, 0, 0.2, [196, 392], 0.13, 2400, 0.015); chord(v, 0.17, 0.2, [261.63, 523.25], 0.13, 2600, 0.015); chord(v, 0.34, 0.2, [329.63, 659.25], 0.13, 2800, 0.015);
    chord(v, 0.52, 1.5, [130.81, 261.63, 392, 523.25, 659.25, 783.99], 0.1, 3400, 0.04);
    for (const t of [0, 0.52]) { v.tone(t, 0.6, 110, 65.4, 0.6); v.noise(t, 0.09, 'lowpass', 700, 200, 0.4); }
    v.noise(0.52, 1.2, 'highpass', 6000, 8000, 0.12);
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => v.tone(0.6 + i * 0.07, 0.9, f, f, 0.07));
  }],
  check: [0.4, 1.1, (v) => {
    chord(v, 0, 0.75, [73.42, 146.83], 0.22, 1500, 0.008); chord(v, 0, 0.62, [293.66, 311.13, 587.33], 0.1, 3600, 0.006); // D against E flat
    v.tone(0, 0.4, 110, 48, 0.8); v.noise(0, 0.04, 'highpass', 1800, 1000, 0.45);
    for (let i = 0; i < 6; i++) v.tone(0.12 + i * 0.062, 0.07, 622.25, 622.25, 0.07 - i * 0.008, { type: 'triangle' });
  }],
  mate: [0.6, 1.1, (v) => {
    v.tone(0, 2.6, vary(78, 0.03), 27, 1.3); v.tone(0, 1.1, 155, 41, 0.6); v.noise(0, 0.6, 'lowpass', 2400, 90, 1.2); v.noise(0, 0.05, 'highpass', 1500, 900, 0.6);
    chord(v, 0.02, 2.5, [73.42, 110, 146.83, 174.61, 220], 0.12, 1900, 0.03); // D minor
    v.strike(0, 2.4, [146.8, 293, 350, 437, 587, 795], 0.16); // tolling bell
    v.noise(0, 1.8, 'bandpass', 5200, 3000, 0.14, { q: 0.5 }); // cymbal
    v.tone(0.95, 1.3, 58, 29, 0.6); v.noise(0.95, 0.12, 'lowpass', 400, 120, 0.4);
  }],
  draw: [0.6, 1, (v) => {
    const pad = (at: number, dur: number, notes: number[]) => { for (const n of notes) { v.tone(at, dur, n, n, 0.15, { type: 'triangle', attack: 0.12 }); v.tone(at, dur, n * 2, n * 2, 0.04, { attack: 0.02 }); } };
    pad(0, 1.1, [174.61, 220, 261.63, 349.23]); pad(0.6, 1.7, [130.81, 196, 261.63, 329.63]);
  }],
  start: [0.45, 0.8, (v) => {
    v.strike(0, 0.16, WOOD, 0.3); v.tone(0, 0.3, 120, 55, 0.6); v.strike(0.16, 0.16, WOOD.map((f) => f * 1.2), 0.3);
    chord(v, 0.3, 0.9, [146.83, 220, 293.66, 440], 0.09, 2400, 0.03); v.tone(0.3, 0.6, 98, 73.4, 0.5);
  }],
  tick: [0.08, 1.2, (v) => { v.noise(0, 0.012, 'bandpass', 3400, 2600, 0.8, { q: 2 }); v.strike(0, 0.05, [vary(1750, 0.03), 2900], 0.22); v.tone(0, 0.04, 420, 300, 0.15); }],
  click: [0.04, 1, (v) => { v.strike(0, 0.045, [vary(980), 1900], 0.16); v.noise(0, 0.008, 'bandpass', 3000, 2400, 0.25); }],
  illegal: [0.08, 0.45, (v) => { for (const t of [0, 0.11]) { v.tone(t, 0.12, 155, 118, 0.3, { type: 'square', cut: 650, attack: 0.004 }); v.tone(t, 0.1, 105, 80, 0.35); } }],
};

/** Adds one sound to a mix at context time `at`. Exported so tests can render it offline. */
export function schedule(mix: Mix, name: SoundName, at: number, { volume = 1, rate = 1 }: SoundOpts = {}) {
  const [room, level, recipe] = VOICES[name];
  recipe(new Voice(mix, at, volume * level, Math.min(4, Math.max(0.25, vary(rate, 0.035))), room));
}
export const SOUND_NAMES = Object.keys(VOICES) as SoundName[];

// --- Live output ---
let mix: (Mix & { ctx: AudioContext }) | null = null, gestureAt = -Infinity;
const last = new Map<SoundName, number>();

/** Call from a user gesture (this module also listens for them itself). Safe to call at any time. */
export function unlockAudio() {
  try {
    // Before the first gesture a new context would be born blocked, and Chrome would complain.
    const active = (navigator as Partial<Navigator>).userActivation;
    if (active && !active.hasBeenActive) return;
    gestureAt = performance.now();
    if (!mix || mix.ctx.state === 'closed') mix = createMix(new AudioContext({ latencyHint: 'interactive' })) as typeof mix;
    level();
    resume();
  } catch { mix = null; /* no audio on this device */ }
}
const level = () => { if (mix) mix.out.gain.value = settings.sound ? settings.volume : 0; };
onSettings(level); // muting also cuts a sound that is still ringing
// iOS adds the state 'interrupted' (calls, Siri, background), so anything but running needs a resume.
function resume() { if (mix && mix.ctx.state !== 'running') mix.ctx.resume().catch(() => {}); }

export function playSound(name: SoundName, o: SoundOpts = {}) {
  try {
    if (!mix || !settings.sound || settings.volume <= 0) return;
    const now = performance.now();
    // A blocked context would hoard sounds and play them all at once later. Just after a gesture it is about to start.
    if (mix.ctx.state !== 'running' && now - gestureAt > 300) return resume();
    if (now - (last.get(name) ?? -Infinity) < 45) return;
    last.set(name, now);
    schedule(mix, name, mix.ctx.currentTime + 0.003, o);
  } catch { /* sound must never break the game */ }
}

if (typeof document !== 'undefined') {
  for (const e of ['pointerup', 'touchend', 'click', 'keydown']) addEventListener(e, unlockAudio, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
  addEventListener('pageshow', resume);
}
