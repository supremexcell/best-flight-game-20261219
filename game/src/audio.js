// SKYLANE: Ring Runner — hand-rolled WebAudio synth.
//
// No audio files: the engine hum is a pair of oscillators whose
// pitch follows the throttle, and every cue is a short envelope
// over a tone or a noise burst. Everything is created lazily on
// the first user gesture so headless renders stay silent.

let ctx = null;
let engineOsc = null;
let engineGain = null;
let muted = false;

export function initAudio() {
  if (ctx) return;
  const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
  if (!AC) return;
  ctx = new AC();
  engineOsc = ctx.createOscillator();
  engineOsc.type = 'sawtooth';
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 420;
  engineGain = ctx.createGain();
  engineGain.gain.value = 0;
  engineOsc.connect(filter).connect(engineGain).connect(ctx.destination);
  engineOsc.start();
}

export function setEngine(throttle, speed, running) {
  if (!ctx || !engineOsc) return;
  const t = ctx.currentTime;
  engineOsc.frequency.setTargetAtTime(52 + throttle * 68 + speed * 0.08, t, 0.08);
  engineGain.gain.setTargetAtTime(muted || !running ? 0 : 0.028 + throttle * 0.03, t, 0.1);
}

function tone(freq, dur, type, vol, slideTo) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function noiseBurst(dur, vol, lowpass) {
  if (!ctx || muted) return;
  const t = ctx.currentTime;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = lowpass;
  const gain = ctx.createGain();
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(ctx.destination);
  src.start(t);
}

export const sfx = {
  ring() {
    tone(880, 0.16, 'sine', 0.16);
    tone(1318, 0.24, 'sine', 0.12);
  },
  miss() {
    tone(220, 0.2, 'triangle', 0.1, 160);
  },
  warn() {
    tone(1175, 0.09, 'square', 0.05);
  },
  thud() {
    noiseBurst(0.18, 0.3, 300);
    tone(70, 0.2, 'sine', 0.22, 40);
  },
  crash() {
    noiseBurst(0.5, 0.4, 900);
    tone(110, 0.45, 'sawtooth', 0.16, 36);
  },
  victory() {
    [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => tone(f, 0.22, 'triangle', 0.14), i * 110));
  },
  click() {
    tone(660, 0.05, 'sine', 0.07);
  },
};

export function toggleMute() {
  muted = !muted;
  if (ctx && engineGain) engineGain.gain.value = 0;
  return muted;
}

export function isMuted() {
  return muted;
}
