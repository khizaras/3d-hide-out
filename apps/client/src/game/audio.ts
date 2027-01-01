/**
 * Synthesized audio engine — no external audio files. All cues are generated
 * with Web Audio oscillators/noise buffers. Whistles are panned by coarse
 * sector + band so they communicate direction/proximity, never exact position.
 */
export interface AudioSettings {
  master: number; // 0..1
  sfx: number;
  music: number;
  muted: boolean;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  settings: AudioSettings = { master: 0.8, sfx: 0.9, music: 0.4, muted: false };
  private ambientStarted = false;

  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.settings.muted ? 0 : this.settings.master;
    this.masterGain.connect(this.ctx.destination);
    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.settings.sfx;
    this.sfxGain.connect(this.masterGain);
    // Shared white-noise buffer for footsteps / ambience.
    const len = this.ctx.sampleRate * 1;
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.startAmbience();
  }

  setSettings(s: Partial<AudioSettings>): void {
    this.settings = { ...this.settings, ...s };
    if (this.masterGain) this.masterGain.gain.value = this.settings.muted ? 0 : this.settings.master;
    if (this.sfxGain) this.sfxGain.gain.value = this.settings.sfx;
  }

  private startAmbience(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer || this.ambientStarted) return;
    this.ambientStarted = true;
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 320;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.035;
    source.connect(filter).connect(gain).connect(this.sfxGain);
    source.start();
  }

  private tone(freqStart: number, freqEnd: number, duration: number, type: OscillatorType, volume: number, pan = 0): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqEnd), t + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    osc.connect(gain).connect(panner).connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  private noiseBurst(duration: number, volume: number, filterFreq: number, pan = 0): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.playbackRate.value = 0.7 + Math.random() * 0.6;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = filterFreq;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    source.connect(filter).connect(gain).connect(panner).connect(this.sfxGain);
    source.start(t, Math.random() * 0.5, duration + 0.02);
  }

  /** sector: 0=front, increasing clockwise (2=right, 4=behind, 6=left). */
  whistle(sector: number, band: "near" | "mid" | "far", own = false): void {
    const pan = own ? 0 : Math.sin((sector * Math.PI) / 4);
    const volume = own ? 0.22 : band === "near" ? 0.3 : band === "mid" ? 0.18 : 0.1;
    this.tone(2100, 1650, 0.45, "sine", volume, pan);
    this.tone(2400, 1900, 0.3, "sine", volume * 0.6, pan);
  }

  footstep(isProp: boolean): void {
    this.noiseBurst(0.09, isProp ? 0.1 : 0.14, isProp ? 500 : 700);
  }

  /**
   * Sidearm report: a sharp transient (the crack) over a low thump (the body).
   * Purely cosmetic — the server decides whether the shot connected.
   */
  gunshot(): void {
    this.noiseBurst(0.07, 0.3, 3200);
    this.tone(180, 60, 0.12, "square", 0.2);
  }

  /** Dry click on an empty magazine. */
  emptyClick(): void {
    this.tone(2200, 1400, 0.04, "square", 0.07);
  }

  /** Metallic reload clack, played when the server confirms a reload. */
  reloadClick(): void {
    this.tone(900, 500, 0.06, "square", 0.1);
    setTimeout(() => this.tone(1300, 700, 0.05, "square", 0.09), 110);
  }

  /** Short confirmatory tick when a shot lands on a prop. */
  hitMarker(): void {
    this.tone(1500, 1900, 0.05, "square", 0.12);
  }

  detectHit(): void {
    this.tone(880, 1320, 0.12, "square", 0.18);
    this.noiseBurst(0.1, 0.12, 2400);
  }

  detectMiss(): void {
    this.tone(320, 240, 0.1, "square", 0.08);
  }

  stunZap(): void {
    this.tone(1400, 200, 0.35, "sawtooth", 0.22);
    this.noiseBurst(0.25, 0.14, 3000);
  }

  detectorPing(revealed: number): void {
    this.tone(1200, 1200, 0.15, "sine", 0.16);
    if (revealed > 0) setTimeout(() => this.tone(1600, 1600, 0.15, "sine", 0.16), 120);
  }

  uiClick(): void {
    this.tone(600, 500, 0.05, "sine", 0.1);
  }

  roundStinger(win: boolean): void {
    const notes = win ? [523, 659, 784, 1047] : [392, 330, 262, 196];
    notes.forEach((f, i) => setTimeout(() => this.tone(f, f, 0.22, "triangle", 0.18), i * 130));
  }

  decoyPop(): void {
    this.tone(500, 180, 0.18, "sine", 0.16);
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
