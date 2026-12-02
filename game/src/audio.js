// Synthesized WebAudio for NEON RUSH — no audio files, fully offline.
// Architecture (AUDIO-SPEC §0): master gain -> compressor -> destination,
// sfxBus + musicBus underneath. AudioContext is created/resumed only from a
// user gesture. Voice cap 8 for one-shots; engine + music loops are outside it.
import { clamp } from './util.js';

const MUTE_KEY = 'neon-rush:muted';
const BASS_BAR1 = [[0, 55.0], [3, 55.0], [6, 65.41], [8, 55.0], [11, 82.41], [14, 98.0]];
const BASS_BAR2 = [[0, 43.65], [3, 43.65], [6, 55.0], [8, 49.0], [11, 49.0], [14, 61.74]];

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    try { this.muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { /* storage unavailable */ }
    this.voices = []; // active one-shot voices, oldest first
    this.noiseBuf = null;
    this.engineNodes = null;
    this.musicTimer = null;
    this.musicStep = 0;
    this.musicNextTime = 0;
    this.musicState = 'menu';
    this.speed01 = 0;
  }

  /** Create/resume the context. Call only from a user gesture. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      this.comp = this.ctx.createDynamicsCompressor();
      this.comp.threshold.value = -18;
      this.comp.ratio.value = 6;
      this.comp.attack.value = 0.003;
      this.comp.release.value = 0.25;
      this.master.connect(this.comp);
      this.comp.connect(this.ctx.destination);
      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = 0.9;
      this.sfxBus.connect(this.master);
      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 0.5;
      this.musicBus.connect(this.master);
      const len = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.startMusic('menu');
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = muted;
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { /* ignore */ }
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
  }

  suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }

  // --- voice bookkeeping: cap 8, steal oldest ------------------------------
  trackVoice(nodes, stopAt) {
    this.voices.push({ nodes, stopAt });
    if (this.voices.length > 8) {
      const old = this.voices.shift();
      for (const n of old.nodes) { try { n.stop(); } catch (e) { /* already stopped */ } try { n.disconnect(); } catch (e) { /* ignore */ } }
    }
    setTimeout(() => {
      for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
      const i = this.voices.findIndex((v) => v.nodes === nodes);
      if (i >= 0) this.voices.splice(i, 1);
    }, Math.max(50, (stopAt - this.ctx.currentTime) * 1000 + 80));
  }

  tone({ type = 'sine', freq = 440, freqEnd = 0, at = 0, dur = 0.15, gain = 0.3, bus = null }) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + at;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd > 0) osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 0.1), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(bus || this.sfxBus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
    this.trackVoice([osc, g], t0 + dur + 0.05);
  }

  noise({ at = 0, dur = 0.25, gain = 0.5, filterType = 'bandpass', freq = 800, freqEnd = 0, q = 0.8, bus = null }) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + at;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(freq, t0);
    if (freqEnd > 0) f.frequency.linearRampToValueAtTime(freqEnd, t0 + dur);
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(bus || this.sfxBus);
    src.start(t0);
    src.stop(t0 + dur + 0.05);
    this.trackVoice([src, g], t0 + dur + 0.05);
  }

  // --- cue table (AUDIO-SPEC §1): game code calls these names, never raw Hz
  cue(name) {
    if (!this.ctx || this.muted) return;
    switch (name) {
      case 'countdown-beep': this.tone({ type: 'sine', freq: 660, dur: 0.12, gain: 0.3 }); break;
      case 'go':
        this.tone({ type: 'sine', freq: 990, dur: 0.2, gain: 0.4 });
        this.tone({ type: 'sine', freq: 1320, dur: 0.2, gain: 0.4 });
        break;
      case 'pickup':
        this.tone({ type: 'square', freq: 880, dur: 0.09, gain: 0.25 });
        this.tone({ type: 'square', freq: 1320, at: 0.09, dur: 0.09, gain: 0.25 });
        break;
      case 'crash':
        this.noise({ dur: 0.25, gain: 0.9, freq: 800, q: 0.8 });
        this.tone({ type: 'sine', freq: 160, freqEnd: 50, dur: 0.28, gain: 0.9 });
        this.duck();
        break;
      case 'scrape': this.noise({ dur: 0.3, gain: 0.15, filterType: 'bandpass', freq: 1800, q: 2 }); break;
      case 'nitro':
        this.noise({ dur: 0.45, gain: 0.5, filterType: 'bandpass', freq: 400, freqEnd: 3200, q: 1 });
        this.tone({ type: 'sine', freq: 200, freqEnd: 900, dur: 0.45, gain: 0.15 });
        break;
      case 'near-miss':
        this.noise({ dur: 0.18, gain: 0.15, filterType: 'bandpass', freq: 2500, freqEnd: 3200, q: 4 });
        break;
      case 'lap':
        this.tone({ type: 'triangle', freq: 523, dur: 0.1, gain: 0.3 });
        this.tone({ type: 'triangle', freq: 784, at: 0.1, dur: 0.14, gain: 0.3 });
        break;
      case 'finish':
        [523, 659, 784, 1047].forEach((f, i) => this.tone({ type: 'triangle', freq: f, at: i * 0.15, dur: 0.15, gain: 0.35 }));
        break;
      case 'game-over':
        [392, 311, 233].forEach((f, i) => this.tone({ type: 'sine', freq: f, at: i * 0.18, dur: 0.18, gain: 0.3 }));
        this.noise({ at: 0.54, dur: 0.2, gain: 0.08, filterType: 'highpass', freq: 3000 });
        break;
      default: break;
    }
  }

  /** Crash ducking: music + engine to 50% for 300ms, then back. */
  duck() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.musicBus) {
      this.musicBus.gain.cancelScheduledValues(t);
      this.musicBus.gain.setValueAtTime(this.musicBus.gain.value, t);
      this.musicBus.gain.linearRampToValueAtTime(0.25, t + 0.05);
      this.musicBus.gain.linearRampToValueAtTime(0.5, t + 0.4);
    }
    if (this.engineNodes) {
      const g = this.engineNodes.gain.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(g.value * 0.5, t + 0.05);
      g.linearRampToValueAtTime(g.value, t + 0.4);
    }
  }

  // --- engine loop: saw + triangle sub through a lowpass, pitch follows s
  startEngine() {
    if (!this.ctx || this.engineNodes) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 55;
    const sub = this.ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = 27.5;
    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.4;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.2;
    filter.frequency.value = 400;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.05, t + 0.2);
    osc.connect(filter); sub.connect(subGain); subGain.connect(filter);
    filter.connect(gain); gain.connect(this.sfxBus);
    osc.start(t); sub.start(t);
    this.engineNodes = { osc, sub, filter, gain };
  }

  setEngineSpeed(s, nitro) {
    if (!this.ctx || !this.engineNodes) return;
    const t = this.ctx.currentTime;
    const n = this.engineNodes;
    const freq = 55 + 35 * s + (nitro ? 12 : 0);
    n.osc.frequency.setTargetAtTime(freq, t, 0.08);
    n.sub.frequency.setTargetAtTime(freq / 2, t, 0.08);
    n.filter.frequency.setTargetAtTime(400 + 1400 * s, t, 0.08);
    n.gain.gain.setTargetAtTime(0.05 + 0.07 * s, t, 0.08);
  }

  stopEngine() {
    if (!this.ctx || !this.engineNodes) return;
    const n = this.engineNodes;
    this.engineNodes = null;
    const t = this.ctx.currentTime;
    n.gain.gain.setTargetAtTime(0.0001, t, 0.05);
    setTimeout(() => {
      try { n.osc.stop(); n.sub.stop(); } catch (e) { /* ignore */ }
      try { n.osc.disconnect(); n.sub.disconnect(); n.filter.disconnect(); n.gain.disconnect(); } catch (e) { /* ignore */ }
    }, 300);
  }

  // --- music: 100 BPM bass loop + hats, lookahead scheduler ----------------
  startMusic(state) {
    if (!this.ctx || this.musicTimer) { this.musicState = state; return; }
    this.musicState = state;
    this.musicStep = 0;
    this.musicNextTime = this.ctx.currentTime + 0.1;
    this.musicTimer = setInterval(() => this.scheduleMusic(), 100);
  }

  setMusicState(state) { this.musicState = state; }

  stopMusic() {
    if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
  }

  scheduleMusic() {
    if (!this.ctx) return;
    const bpm = 100 + 20 * clamp(this.speed01, 0, 1);
    const stepDur = 60 / bpm / 4;
    while (this.musicNextTime < this.ctx.currentTime + 0.2) {
      const step = this.musicStep % 32;
      const bar = this.musicStep % 32 < 16 ? BASS_BAR1 : BASS_BAR2;
      const note = bar.find((n) => n[0] === step % 16);
      const gain = this.musicState === 'menu' ? 0.03 : this.musicState === 'gameover' ? 0.02 : 0.05;
      if (note && this.musicState !== 'off') {
        this.tone({ type: 'triangle', freq: note[1], at: Math.max(0, this.musicNextTime - this.ctx.currentTime), dur: stepDur * 0.9, gain: 0.2 * gain / 0.05, bus: this.musicBus });
      }
      if (this.musicState !== 'menu' && (step % 16 === 4 || step % 16 === 12 || (this.speed01 > 0.6 && step % 2 === 0))) {
        this.noise({ at: Math.max(0, this.musicNextTime - this.ctx.currentTime), dur: 0.04, gain: step % 2 === 0 ? 0.03 : 0.05, filterType: 'highpass', freq: 6000, bus: this.musicBus });
      }
      this.musicNextTime += stepDur;
      this.musicStep++;
    }
  }
}
