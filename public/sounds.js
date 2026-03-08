/* sounds.js — Web Audio API procedural sound engine */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.ambientOsc = [];
    this.enabled = true;
    this._footstepTimer = 0;
    this._init();
  }

  _init() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.6;
      this.masterGain.connect(this.ctx.destination);
    } catch(e) { this.enabled = false; }
  }

  _resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  _osc(freq, type='sine', duration=0.3, gain=0.3, startTime=null) {
    if (!this.enabled) return;
    this._resume();
    const t = startTime ?? this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g   = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(g); g.connect(this.masterGain);
    osc.start(t); osc.stop(t + duration + 0.05);
  }

  _noise(duration=0.2, gain=0.15, lpFreq=800) {
    if (!this.enabled) return;
    this._resume();
    const bufLen = this.ctx.sampleRate * duration;
    const buf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = lpFreq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, this.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + duration);
    src.connect(lp); lp.connect(g); g.connect(this.masterGain);
    src.start(); src.stop(this.ctx.currentTime + duration + 0.05);
  }

  footstep() {
    if (!this.enabled) return;
    const now = Date.now();
    if (now - this._footstepTimer < 350) return;
    this._footstepTimer = now;
    this._noise(0.08, 0.12, 400);
    this._osc(60 + Math.random()*20, 'sine', 0.06, 0.08);
  }

  pickup() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    this._osc(440, 'sine', 0.15, 0.2, t);
    this._osc(660, 'sine', 0.15, 0.15, t + 0.08);
    this._osc(880, 'sine', 0.15, 0.1, t + 0.16);
  }

  switchActivate() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    this._osc(220, 'square', 0.08, 0.12, t);
    this._osc(330, 'square', 0.12, 0.1, t + 0.05);
    this._noise(0.1, 0.08, 600);
  }

  trapTrigger() {
    if (!this.enabled) return;
    this._noise(0.3, 0.4, 300);
    this._osc(80, 'sawtooth', 0.3, 0.3);
  }

  hunterKill() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    this._noise(0.5, 0.5, 200);
    this._osc(55, 'sawtooth', 0.5, 0.4, t);
    this._osc(110, 'sawtooth', 0.3, 0.2, t + 0.1);
  }

  playerHurt() {
    if (!this.enabled) return;
    this._noise(0.2, 0.3, 1000);
    this._osc(120, 'sawtooth', 0.2, 0.2);
  }

  fogThicken() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(40 + i * 15, t);
      osc.frequency.linearRampToValueAtTime(20 + i * 10, t + 3);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.5);
      g.gain.linearRampToValueAtTime(0, t + 3);
      osc.connect(g); g.connect(this.masterGain);
      osc.start(t); osc.stop(t + 3.1);
    }
  }

  exitUnlocked() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    [261, 329, 392, 523].forEach((f, i) => this._osc(f, 'sine', 0.5, 0.25, t + i * 0.1));
  }

  escaped() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    [523, 659, 784, 1046].forEach((f, i) => this._osc(f, 'sine', 0.4, 0.3, t + i * 0.1));
  }

  startAmbient() {
    if (!this.enabled) return;
    this._resume();
    // Deep drone
    const osc = this.ctx.createOscillator();
    const g   = this.ctx.createGain();
    const lp  = this.ctx.createBiquadFilter();
    osc.type = 'sawtooth'; osc.frequency.value = 30;
    lp.type = 'lowpass'; lp.frequency.value = 80;
    g.gain.value = 0.04;
    osc.connect(lp); lp.connect(g); g.connect(this.masterGain);
    osc.start();
    this.ambientOsc.push(osc);

    // Occasional drip
    this._scheduleWaterDrip();
  }

  _scheduleWaterDrip() {
    if (!this.enabled) return;
    const delay = 3000 + Math.random() * 8000;
    setTimeout(() => {
      if (!this.enabled) return;
      this._osc(800 + Math.random()*400, 'sine', 0.12, 0.04);
      this._scheduleWaterDrip();
    }, delay);
  }

  stopAmbient() {
    this.ambientOsc.forEach(o => { try { o.stop(); } catch(e){} });
    this.ambientOsc = [];
  }

  footsteps_fake() {
    if (!this.enabled) return;
    for (let i = 0; i < 6; i++) {
      setTimeout(() => { this._noise(0.06, 0.1, 350); }, i * 320 + Math.random()*80);
    }
  }

  ventTeleport() {
    if (!this.enabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(200, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.4);
    g.gain.setValueAtTime(0.4, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
    osc.connect(g); g.connect(this.masterGain);
    osc.start(t); osc.stop(t + 0.45);
    this._noise(0.2, 0.3, 1200);
  }
}

window.sfx = new SoundEngine();