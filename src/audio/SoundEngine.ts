/**
 * Procedural Web Audio API Sound Engine for "Het Grote Kerstrad".
 * Zero external audio files. Synthesizes wood+brass peg ticks, cinema suspense
 * heartbeat & winter drone, spin launch, camera flyby whooshes, festive brass
 * & glockenspiel fanfares, firework launches/explosions, and gift unwrapping.
 */

interface SuspenseNodes {
  masterGain: GainNode;
  droneOscA: OscillatorNode;
  droneOscB: OscillatorNode;
  subOscA: OscillatorNode;
  subOscB: OscillatorNode;
  shimmerSource: AudioBufferSourceNode;
  shimmerFilter: BiquadFilterNode;
  shimmerGain: GainNode;
  lfoOsc: OscillatorNode;
  lfoGain: GainNode;
}

const DEFAULT_MASTER_VOLUME = 0.85;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function randomRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfxBus: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;

  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private heartbeatTransientIn: GainNode | null = null;

  private suspenseNodes: SuspenseNodes | null = null;
  private suspenseRunning = false;
  private heartbeatAccumulator = 0;

  private getReadyBus: GainNode | null = null;
  private getReadyNodes: AudioScheduledSourceNode[] = [];
  private getReadySessionId = 0;

  private elfCallBus: GainNode | null = null;
  private elfCallNodes: AudioScheduledSourceNode[] = [];
  private elfCallSessionId = 0;

  private muted = false;
  private volume = DEFAULT_MASTER_VOLUME;
  private disposed = false;
  private lastPegTickAt = -1;
  private flybyDirection = 1;

  public unlock(): void {
    if (this.disposed) {
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Browser may still require a fresh user gesture; fail silently.
      });
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || !this.masterGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const target = muted ? 0.0001 : Math.max(0.0001, this.volume);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(target, now, 0.018);
      if (muted && this.suspenseNodes) {
        this.suspenseNodes.masterGain.gain.cancelScheduledValues(now);
        this.suspenseNodes.masterGain.gain.setTargetAtTime(0.0001, now, 0.015);
      }
      if (muted) {
        this.stopElfCallAudio();
      }
    } catch {
      // Safe no-op
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(volume: number): void {
    const clamped = clamp(Number.isFinite(volume) ? volume : DEFAULT_MASTER_VOLUME, 0, 1);
    this.volume = clamped;
    if (!this.ctx || !this.masterGain || this.muted) {
      return;
    }
    const now = this.ctx.currentTime;
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(Math.max(0.0001, clamped), now, 0.018);
    } catch {
      // Safe no-op
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public playUiClick(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // Crisp festive hardwood tap
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1420, now);
      osc.frequency.exponentialRampToValueAtTime(590, now + 0.026);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.042);

      // Subtle brass/bell harmonic shimmer
      const bell = ctx.createOscillator();
      const bellGain = ctx.createGain();
      bell.type = 'sine';
      bell.frequency.setValueAtTime(2637.02, now);
      bellGain.gain.setValueAtTime(0.0001, now);
      bellGain.gain.linearRampToValueAtTime(0.042, now + 0.004);
      bellGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
      bell.connect(bellGain);
      bellGain.connect(this.sfxBus);
      bell.start(now);
      bell.stop(now + 0.075);

      // Micro noise transient
      if (this.whiteNoiseBuffer) {
        const noise = ctx.createBufferSource();
        noise.buffer = this.whiteNoiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2600, now);
        filter.Q.setValueAtTime(3.2, now);
        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.05, now);
        nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);
        noise.connect(filter);
        filter.connect(nGain);
        nGain.connect(this.sfxBus);
        noise.start(now, Math.random() * 1.2, 0.02);
      }
    } catch {
      // Safe no-op
    }
  }

  public playSpinLaunch(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Timber pullback creak (short low wooden groan)
      const creak = ctx.createOscillator();
      const creakFilter = ctx.createBiquadFilter();
      const creakGain = ctx.createGain();
      creak.type = 'sawtooth';
      creak.frequency.setValueAtTime(118, now);
      creak.frequency.exponentialRampToValueAtTime(76, now + 0.15);
      creakFilter.type = 'bandpass';
      creakFilter.frequency.setValueAtTime(390, now);
      creakFilter.Q.setValueAtTime(4.5, now);
      creakGain.gain.setValueAtTime(0.0001, now);
      creakGain.gain.linearRampToValueAtTime(0.14, now + 0.04);
      creakGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
      creak.connect(creakFilter);
      creakFilter.connect(creakGain);
      creakGain.connect(this.sfxBus);
      creak.start(now);
      creak.stop(now + 0.18);

      // 2. Deep theatrical sub punch + sweeping air swoosh
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(102, now + 0.07);
      sub.frequency.exponentialRampToValueAtTime(36, now + 0.52);
      subGain.gain.setValueAtTime(0.0001, now + 0.07);
      subGain.gain.linearRampToValueAtTime(0.42, now + 0.12);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
      sub.connect(subGain);
      subGain.connect(this.sfxBus);
      sub.start(now + 0.07);
      sub.stop(now + 0.58);

      if (this.pinkNoiseBuffer) {
        const whoosh = ctx.createBufferSource();
        whoosh.buffer = this.pinkNoiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.setValueAtTime(1.6, now + 0.06);
        filter.frequency.setValueAtTime(180, now + 0.06);
        filter.frequency.exponentialRampToValueAtTime(1650, now + 0.38);
        filter.frequency.exponentialRampToValueAtTime(420, now + 0.82);

        const wGain = ctx.createGain();
        wGain.gain.setValueAtTime(0.0001, now + 0.06);
        wGain.gain.linearRampToValueAtTime(0.32, now + 0.28);
        wGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.86);

        const panner = this.createSafePanner(ctx, -0.45);
        if (panner) {
          panner.pan.linearRampToValueAtTime(0.45, now + 0.8);
          whoosh.connect(filter);
          filter.connect(wGain);
          wGain.connect(panner);
          panner.connect(this.sfxBus);
          if (this.reverbSend) {
            panner.connect(this.reverbSend);
          }
        } else {
          whoosh.connect(filter);
          filter.connect(wGain);
          wGain.connect(this.sfxBus);
        }
        whoosh.start(now + 0.06, Math.random() * 0.5, 0.84);
      }

      // 3. Rising magical holiday chime shimmer
      const shimmerNotes = [587.33, 739.99, 880.0, 1174.66, 1479.98];
      shimmerNotes.forEach((freq, idx) => {
        const start = now + 0.12 + idx * 0.055;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.075, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
        osc.connect(gain);
        gain.connect(this.sfxBus!);
        if (this.reverbSend) {
          gain.connect(this.reverbSend);
        }
        osc.start(start);
        osc.stop(start + 0.48);
      });
    } catch {
      // Safe no-op
    }
  }

  public playPegTick(velocity: number, tensionFactor: number): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }

    // Prevent dense high-speed clicking from crowding the graph
    const now = ctx.currentTime;
    if (now - this.lastPegTickAt < 0.022) {
      return;
    }
    this.lastPegTickAt = now;

    try {
      const speedNorm = clamp(Math.abs(velocity) / 14, 0, 1);
      const tension = clamp(tensionFactor, 0, 1);
      const drama = clamp((1 - speedNorm) * 0.62 + tension * 0.58, 0, 1);

      const overallGain = 0.14 + drama * 0.24;
      const pitchJitter = randomRange(0.965, 1.035);

      // Layer 1: Bandpass noise hardwood impact snap
      if (this.whiteNoiseBuffer) {
        const noise = ctx.createBufferSource();
        noise.buffer = this.whiteNoiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        const centerFreq = (2850 - drama * 1450) * pitchJitter;
        filter.frequency.setValueAtTime(centerFreq, now);
        filter.Q.setValueAtTime(2.0 + drama * 1.8, now);

        const nGain = ctx.createGain();
        const noiseDur = 0.018 + drama * 0.026;
        nGain.gain.setValueAtTime(overallGain * 0.95, now);
        nGain.gain.exponentialRampToValueAtTime(0.0001, now + noiseDur);

        noise.connect(filter);
        filter.connect(nGain);
        nGain.connect(this.sfxBus);
        noise.start(now, Math.random() * 1.4, noiseDur + 0.01);
      }

      // Layer 2: Resonant hardwood triangle transient (*TACK* grows deeper as wheel slows)
      const woodOsc = ctx.createOscillator();
      const woodGain = ctx.createGain();
      woodOsc.type = 'triangle';
      const startFreq = (940 - drama * 420) * pitchJitter;
      const endFreq = (250 - drama * 125) * pitchJitter;
      const woodDur = 0.028 + drama * 0.056;
      woodOsc.frequency.setValueAtTime(startFreq, now);
      woodOsc.frequency.exponentialRampToValueAtTime(Math.max(70, endFreq), now + woodDur);

      woodGain.gain.setValueAtTime(0.0001, now);
      woodGain.gain.linearRampToValueAtTime(overallGain * (0.75 + drama * 0.45), now + 0.002);
      woodGain.gain.exponentialRampToValueAtTime(0.0001, now + woodDur);

      woodOsc.connect(woodGain);
      woodGain.connect(this.sfxBus);
      if (drama > 0.35 && this.reverbSend) {
        const revTap = ctx.createGain();
        revTap.gain.setValueAtTime(drama * 0.32, now);
        woodGain.connect(revTap);
        revTap.connect(this.reverbSend);
      }
      woodOsc.start(now);
      woodOsc.stop(now + woodDur + 0.01);

      // Layer 3: Polished brass peg harmonic ping
      const brassOsc = ctx.createOscillator();
      const brassGain = ctx.createGain();
      brassOsc.type = 'sine';
      brassOsc.frequency.setValueAtTime((2460 + drama * 180) * pitchJitter, now);
      const brassDur = 0.032 + drama * 0.085;
      brassGain.gain.setValueAtTime(0.0001, now);
      brassGain.gain.linearRampToValueAtTime(overallGain * (0.24 + drama * 0.2), now + 0.0025);
      brassGain.gain.exponentialRampToValueAtTime(0.0001, now + brassDur);
      brassOsc.connect(brassGain);
      brassGain.connect(this.sfxBus);
      if (this.reverbSend && drama > 0.25) {
        brassGain.connect(this.reverbSend);
      }
      brassOsc.start(now);
      brassOsc.stop(now + brassDur + 0.01);

      // Layer 4: Heart-stopping chest thump during slow photo-finish ticks
      if (drama > 0.55) {
        const thumpIntensity = (drama - 0.55) / 0.45;
        const thumpOsc = ctx.createOscillator();
        const thumpGain = ctx.createGain();
        thumpOsc.type = 'sine';
        thumpOsc.frequency.setValueAtTime(118, now);
        thumpOsc.frequency.exponentialRampToValueAtTime(48, now + 0.095);
        thumpGain.gain.setValueAtTime(0.0001, now);
        thumpGain.gain.linearRampToValueAtTime(0.24 * thumpIntensity, now + 0.005);
        thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
        thumpOsc.connect(thumpGain);
        thumpGain.connect(this.sfxBus);
        thumpOsc.start(now);
        thumpOsc.stop(now + 0.12);
      }
    } catch {
      // Safe no-op
    }
  }

  public playGetReadySong(durationSec = 2.75): void {
    this.stopGetReadySong();

    if (this.disposed || this.muted) {
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || ctx.state === 'closed' || !this.sfxBus) {
      return;
    }

    const dur = clamp(durationSec, 1.2, 6.0);
    const sessionId = ++this.getReadySessionId;

    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (
            sessionId !== this.getReadySessionId ||
            this.disposed ||
            this.muted ||
            ctx.state !== 'running'
          ) {
            return;
          }
          this.scheduleGetReadyCue(ctx, dur, sessionId);
        })
        .catch(() => {
          // Safe no-op if browser blocks autoplay
        });
      return;
    }

    this.scheduleGetReadyCue(ctx, dur, sessionId);
  }

  public stopGetReadySong(): void {
    this.getReadySessionId++;
    const bus = this.getReadyBus;
    const nodes = this.getReadyNodes;
    this.getReadyBus = null;
    this.getReadyNodes = [];

    if (!this.ctx) {
      return;
    }

    const now = this.ctx.currentTime;
    const stopAt = now + 0.045;

    if (bus) {
      try {
        bus.gain.cancelScheduledValues(now);
        const currentGain = Math.max(0.0001, bus.gain.value);
        bus.gain.setValueAtTime(currentGain, now);
        bus.gain.linearRampToValueAtTime(0.0001, now + 0.04);
      } catch {
        // Safe no-op
      }
    }

    for (const node of nodes) {
      try {
        node.stop(stopAt);
      } catch {
        // Already stopped or expired
      }
    }
  }

  private scheduleGetReadyCue(ctx: AudioContext, dur: number, sessionId: number): void {
    if (sessionId !== this.getReadySessionId || !this.sfxBus || this.disposed || this.muted) {
      return;
    }

    try {
      // Sample-accurate +70ms lookahead cushion prevents opening-note underruns/stutters
      const t0 = ctx.currentTime + 0.07;
      const scale = dur / 2.75;
      const cueEnd = t0 + dur + 0.12;

      const bus = ctx.createGain();
      bus.gain.setValueAtTime(0.0001, t0);
      bus.gain.linearRampToValueAtTime(1.0, t0 + 0.02);
      bus.connect(this.sfxBus);

      if (this.reverbSend) {
        const revSend = ctx.createGain();
        revSend.gain.setValueAtTime(0.46, t0);
        bus.connect(revSend);
        revSend.connect(this.reverbSend);
      }

      this.getReadyBus = bus;
      const nodes: AudioScheduledSourceNode[] = [];
      this.getReadyNodes = nodes;

      // -----------------------------------------------------------------------
      // 1. Warm Velvet Orchestral String Pad (4 lean voices -> 1 shared filter)
      //    Smoothly swells from D Major (D3, A3, F#4) into dominant suspense (E3, A3, C#4, E4)
      // -----------------------------------------------------------------------
      const stringFilter = ctx.createBiquadFilter();
      stringFilter.type = 'lowpass';
      stringFilter.Q.setValueAtTime(1.15, t0);
      stringFilter.frequency.setValueAtTime(380, t0);
      stringFilter.frequency.exponentialRampToValueAtTime(1250, t0 + 2.5 * scale);

      const stringGain = ctx.createGain();
      stringGain.gain.setValueAtTime(0.0001, t0);
      stringGain.gain.linearRampToValueAtTime(0.14, t0 + 0.42 * scale);
      stringGain.gain.linearRampToValueAtTime(0.24, t0 + 2.38 * scale);
      stringGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.74 * scale);

      stringFilter.connect(stringGain);
      stringGain.connect(bus);

      const shiftStart = t0 + 1.32 * scale;
      const shiftEnd = t0 + 1.56 * scale;
      const stringVoices: Array<{
        type: OscillatorType;
        f1: number;
        f2: number;
        weight: number;
      }> = [
        { type: 'triangle', f1: 146.83, f2: 164.81, weight: 0.34 }, // D3 -> E3
        { type: 'sine', f1: 147.25, f2: 165.28, weight: 0.24 }, // Warm chorus detune
        { type: 'triangle', f1: 220.0, f2: 220.0, weight: 0.24 }, // A3 pedal anchor
        { type: 'triangle', f1: 369.99, f2: 277.18, weight: 0.18 }, // F#4 -> C#4 warm tension
      ];

      for (const v of stringVoices) {
        const osc = ctx.createOscillator();
        const vGain = ctx.createGain();
        osc.type = v.type;
        osc.frequency.setValueAtTime(v.f1, t0);
        osc.frequency.setValueAtTime(v.f1, shiftStart);
        osc.frequency.exponentialRampToValueAtTime(v.f2, shiftEnd);
        vGain.gain.setValueAtTime(v.weight, t0);
        osc.connect(vGain);
        vGain.connect(stringFilter);
        osc.start(t0);
        osc.stop(cueEnd);
        nodes.push(osc);
      }

      // -----------------------------------------------------------------------
      // 2. Sparkling Concert Celesta / Music-Box Harp Legato Arpeggio
      //    Pure warm sine + soft 2nd harmonic, rounded 12ms attack, ringing tail
      // -----------------------------------------------------------------------
      const celestaNotes: Array<{ offset: number; freq: number; vol: number }> = [
        { offset: 0.08, freq: 293.66, vol: 0.09 }, // D4
        { offset: 0.38, freq: 369.99, vol: 0.095 }, // F#4
        { offset: 0.68, freq: 440.0, vol: 0.105 }, // A4
        { offset: 1.0, freq: 587.33, vol: 0.11 }, // D5
        { offset: 1.35, freq: 659.25, vol: 0.115 }, // E5
        { offset: 1.66, freq: 739.99, vol: 0.12 }, // F#5
        { offset: 1.98, freq: 880.0, vol: 0.125 }, // A5
        { offset: 2.28, freq: 1174.66, vol: 0.13 }, // D6
      ];

      celestaNotes.forEach((n, idx) => {
        const start = t0 + n.offset * scale;
        const tail = Math.min(1.35 * scale, Math.max(0.45, cueEnd - start));
        const end = start + tail;
        const panVal = -0.35 + (idx / (celestaNotes.length - 1)) * 0.7;

        const fund = ctx.createOscillator();
        const over = ctx.createOscillator();
        const fGain = ctx.createGain();
        const oGain = ctx.createGain();

        fund.type = 'sine';
        over.type = 'sine';
        fund.frequency.setValueAtTime(n.freq, start);
        over.frequency.setValueAtTime(n.freq * 2, start);

        fGain.gain.setValueAtTime(0.0001, start);
        fGain.gain.linearRampToValueAtTime(n.vol, start + 0.012);
        fGain.gain.exponentialRampToValueAtTime(0.0001, end);

        oGain.gain.setValueAtTime(0.0001, start);
        oGain.gain.linearRampToValueAtTime(n.vol * 0.22, start + 0.012);
        oGain.gain.exponentialRampToValueAtTime(0.0001, start + tail * 0.55);

        const panner = this.createSafePanner(ctx, panVal);
        const dest: AudioNode = panner ?? bus;
        if (panner) {
          panner.connect(bus);
        }

        fund.connect(fGain);
        over.connect(oGain);
        fGain.connect(dest);
        oGain.connect(dest);

        fund.start(start);
        over.start(start);
        fund.stop(end + 0.02);
        over.stop(start + tail * 0.58 + 0.02);
        nodes.push(fund, over);
      });

      // -----------------------------------------------------------------------
      // 3. Warm Concert Timpani Felt-Mallet Swell (6 organic beats)
      // -----------------------------------------------------------------------
      const timpaniBeats: Array<{ offset: number; freq: number; vol: number }> = [
        { offset: 0.02, freq: 73.42, vol: 0.14 }, // D2
        { offset: 0.65, freq: 73.42, vol: 0.17 }, // D2 ("3")
        { offset: 1.35, freq: 55.0, vol: 0.21 }, // A1 ("2")
        { offset: 1.85, freq: 55.0, vol: 0.23 }, // A1
        { offset: 2.18, freq: 55.0, vol: 0.27 }, // A1 ("1" swell)
        { offset: 2.46, freq: 73.42, vol: 0.32 }, // D2 final launch pickup
      ];

      for (const hit of timpaniBeats) {
        const start = t0 + hit.offset * scale;
        const decay = 0.44 * scale;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(hit.freq * 1.14, start);
        osc.frequency.exponentialRampToValueAtTime(hit.freq, start + 0.09);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(hit.vol, start + 0.016); // Soft felt mallet attack
        gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);

        osc.connect(gain);
        gain.connect(bus);
        osc.start(start);
        osc.stop(start + decay + 0.02);
        nodes.push(osc);
      }

      // -----------------------------------------------------------------------
      // 4. Soft Shimmering Sleigh Bells (3 gentle rounded winter shimmers)
      // -----------------------------------------------------------------------
      if (this.whiteNoiseBuffer) {
        const shimmerOffsets = [0.58, 1.28, 1.98];
        shimmerOffsets.forEach((offset, idx) => {
          const start = t0 + offset * scale;
          const durSec = 0.34 * scale;
          const noise = ctx.createBufferSource();
          noise.buffer = this.whiteNoiseBuffer!;

          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(7200 + idx * 350, start);
          bp.Q.setValueAtTime(2.6, start);

          const gain = ctx.createGain();
          const peak = 0.042 + idx * 0.012;
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(peak, start + 0.065);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + durSec);

          noise.connect(bp);
          bp.connect(gain);
          gain.connect(bus);
          noise.start(start, 0.2 + idx * 0.35, durSec + 0.02);
          nodes.push(noise);
        });
      }
    } catch {
      // Safe no-op
    }
  }

  public playLastSecondFlip(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Sharp resonant brass + hardwood TACK-SNAP
      const woodSnap = ctx.createOscillator();
      const woodGain = ctx.createGain();
      woodSnap.type = 'triangle';
      woodSnap.frequency.setValueAtTime(1240, now);
      woodSnap.frequency.exponentialRampToValueAtTime(195, now + 0.075);
      woodGain.gain.setValueAtTime(0.0001, now);
      woodGain.gain.linearRampToValueAtTime(0.42, now + 0.002);
      woodGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      woodSnap.connect(woodGain);
      woodGain.connect(this.sfxBus);
      if (this.reverbSend) {
        woodGain.connect(this.reverbSend);
      }
      woodSnap.start(now);
      woodSnap.stop(now + 0.11);

      if (this.whiteNoiseBuffer) {
        const crack = ctx.createBufferSource();
        crack.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2450, now);
        bp.Q.setValueAtTime(2.1, now);
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.38, now);
        cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);
        crack.connect(bp);
        bp.connect(cGain);
        cGain.connect(this.sfxBus);
        if (this.reverbSend) {
          cGain.connect(this.reverbSend);
        }
        crack.start(now, Math.random() * 1.1, 0.06);
      }

      // 2. Dramatic cinema sub-drop + punchy mid chest hit
      const subDrop = ctx.createOscillator();
      const subGain = ctx.createGain();
      subDrop.type = 'sine';
      subDrop.frequency.setValueAtTime(138, now + 0.006);
      subDrop.frequency.exponentialRampToValueAtTime(34, now + 0.42);
      subGain.gain.setValueAtTime(0.0001, now + 0.006);
      subGain.gain.linearRampToValueAtTime(0.56, now + 0.018);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);
      subDrop.connect(subGain);
      subGain.connect(this.sfxBus);
      subDrop.start(now + 0.006);
      subDrop.stop(now + 0.48);

      // 3. Crystalline gasp shimmer (bright winter chime cluster + air gasp)
      const gaspNotes = [880.0, 1108.73, 1318.51, 1760.0];
      gaspNotes.forEach((freq, idx) => {
        const t = now + 0.012 + idx * 0.018;
        this.playBellNote(ctx, freq, t, 0.72, 0.115, (idx - 1.5) * 0.3);
      });

      if (this.pinkNoiseBuffer) {
        const gaspAir = ctx.createBufferSource();
        gaspAir.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.6, now);
        bp.frequency.setValueAtTime(2400, now);
        bp.frequency.exponentialRampToValueAtTime(6200, now + 0.24);
        const aGain = ctx.createGain();
        aGain.gain.setValueAtTime(0.0001, now);
        aGain.gain.linearRampToValueAtTime(0.16, now + 0.045);
        aGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
        gaspAir.connect(bp);
        bp.connect(aGain);
        aGain.connect(this.sfxBus);
        if (this.reverbSend) {
          aGain.connect(this.reverbSend);
        }
        gaspAir.start(now, 0.4, 0.38);
      }
    } catch {
      // Safe no-op
    }
  }

  public playCliffhangerHold(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Tactile strained wood & brass creak-settle as flapper pushes the wheel gently back
      const creak = ctx.createOscillator();
      const creakBp = ctx.createBiquadFilter();
      const creakGain = ctx.createGain();
      creak.type = 'triangle';
      creak.frequency.setValueAtTime(280, now);
      creak.frequency.exponentialRampToValueAtTime(145, now + 0.28);
      creakBp.type = 'bandpass';
      creakBp.frequency.setValueAtTime(440, now);
      creakBp.Q.setValueAtTime(3.0, now);
      creakGain.gain.setValueAtTime(0.0001, now);
      creakGain.gain.linearRampToValueAtTime(0.17, now + 0.015);
      creakGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
      creak.connect(creakBp);
      creakBp.connect(creakGain);
      creakGain.connect(this.sfxBus);
      creak.start(now);
      creak.stop(now + 0.35);

      // Soft brass spring release & low warm settle thud
      const brassTick = ctx.createOscillator();
      const brassGain = ctx.createGain();
      brassTick.type = 'sine';
      brassTick.frequency.setValueAtTime(1440, now + 0.01);
      brassTick.frequency.exponentialRampToValueAtTime(920, now + 0.11);
      brassGain.gain.setValueAtTime(0.0001, now + 0.01);
      brassGain.gain.linearRampToValueAtTime(0.075, now + 0.018);
      brassGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
      brassTick.connect(brassGain);
      brassGain.connect(this.sfxBus);
      if (this.reverbSend) {
        brassGain.connect(this.reverbSend);
      }
      brassTick.start(now + 0.01);
      brassTick.stop(now + 0.15);

      const settleSub = ctx.createOscillator();
      const settleGain = ctx.createGain();
      settleSub.type = 'sine';
      settleSub.frequency.setValueAtTime(88, now + 0.02);
      settleSub.frequency.exponentialRampToValueAtTime(44, now + 0.24);
      settleGain.gain.setValueAtTime(0.0001, now + 0.02);
      settleGain.gain.linearRampToValueAtTime(0.2, now + 0.036);
      settleGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.27);
      settleSub.connect(settleGain);
      settleGain.connect(this.sfxBus);
      settleSub.start(now + 0.02);
      settleSub.stop(now + 0.29);

      // 2. Relieved shimmering winter celesta chime sigh (F#5 -> E5 -> D5)
      const sighNotes = [739.99, 659.25, 587.33];
      sighNotes.forEach((freq, idx) => {
        const start = now + 0.08 + idx * 0.078;
        const fund = ctx.createOscillator();
        const harm = ctx.createOscillator();
        const fGain = ctx.createGain();
        const hGain = ctx.createGain();
        fund.type = 'sine';
        harm.type = 'sine';
        fund.frequency.setValueAtTime(freq, start);
        harm.frequency.setValueAtTime(freq * 2, start);

        fGain.gain.setValueAtTime(0.0001, start);
        fGain.gain.linearRampToValueAtTime(0.09, start + 0.014);
        fGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.72);

        hGain.gain.setValueAtTime(0.0001, start);
        hGain.gain.linearRampToValueAtTime(0.024, start + 0.014);
        hGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);

        const pan = this.createSafePanner(ctx, (idx - 1) * 0.24);
        const dest: AudioNode = pan ?? this.sfxBus!;
        if (pan) {
          pan.connect(this.sfxBus!);
          if (this.reverbSend) {
            pan.connect(this.reverbSend);
          }
        }
        fund.connect(fGain);
        harm.connect(hGain);
        fGain.connect(dest);
        hGain.connect(dest);
        fund.start(start);
        harm.start(start);
        fund.stop(start + 0.75);
        harm.stop(start + 0.4);
      });

      // Gentle airy sigh breath
      if (this.pinkNoiseBuffer) {
        const breath = ctx.createBufferSource();
        breath.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.0, now + 0.05);
        bp.frequency.setValueAtTime(1650, now + 0.05);
        bp.frequency.exponentialRampToValueAtTime(880, now + 0.52);
        const bGain = ctx.createGain();
        bGain.gain.setValueAtTime(0.0001, now + 0.05);
        bGain.gain.linearRampToValueAtTime(0.06, now + 0.14);
        bGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
        breath.connect(bp);
        bp.connect(bGain);
        bGain.connect(this.sfxBus);
        if (this.reverbSend) {
          bGain.connect(this.reverbSend);
        }
        breath.start(now + 0.05, 0.3, 0.56);
      }
    } catch {
      // Safe no-op
    }
  }

  public updateSuspense(tensionFactor: number, isActive: boolean, dt: number): void {
    if (this.disposed) {
      return;
    }

    const tension = clamp(tensionFactor, 0, 1);
    const safeDt = clamp(dt, 0, 0.12);

    if (!isActive || this.muted) {
      this.stopSuspenseBed();
      this.heartbeatAccumulator = 0;
      return;
    }

    const ctx = this.getActiveContext();
    if (!ctx) {
      return;
    }

    const nodes = this.ensureSuspenseNodes(ctx);
    if (!nodes) {
      return;
    }

    const now = ctx.currentTime;
    this.suspenseRunning = true;

    try {
      // Swell winter shimmer drone smoothly with tension
      const bedGain = 0.01 + Math.pow(tension, 1.3) * 0.13;
      nodes.masterGain.gain.setTargetAtTime(bedGain, now, 0.09);

      // Brighten winter ice-shimmer filter as tension escalates
      const shimmerFreq = 1900 + tension * 2200;
      nodes.shimmerFilter.frequency.setTargetAtTime(shimmerFreq, now, 0.12);
      nodes.shimmerGain.gain.setTargetAtTime(0.045 + tension * 0.15, now, 0.12);

      // Slight eerie rising detune on upper register harmonic
      nodes.droneOscB.frequency.setTargetAtTime(880 + tension * 8.5, now, 0.15);

      // Heavy, pounding lub-dub heartbeat escalating dramatically past 0.55 toward 1.0
      if (tension > 0.08) {
        const highZone = tension > 0.55 ? (tension - 0.55) / 0.45 : 0;
        // ~64 BPM at low tension -> ~91 BPM at 0.55 -> ~118 BPM at near-stop peak!
        const beatInterval =
          tension <= 0.55
            ? 0.94 - (tension / 0.55) * 0.28
            : 0.66 - highZone * 0.155;
        this.heartbeatAccumulator += safeDt;
        if (this.heartbeatAccumulator >= beatInterval) {
          this.heartbeatAccumulator %= beatInterval;
          this.triggerHeartbeat(ctx, tension, beatInterval);
        }
      } else {
        this.heartbeatAccumulator = 0;
      }
    } catch {
      // Safe no-op
    }
  }

  public playFlybyWhoosh(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus || !this.pinkNoiseBuffer) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const dir = this.flybyDirection;
      this.flybyDirection *= -1;

      const noise = ctx.createBufferSource();
      noise.buffer = this.pinkNoiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.setValueAtTime(1.8, now);
      filter.frequency.setValueAtTime(210, now);
      filter.frequency.exponentialRampToValueAtTime(1420, now + 0.28);
      filter.frequency.exponentialRampToValueAtTime(240, now + 0.66);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.24, now + 0.24);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);

      const panner = this.createSafePanner(ctx, -0.72 * dir);
      if (panner) {
        panner.pan.linearRampToValueAtTime(0.72 * dir, now + 0.64);
        noise.connect(filter);
        filter.connect(gain);
        gain.connect(panner);
        panner.connect(this.sfxBus);
        if (this.reverbSend) {
          panner.connect(this.reverbSend);
        }
      } else {
        noise.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);
      }
      noise.start(now, Math.random() * 0.6, 0.74);

      // Subtle harmonic air body
      const wind = ctx.createOscillator();
      const windGain = ctx.createGain();
      wind.type = 'sine';
      wind.frequency.setValueAtTime(165, now);
      wind.frequency.exponentialRampToValueAtTime(295, now + 0.28);
      wind.frequency.exponentialRampToValueAtTime(130, now + 0.62);
      windGain.gain.setValueAtTime(0.0001, now);
      windGain.gain.linearRampToValueAtTime(0.055, now + 0.25);
      windGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.64);
      wind.connect(windGain);
      windGain.connect(this.sfxBus);
      wind.start(now);
      wind.stop(now + 0.66);
    } catch {
      // Safe no-op
    }
  }

  public playVictoryFanfare(): void {
    // Cut suspense bed dead on the moment of victory
    this.stopSuspenseBed();

    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Celebratory timpani & sub-bass punch
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(110, now);
      sub.frequency.exponentialRampToValueAtTime(55, now + 0.14);
      sub.frequency.exponentialRampToValueAtTime(36.71, now + 0.72); // D1
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.45, now + 0.018);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
      sub.connect(subGain);
      subGain.connect(this.sfxBus);
      sub.start(now);
      sub.stop(now + 0.9);

      // Cymbal shimmer crash
      if (this.whiteNoiseBuffer) {
        const crash = ctx.createBufferSource();
        crash.buffer = this.whiteNoiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(3800, now);
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.0001, now);
        cGain.gain.linearRampToValueAtTime(0.16, now + 0.02);
        cGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.25);
        crash.connect(hp);
        hp.connect(cGain);
        cGain.connect(this.sfxBus);
        if (this.reverbSend) {
          cGain.connect(this.reverbSend);
        }
        crash.start(now, 0.1, 1.3);
      }

      // 2. Warm Christmas Brass Fifths & Major-9th Fanfare (Key of D Major)
      // Step 1: D4 + A4 + D5
      this.playBrassChord(ctx, [293.66, 440.0, 587.33], now + 0.0, 0.24, 0.14);
      // Step 2: E4 + A4 + E5
      this.playBrassChord(ctx, [329.63, 440.0, 659.25], now + 0.21, 0.22, 0.14);
      // Step 3: F#4 + A4 + F#5
      this.playBrassChord(ctx, [369.99, 440.0, 739.99], now + 0.42, 0.24, 0.15);
      // Climax Chord: D3 + A3 + D4 + F#4 + A4 + C#5 + E5 (Lush Dmaj9)
      this.playBrassChord(
        ctx,
        [146.83, 220.0, 293.66, 369.99, 440.0, 554.37, 659.25],
        now + 0.66,
        1.85,
        0.13
      );

      // 3. Sparkling Glockenspiel Major-9th Arpeggio
      const glockNotes = [
        587.33, // D5
        739.99, // F#5
        880.0, // A5
        1108.73, // C#6
        1174.66, // D6
        1318.51, // E6
        1479.98, // F#6
        1760.0, // A6
      ];
      glockNotes.forEach((freq, i) => {
        const t = now + 0.08 + i * 0.095;
        this.playBellNote(ctx, freq, t, 1.15, 0.11, (i - 3.5) * 0.16);
      });

      // 4. Festive Sleigh-Bell Jingle Shakes
      const jingleTimes = [0.05, 0.26, 0.47, 0.7, 1.05, 1.38];
      for (const offset of jingleTimes) {
        this.playSleighBellBurst(ctx, now + offset, 0.09);
      }
    } catch {
      // Safe no-op
    }
  }

  public playFireworkLaunch(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const panVal = randomRange(-0.65, 0.65);
      const duration = randomRange(0.55, 0.82);
      const basePitch = randomRange(520, 720);
      const endPitch = basePitch * randomRange(3.1, 4.1);

      const panner = this.createSafePanner(ctx, panVal);
      const out: AudioNode = panner ?? this.sfxBus;
      if (panner) {
        panner.connect(this.sfxBus);
        if (this.reverbSend) {
          panner.connect(this.reverbSend);
        }
      }

      // Soft mortar launch pop
      const thump = ctx.createOscillator();
      const thumpGain = ctx.createGain();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(135, now);
      thump.frequency.exponentialRampToValueAtTime(46, now + 0.11);
      thumpGain.gain.setValueAtTime(0.0001, now);
      thumpGain.gain.linearRampToValueAtTime(0.18, now + 0.008);
      thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
      thump.connect(thumpGain);
      thumpGain.connect(out);
      thump.start(now);
      thump.stop(now + 0.14);

      // Rising rocket whistle ("fweeeee")
      const whistle = ctx.createOscillator();
      const wGain = ctx.createGain();
      whistle.type = 'sine';
      whistle.frequency.setValueAtTime(basePitch, now + 0.02);
      whistle.frequency.exponentialRampToValueAtTime(endPitch, now + duration);
      wGain.gain.setValueAtTime(0.0001, now + 0.02);
      wGain.gain.linearRampToValueAtTime(0.06, now + 0.12);
      wGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      whistle.connect(wGain);
      wGain.connect(out);
      whistle.start(now + 0.02);
      whistle.stop(now + duration + 0.02);

      // Filtered rocket tail hiss
      if (this.whiteNoiseBuffer) {
        const hiss = ctx.createBufferSource();
        hiss.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(5.5, now);
        bp.frequency.setValueAtTime(basePitch * 1.6, now);
        bp.frequency.exponentialRampToValueAtTime(endPitch * 1.4, now + duration);
        const hGain = ctx.createGain();
        hGain.gain.setValueAtTime(0.0001, now);
        hGain.gain.linearRampToValueAtTime(0.09, now + 0.08);
        hGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        hiss.connect(bp);
        bp.connect(hGain);
        hGain.connect(out);
        hiss.start(now, Math.random() * 0.9, duration + 0.04);
      }
    } catch {
      // Safe no-op
    }
  }

  public playFireworkExplosion(intensity = 1.0): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const amp = clamp(intensity, 0.35, 1.45);
      const centerPan = randomRange(-0.62, 0.62);

      const mainPanner = this.createSafePanner(ctx, centerPan);
      const out: AudioNode = mainPanner ?? this.sfxBus;
      if (mainPanner) {
        mainPanner.connect(this.sfxBus);
        if (this.reverbSend) {
          const revGain = ctx.createGain();
          revGain.gain.setValueAtTime(0.55, now);
          mainPanner.connect(revGain);
          revGain.connect(this.reverbSend);
        }
      }

      // 1. Deep reverberant sky BOOM (sub punch + filtered pink rumble)
      const boomOsc = ctx.createOscillator();
      const boomGain = ctx.createGain();
      boomOsc.type = 'sine';
      boomOsc.frequency.setValueAtTime(randomRange(84, 108), now);
      boomOsc.frequency.exponentialRampToValueAtTime(26, now + 0.52);
      boomGain.gain.setValueAtTime(0.0001, now);
      boomGain.gain.linearRampToValueAtTime(0.42 * amp, now + 0.012);
      boomGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
      boomOsc.connect(boomGain);
      boomGain.connect(out);
      boomOsc.start(now);
      boomOsc.stop(now + 0.66);

      if (this.pinkNoiseBuffer) {
        const rumble = ctx.createBufferSource();
        rumble.buffer = this.pinkNoiseBuffer;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(520 * amp, now);
        lp.frequency.exponentialRampToValueAtTime(75, now + 1.05);
        const rGain = ctx.createGain();
        rGain.gain.setValueAtTime(0.0001, now);
        rGain.gain.linearRampToValueAtTime(0.45 * amp, now + 0.015);
        rGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);
        rumble.connect(lp);
        lp.connect(rGain);
        rGain.connect(out);
        rumble.start(now, Math.random() * 0.6, 1.2);
      }

      // 2. Crisp initial shell burst crack
      if (this.whiteNoiseBuffer) {
        const crack = ctx.createBufferSource();
        crack.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1750, now);
        bp.Q.setValueAtTime(1.1, now);
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.28 * amp, now);
        cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
        crack.connect(bp);
        bp.connect(cGain);
        cGain.connect(out);
        crack.start(now, Math.random() * 1.1, 0.1);

        // 3. Multi-pop glittering winter sky crackle across stereo field
        const sparkleCount = Math.round(9 + amp * 6);
        for (let i = 0; i < sparkleCount; i++) {
          const delay = randomRange(0.11, 0.92);
          const popDur = randomRange(0.016, 0.038);
          const popSource = ctx.createBufferSource();
          popSource.buffer = this.whiteNoiseBuffer;

          const popFilter = ctx.createBiquadFilter();
          popFilter.type = 'bandpass';
          popFilter.frequency.setValueAtTime(randomRange(2900, 7600), now + delay);
          popFilter.Q.setValueAtTime(randomRange(2.2, 5.0), now + delay);

          const popGain = ctx.createGain();
          const popVol = randomRange(0.05, 0.16) * amp * (1 - delay * 0.55);
          popGain.gain.setValueAtTime(0.0001, now + delay);
          popGain.gain.linearRampToValueAtTime(popVol, now + delay + 0.003);
          popGain.gain.exponentialRampToValueAtTime(0.0001, now + delay + popDur);

          const popPan = this.createSafePanner(
            ctx,
            clamp(centerPan + randomRange(-0.55, 0.55), -0.92, 0.92)
          );
          popSource.connect(popFilter);
          popFilter.connect(popGain);
          if (popPan) {
            popGain.connect(popPan);
            popPan.connect(this.sfxBus);
          } else {
            popGain.connect(this.sfxBus);
          }
          popSource.start(now + delay, Math.random() * 1.5, popDur + 0.01);
        }
      }
    } catch {
      // Safe no-op
    }
  }

  public playGiftAnticipation(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // Trembling magical celesta chime riser while the 3D gift box shakes
      const riserNotes = [
        440.0, // A4
        493.88, // B4
        587.33, // D5
        659.25, // E5
        739.99, // F#5
        880.0, // A5
        987.77, // B5
        1174.66, // D6
        1318.51, // E6
      ];

      riserNotes.forEach((freq, idx) => {
        const t = now + idx * 0.115;
        const pan = ((idx % 2 === 0 ? -1 : 1) * (0.2 + idx * 0.05));
        this.playBellNote(ctx, freq, t, 0.52, 0.065 + idx * 0.008, clamp(pan, -0.7, 0.7));
      });

      // Shimmering rising stardust noise swell
      if (this.pinkNoiseBuffer) {
        const swell = ctx.createBufferSource();
        swell.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.6, now);
        bp.frequency.setValueAtTime(900, now);
        bp.frequency.exponentialRampToValueAtTime(4800, now + 1.18);

        const sGain = ctx.createGain();
        sGain.gain.setValueAtTime(0.0001, now);
        sGain.gain.linearRampToValueAtTime(0.14, now + 1.1);
        sGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.32);

        swell.connect(bp);
        bp.connect(sGain);
        sGain.connect(this.sfxBus);
        if (this.reverbSend) {
          sGain.connect(this.reverbSend);
        }
        swell.start(now, 0.2, 1.38);
      }

      // Warm trembling low anticipation pulse
      const pulseOsc = ctx.createOscillator();
      const pulseLfo = ctx.createOscillator();
      const pulseLfoGain = ctx.createGain();
      const pulseGain = ctx.createGain();

      pulseOsc.type = 'triangle';
      pulseOsc.frequency.setValueAtTime(146.83, now); // D3
      pulseOsc.frequency.linearRampToValueAtTime(220.0, now + 1.15); // A3

      pulseLfo.type = 'sine';
      pulseLfo.frequency.setValueAtTime(7.5, now);
      pulseLfo.frequency.linearRampToValueAtTime(14.5, now + 1.15);
      pulseLfoGain.gain.setValueAtTime(0.04, now);

      pulseGain.gain.setValueAtTime(0.0001, now);
      pulseGain.gain.linearRampToValueAtTime(0.11, now + 1.05);
      pulseGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.25);

      pulseLfo.connect(pulseLfoGain);
      pulseLfoGain.connect(pulseGain.gain);
      pulseOsc.connect(pulseGain);
      pulseGain.connect(this.sfxBus);

      pulseOsc.start(now);
      pulseLfo.start(now);
      pulseOsc.stop(now + 1.28);
      pulseLfo.stop(now + 1.28);
    } catch {
      // Safe no-op
    }
  }

  public playGiftOpen(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Festive ribbon snap & magical lid burst pop
      const pop = ctx.createOscillator();
      const popGain = ctx.createGain();
      pop.type = 'sine';
      pop.frequency.setValueAtTime(260, now);
      pop.frequency.exponentialRampToValueAtTime(58, now + 0.14);
      popGain.gain.setValueAtTime(0.0001, now);
      popGain.gain.linearRampToValueAtTime(0.36, now + 0.006);
      popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      pop.connect(popGain);
      popGain.connect(this.sfxBus);
      pop.start(now);
      pop.stop(now + 0.2);

      if (this.whiteNoiseBuffer) {
        const snap = ctx.createBufferSource();
        snap.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2200, now);
        bp.Q.setValueAtTime(1.8, now);
        const sGain = ctx.createGain();
        sGain.gain.setValueAtTime(0.24, now);
        sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
        snap.connect(bp);
        bp.connect(sGain);
        sGain.connect(this.sfxBus);
        snap.start(now, 0.3, 0.08);
      }

      // 2. Lush Celestial Harp Glissando (D Major 9th ascending cascade)
      const harpScale = [
        293.66, // D4
        329.63, // E4
        369.99, // F#4
        440.0, // A4
        493.88, // B4
        587.33, // D5
        659.25, // E5
        739.99, // F#5
        880.0, // A5
        987.77, // B5
        1108.73, // C#6
        1174.66, // D6
        1318.51, // E6
        1479.98, // F#6
      ];

      harpScale.forEach((freq, idx) => {
        const t = now + 0.04 + idx * 0.048;
        const pan = -0.65 + (idx / (harpScale.length - 1)) * 1.3;
        this.playHarpPluck(ctx, freq, t, 1.35, 0.105, pan);
      });

      // 3. Radiant Celebratory Christmas Bell Chord + Sleigh Bells
      const chordTime = now + 0.56;
      const bellChord = [587.33, 739.99, 880.0, 1174.66, 1318.51];
      bellChord.forEach((freq, idx) => {
        const pan = (idx - 2) * 0.28;
        this.playBellNote(ctx, freq, chordTime + idx * 0.018, 2.2, 0.1, pan);
      });

      this.playSleighBellBurst(ctx, chordTime, 0.11);
      this.playSleighBellBurst(ctx, chordTime + 0.32, 0.08);
    } catch {
      // Safe no-op
    }
  }

  public playDerailWobble(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Accelerating metallic bearing clanks & loose brass axle rattle (~1.08s)
      const clankOffsets = [0.0, 0.17, 0.32, 0.46, 0.59, 0.71, 0.82, 0.92, 1.01];
      clankOffsets.forEach((offset, idx) => {
        const t = now + offset;
        const prog = idx / (clankOffsets.length - 1);
        const vol = 0.085 + prog * 0.12;
        const baseFreq = 760 + (idx % 3) * 145 + randomRange(-35, 35);

        [1, 1.58, 2.68].forEach((mult, pIdx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = pIdx === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(baseFreq * mult, t);
          osc.frequency.exponentialRampToValueAtTime(baseFreq * mult * 0.86, t + 0.075);
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(vol * (pIdx === 0 ? 1 : 0.42), t + 0.003);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
          osc.connect(gain);
          gain.connect(this.sfxBus!);
          osc.start(t);
          osc.stop(t + 0.095);
        });

        if (this.whiteNoiseBuffer) {
          const clink = ctx.createBufferSource();
          clink.buffer = this.whiteNoiseBuffer;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(3100 + prog * 1100, t);
          bp.Q.setValueAtTime(3.8, t);
          const nGain = ctx.createGain();
          nGain.gain.setValueAtTime(vol * 0.75, t);
          nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
          clink.connect(bp);
          bp.connect(nGain);
          nGain.connect(this.sfxBus!);
          clink.start(t, Math.random() * 1.1, 0.04);
        }
      });

      // 2. Creaking wood & brass wobble groan with accelerating pitch warble
      const groan = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const bp = ctx.createBiquadFilter();
      const gGain = ctx.createGain();

      groan.type = 'sawtooth';
      groan.frequency.setValueAtTime(126, now);
      groan.frequency.linearRampToValueAtTime(98, now + 1.05);

      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(6.5, now);
      lfo.frequency.linearRampToValueAtTime(16.0, now + 1.05);
      lfoGain.gain.setValueAtTime(22, now);

      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(420, now);
      bp.frequency.linearRampToValueAtTime(640, now + 1.05);
      bp.Q.setValueAtTime(4.8, now);

      gGain.gain.setValueAtTime(0.0001, now);
      gGain.gain.linearRampToValueAtTime(0.18, now + 0.12);
      gGain.gain.linearRampToValueAtTime(0.24, now + 0.96);
      gGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.12);

      lfo.connect(lfoGain);
      lfoGain.connect(groan.frequency);
      groan.connect(bp);
      bp.connect(gGain);
      gGain.connect(this.sfxBus);

      groan.start(now);
      lfo.start(now);
      groan.stop(now + 1.15);
      lfo.stop(now + 1.15);
    } catch {
      // Safe no-op
    }
  }

  public playDerailDetach(): void {
    // End tension drone immediately as comedic derailment begins
    this.stopSuspenseBed();

    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Loud mechanical KRAK-POP!
      const popSub = ctx.createOscillator();
      const popGain = ctx.createGain();
      popSub.type = 'sine';
      popSub.frequency.setValueAtTime(195, now);
      popSub.frequency.exponentialRampToValueAtTime(42, now + 0.14);
      popGain.gain.setValueAtTime(0.0001, now);
      popGain.gain.linearRampToValueAtTime(0.46, now + 0.005);
      popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
      popSub.connect(popGain);
      popGain.connect(this.sfxBus);
      popSub.start(now);
      popSub.stop(now + 0.19);

      const snapWood = ctx.createOscillator();
      const snapGain = ctx.createGain();
      snapWood.type = 'triangle';
      snapWood.frequency.setValueAtTime(1060, now);
      snapWood.frequency.exponentialRampToValueAtTime(220, now + 0.055);
      snapGain.gain.setValueAtTime(0.0001, now);
      snapGain.gain.linearRampToValueAtTime(0.38, now + 0.002);
      snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
      snapWood.connect(snapGain);
      snapGain.connect(this.sfxBus);
      snapWood.start(now);
      snapWood.stop(now + 0.075);

      if (this.whiteNoiseBuffer) {
        const crack = ctx.createBufferSource();
        crack.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2050, now);
        bp.Q.setValueAtTime(1.4, now);
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.44, now);
        cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.062);
        crack.connect(bp);
        bp.connect(cGain);
        cGain.connect(this.sfxBus);
        if (this.reverbSend) {
          cGain.connect(this.reverbSend);
        }
        crack.start(now, Math.random() * 1.1, 0.075);
      }

      // 2. Comedic twangy metallic spring BOING / PING!
      const boingStart = now + 0.025;
      const boingOsc = ctx.createOscillator();
      const boingLfo = ctx.createOscillator();
      const boingLfoGain = ctx.createGain();
      const boingGain = ctx.createGain();

      boingOsc.type = 'triangle';
      boingOsc.frequency.setValueAtTime(195, boingStart);
      boingOsc.frequency.exponentialRampToValueAtTime(540, boingStart + 0.16);
      boingOsc.frequency.exponentialRampToValueAtTime(310, boingStart + 0.62);

      boingLfo.type = 'sine';
      boingLfo.frequency.setValueAtTime(24, boingStart);
      boingLfo.frequency.linearRampToValueAtTime(14, boingStart + 0.62);
      boingLfoGain.gain.setValueAtTime(95, boingStart);
      boingLfoGain.gain.exponentialRampToValueAtTime(8, boingStart + 0.62);

      boingGain.gain.setValueAtTime(0.0001, boingStart);
      boingGain.gain.linearRampToValueAtTime(0.26, boingStart + 0.02);
      boingGain.gain.exponentialRampToValueAtTime(0.0001, boingStart + 0.66);

      boingLfo.connect(boingLfoGain);
      boingLfoGain.connect(boingOsc.frequency);
      boingOsc.connect(boingGain);
      boingGain.connect(this.sfxBus);
      if (this.reverbSend) {
        boingGain.connect(this.reverbSend);
      }

      boingOsc.start(boingStart);
      boingLfo.start(boingStart);
      boingOsc.stop(boingStart + 0.68);
      boingLfo.stop(boingStart + 0.68);

      // Crisp flying brass pin PING!
      this.playBellNote(ctx, 2780, now + 0.015, 0.48, 0.11, randomRange(-0.35, 0.35));
    } catch {
      // Safe no-op
    }
  }

  public playDerailBounce(intensity = 1.0): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const amp = clamp(intensity, 0.3, 1.4);

      // 1. Heavy hollow wooden/brass drum BONK-THUD
      const subThud = ctx.createOscillator();
      const subGain = ctx.createGain();
      subThud.type = 'sine';
      subThud.frequency.setValueAtTime(88, now);
      subThud.frequency.exponentialRampToValueAtTime(30, now + 0.26);
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.48 * amp, now + 0.008);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
      subThud.connect(subGain);
      subGain.connect(this.sfxBus);
      subThud.start(now);
      subThud.stop(now + 0.32);

      const bonk = ctx.createOscillator();
      const bonkLp = ctx.createBiquadFilter();
      const bonkGain = ctx.createGain();
      bonk.type = 'triangle';
      bonk.frequency.setValueAtTime(175 + randomRange(-12, 12), now);
      bonk.frequency.exponentialRampToValueAtTime(64, now + 0.16);
      bonkLp.type = 'lowpass';
      bonkLp.frequency.setValueAtTime(540, now);
      bonkGain.gain.setValueAtTime(0.0001, now);
      bonkGain.gain.linearRampToValueAtTime(0.36 * amp, now + 0.006);
      bonkGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
      bonk.connect(bonkLp);
      bonkLp.connect(bonkGain);
      bonkGain.connect(this.sfxBus);
      if (this.reverbSend) {
        bonkGain.connect(this.reverbSend);
      }
      bonk.start(now);
      bonk.stop(now + 0.21);

      // 2. Brass rim rattle on impact
      [1580, 2420].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * randomRange(0.95, 1.05), now + idx * 0.014);
        g.gain.setValueAtTime(0.0001, now + idx * 0.014);
        g.gain.linearRampToValueAtTime(0.075 * amp, now + idx * 0.014 + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
        osc.connect(g);
        g.connect(this.sfxBus!);
        osc.start(now + idx * 0.014);
        osc.stop(now + 0.18);
      });

      // 3. Stage floor rolling wood rumble
      if (this.pinkNoiseBuffer) {
        const roll = ctx.createBufferSource();
        roll.buffer = this.pinkNoiseBuffer;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(340, now);
        lp.frequency.exponentialRampToValueAtTime(150, now + 0.48);
        const rGain = ctx.createGain();
        rGain.gain.setValueAtTime(0.0001, now);
        rGain.gain.linearRampToValueAtTime(0.24 * amp, now + 0.025);
        rGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
        roll.connect(lp);
        lp.connect(rGain);
        rGain.connect(this.sfxBus);
        roll.start(now, Math.random() * 0.7, 0.54);
      }
    } catch {
      // Safe no-op
    }
  }

  public playDerailCrash(): void {
    this.stopSuspenseBed();

    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Heavy snow-bank impact thud + powdery crash puff
      const impact = ctx.createOscillator();
      const impGain = ctx.createGain();
      impact.type = 'sine';
      impact.frequency.setValueAtTime(98, now);
      impact.frequency.exponentialRampToValueAtTime(26, now + 0.36);
      impGain.gain.setValueAtTime(0.0001, now);
      impGain.gain.linearRampToValueAtTime(0.5, now + 0.01);
      impGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
      impact.connect(impGain);
      impGain.connect(this.sfxBus);
      impact.start(now);
      impact.stop(now + 0.42);

      if (this.pinkNoiseBuffer) {
        const snowPuff = ctx.createBufferSource();
        snowPuff.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(0.9, now);
        bp.frequency.setValueAtTime(1250, now);
        bp.frequency.exponentialRampToValueAtTime(380, now + 0.34);
        const sGain = ctx.createGain();
        sGain.gain.setValueAtTime(0.0001, now);
        sGain.gain.linearRampToValueAtTime(0.32, now + 0.018);
        sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
        snowPuff.connect(bp);
        bp.connect(sGain);
        sGain.connect(this.sfxBus);
        if (this.reverbSend) {
          sGain.connect(this.reverbSend);
        }
        snowPuff.start(now, 0.2, 0.42);
      }

      // Clattering rim/peg tumble across stereo field
      const clatterDelays = [0.0, 0.05, 0.11, 0.18, 0.26];
      clatterDelays.forEach((delay, idx) => {
        const t = now + delay;
        const pan = -0.5 + idx * 0.25;
        const freq = 1150 + idx * 360 + randomRange(-80, 80);
        this.playBellNote(ctx, freq, t, 0.14, 0.09 * (1 - idx * 0.12), pan);
      });

      // 2. Playful comedic brass trombone descending stinger ("wah-wah-wah-waaaah!")
      const wahNotes: Array<{ start: number; dur: number; freq: number; droop: boolean }> = [
        { start: 0.22, dur: 0.23, freq: 293.66, droop: false }, // D4
        { start: 0.48, dur: 0.23, freq: 277.18, droop: false }, // C#4
        { start: 0.74, dur: 0.23, freq: 261.63, droop: false }, // C4
        { start: 1.0, dur: 0.62, freq: 246.94, droop: true }, // B3 -> comedic sag!
      ];

      wahNotes.forEach((n) => {
        const t = now + n.start;
        const oscA = ctx.createOscillator();
        const oscB = ctx.createOscillator();
        const wahFilter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        oscA.type = 'sawtooth';
        oscB.type = 'sawtooth';
        oscA.frequency.setValueAtTime(n.freq, t);
        oscB.frequency.setValueAtTime(n.freq * 1.004, t);

        if (n.droop) {
          oscA.frequency.setValueAtTime(n.freq, t + 0.14);
          oscA.frequency.exponentialRampToValueAtTime(n.freq * 0.915, t + n.dur);
          oscB.frequency.setValueAtTime(n.freq * 1.004, t + 0.14);
          oscB.frequency.exponentialRampToValueAtTime(n.freq * 0.919, t + n.dur);

          const vib = ctx.createOscillator();
          const vibGain = ctx.createGain();
          vib.type = 'sine';
          vib.frequency.setValueAtTime(5.6, t);
          vibGain.gain.setValueAtTime(4.8, t);
          vib.connect(vibGain);
          vibGain.connect(oscA.frequency);
          vibGain.connect(oscB.frequency);
          vib.start(t);
          vib.stop(t + n.dur + 0.04);
        }

        // Mute-trombone vocal "wah" filter sweep
        wahFilter.type = 'bandpass';
        wahFilter.Q.setValueAtTime(2.6, t);
        wahFilter.frequency.setValueAtTime(520, t);
        wahFilter.frequency.exponentialRampToValueAtTime(1480, t + 0.065);
        wahFilter.frequency.exponentialRampToValueAtTime(560, t + n.dur);

        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.24, t + 0.03);
        gain.gain.setValueAtTime(0.2, t + n.dur * 0.72);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);

        oscA.connect(wahFilter);
        oscB.connect(wahFilter);
        wahFilter.connect(gain);
        gain.connect(this.sfxBus!);
        if (this.reverbSend) {
          gain.connect(this.reverbSend);
        }

        oscA.start(t);
        oscB.start(t);
        oscA.stop(t + n.dur + 0.04);
        oscB.stop(t + n.dur + 0.04);
      });

      // Tiny cheeky sleigh-bell shake on the final beat
      this.playSleighBellBurst(ctx, now + 1.32, 0.065);
    } catch {
      // Safe no-op
    }
  }

  public playDerailRecover(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Shimmering upward celesta & harp levitation arpeggio
      const liftNotes = [
        293.66, // D4
        369.99, // F#4
        440.0, // A4
        493.88, // B4
        587.33, // D5
        659.25, // E5
        739.99, // F#5
        880.0, // A5
        987.77, // B5
        1108.73, // C#6
        1174.66, // D6
        1479.98, // F#6
      ];

      liftNotes.forEach((freq, idx) => {
        const t = now + idx * 0.082;
        const pan = -0.58 + (idx / (liftNotes.length - 1)) * 1.16;
        this.playHarpPluck(ctx, freq, t, 0.95, 0.095, pan);
        if (idx % 2 === 1) {
          this.playBellNote(ctx, freq * 2, t + 0.012, 0.65, 0.055, pan);
        }
      });

      // 2. Smooth ethereal upward levitation hum + stardust air shimmer
      const humA = ctx.createOscillator();
      const humB = ctx.createOscillator();
      const humGain = ctx.createGain();
      humA.type = 'sine';
      humB.type = 'sine';
      humA.frequency.setValueAtTime(293.66, now);
      humA.frequency.exponentialRampToValueAtTime(587.33, now + 1.25);
      humB.frequency.setValueAtTime(440.0, now);
      humB.frequency.exponentialRampToValueAtTime(880.0, now + 1.25);

      humGain.gain.setValueAtTime(0.0001, now);
      humGain.gain.linearRampToValueAtTime(0.085, now + 0.45);
      humGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.38);

      humA.connect(humGain);
      humB.connect(humGain);
      humGain.connect(this.sfxBus);
      if (this.reverbSend) {
        humGain.connect(this.reverbSend);
      }
      humA.start(now);
      humB.start(now);
      humA.stop(now + 1.42);
      humB.stop(now + 1.42);

      if (this.pinkNoiseBuffer) {
        const dust = ctx.createBufferSource();
        dust.buffer = this.pinkNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(3.0, now);
        bp.frequency.setValueAtTime(1600, now);
        bp.frequency.exponentialRampToValueAtTime(5200, now + 1.25);
        const dGain = ctx.createGain();
        dGain.gain.setValueAtTime(0.0001, now);
        dGain.gain.linearRampToValueAtTime(0.11, now + 0.6);
        dGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);
        dust.connect(bp);
        bp.connect(dGain);
        dGain.connect(this.sfxBus);
        if (this.reverbSend) {
          dGain.connect(this.reverbSend);
        }
        dust.start(now, 0.3, 1.4);
      }
    } catch {
      // Safe no-op
    }
  }

  public playDerailLock(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;

      // 1. Crisp mechanical KLIK (t=0) + solid seated CLUNK (t=0.065s)
      const klik = ctx.createOscillator();
      const klikGain = ctx.createGain();
      klik.type = 'triangle';
      klik.frequency.setValueAtTime(1920, now);
      klik.frequency.exponentialRampToValueAtTime(640, now + 0.032);
      klikGain.gain.setValueAtTime(0.0001, now);
      klikGain.gain.linearRampToValueAtTime(0.28, now + 0.002);
      klikGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
      klik.connect(klikGain);
      klikGain.connect(this.sfxBus);
      klik.start(now);
      klik.stop(now + 0.048);

      const clunkTime = now + 0.065;
      const clunkSub = ctx.createOscillator();
      const clunkGain = ctx.createGain();
      clunkSub.type = 'sine';
      clunkSub.frequency.setValueAtTime(152, clunkTime);
      clunkSub.frequency.exponentialRampToValueAtTime(48, clunkTime + 0.14);
      clunkGain.gain.setValueAtTime(0.0001, clunkTime);
      clunkGain.gain.linearRampToValueAtTime(0.42, clunkTime + 0.006);
      clunkGain.gain.exponentialRampToValueAtTime(0.0001, clunkTime + 0.18);
      clunkSub.connect(clunkGain);
      clunkGain.connect(this.sfxBus);
      clunkSub.start(clunkTime);
      clunkSub.stop(clunkTime + 0.2);

      if (this.whiteNoiseBuffer) {
        const latch = ctx.createBufferSource();
        latch.buffer = this.whiteNoiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2600, now);
        bp.Q.setValueAtTime(2.6, now);
        const lGain = ctx.createGain();
        lGain.gain.setValueAtTime(0.24, now);
        lGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);
        latch.connect(bp);
        bp.connect(lGain);
        lGain.connect(this.sfxBus);
        latch.start(now, 0.5, 0.035);
      }

      // 2. Reassuring bright golden Christmas bell chord
      const bellTime = now + 0.085;
      const lockChord = [587.33, 739.99, 880.0, 1174.66, 1318.51];
      lockChord.forEach((freq, idx) => {
        this.playBellNote(ctx, freq, bellTime + idx * 0.02, 1.05, 0.1, (idx - 2) * 0.24);
      });
      this.playSleighBellBurst(ctx, bellTime + 0.04, 0.085);
    } catch {
      // Safe no-op
    }
  }

  public playElfPeek(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.02;

      // 1. Cute shy two-tone curious elf chirp ("oeh-huh?!")
      const syllables: Array<{
        offset: number;
        dur: number;
        fStart: number;
        fEnd: number;
        formant: number;
        vol: number;
      }> = [
        { offset: 0.0, dur: 0.11, fStart: 640, fEnd: 780, formant: 1480, vol: 0.13 },
        { offset: 0.135, dur: 0.17, fStart: 760, fEnd: 1260, formant: 1850, vol: 0.15 },
      ];

      for (const s of syllables) {
        const start = now + s.offset;
        const osc = ctx.createOscillator();
        const over = ctx.createOscillator();
        const bp = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        over.type = 'sine';
        osc.frequency.setValueAtTime(s.fStart, start);
        osc.frequency.exponentialRampToValueAtTime(s.fEnd, start + s.dur);
        over.frequency.setValueAtTime(s.fStart * 2, start);
        over.frequency.exponentialRampToValueAtTime(s.fEnd * 2, start + s.dur);

        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(s.formant, start);
        bp.Q.setValueAtTime(1.8, start);

        const overGain = ctx.createGain();
        overGain.gain.setValueAtTime(0.26, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(s.vol, start + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + s.dur);

        osc.connect(bp);
        over.connect(overGain);
        overGain.connect(bp);
        bp.connect(gain);
        gain.connect(this.sfxBus);
        if (this.reverbSend) {
          gain.connect(this.reverbSend);
        }

        osc.start(start);
        over.start(start);
        osc.stop(start + s.dur + 0.02);
        over.stop(start + s.dur + 0.02);
      }

      // 2. Soft tiptoe sleigh-bell sparkle
      if (this.whiteNoiseBuffer) {
        [0.03, 0.24].forEach((offset, idx) => {
          const start = now + offset;
          const dur = 0.16;
          const noise = ctx.createBufferSource();
          noise.buffer = this.whiteNoiseBuffer!;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(7000 + idx * 550, start);
          bp.Q.setValueAtTime(3.0, start);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, start);
          g.gain.linearRampToValueAtTime(0.048, start + 0.024);
          g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
          noise.connect(bp);
          bp.connect(g);
          g.connect(this.sfxBus!);
          if (this.reverbSend) {
            g.connect(this.reverbSend);
          }
          noise.start(start, 0.15 + idx * 0.4, dur + 0.02);
        });
      }
    } catch {
      // Safe no-op
    }
  }

  public playElfChatter(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.02;

      // Playful rapid-fire animated elf discussion across 3 cute elf voices (~1.4s)
      const chatterScript: Array<{
        t: number;
        dur: number;
        f1: number;
        f2: number;
        formant: number;
        pan: number;
        vol: number;
      }> = [
        { t: 0.0, dur: 0.085, f1: 630, f2: 740, formant: 1450, pan: -0.35, vol: 0.12 },
        { t: 0.1, dur: 0.07, f1: 720, f2: 660, formant: 1620, pan: -0.35, vol: 0.11 },
        { t: 0.19, dur: 0.105, f1: 680, f2: 880, formant: 1750, pan: -0.32, vol: 0.13 },
        { t: 0.34, dur: 0.08, f1: 860, f2: 1020, formant: 2100, pan: 0.36, vol: 0.12 },
        { t: 0.44, dur: 0.075, f1: 980, f2: 840, formant: 1920, pan: 0.36, vol: 0.11 },
        { t: 0.54, dur: 0.095, f1: 890, f2: 1120, formant: 2200, pan: 0.34, vol: 0.13 },
        { t: 0.69, dur: 0.08, f1: 760, f2: 860, formant: 1680, pan: 0.02, vol: 0.12 },
        { t: 0.79, dur: 0.07, f1: 830, f2: 740, formant: 1580, pan: 0.02, vol: 0.11 },
        { t: 0.89, dur: 0.09, f1: 780, f2: 960, formant: 1900, pan: -0.25, vol: 0.12 },
        { t: 1.02, dur: 0.08, f1: 940, f2: 1080, formant: 2150, pan: 0.3, vol: 0.12 },
        { t: 1.14, dur: 0.13, f1: 700, f2: 920, formant: 1780, pan: -0.05, vol: 0.135 },
      ];

      for (const syl of chatterScript) {
        const start = now + syl.t;
        const osc = ctx.createOscillator();
        const bp = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(syl.f1, start);
        osc.frequency.exponentialRampToValueAtTime(syl.f2, start + syl.dur);

        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(syl.formant, start);
        bp.Q.setValueAtTime(2.3, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(syl.vol, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + syl.dur);

        const panner = this.createSafePanner(ctx, syl.pan);
        osc.connect(bp);
        bp.connect(gain);
        if (panner) {
          gain.connect(panner);
          panner.connect(this.sfxBus);
          if (this.reverbSend) {
            panner.connect(this.reverbSend);
          }
        } else {
          gain.connect(this.sfxBus);
        }

        osc.start(start);
        osc.stop(start + syl.dur + 0.02);
      }
    } catch {
      // Safe no-op
    }
  }

  public playElfLightbulb(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.015;

      // Crisp classic cartoon eureka "DING!" (C6 -> G6 sparkling chime)
      this.playBellNote(ctx, 1046.5, now, 0.45, 0.11, -0.12);
      this.playBellNote(ctx, 1567.98, now + 0.055, 1.05, 0.16, 0.12);

      // Subtle crystalline sparkle overtone
      const sparkle = ctx.createOscillator();
      const sGain = ctx.createGain();
      sparkle.type = 'sine';
      sparkle.frequency.setValueAtTime(3135.96, now + 0.06);
      sGain.gain.setValueAtTime(0.0001, now + 0.06);
      sGain.gain.linearRampToValueAtTime(0.055, now + 0.072);
      sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
      sparkle.connect(sGain);
      sGain.connect(this.sfxBus);
      if (this.reverbSend) {
        sGain.connect(this.reverbSend);
      }
      sparkle.start(now + 0.06);
      sparkle.stop(now + 0.65);
    } catch {
      // Safe no-op
    }
  }

  public playElfRepairTap(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const jitter = randomRange(0.95, 1.06);

      // 1. Comic wooden repair mallet TONK
      const mallet = ctx.createOscillator();
      const mGain = ctx.createGain();
      mallet.type = 'triangle';
      mallet.frequency.setValueAtTime(470 * jitter, now);
      mallet.frequency.exponentialRampToValueAtTime(190 * jitter, now + 0.075);
      mGain.gain.setValueAtTime(0.0001, now);
      mGain.gain.linearRampToValueAtTime(0.32, now + 0.005);
      mGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
      mallet.connect(mGain);
      mGain.connect(this.sfxBus);
      if (this.reverbSend) {
        mGain.connect(this.reverbSend);
      }
      mallet.start(now);
      mallet.stop(now + 0.115);

      const knockBody = ctx.createOscillator();
      const kbGain = ctx.createGain();
      knockBody.type = 'sine';
      knockBody.frequency.setValueAtTime(310 * jitter, now);
      knockBody.frequency.exponentialRampToValueAtTime(135, now + 0.09);
      kbGain.gain.setValueAtTime(0.0001, now);
      kbGain.gain.linearRampToValueAtTime(0.24, now + 0.006);
      kbGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      knockBody.connect(kbGain);
      kbGain.connect(this.sfxBus);
      knockBody.start(now);
      knockBody.stop(now + 0.125);

      // 2. Metallic golden wrench CLINK-RATCHET triple click
      const ratchetFreqs = [2260, 2640, 3140];
      ratchetFreqs.forEach((freq, idx) => {
        const start = now + 0.05 + idx * 0.032;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * jitter, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(0.085 - idx * 0.012, start + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.085);
        osc.connect(g);
        g.connect(this.sfxBus!);
        if (this.reverbSend) {
          g.connect(this.reverbSend);
        }
        osc.start(start);
        osc.stop(start + 0.095);
      });
    } catch {
      // Safe no-op
    }
  }

  public playElfHeave(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.02;

      // Playful 3-beat rhythmic elf effort ("hup... hup... HUP!")
      const beats: Array<{
        offset: number;
        dur: number;
        fStart: number;
        fPeak: number;
        fEnd: number;
        vol: number;
        finalLift: boolean;
      }> = [
        { offset: 0.0, dur: 0.15, fStart: 440, fPeak: 540, fEnd: 410, vol: 0.14, finalLift: false },
        { offset: 0.36, dur: 0.15, fStart: 510, fPeak: 630, fEnd: 480, vol: 0.16, finalLift: false },
        { offset: 0.72, dur: 0.24, fStart: 580, fPeak: 880, fEnd: 790, vol: 0.19, finalLift: true },
      ];

      for (const b of beats) {
        const start = now + b.offset;
        const osc = ctx.createOscillator();
        const bp = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(b.fStart, start);
        osc.frequency.exponentialRampToValueAtTime(b.fPeak, start + b.dur * 0.55);
        osc.frequency.exponentialRampToValueAtTime(b.fEnd, start + b.dur);

        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(b.finalLift ? 1650 : 1220, start);
        bp.Q.setValueAtTime(1.9, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(b.vol, start + 0.016);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + b.dur);

        osc.connect(bp);
        bp.connect(gain);
        gain.connect(this.sfxBus);
        if (this.reverbSend) {
          gain.connect(this.reverbSend);
        }
        osc.start(start);
        osc.stop(start + b.dur + 0.02);

        // Soft rhythmic foot-brace thump on each beat
        const thump = ctx.createOscillator();
        const tGain = ctx.createGain();
        thump.type = 'sine';
        thump.frequency.setValueAtTime(b.finalLift ? 130 : 105, start);
        thump.frequency.exponentialRampToValueAtTime(52, start + 0.09);
        tGain.gain.setValueAtTime(0.0001, start);
        tGain.gain.linearRampToValueAtTime(b.finalLift ? 0.2 : 0.12, start + 0.01);
        tGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.11);
        thump.connect(tGain);
        tGain.connect(this.sfxBus);
        thump.start(start);
        thump.stop(start + 0.12);

        if (b.finalLift) {
          this.playBellNote(ctx, 880, start + 0.08, 0.45, 0.075, -0.2);
          this.playBellNote(ctx, 1174.66, start + 0.14, 0.55, 0.085, 0.2);
        }
      }
    } catch {
      // Safe no-op
    }
  }

  public playElfCheer(): void {
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.02;

      // 1. Joyous tiny high-pitched elf "Jeeej!" triad voices sweeping upward
      const cheerVoices = [
        { f1: 680, f2: 1174.66, pan: -0.32, offset: 0.0 },
        { f1: 820, f2: 1479.98, pan: 0.0, offset: 0.03 },
        { f1: 960, f2: 1760.0, pan: 0.32, offset: 0.055 },
      ];

      for (const v of cheerVoices) {
        const start = now + v.offset;
        const dur = 0.34;
        const osc = ctx.createOscillator();
        const bp = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(v.f1, start);
        osc.frequency.exponentialRampToValueAtTime(v.f2, start + 0.16);
        osc.frequency.setValueAtTime(v.f2, start + dur);

        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2150, start);
        bp.Q.setValueAtTime(1.7, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

        const pan = this.createSafePanner(ctx, v.pan);
        osc.connect(bp);
        bp.connect(gain);
        if (pan) {
          gain.connect(pan);
          pan.connect(this.sfxBus);
          if (this.reverbSend) {
            pan.connect(this.reverbSend);
          }
        } else {
          gain.connect(this.sfxBus);
        }
        osc.start(start);
        osc.stop(start + dur + 0.02);
      }

      // 2. Ascending bright festive chime fanfare (D6 -> F#6 -> A6 -> D7)
      const cheerBells = [1174.66, 1479.98, 1760.0, 2349.32];
      cheerBells.forEach((freq, idx) => {
        const t = now + 0.04 + idx * 0.068;
        this.playBellNote(ctx, freq, t, 0.85, 0.095, (idx - 1.5) * 0.28);
      });

      // 3. Happy rounded sleigh-bell jingle
      if (this.whiteNoiseBuffer) {
        [0.08, 0.28].forEach((offset, idx) => {
          const start = now + offset;
          const dur = 0.22;
          const noise = ctx.createBufferSource();
          noise.buffer = this.whiteNoiseBuffer!;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(7200 + idx * 450, start);
          bp.Q.setValueAtTime(2.6, start);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, start);
          g.gain.linearRampToValueAtTime(0.065, start + 0.028);
          g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
          noise.connect(bp);
          bp.connect(g);
          g.connect(this.sfxBus!);
          if (this.reverbSend) {
            g.connect(this.reverbSend);
          }
          noise.start(start, 0.25 + idx * 0.3, dur + 0.02);
        });
      }
    } catch {
      // Safe no-op
    }
  }

  public stopElfCallAudio(): void {
    this.elfCallSessionId++;
    const bus = this.elfCallBus;
    const nodes = this.elfCallNodes;
    this.elfCallBus = null;
    this.elfCallNodes = [];

    if (!this.ctx) {
      return;
    }

    const now = this.ctx.currentTime;
    const stopAt = now + 0.045;

    if (bus) {
      try {
        bus.gain.cancelScheduledValues(now);
        const currentGain = Math.max(0.0001, bus.gain.value);
        bus.gain.setValueAtTime(currentGain, now);
        bus.gain.linearRampToValueAtTime(0.0001, now + 0.04);
      } catch {
        // Safe no-op
      }
    }

    for (const node of nodes) {
      try {
        node.stop(stopAt);
      } catch {
        // Already stopped or expired
      }
    }
  }

  private startElfCallSession(ctx: AudioContext, withReverb = false): {
    sessionId: number;
    bus: GainNode;
    nodes: AudioScheduledSourceNode[];
  } {
    this.stopElfCallAudio();
    const sessionId = ++this.elfCallSessionId;
    const now = ctx.currentTime;
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0.0001, now);
    bus.gain.linearRampToValueAtTime(1.0, now + 0.02);
    bus.connect(this.sfxBus!);

    if (withReverb && this.reverbSend) {
      const revSend = ctx.createGain();
      revSend.gain.setValueAtTime(0.28, now);
      bus.connect(revSend);
      revSend.connect(this.reverbSend);
    }

    const nodes: AudioScheduledSourceNode[] = [];
    this.elfCallBus = bus;
    this.elfCallNodes = nodes;
    return { sessionId, bus, nodes };
  }

  private runWithActiveElfCallContext(
    callback: (ctx: AudioContext, sessionId: number) => void
  ): void {
    if (this.disposed || this.muted) {
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx || ctx.state === 'closed' || !this.sfxBus) {
      return;
    }
    const pendingSession = this.elfCallSessionId + 1;
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (
            this.elfCallSessionId + 1 !== pendingSession ||
            this.disposed ||
            this.muted ||
            ctx.state !== 'running'
          ) {
            return;
          }
          callback(ctx, pendingSession);
        })
        .catch(() => {
          // Safe no-op if browser blocks autoplay
        });
      return;
    }
    callback(ctx, pendingSession);
  }

  public playPhoneDial(durationSec = 2.2): void {
    this.stopElfCallAudio();
    this.runWithActiveElfCallContext((ctx) => {
      try {
        const { bus, nodes } = this.startElfCallSession(ctx, false);
        const t0 = ctx.currentTime + 0.03;
        const dur = clamp(durationSec, 1.0, 5.0);
        const scale = dur / 2.2;

        // North Pole helpdesk 7-digit DTMF keypad sequence (authentic ITU-T dual-tone pairs)
        const dtmfDigits: Array<{ low: number; high: number; offset: number }> = [
          { low: 697, high: 1209, offset: 0.06 }, // 1
          { low: 697, high: 1336, offset: 0.29 }, // 2
          { low: 770, high: 1336, offset: 0.52 }, // 5
          { low: 852, high: 1336, offset: 0.78 }, // 8
          { low: 941, high: 1336, offset: 1.02 }, // 0
          { low: 852, high: 1477, offset: 1.26 }, // 9
          { low: 770, high: 1209, offset: 1.5 }, // 4
        ];

        for (const digit of dtmfDigits) {
          const start = t0 + digit.offset * scale;
          const toneDur = 0.095 * scale;

          const oscLow = ctx.createOscillator();
          const oscHigh = ctx.createOscillator();
          const gain = ctx.createGain();
          oscLow.type = 'sine';
          oscHigh.type = 'sine';
          oscLow.frequency.setValueAtTime(digit.low, start);
          oscHigh.frequency.setValueAtTime(digit.high, start);

          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(0.115, start + 0.006);
          gain.gain.setValueAtTime(0.11, start + toneDur - 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + toneDur);

          oscLow.connect(gain);
          oscHigh.connect(gain);
          gain.connect(bus);
          oscLow.start(start);
          oscHigh.start(start);
          oscLow.stop(start + toneDur + 0.015);
          oscHigh.stop(start + toneDur + 0.015);
          nodes.push(oscLow, oscHigh);

          // Tiny tactile smartphone button tap click
          if (this.whiteNoiseBuffer) {
            const tap = ctx.createBufferSource();
            tap.buffer = this.whiteNoiseBuffer;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(3400, start);
            bp.Q.setValueAtTime(3.0, start);
            const tGain = ctx.createGain();
            tGain.gain.setValueAtTime(0.06, start);
            tGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.012);
            tap.connect(bp);
            bp.connect(tGain);
            tGain.connect(bus);
            tap.start(start, Math.random() * 0.6, 0.018);
            nodes.push(tap);
          }
        }

        // Soft call-initiate chime chirp at end of dialing
        const callStart = t0 + 1.82 * scale;
        const callOsc = ctx.createOscillator();
        const callGain = ctx.createGain();
        callOsc.type = 'sine';
        callOsc.frequency.setValueAtTime(880, callStart);
        callOsc.frequency.exponentialRampToValueAtTime(1174.66, callStart + 0.14);
        callGain.gain.setValueAtTime(0.0001, callStart);
        callGain.gain.linearRampToValueAtTime(0.085, callStart + 0.012);
        callGain.gain.exponentialRampToValueAtTime(0.0001, callStart + 0.24);
        callOsc.connect(callGain);
        callGain.connect(bus);
        callOsc.start(callStart);
        callOsc.stop(callStart + 0.28);
        nodes.push(callOsc);
      } catch {
        // Safe no-op
      }
    });
  }

  public playIphoneRingtone(durationSec = 4.4): void {
    this.stopElfCallAudio();
    this.runWithActiveElfCallContext((ctx) => {
      try {
        const { bus, nodes } = this.startElfCallSession(ctx, true);
        const t0 = ctx.currentTime + 0.04;
        const dur = clamp(durationSec, 2.0, 8.0);
        const scale = dur / 4.4;

        // Bright, recognizable iPhone-style Marimba / Opening ringtone riff
        // Two bouncy cycles with a short pause between rings, ending with pickup click
        const riffNotes: Array<{ offset: number; freq: number; vel: number }> = [
          // Cheerful syncopated marimba phrase in F/C major cadence
          { offset: 0.0, freq: 523.25, vel: 0.2 }, // C5
          { offset: 0.115, freq: 659.25, vel: 0.18 }, // E5
          { offset: 0.23, freq: 783.99, vel: 0.21 }, // G5
          { offset: 0.345, freq: 659.25, vel: 0.17 }, // E5
          { offset: 0.46, freq: 1046.5, vel: 0.23 }, // C6
          { offset: 0.61, freq: 987.77, vel: 0.18 }, // B5
          { offset: 0.725, freq: 783.99, vel: 0.21 }, // G5
          { offset: 0.88, freq: 880.0, vel: 0.2 }, // A5
          { offset: 0.995, freq: 659.25, vel: 0.18 }, // E5
          { offset: 1.11, freq: 587.33, vel: 0.2 }, // D5
          { offset: 1.225, freq: 783.99, vel: 0.22 }, // G5
          { offset: 1.38, freq: 1046.5, vel: 0.24 }, // C6
        ];

        const playMarimbaNote = (start: number, freq: number, vel: number): void => {
          const noteDur = 0.26;
          // Fundamental warm rosewood sine
          const fund = ctx.createOscillator();
          const fGain = ctx.createGain();
          fund.type = 'sine';
          fund.frequency.setValueAtTime(freq, start);
          fGain.gain.setValueAtTime(0.0001, start);
          fGain.gain.linearRampToValueAtTime(vel, start + 0.004);
          fGain.gain.exponentialRampToValueAtTime(0.0001, start + noteDur);

          // Woody triangle body
          const body = ctx.createOscillator();
          const bGain = ctx.createGain();
          body.type = 'triangle';
          body.frequency.setValueAtTime(freq, start);
          bGain.gain.setValueAtTime(0.0001, start);
          bGain.gain.linearRampToValueAtTime(vel * 0.38, start + 0.003);
          bGain.gain.exponentialRampToValueAtTime(0.0001, start + noteDur * 0.55);

          // Crisp 4th harmonic wooden bar attack (signature marimba timbre!)
          const over = ctx.createOscillator();
          const oGain = ctx.createGain();
          over.type = 'sine';
          over.frequency.setValueAtTime(freq * 4.0, start);
          oGain.gain.setValueAtTime(0.0001, start);
          oGain.gain.linearRampToValueAtTime(vel * 0.32, start + 0.002);
          oGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.045);

          fund.connect(fGain);
          body.connect(bGain);
          over.connect(oGain);
          fGain.connect(bus);
          bGain.connect(bus);
          oGain.connect(bus);

          fund.start(start);
          body.start(start);
          over.start(start);
          fund.stop(start + noteDur + 0.02);
          body.stop(start + noteDur * 0.6 + 0.02);
          over.stop(start + 0.055);
          nodes.push(fund, body, over);

          // Subtle mallet tap transient
          if (this.whiteNoiseBuffer) {
            const tap = ctx.createBufferSource();
            tap.buffer = this.whiteNoiseBuffer;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(2800, start);
            bp.Q.setValueAtTime(3.2, start);
            const tGain = ctx.createGain();
            tGain.gain.setValueAtTime(vel * 0.25, start);
            tGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.012);
            tap.connect(bp);
            bp.connect(tGain);
            tGain.connect(bus);
            tap.start(start, Math.random() * 0.8, 0.018);
            nodes.push(tap);
          }
        };

        const cycleStarts = [0.05 * scale, 2.15 * scale];
        for (const cStart of cycleStarts) {
          for (const n of riffNotes) {
            playMarimbaNote(t0 + cStart + n.offset * scale, n.freq, n.vel);
          }
        }

        // Crisp phone pickup click at the end of the second ring
        const pickupAt = t0 + 4.22 * scale;
        const click = ctx.createOscillator();
        const clickGain = ctx.createGain();
        click.type = 'triangle';
        click.frequency.setValueAtTime(1480, pickupAt);
        click.frequency.exponentialRampToValueAtTime(420, pickupAt + 0.028);
        clickGain.gain.setValueAtTime(0.0001, pickupAt);
        clickGain.gain.linearRampToValueAtTime(0.18, pickupAt + 0.003);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, pickupAt + 0.036);
        click.connect(clickGain);
        clickGain.connect(bus);
        click.start(pickupAt);
        click.stop(pickupAt + 0.045);
        nodes.push(click);
      } catch {
        // Safe no-op
      }
    });
  }

  public playHelpdeskConversation(durationSec = 19.2): void {
    this.stopElfCallAudio();
    this.runWithActiveElfCallContext((ctx) => {
      try {
        const { bus, nodes } = this.startElfCallSession(ctx, false);
        const t0 = ctx.currentTime + 0.04;
        const dur = clamp(durationSec, 8.0, 30.0);
        const scale = dur / 19.2;

        // Telephone speaker filter chain for Helpdesk-Elf (unmistakably tinny phone voice!)
        const phoneHp = ctx.createBiquadFilter();
        phoneHp.type = 'highpass';
        phoneHp.frequency.setValueAtTime(420, t0);
        const phoneLp = ctx.createBiquadFilter();
        phoneLp.type = 'lowpass';
        phoneLp.frequency.setValueAtTime(2650, t0);
        const phonePeak = ctx.createBiquadFilter();
        phonePeak.type = 'peaking';
        phonePeak.frequency.setValueAtTime(1550, t0);
        phonePeak.Q.setValueAtTime(1.4, t0);
        phonePeak.gain.setValueAtTime(6.0, t0);
        const phoneShaper = this.createSoftClipShaper(ctx);
        const phoneOut = ctx.createGain();
        phoneOut.gain.setValueAtTime(0.88, t0);

        phoneHp.connect(phoneLp);
        phoneLp.connect(phonePeak);
        phonePeak.connect(phoneShaper);
        phoneShaper.connect(phoneOut);
        phoneOut.connect(bus);

        type Speaker = 'helpdesk' | 'chef' | 'inspector' | 'helper';
        interface ConvTurn {
          start: number;
          end: number;
          speaker: Speaker;
          style: 'question' | 'excited' | 'explain' | 'hmm' | 'laugh';
        }

        // 11 lively alternating turns spanning 0.0s -> 19.0s (~20s elf-brabbel consultation!)
        const turns: ConvTurn[] = [
          { start: 0.05, end: 1.55, speaker: 'helpdesk', style: 'question' }, // "Noordpool helpdesk, hallo?"
          { start: 1.72, end: 3.65, speaker: 'chef', style: 'excited' }, // Panicked Chef explaining wheel fell off
          { start: 3.85, end: 5.55, speaker: 'helpdesk', style: 'hmm' }, // "Wait whaaat? Let me check..."
          { start: 5.75, end: 7.45, speaker: 'chef', style: 'explain' }, // Describing the broken axle & bolts
          { start: 7.62, end: 8.65, speaker: 'inspector', style: 'question' }, // Inspector chimes in with checklist note
          { start: 8.85, end: 11.45, speaker: 'helpdesk', style: 'explain' }, // Helpdesk reading technical elf manual
          { start: 11.65, end: 12.6, speaker: 'helper', style: 'question' }, // Helper squeaks "Can I hit it with the mallet?"
          { start: 12.78, end: 14.95, speaker: 'helpdesk', style: 'excited' }, // Helpdesk gives step-by-step fix!
          { start: 15.15, end: 16.55, speaker: 'chef', style: 'question' }, // Chef repeats to double-check
          { start: 16.72, end: 17.85, speaker: 'helpdesk', style: 'laugh' }, // Happy confirmation & chuckle
          { start: 18.0, end: 19.0, speaker: 'chef', style: 'excited' }, // "Top, bedankt! Doei!"
        ];

        const baseVoice: Record<
          Speaker,
          { pitch: number; formant: number; pan: number; vol: number }
        > = {
          helpdesk: { pitch: 960, formant: 2150, pan: 0.16, vol: 0.13 },
          chef: { pitch: 650, formant: 1520, pan: -0.22, vol: 0.135 },
          inspector: { pitch: 820, formant: 1880, pan: -0.4, vol: 0.115 },
          helper: { pitch: 760, formant: 1720, pan: 0.34, vol: 0.12 },
        };

        let seed = 4219;
        const nextRand = (): number => {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          return seed / 4294967296;
        };

        for (const turn of turns) {
          const v = baseVoice[turn.speaker];
          const isPhone = turn.speaker === 'helpdesk';
          const turnStart = t0 + turn.start * scale;
          const turnEnd = t0 + turn.end * scale;
          let cursor = turnStart;
          let sylIdx = 0;

          while (cursor < turnEnd - 0.08 * scale) {
            const remaining = turnEnd - cursor;
            const sylDur = Math.min(remaining, (0.068 + nextRand() * 0.068) * scale);
            const isLast = cursor + sylDur + 0.09 * scale >= turnEnd;

            const jitter = 0.88 + nextRand() * 0.28;
            let f1 = v.pitch * jitter;
            let f2 = f1 * (0.9 + nextRand() * 0.28);

            if (turn.style === 'question' && isLast) {
              f2 = f1 * 1.48;
            } else if (turn.style === 'excited') {
              f1 *= 1.06;
              f2 = f1 * (1.12 + nextRand() * 0.26);
            } else if (turn.style === 'hmm') {
              f1 *= 0.92;
              f2 = f1 * (isLast ? 1.24 : 0.86);
            } else if (turn.style === 'laugh') {
              f1 = v.pitch * (1.15 - (sylIdx % 3) * 0.09);
              f2 = f1 * 1.22;
            }

            const formantShift = 0.78 + nextRand() * 0.45;
            const osc = ctx.createOscillator();
            const over = ctx.createOscillator();
            const overGain = ctx.createGain();
            const bp = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            osc.type = isPhone ? 'sawtooth' : 'triangle';
            over.type = 'sine';
            osc.frequency.setValueAtTime(f1, cursor);
            osc.frequency.exponentialRampToValueAtTime(Math.max(180, f2), cursor + sylDur);
            over.frequency.setValueAtTime(f1 * 2, cursor);
            over.frequency.exponentialRampToValueAtTime(
              Math.max(360, f2 * 2),
              cursor + sylDur
            );
            overGain.gain.setValueAtTime(isPhone ? 0.14 : 0.22, cursor);

            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(v.formant * formantShift, cursor);
            bp.Q.setValueAtTime(isPhone ? 2.8 : 2.1, cursor);

            gain.gain.setValueAtTime(0.0001, cursor);
            gain.gain.linearRampToValueAtTime(v.vol, cursor + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.0001, cursor + sylDur);

            osc.connect(bp);
            over.connect(overGain);
            overGain.connect(bp);
            bp.connect(gain);

            if (isPhone) {
              gain.connect(phoneHp);
            } else {
              const panner = this.createSafePanner(ctx, v.pan);
              if (panner) {
                gain.connect(panner);
                panner.connect(bus);
              } else {
                gain.connect(bus);
              }
            }

            osc.start(cursor);
            over.start(cursor);
            osc.stop(cursor + sylDur + 0.018);
            over.stop(cursor + sylDur + 0.018);
            nodes.push(osc, over);

            // Tiny breath / word gap between syllables
            const gap = (nextRand() < 0.22 ? 0.065 : 0.022 + nextRand() * 0.028) * scale;
            cursor += sylDur + gap;
            sylIdx++;
          }
        }
      } catch {
        // Safe no-op
      }
    });
  }

  public playPhoneHangup(): void {
    this.stopElfCallAudio();
    const ctx = this.getActiveContext();
    if (!ctx || !this.sfxBus) {
      return;
    }
    try {
      const now = ctx.currentTime + 0.01;
      const beeps: Array<{ offset: number; freq: number }> = [
        { offset: 0.0, freq: 620 },
        { offset: 0.12, freq: 440 },
      ];
      for (const b of beeps) {
        const start = now + b.offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(b.freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.008);
        gain.gain.setValueAtTime(0.105, start + 0.075);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.095);
        osc.connect(gain);
        gain.connect(this.sfxBus);
        osc.start(start);
        osc.stop(start + 0.11);
      }

      // Tiny phone end-call click
      const clickAt = now + 0.24;
      const click = ctx.createOscillator();
      const cGain = ctx.createGain();
      click.type = 'triangle';
      click.frequency.setValueAtTime(1100, clickAt);
      click.frequency.exponentialRampToValueAtTime(340, clickAt + 0.022);
      cGain.gain.setValueAtTime(0.0001, clickAt);
      cGain.gain.linearRampToValueAtTime(0.14, clickAt + 0.003);
      cGain.gain.exponentialRampToValueAtTime(0.0001, clickAt + 0.03);
      click.connect(cGain);
      cGain.connect(this.sfxBus);
      click.start(clickAt);
      click.stop(clickAt + 0.04);
    } catch {
      // Safe no-op
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopGetReadySong();
    this.stopElfCallAudio();
    this.teardownSuspenseNodes();

    if (this.ctx) {
      this.ctx.close().catch(() => {
        // Ignore close errors
      });
      this.ctx = null;
    }
    this.masterGain = null;
    this.compressor = null;
    this.sfxBus = null;
    this.reverbNode = null;
    this.reverbSend = null;
    this.heartbeatTransientIn = null;
    this.whiteNoiseBuffer = null;
    this.pinkNoiseBuffer = null;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed) {
      return null;
    }
    if (this.ctx) {
      return this.ctx;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        return null;
      }
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(18, ctx.currentTime);
      compressor.ratio.setValueAtTime(6, ctx.currentTime);
      compressor.attack.setValueAtTime(0.004, ctx.currentTime);
      compressor.release.setValueAtTime(0.16, ctx.currentTime);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(
        this.muted ? 0.0001 : Math.max(0.0001, this.volume),
        ctx.currentTime
      );

      const sfxBus = ctx.createGain();
      sfxBus.gain.setValueAtTime(1.0, ctx.currentTime);

      const reverbNode = ctx.createConvolver();
      reverbNode.buffer = this.createConcertReverbImpulse(ctx, 1.85, 2.8);

      const reverbSend = ctx.createGain();
      reverbSend.gain.setValueAtTime(0.28, ctx.currentTime);

      sfxBus.connect(compressor);
      reverbSend.connect(reverbNode);
      reverbNode.connect(compressor);
      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.compressor = compressor;
      this.masterGain = masterGain;
      this.sfxBus = sfxBus;
      this.reverbNode = reverbNode;
      this.reverbSend = reverbSend;

      this.whiteNoiseBuffer = this.createNoiseBuffer(ctx, 2.0, false);
      this.pinkNoiseBuffer = this.createNoiseBuffer(ctx, 2.0, true);

      // Dedicated soft-clipped chest-transient chain (wired once, zero per-beat leak)
      const hbIn = ctx.createGain();
      hbIn.gain.setValueAtTime(1.0, ctx.currentTime);
      const hbShaper = this.createSoftClipShaper(ctx);
      const hbLp = ctx.createBiquadFilter();
      hbLp.type = 'lowpass';
      hbLp.frequency.setValueAtTime(540, ctx.currentTime);
      hbIn.connect(hbShaper);
      hbShaper.connect(hbLp);
      hbLp.connect(sfxBus);
      this.heartbeatTransientIn = hbIn;

      return ctx;
    } catch {
      return null;
    }
  }

  private getActiveContext(): AudioContext | null {
    if (this.disposed || this.muted) {
      return null;
    }
    const ctx = this.ensureContext();
    if (!ctx || ctx.state === 'closed') {
      return null;
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Ignore if not yet inside a user gesture
      });
    }
    return ctx;
  }

  private createSafePanner(ctx: AudioContext, panValue: number): StereoPannerNode | null {
    if (typeof ctx.createStereoPanner !== 'function') {
      return null;
    }
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(clamp(panValue, -1, 1), ctx.currentTime);
    return panner;
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number, pink: boolean): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      let b5 = 0;
      let b6 = 0;

      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        if (!pink) {
          data[i] = white;
        } else {
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
          b6 = white * 0.115926;
        }
      }
    }
    return buffer;
  }

  private createConcertReverbImpulse(
    ctx: AudioContext,
    durationSec: number,
    decayCurve: number
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const channel = buffer.getChannelData(ch);
      let lowpass = 0;
      for (let i = 0; i < length; i++) {
        const progress = i / length;
        const envelope = Math.pow(1 - progress, decayCurve);
        const raw = (Math.random() * 2 - 1) * envelope;
        // Progressive high-frequency damping for warm concert hall tail
        const alpha = 0.18 + (1 - progress) * 0.42;
        lowpass += alpha * (raw - lowpass);
        channel[i] = lowpass;
      }
    }
    return buffer;
  }

  private ensureSuspenseNodes(ctx: AudioContext): SuspenseNodes | null {
    if (this.suspenseNodes) {
      return this.suspenseNodes;
    }
    if (!this.sfxBus || !this.pinkNoiseBuffer) {
      return null;
    }

    try {
      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, now);
      masterGain.connect(this.sfxBus);
      if (this.reverbSend) {
        masterGain.connect(this.reverbSend);
      }

      // High winter register harmonic shimmer (D5 + A5)
      const droneOscA = ctx.createOscillator();
      const droneOscB = ctx.createOscillator();
      const droneMix = ctx.createGain();
      droneOscA.type = 'sine';
      droneOscB.type = 'triangle';
      droneOscA.frequency.setValueAtTime(587.33, now);
      droneOscB.frequency.setValueAtTime(880.0, now);
      droneMix.gain.setValueAtTime(0.32, now);

      const droneFilter = ctx.createBiquadFilter();
      droneFilter.type = 'lowpass';
      droneFilter.frequency.setValueAtTime(1600, now);

      droneOscA.connect(droneFilter);
      droneOscB.connect(droneFilter);
      droneFilter.connect(droneMix);
      droneMix.connect(masterGain);

      // Gentle breathing tremolo on the high shimmer
      const lfoOsc = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfoOsc.type = 'sine';
      lfoOsc.frequency.setValueAtTime(2.6, now);
      lfoGain.gain.setValueAtTime(0.08, now);
      lfoOsc.connect(lfoGain);
      lfoGain.connect(droneMix.gain);

      // Low cinema tension sub-drone (A1 + E2)
      const subOscA = ctx.createOscillator();
      const subOscB = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOscA.type = 'sine';
      subOscB.type = 'sine';
      subOscA.frequency.setValueAtTime(55.0, now);
      subOscB.frequency.setValueAtTime(82.41, now);
      subGain.gain.setValueAtTime(0.55, now);
      subOscA.connect(subGain);
      subOscB.connect(subGain);
      subGain.connect(masterGain);

      // Airy winter ice shimmer loop
      const shimmerSource = ctx.createBufferSource();
      shimmerSource.buffer = this.pinkNoiseBuffer;
      shimmerSource.loop = true;
      const shimmerFilter = ctx.createBiquadFilter();
      shimmerFilter.type = 'bandpass';
      shimmerFilter.frequency.setValueAtTime(2200, now);
      shimmerFilter.Q.setValueAtTime(4.5, now);
      const shimmerGain = ctx.createGain();
      shimmerGain.gain.setValueAtTime(0.06, now);

      shimmerSource.connect(shimmerFilter);
      shimmerFilter.connect(shimmerGain);
      shimmerGain.connect(masterGain);

      droneOscA.start(now);
      droneOscB.start(now);
      subOscA.start(now);
      subOscB.start(now);
      lfoOsc.start(now);
      shimmerSource.start(now);

      this.suspenseNodes = {
        masterGain,
        droneOscA,
        droneOscB,
        subOscA,
        subOscB,
        shimmerSource,
        shimmerFilter,
        shimmerGain,
        lfoOsc,
        lfoGain,
      };
      return this.suspenseNodes;
    } catch {
      return null;
    }
  }

  private stopSuspenseBed(): void {
    if (!this.suspenseNodes || !this.ctx || !this.suspenseRunning) {
      return;
    }
    this.suspenseRunning = false;
    const now = this.ctx.currentTime;
    try {
      this.suspenseNodes.masterGain.gain.cancelScheduledValues(now);
      this.suspenseNodes.masterGain.gain.setTargetAtTime(0.0001, now, 0.015);
    } catch {
      // Safe no-op
    }
  }

  private teardownSuspenseNodes(): void {
    if (!this.suspenseNodes) {
      return;
    }
    const n = this.suspenseNodes;
    this.suspenseNodes = null;
    this.suspenseRunning = false;
    const stopSafe = (node: { stop: () => void }) => {
      try {
        node.stop();
      } catch {
        // Already stopped
      }
    };
    stopSafe(n.droneOscA);
    stopSafe(n.droneOscB);
    stopSafe(n.subOscA);
    stopSafe(n.subOscB);
    stopSafe(n.lfoOsc);
    stopSafe(n.shimmerSource);
  }

  private createSoftClipShaper(ctx: AudioContext): WaveShaperNode {
    const shaper = ctx.createWaveShaper();
    const samples = 512;
    const curve = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * 2.5);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    return shaper;
  }

  private triggerHeartbeat(ctx: AudioContext, tension: number, beatInterval: number): void {
    if (!this.sfxBus) {
      return;
    }
    const now = ctx.currentTime;
    const highZone = tension > 0.55 ? (tension - 0.55) / 0.45 : 0;
    // Escalate dramatically past 0.55 (~2.8x stronger in near-stop photofinish stall)
    const adrenaline = 1 + highZone * highZone * 1.85;
    const baseStrength = 0.25 + Math.pow(tension, 1.1) * 0.28;
    const strength = clamp(baseStrength * adrenaline, 0.18, 1.32);

    // "Lub": heavy sub + punchy mid-bass + soft-clipped 165Hz chest transient
    this.scheduleHeartPulse(ctx, now, 54, 34, 110, 48, 165, 0.19, strength, 1.0);

    // "Dub": ~155ms later, even punchier crisp follow-up beat
    const dubDelay = clamp(0.155, 0.115, beatInterval * 0.36);
    this.scheduleHeartPulse(
      ctx,
      now + dubDelay,
      60,
      36,
      124,
      52,
      180,
      0.16,
      strength * 1.08,
      1.16
    );
  }

  private scheduleHeartPulse(
    ctx: AudioContext,
    startTime: number,
    subStartHz: number,
    subEndHz: number,
    midStartHz: number,
    midEndHz: number,
    transientHz: number,
    duration: number,
    volume: number,
    punchScale: number
  ): void {
    if (!this.sfxBus) {
      return;
    }

    // Layer 1: Deep sub-bass chest rumble (54Hz -> 34Hz)
    const subOsc = ctx.createOscillator();
    const subLp = ctx.createBiquadFilter();
    const subGain = ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(subStartHz, startTime);
    subOsc.frequency.exponentialRampToValueAtTime(subEndHz, startTime + duration);
    subLp.type = 'lowpass';
    subLp.frequency.setValueAtTime(145, startTime);
    subGain.gain.setValueAtTime(0.0001, startTime);
    subGain.gain.linearRampToValueAtTime(volume * 0.68, startTime + 0.014);
    subGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.045);
    subOsc.connect(subLp);
    subLp.connect(subGain);
    subGain.connect(this.sfxBus);
    subOsc.start(startTime);
    subOsc.stop(startTime + duration + 0.06);

    // Layer 2: Punchy mid-bass chest thump (110Hz -> 48Hz, cuts clearly on laptop speakers)
    const midOsc = ctx.createOscillator();
    const midLp = ctx.createBiquadFilter();
    const midGain = ctx.createGain();
    midOsc.type = 'triangle';
    midOsc.frequency.setValueAtTime(midStartHz, startTime);
    midOsc.frequency.exponentialRampToValueAtTime(midEndHz, startTime + duration * 0.8);
    midLp.type = 'lowpass';
    midLp.frequency.setValueAtTime(320, startTime);
    midGain.gain.setValueAtTime(0.0001, startTime);
    midGain.gain.linearRampToValueAtTime(volume * 0.54 * punchScale, startTime + 0.008);
    midGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.88);
    midOsc.connect(midLp);
    midLp.connect(midGain);
    midGain.connect(this.sfxBus);
    midOsc.start(startTime);
    midOsc.stop(startTime + duration);

    // Layer 3: Soft-clipped 165Hz thump transient (warm harmonic presence on small speakers)
    const transOsc = ctx.createOscillator();
    const transGain = ctx.createGain();
    transOsc.type = 'sine';
    transOsc.frequency.setValueAtTime(transientHz, startTime);
    transOsc.frequency.exponentialRampToValueAtTime(72, startTime + 0.075);
    transGain.gain.setValueAtTime(0.0001, startTime);
    transGain.gain.linearRampToValueAtTime(volume * 0.42 * punchScale, startTime + 0.005);
    transGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.095);

    transOsc.connect(transGain);
    transGain.connect(this.heartbeatTransientIn ?? this.sfxBus);
    transOsc.start(startTime);
    transOsc.stop(startTime + 0.11);

    // Layer 4: Tight organic low-mid thud knock
    if (this.pinkNoiseBuffer) {
      const knock = ctx.createBufferSource();
      knock.buffer = this.pinkNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(220, startTime);
      bp.Q.setValueAtTime(1.6, startTime);
      const kGain = ctx.createGain();
      kGain.gain.setValueAtTime(0.0001, startTime);
      kGain.gain.linearRampToValueAtTime(volume * 0.2 * punchScale, startTime + 0.004);
      kGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.042);
      knock.connect(bp);
      bp.connect(kGain);
      kGain.connect(this.sfxBus);
      knock.start(startTime, Math.random() * 0.8, 0.05);
    }
  }

  private playBrassChord(
    ctx: AudioContext,
    frequencies: number[],
    startTime: number,
    duration: number,
    perVoiceGain: number
  ): void {
    if (!this.sfxBus) {
      return;
    }
    const voiceScale = perVoiceGain / Math.sqrt(Math.max(1, frequencies.length * 0.55));

    frequencies.forEach((freq, idx) => {
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      oscA.type = 'sawtooth';
      oscB.type = 'sawtooth';
      oscA.frequency.setValueAtTime(freq, startTime);
      oscB.frequency.setValueAtTime(freq * 1.0035, startTime); // Warm brass chorus detune

      filter.type = 'lowpass';
      filter.Q.setValueAtTime(1.4, startTime);
      filter.frequency.setValueAtTime(700, startTime);
      filter.frequency.exponentialRampToValueAtTime(2800, startTime + 0.07);
      filter.frequency.exponentialRampToValueAtTime(1350, startTime + duration);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(voiceScale, startTime + 0.035);
      gain.gain.setValueAtTime(voiceScale * 0.85, startTime + duration * 0.65);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      const pan = this.createSafePanner(ctx, ((idx % 2 === 0 ? -1 : 1) * 0.25));
      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(gain);
      if (pan) {
        gain.connect(pan);
        pan.connect(this.sfxBus!);
        if (this.reverbSend) {
          pan.connect(this.reverbSend);
        }
      } else {
        gain.connect(this.sfxBus!);
      }

      oscA.start(startTime);
      oscB.start(startTime);
      oscA.stop(startTime + duration + 0.04);
      oscB.stop(startTime + duration + 0.04);
    });
  }

  private playBellNote(
    ctx: AudioContext,
    freq: number,
    startTime: number,
    duration: number,
    volume: number,
    panVal: number
  ): void {
    if (!this.sfxBus) {
      return;
    }
    const fundamental = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const fGain = ctx.createGain();
    const oGain = ctx.createGain();

    fundamental.type = 'sine';
    overtone.type = 'sine';
    fundamental.frequency.setValueAtTime(freq, startTime);
    overtone.frequency.setValueAtTime(freq * 2.756, startTime); // Classic glockenspiel bar partial

    fGain.gain.setValueAtTime(0.0001, startTime);
    fGain.gain.linearRampToValueAtTime(volume, startTime + 0.005);
    fGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    oGain.gain.setValueAtTime(0.0001, startTime);
    oGain.gain.linearRampToValueAtTime(volume * 0.34, startTime + 0.003);
    oGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.35);

    const pan = this.createSafePanner(ctx, panVal);
    const out: AudioNode = pan ?? this.sfxBus;
    if (pan) {
      pan.connect(this.sfxBus);
      if (this.reverbSend) {
        pan.connect(this.reverbSend);
      }
    }

    fundamental.connect(fGain);
    overtone.connect(oGain);
    fGain.connect(out);
    oGain.connect(out);

    fundamental.start(startTime);
    overtone.start(startTime);
    fundamental.stop(startTime + duration + 0.04);
    overtone.stop(startTime + duration * 0.4 + 0.04);
  }

  private playHarpPluck(
    ctx: AudioContext,
    freq: number,
    startTime: number,
    duration: number,
    volume: number,
    panVal: number
  ): void {
    if (!this.sfxBus) {
      return;
    }
    const body = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    body.type = 'triangle';
    harmonic.type = 'sine';
    body.frequency.setValueAtTime(freq, startTime);
    harmonic.frequency.setValueAtTime(freq * 2, startTime);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(7200, freq * 6), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.4), startTime + duration);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    const hGain = ctx.createGain();
    hGain.gain.setValueAtTime(0.28, startTime);

    const pan = this.createSafePanner(ctx, panVal);
    const out: AudioNode = pan ?? this.sfxBus;
    if (pan) {
      pan.connect(this.sfxBus);
      if (this.reverbSend) {
        pan.connect(this.reverbSend);
      }
    }

    body.connect(filter);
    harmonic.connect(hGain);
    hGain.connect(filter);
    filter.connect(gain);
    gain.connect(out);

    body.start(startTime);
    harmonic.start(startTime);
    body.stop(startTime + duration + 0.05);
    harmonic.stop(startTime + duration + 0.05);
  }

  private playSleighBellBurst(ctx: AudioContext, startTime: number, volume: number): void {
    if (!this.sfxBus || !this.whiteNoiseBuffer) {
      return;
    }
    const pulses = [0, 0.036, 0.072];
    pulses.forEach((offset, idx) => {
      const t = startTime + offset;
      const noise = ctx.createBufferSource();
      noise.buffer = this.whiteNoiseBuffer!;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(6400 + idx * 650, t);
      hp.Q.setValueAtTime(3.2, t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(volume * (1 - idx * 0.18), t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);

      noise.connect(hp);
      hp.connect(gain);
      gain.connect(this.sfxBus!);
      if (this.reverbSend) {
        gain.connect(this.reverbSend);
      }
      noise.start(t, Math.random() * 1.2, 0.13);
    });
  }
}
