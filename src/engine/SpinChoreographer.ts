import * as THREE from 'three';
import {
  type AppPhase,
  type DerailStage,
  type DerailTransform,
  GIFT_POS,
  type Participant,
  type SpinResult,
  type SpinUpdate,
  type SuspensePreset,
  WHEEL_CENTER,
  WHEEL_RADIUS,
  getSliceIndexAtAngle,
} from '../types';

const TWO_PI = Math.PI * 2;
const CURVE_SAMPLES = 1536;

export const COUNTDOWN_DURATION_SEC = 2.75;
const PULLBACK_START_SEC = 0.65;
const PULLBACK_RAD = 0.32;

// Exact wall-clock timing of Act 4 finale for 'flip' (Schijnstop) and 'hold' (Net blijven hangen!)
const STALL_BEFORE_END_SEC = 2.6;
const FLIP_BEFORE_END_SEC = 0.82;
const SETTLE_BEFORE_END_SEC = 0.22;
const HOLD_STALL_BEFORE_END_SEC = 2.4;
const HOLD_PEAK_BEFORE_END_SEC = 0.85;

// Derailment & Elf Rescue Squad timing constants (seconds, 53.80s total)
const DERAIL_TRIGGER_PROGRESS = 0.725;
const DERAIL_WOBBLE_END = 1.15;
const DERAIL_CRASH_TIME = 3.6;
const DERAIL_ELF_PEEK_START = 5.0;
const DERAIL_ELF_INSPECT_START = 7.4;
const DERAIL_ELF_CALL_START = 12.6;
const DERAIL_ELF_REPAIR_START = 39.6;
const DERAIL_ELF_MOUNT_START = 49.6;
const DERAIL_TOTAL_DURATION = 53.8;

// Helpdesk phone call sub-stage normalized progress milestones (within 27.0s call)
export const ELF_CALL_DIAL_END = 2.4 / 27.0;
export const ELF_CALL_RING_END = 7.0 / 27.0;
export const ELF_CALL_TALK_END = 26.2 / 27.0;

// Extended 10.0s repair stage: 10 mallet/wrench strikes + mid-repair elf chatter
export const ELF_REPAIR_HIT_PROGRESS = [
  0.08, 0.17, 0.27, 0.4, 0.49, 0.58, 0.67, 0.78, 0.86, 0.94,
] as const;
const ELF_REPAIR_MID_CHATTER_PROGRESS = 0.36;
const ELF_MOUNT_LOCK_PROGRESS = 0.94;

// Crash coordinates & bounce physics for runaway wheel rolling far off raised stage steps into snow
const DERAIL_CRASH_DIST_X = 8.4;
const DERAIL_CRASH_OFFSET_Z = 4.1;
const DERAIL_GRAVITY = 15.0;
const DERAIL_FLOOR_OFFSET_Y = -(WHEEL_CENTER.y - WHEEL_RADIUS); // -0.80m on main deck (y = 0)
const DERAIL_CRASH_TILT_X = -1.36; // Negative X rotates +Z front face UP toward sky & camera!
const DERAIL_CRASH_TILT_Y_MAG = 0.22;
const DERAIL_POP_VY = 0.72;
const DERAIL_BOUNCE1_TIME = 0.38; // relative to detach (1.15s)
const DERAIL_BOUNCE1_VY = 2.95;
const DERAIL_BOUNCE2_TIME = 0.78;
const DERAIL_BOUNCE2_VY = 2.15;
const DERAIL_BOUNCE3_TIME = 1.32;
const DERAIL_BOUNCE3_VY = 1.25;
const DERAIL_BOUNCE_SETTLE_TIME = 1.66;

/**
 * Matches StageEnvironment's stage steps and outer snow terrain height so the
 * crashed wheel settles firmly INTO the snow with zero hovering gap.
 */
function getStageSnowFloorY(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r <= 7.55) {
    const step1 = smoothstep(5.25, 5.65, r);
    const step2 = smoothstep(6.15, 6.55, r);
    const step3 = smoothstep(7.25, 7.55, r);
    return -(step1 * 0.265 + step2 * 0.24 + step3 * 0.205);
  }
  const outerMask = smoothstep(6.9, 11.8, r);
  const drift =
    Math.sin(x * 0.16 + 0.4) * Math.cos(z * 0.14 - 0.3) * 0.48 +
    Math.sin(x * 0.08 - z * 0.09) * 0.52 +
    Math.cos(r * 0.22) * 0.22;
  const frontLow =
    1.0 - smoothstep(2.0, 12.0, z) * (1.0 - smoothstep(6.0, 18.0, Math.abs(x))) * 0.72;
  const backHills =
    smoothstep(-12.0, -44.0, z) *
    (2.6 + Math.sin(x * 0.075) * 1.9 + Math.cos(x * 0.042 + 1.1) * 2.2);
  const sideHills =
    smoothstep(18.0, 48.0, Math.abs(x)) * (1.6 + Math.sin(z * 0.085) * 1.1);
  return (
    -0.74 +
    outerMask * (Math.max(-0.15, drift * 0.55 + 0.18) * frontLow + backHills + sideHills)
  );
}

/**
 * Computes wheel hub Y offset so the face-up tilted drum rests snugly in the snow.
 */
function getCrashOffsetY(dir: 1 | -1): number {
  const cx = dir * DERAIL_CRASH_DIST_X;
  const cz = DERAIL_CRASH_OFFSET_Z;
  const floorY = getStageSnowFloorY(cx, cz);
  // With tiltX = -1.36 rad, lowest rim point sits ~0.76m below hub center; nestle ~0.12m into snow
  const hubWorldY = floorY + 0.64;
  return hubWorldY - WHEEL_CENTER.y;
}

interface CountdownBeat {
  readonly timeSec: number;
  readonly label: string;
  readonly shake: number;
}

const COUNTDOWN_BEATS: readonly CountdownBeat[] = [
  { timeSec: 0.0, label: 'KLAAR...', shake: 0.06 },
  { timeSec: 0.65, label: '3', shake: 0.1 },
  { timeSec: 1.35, label: '2', shake: 0.13 },
  { timeSec: 2.05, label: '1', shake: 0.17 },
  { timeSec: 2.65, label: 'DRAAIEN!', shake: 0.22 },
] as const;

export type FinishStyle = 'flip' | 'hold';

export interface StartSpinOptions {
  startSpinAngle?: number;
  forceDerail?: boolean;
  isRespin?: boolean;
  finishStyle?: FinishStyle;
}

export interface SpinChoreographerCallbacks {
  onCountdownTick?: (label: string | null) => void;
  onLaunchDrop?: () => void;
  onFlybyWhoosh?: (flybyIndex: number) => void;
  onPhaseChange?: (phase: AppPhase) => void;
  onFinalPegClear?: () => void;
  onCliffhangerHold?: () => void;
  onDerailWobble?: () => void;
  onDerailDetach?: () => void;
  onDerailBounce?: (intensity: number) => void;
  onDerailCrash?: () => void;
  onDerailRecoverStart?: () => void;
  onElfPeek?: () => void;
  onElfInspect?: () => void;
  onElfCallDial?: () => void;
  onElfCallRing?: () => void;
  onElfCallTalk?: () => void;
  onElfCallHangup?: () => void;
  onElfLightbulb?: () => void;
  onElfRepairStart?: () => void;
  onElfRepairChatter?: () => void;
  onElfRepairHit?: () => void;
  onElfMountStart?: () => void;
  onDerailLocked?: () => void;
  onRespinReady?: () => void;
  onAutoRespin?: () => void;
}

interface PresetConfig {
  spinDurationSec: number;
  photoDurationSec: number;
  minRevs: number;
  maxRevs: number;
}

const PRESET_CONFIGS: Record<SuspensePreset, PresetConfig> = {
  fast: { spinDurationSec: 13.5, photoDurationSec: 4.35, minRevs: 8, maxRevs: 10 },
  nailbiter: { spinDurationSec: 18.75, photoDurationSec: 5.4, minRevs: 10, maxRevs: 12 },
  extreme: { spinDurationSec: 24.25, photoDurationSec: 6.4, minRevs: 12, maxRevs: 14 },
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Cryptographically fair integer in [0, count - 1] using rejection sampling.
 */
function cryptoRandomInt(count: number): number {
  if (count <= 1) {
    return 0;
  }
  const buf = new Uint32Array(1);
  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % count);
  let value = 0;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value > limit);
  return value % count;
}

/**
 * Cryptographically random float in [0, 1).
 */
function cryptoRandomUnit(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 4294967296;
}

export function getPresetDuration(preset: SuspensePreset): number {
  return COUNTDOWN_DURATION_SEC + PRESET_CONFIGS[preset].spinDurationSec;
}

export class SpinChoreographer {
  // Spin state
  private activeResult: SpinResult | null = null;
  private participantCount = 0;
  private spinElapsed = 0;
  private spinning = false;
  private currentSpinAngle = 0;
  private currentAngularVelocity = 0;
  private lastPegFloor = 0;
  private lastEmittedPhase: AppPhase = 'lobby';
  private lastFlybyIndex = -1;
  private lastCountdownStep = -1;
  private launchDropFired = false;
  private finalPegClearedFired = false;
  private cliffhangerHoldFired = false;
  private activeFinishStyle: FinishStyle | null = null;

  // Round 5 derailment & Elf Rescue Squad state
  private willDerail = false;
  private derailActive = false;
  private derailElapsed = 0;
  private derailDir: 1 | -1 = 1;
  private derailStartVel = 2.0;
  private derailPrevOffsetX = 0;
  private derailWobbleFired = false;
  private derailDetachFired = false;
  private derailBounce1Fired = false;
  private derailBounce2Fired = false;
  private derailBounce3Fired = false;
  private derailCrashFired = false;
  private elfPeekFired = false;
  private elfInspectFired = false;
  private elfCallDialFired = false;
  private elfCallRingFired = false;
  private elfCallTalkFired = false;
  private elfCallHangupFired = false;
  private elfLightbulbFired = false;
  private elfRepairStartFired = false;
  private elfRepairChatterFired = false;
  private elfRepairHitsFired = 0;
  private elfMountStartFired = false;
  private derailLockedFired = false;
  private respinReadyFired = false;
  private currentDerail: DerailTransform | null = null;

  // Dynamic normalized timeline milestones for the active spin
  private uPullbackStart = 0.03;
  private uLaunch = 0.128;
  private uTension = 0.503;
  private uPhoto = 0.749;
  private uStallStart = 0.879;
  private uFlip = 0.962;
  private uSettle = 0.99;

  // Precomputed high-resolution spin angle table for exact C1 suspense curve
  private curveAngles = new Float64Array(CURVE_SAMPLES + 1);
  private curveVelocities = new Float64Array(CURVE_SAMPLES + 1);

  // Camera director state
  private lobbyPanelOpen = true;
  private camInitialized = false;
  private currentCamPos = new THREE.Vector3(-1.8, 3.65, 10.6);
  private currentLookAt = new THREE.Vector3(-1.5, 3.35, 0);
  private currentFov = 46;

  private desiredCamPos = new THREE.Vector3();
  private desiredLookAt = new THREE.Vector3();
  private shakeOffset = new THREE.Vector3();
  private shakeIntensity = 0;
  private shakeTime = 0;

  // Prebuilt CatmullRom splines for Act 2 cinematic fly-bys
  private readonly flyby1Curve: THREE.CatmullRomCurve3;
  private readonly flyby2Curve: THREE.CatmullRomCurve3;
  private readonly flyby3Curve: THREE.CatmullRomCurve3;

  private callbacks: SpinChoreographerCallbacks;

  constructor(callbacks: SpinChoreographerCallbacks = {}) {
    this.callbacks = callbacks;

    this.flyby1Curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-4.8, 2.2, 4.4),
      new THREE.Vector3(-1.7, 3.35, 3.9),
      new THREE.Vector3(0.7, 4.55, 3.85),
      new THREE.Vector3(5.1, 4.8, 5.8),
    ]);

    this.flyby2Curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(5.1, 4.8, 5.8),
      new THREE.Vector3(4.5, 5.4, 11.6),
      new THREE.Vector3(0.1, 4.5, 11.8),
      new THREE.Vector3(-4.2, 3.2, 9.6),
    ]);

    this.flyby3Curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-4.2, 3.2, 9.6),
      new THREE.Vector3(-0.8, 2.6, 5.5),
      new THREE.Vector3(4.5, 3.6, 4.1),
      new THREE.Vector3(1.8, 4.75, 5.6),
    ]);
  }

  setCallbacks(callbacks: SpinChoreographerCallbacks): void {
    this.callbacks = callbacks;
  }

  setLobbyOffset(panelOpen: boolean): void {
    this.lobbyPanelOpen = panelOpen;
  }

  triggerCameraShake(intensity: number): void {
    this.shakeIntensity = Math.min(1.0, Math.max(this.shakeIntensity, intensity));
  }

  isSpinning(): boolean {
    return this.spinning;
  }

  willCurrentSpinDerail(): boolean {
    return this.willDerail;
  }

  isDerailing(): boolean {
    return this.derailActive;
  }

  getCurrentDerailTransform(): DerailTransform | null {
    return this.currentDerail ? { ...this.currentDerail } : null;
  }

  getActiveResult(): SpinResult | null {
    return this.activeResult;
  }

  getActiveFinishStyle(): FinishStyle | null {
    return this.activeFinishStyle;
  }

  getCurrentSpinAngle(): number {
    return this.currentSpinAngle;
  }

  private getCrashPos(dir: 1 | -1): { x: number; y: number; z: number } {
    return {
      x: WHEEL_CENTER.x + dir * DERAIL_CRASH_DIST_X,
      y: WHEEL_CENTER.y + getCrashOffsetY(dir),
      z: WHEEL_CENTER.z + DERAIL_CRASH_OFFSET_Z,
    };
  }

  private clearDerailState(): void {
    this.willDerail = false;
    this.derailActive = false;
    this.derailElapsed = 0;
    this.derailPrevOffsetX = 0;
    this.derailWobbleFired = false;
    this.derailDetachFired = false;
    this.derailBounce1Fired = false;
    this.derailBounce2Fired = false;
    this.derailBounce3Fired = false;
    this.derailCrashFired = false;
    this.elfPeekFired = false;
    this.elfInspectFired = false;
    this.elfCallDialFired = false;
    this.elfCallRingFired = false;
    this.elfCallTalkFired = false;
    this.elfCallHangupFired = false;
    this.elfLightbulbFired = false;
    this.elfRepairStartFired = false;
    this.elfRepairChatterFired = false;
    this.elfRepairHitsFired = 0;
    this.elfMountStartFired = false;
    this.derailLockedFired = false;
    this.respinReadyFired = false;
    this.currentDerail = null;
  }

  /**
   * Cancels any active spin or derailment cleanly (e.g. when clicking "Reset spel").
   */
  cancel(resetAngle = false): void {
    this.activeResult = null;
    this.spinElapsed = 0;
    this.spinning = false;
    if (resetAngle) {
      this.currentSpinAngle = 0;
    }
    this.currentAngularVelocity = 0;
    this.lastEmittedPhase = 'lobby';
    this.lastFlybyIndex = -1;
    this.lastCountdownStep = -1;
    this.launchDropFired = false;
    this.finalPegClearedFired = false;
    this.cliffhangerHoldFired = false;
    this.activeFinishStyle = null;
    this.shakeIntensity = 0;
    this.clearDerailState();
    this.callbacks.onCountdownTick?.(null);
  }

  reset(spinAngle = 0): void {
    this.cancel(false);
    this.currentSpinAngle = spinAngle;
  }

  /**
   * Starts a fair, multi-act suspense spin with a 2.75s musical countdown,
   * dramatic fly-bys, hotkey-triggered comedic derailment (never random),
   * and a nail-biting last-second Schijnstop fake-stop name flip.
   */
  startSpin(
    participants: Participant[],
    preset: SuspensePreset = 'nailbiter',
    startAngleOrOptions?: number | StartSpinOptions,
    maybeOptions?: StartSpinOptions
  ): SpinResult {
    if (participants.length === 0) {
      throw new Error('Cannot start spin with zero participants.');
    }

    let startSpinAngle = this.currentSpinAngle;
    let options: StartSpinOptions = {};

    if (typeof startAngleOrOptions === 'number') {
      startSpinAngle = startAngleOrOptions;
      if (maybeOptions) {
        options = maybeOptions;
      }
    } else if (startAngleOrOptions && typeof startAngleOrOptions === 'object') {
      options = startAngleOrOptions;
      if (typeof options.startSpinAngle === 'number') {
        startSpinAngle = options.startSpinAngle;
      }
    }

    const count = participants.length;
    const config = PRESET_CONFIGS[preset];
    const durationSec = COUNTDOWN_DURATION_SEC + config.spinDurationSec;
    const delta = TWO_PI / count;

    // Fair cryptographic winner selection
    const winnerIndex = cryptoRandomInt(count);
    const winner = participants[winnerIndex];

    // Choose unpredictable finale style: ~55% 'flip' (Schijnstop) vs ~45% 'hold' (Net blijven hangen!)
    const finishStyle: FinishStyle =
      options.finishStyle ?? (cryptoRandomUnit() < 0.55 ? 'flip' : 'hold');
    this.activeFinishStyle = finishStyle;

    // Determine exact landing position inside winnerIndex based on finish style
    let landingFraction: number;
    let holdCrestMargin = 0;
    let holdRollbackDist = 0;

    if (finishStyle === 'hold') {
      // Creeps right up against the NEXT peg boundary, stalls, then rolls gently backward onto winnerIndex
      holdCrestMargin = Math.min(0.03, delta * 0.085) * (0.85 + cryptoRandomUnit() * 0.15);
      holdRollbackDist = Math.min(0.052, delta * 0.13) * (0.88 + cryptoRandomUnit() * 0.12);
      landingFraction = 1 - (holdCrestMargin + holdRollbackDist) / delta;
    } else {
      // 'flip': lands 16% to 24% past the leading peg into winnerIndex
      landingFraction = 0.16 + cryptoRandomUnit() * 0.08;
    }

    const targetLocalAngle = (winnerIndex + landingFraction) * delta;
    const targetSpinMod = (((targetLocalAngle - Math.PI / 2) % TWO_PI) + TWO_PI) % TWO_PI;

    const startMod = (((startSpinAngle % TWO_PI) + TWO_PI) % TWO_PI);
    const remainder = (((targetSpinMod - startMod) % TWO_PI) + TWO_PI) % TWO_PI;

    const revSpan = config.maxRevs - config.minRevs + 1;
    const fullRevs = config.minRevs + cryptoRandomInt(revSpan);
    const totalTravel = fullRevs * TWO_PI + remainder;
    const targetSpinAngle = startSpinAngle + totalTravel;

    // Mathematical safety verification
    if (getSliceIndexAtAngle(targetSpinAngle, count) !== winnerIndex) {
      throw new Error('Winner angle alignment invariant failed.');
    }

    // Compute exact normalized timeline milestones from wall-clock timings
    const tTension = COUNTDOWN_DURATION_SEC + 0.43 * config.spinDurationSec;
    const tPhoto = durationSec - config.photoDurationSec;
    const tStallStart =
      durationSec - (finishStyle === 'hold' ? HOLD_STALL_BEFORE_END_SEC : STALL_BEFORE_END_SEC);
    const tFlipOrHold =
      durationSec - (finishStyle === 'hold' ? HOLD_PEAK_BEFORE_END_SEC : FLIP_BEFORE_END_SEC);
    const tSettle = durationSec - SETTLE_BEFORE_END_SEC;

    this.uPullbackStart = PULLBACK_START_SEC / durationSec;
    this.uLaunch = COUNTDOWN_DURATION_SEC / durationSec;
    this.uTension = tTension / durationSec;
    this.uPhoto = tPhoto / durationSec;
    this.uStallStart = tStallStart / durationSec;
    this.uFlip = tFlipOrHold / durationSec;
    this.uSettle = tSettle / durationSec;

    this.clearDerailState();
    // Derailment is never random: only enabled via explicit forceDerail (QA) or secret host hotkey "a"
    if (options.isRespin === true) {
      this.willDerail = false;
    } else {
      this.willDerail = options.forceDerail === true;
    }
    this.derailDir = cryptoRandomInt(2) === 0 ? 1 : -1;

    this.participantCount = count;
    this.currentSpinAngle = startSpinAngle;
    this.currentAngularVelocity = 0;
    this.spinElapsed = 0;
    this.spinning = true;
    this.lastPegFloor = Math.floor((Math.PI / 2 + startSpinAngle) / delta);
    this.lastEmittedPhase = 'countdown';
    this.lastFlybyIndex = -1;
    this.lastCountdownStep = 0;
    this.launchDropFired = false;
    this.finalPegClearedFired = false;
    this.cliffhangerHoldFired = false;
    this.shakeIntensity = 0;

    this.activeResult = {
      winnerIndex,
      winner,
      targetSpinAngle,
      durationSec,
    };

    if (finishStyle === 'hold') {
      this.buildHoldSuspenseCurve(
        startSpinAngle,
        targetSpinAngle,
        durationSec,
        delta,
        holdCrestMargin,
        holdRollbackDist,
        count
      );
    } else {
      this.buildSuspenseCurve(
        startSpinAngle,
        targetSpinAngle,
        durationSec,
        delta,
        landingFraction,
        count
      );
    }

    // Emit initial beat 0 ("KLAAR...") right at t = 0.0s
    this.callbacks.onCountdownTick?.(COUNTDOWN_BEATS[0].label);
    this.triggerCameraShake(COUNTDOWN_BEATS[0].shake);

    return this.activeResult;
  }

  /**
   * Precomputes a C1-smooth angle & velocity lookup table guaranteeing exact milestone hits.
   */
  private buildSuspenseCurve(
    startAngle: number,
    targetAngle: number,
    durationSec: number,
    delta: number,
    landingFraction: number,
    count: number
  ): void {
    const totalTravel = targetAngle - startAngle;
    const landingAngle = landingFraction * delta;
    const lastPegAngle = targetAngle - landingAngle;

    // Fake-stop approach distance: ~0.030 to 0.052 rad short of the boundary into winnerIndex
    const stallApproachOffset = Math.min(0.052, Math.max(0.03, 0.2 * delta));

    // Earlier crawl across 2 to 3 pegs before arriving at the fake-stop stall
    const desiredCrawlSlices =
      count <= 2 ? 1.55 : count <= 4 ? 2.1 : clamp(2.6 + (count - 6) * 0.025, 2.5, 3.2);
    const rawCrawlBeforeStall = desiredCrawlSlices * delta - stallApproachOffset;
    const crawlBeforeStall = Math.max(
      delta * 0.45,
      Math.min(rawCrawlBeforeStall, totalTravel * 0.13)
    );

    const photoStartAngle = lastPegAngle - stallApproachOffset - crawlBeforeStall;
    const pullbackAngle = startAngle - PULLBACK_RAD;
    const mainTravel = photoStartAngle - pullbackAngle;

    // Segment durations in seconds
    const dtMain = (this.uPhoto - this.uLaunch) * durationSec;
    const dtCrawl = (this.uStallStart - this.uPhoto) * durationSec;
    const dtStall = (this.uFlip - this.uStallStart) * durationSec; // 1.78s
    const dtFlipGlide = (this.uSettle - this.uFlip) * durationSec; // 0.60s
    const dtSettle = (1 - this.uSettle) * durationSec; // 0.22s

    // 1. Fake-stop stall velocity shape on t in [0, 1]
    const evalRawStallShape = (t: number): number => {
      const entryDrop = 1.9 * Math.pow(Math.max(0, 1 - t / 0.28), 2.4);
      const freezeBase = 0.55;
      const tipCreep = 1.15 * Math.pow(Math.max(0, (t - 0.78) / 0.22), 2.2);
      return freezeBase + entryDrop + tipCreep;
    };

    const stallSteps = 200;
    let intStallRaw = 0;
    for (let i = 0; i <= stallSteps; i++) {
      const t = i / stallSteps;
      const w = i === 0 || i === stallSteps ? 0.5 : 1.0;
      intStallRaw += w * evalRawStallShape(t);
    }
    intStallRaw *= dtStall / stallSteps;
    const stallScale = stallApproachOffset / Math.max(1e-6, intStallRaw);

    const vStallEntry = evalRawStallShape(0) * stallScale;
    const vAtFlip = evalRawStallShape(1) * stallScale;

    // 2. Act 4a approach crawl matching smoothly down to vStallEntry
    const avgCrawl = crawlBeforeStall / dtCrawl;
    const crawlPow = 1.65;
    const vPhotoStart = Math.max(
      vStallEntry * 1.4,
      vStallEntry + (crawlPow + 1) * (avgCrawl - vStallEntry)
    );

    // 3. Act 4c unexpected flip surge & monotonic coast into winnerIndex (landingAngle)
    const releaseSteps = 160;
    let intRelBase = 0;
    let intRelBump = 0;
    for (let i = 0; i <= releaseSteps; i++) {
      const t = i / releaseSteps;
      const w = i === 0 || i === releaseSteps ? 0.5 : 1.0;
      intRelBase += w * vAtFlip * (1 - t);
      intRelBump += w * smoothstep(0, 0.2, t) * Math.pow(1 - t, 1.85);
    }
    const stepDtRel = dtFlipGlide / releaseSteps;
    intRelBase *= stepDtRel;
    intRelBump *= stepDtRel;
    const releaseBumpScale = Math.max(0, (landingAngle - intRelBase) / Math.max(1e-6, intRelBump));

    // 4. Main spin segment [uLaunch, uPhoto] covering mainTravel with explosive launch & decay
    const mainSteps = 400;
    let intBase = 0;
    let intBump = 0;
    for (let i = 0; i <= mainSteps; i++) {
      const t = i / mainSteps;
      const w = i === 0 || i === mainSteps ? 0.5 : 1.0;
      const vBase = vPhotoStart * (3 * t * t - 2 * t * t * t);
      const launchRamp = smoothstep(0, 0.11, t);
      const decay = Math.pow(Math.max(0, 1 - t * t), 2.15);
      intBase += w * vBase;
      intBump += w * launchRamp * decay;
    }
    const stepDtMain = dtMain / mainSteps;
    intBase *= stepDtMain;
    intBump *= stepDtMain;
    const mainBumpScale = Math.max(0, (mainTravel - intBase) / Math.max(1e-6, intBump));

    const evalForwardVelocity = (u: number): number => {
      if (u <= this.uLaunch) {
        return 0;
      }
      if (u < this.uPhoto) {
        const t = (u - this.uLaunch) / (this.uPhoto - this.uLaunch);
        const vBase = vPhotoStart * (3 * t * t - 2 * t * t * t);
        const launchRamp = smoothstep(0, 0.11, t);
        const decay = Math.pow(Math.max(0, 1 - t * t), 2.15);
        return vBase + mainBumpScale * launchRamp * decay;
      }
      if (u < this.uStallStart) {
        const t = (u - this.uPhoto) / (this.uStallStart - this.uPhoto);
        return vStallEntry + (vPhotoStart - vStallEntry) * Math.pow(1 - t, crawlPow);
      }
      if (u < this.uFlip) {
        const t = (u - this.uStallStart) / (this.uFlip - this.uStallStart);
        return evalRawStallShape(t) * stallScale;
      }
      if (u < this.uSettle) {
        const t = (u - this.uFlip) / (this.uSettle - this.uFlip);
        return vAtFlip * (1 - t) + releaseBumpScale * smoothstep(0, 0.2, t) * Math.pow(1 - t, 1.85);
      }
      return 0;
    };

    const segmentMilestones: Array<{ u0: number; u1: number; a0: number; a1: number }> = [
      { u0: this.uLaunch, u1: this.uPhoto, a0: pullbackAngle, a1: photoStartAngle },
      {
        u0: this.uPhoto,
        u1: this.uStallStart,
        a0: photoStartAngle,
        a1: lastPegAngle - stallApproachOffset,
      },
      {
        u0: this.uStallStart,
        u1: this.uFlip,
        a0: lastPegAngle - stallApproachOffset,
        a1: lastPegAngle,
      },
      { u0: this.uFlip, u1: this.uSettle, a0: lastPegAngle, a1: targetAngle },
    ];

    const segScale: number[] = [];
    for (const seg of segmentMilestones) {
      const subSteps = 160;
      const duSeg = (seg.u1 - seg.u0) / subSteps;
      let rawInt = 0;
      for (let j = 0; j <= subSteps; j++) {
        const uSample = seg.u0 + j * duSeg;
        const w = j === 0 || j === subSteps ? 0.5 : 1.0;
        rawInt += w * evalForwardVelocity(uSample);
      }
      rawInt *= duSeg * durationSec;
      const desiredDisp = seg.a1 - seg.a0;
      segScale.push(rawInt > 1e-8 ? desiredDisp / rawInt : 1.0);
    }

    // Crisp tiny micro-settle strictly inside winning slice
    const settleAmp = Math.min(0.01 * delta, 0.008, landingAngle * 0.1);
    const pullbackDurSec = COUNTDOWN_DURATION_SEC - PULLBACK_START_SEC;

    const du = 1 / CURVE_SAMPLES;
    const dtStep = du * durationSec;
    this.curveAngles[0] = startAngle;
    this.curveVelocities[0] = 0;

    let runningAngle = startAngle;
    let activeSegIdx = 0;

    for (let i = 1; i <= CURVE_SAMPLES; i++) {
      const u = i * du;
      const uPrev = (i - 1) * du;

      if (u <= this.uLaunch) {
        if (u <= this.uPullbackStart) {
          this.curveAngles[i] = startAngle;
          this.curveVelocities[i] = 0;
          runningAngle = startAngle;
        } else {
          const t = (u - this.uPullbackStart) / (this.uLaunch - this.uPullbackStart);
          const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
          const angle = startAngle - PULLBACK_RAD * ease;
          const vel = (-PULLBACK_RAD * 0.5 * Math.PI * Math.sin(Math.PI * t)) / pullbackDurSec;
          this.curveAngles[i] = angle;
          this.curveVelocities[i] = vel;
          runningAngle = angle;
        }
        continue;
      }

      if (u <= this.uSettle) {
        while (
          activeSegIdx < segmentMilestones.length - 1 &&
          u > segmentMilestones[activeSegIdx].u1
        ) {
          activeSegIdx++;
        }

        const uMid = 0.5 * (uPrev + u);
        let midSegIdx = activeSegIdx;
        while (midSegIdx > 0 && uMid < segmentMilestones[midSegIdx].u0) {
          midSegIdx--;
        }
        const scale = segScale[midSegIdx];
        const vMid = evalForwardVelocity(uMid) * scale;
        const vCurr = evalForwardVelocity(u) * segScale[activeSegIdx];

        if (uPrev < this.uLaunch) {
          const frac = (u - this.uLaunch) / du;
          runningAngle = pullbackAngle + vMid * (dtStep * frac);
        } else {
          runningAngle += vMid * dtStep;
        }

        if (i < CURVE_SAMPLES && u + du > this.uSettle) {
          runningAngle = targetAngle;
        }
        this.curveAngles[i] = runningAngle;
        this.curveVelocities[i] = vCurr;
        continue;
      }

      const t = clamp((u - this.uSettle) / (1 - this.uSettle), 0, 1);
      const decay = (1 - t) * (1 - t);
      const settleOffset = settleAmp * Math.sin(TWO_PI * t) * decay;
      const dOffsetDt =
        settleAmp *
        (TWO_PI * Math.cos(TWO_PI * t) * decay - 2 * (1 - t) * Math.sin(TWO_PI * t));
      this.curveAngles[i] = targetAngle + settleOffset;
      this.curveVelocities[i] = dOffsetDt / dtSettle;
    }

    // Guarantee exact terminal landing
    this.curveAngles[CURVE_SAMPLES] = targetAngle;
    this.curveVelocities[CURVE_SAMPLES] = 0;
  }

  /**
   * Precomputes the 'hold' ("Net blijven hangen!") suspense curve:
   * - Creeps clockwise inside winnerIndex right up against the NEXT peg crest (peakAngle = targetAngle + rollbackDist)
   * - Holds an agonizing ~1.55s stall straining against the flapper as velocity dies to ~0.008 -> 0 rad/s
   * - Fails to overcome the flapper at uFlip (~0.85s before end) and rolls gently BACKWARD by rollbackDist
   *   onto exact targetAngle strictly inside winnerIndex (never crossing forward or backward across a peg).
   */
  private buildHoldSuspenseCurve(
    startAngle: number,
    targetAngle: number,
    durationSec: number,
    delta: number,
    crestMargin: number,
    rollbackDist: number,
    count: number
  ): void {
    const peakAngle = targetAngle + rollbackDist;
    const totalTravel = peakAngle - startAngle;

    // Stall creep distance strictly inside winnerIndex right up to peakAngle
    const stallApproachOffset = Math.min(0.048, Math.max(0.024, 0.16 * delta));
    const stallStartAngle = peakAngle - stallApproachOffset;

    // Earlier Act 4a crawl over 2-3 pegs before entering the final edge-of-the-pin stall
    const desiredCrawlSlices =
      count <= 2 ? 1.55 : count <= 4 ? 2.1 : clamp(2.6 + (count - 6) * 0.025, 2.5, 3.2);
    const rawCrawlBeforeStall = desiredCrawlSlices * delta - stallApproachOffset;
    const crawlBeforeStall = Math.max(
      delta * 0.45,
      Math.min(rawCrawlBeforeStall, totalTravel * 0.13)
    );

    const photoStartAngle = stallStartAngle - crawlBeforeStall;
    const pullbackAngle = startAngle - PULLBACK_RAD;
    const mainTravel = photoStartAngle - pullbackAngle;

    const dtMain = (this.uPhoto - this.uLaunch) * durationSec;
    const dtCrawl = (this.uStallStart - this.uPhoto) * durationSec;
    const dtStall = (this.uFlip - this.uStallStart) * durationSec; // ~1.55s
    const dtRollback = (1 - this.uFlip) * durationSec; // ~0.85s

    // 1. Edge-of-the-pin stall velocity shape on t in [0, 1]: dies smoothly down to 0 right at peakAngle
    const evalRawHoldStall = (t: number): number => {
      const rem = Math.max(0, 1 - t);
      return Math.pow(rem, 2.35) * (0.3 + 1.9 * Math.pow(rem, 1.8));
    };

    const stallSteps = 200;
    let intStallRaw = 0;
    for (let i = 0; i <= stallSteps; i++) {
      const t = i / stallSteps;
      const w = i === 0 || i === stallSteps ? 0.5 : 1.0;
      intStallRaw += w * evalRawHoldStall(t);
    }
    intStallRaw *= dtStall / stallSteps;
    const stallScale = stallApproachOffset / Math.max(1e-6, intStallRaw);
    const vStallEntry = evalRawHoldStall(0) * stallScale;

    // 2. Act 4a approach crawl matching smoothly down to vStallEntry
    const avgCrawl = crawlBeforeStall / dtCrawl;
    const crawlPow = 1.65;
    const vPhotoStart = Math.max(
      vStallEntry * 1.4,
      vStallEntry + (crawlPow + 1) * (avgCrawl - vStallEntry)
    );

    // 3. Main spin segment [uLaunch, uPhoto] covering mainTravel
    const mainSteps = 400;
    let intBase = 0;
    let intBump = 0;
    for (let i = 0; i <= mainSteps; i++) {
      const t = i / mainSteps;
      const w = i === 0 || i === mainSteps ? 0.5 : 1.0;
      const vBase = vPhotoStart * (3 * t * t - 2 * t * t * t);
      const launchRamp = smoothstep(0, 0.11, t);
      const decay = Math.pow(Math.max(0, 1 - t * t), 2.15);
      intBase += w * vBase;
      intBump += w * launchRamp * decay;
    }
    const stepDtMain = dtMain / mainSteps;
    intBase *= stepDtMain;
    intBump *= stepDtMain;
    const mainBumpScale = Math.max(0, (mainTravel - intBase) / Math.max(1e-6, intBump));

    const evalForwardVelocity = (u: number): number => {
      if (u <= this.uLaunch) {
        return 0;
      }
      if (u < this.uPhoto) {
        const t = (u - this.uLaunch) / (this.uPhoto - this.uLaunch);
        const vBase = vPhotoStart * (3 * t * t - 2 * t * t * t);
        const launchRamp = smoothstep(0, 0.11, t);
        const decay = Math.pow(Math.max(0, 1 - t * t), 2.15);
        return vBase + mainBumpScale * launchRamp * decay;
      }
      if (u < this.uStallStart) {
        const t = (u - this.uPhoto) / (this.uStallStart - this.uPhoto);
        return vStallEntry + (vPhotoStart - vStallEntry) * Math.pow(1 - t, crawlPow);
      }
      if (u < this.uFlip) {
        const t = (u - this.uStallStart) / (this.uFlip - this.uStallStart);
        return evalRawHoldStall(t) * stallScale;
      }
      return 0;
    };

    const segmentMilestones: Array<{ u0: number; u1: number; a0: number; a1: number }> = [
      { u0: this.uLaunch, u1: this.uPhoto, a0: pullbackAngle, a1: photoStartAngle },
      { u0: this.uPhoto, u1: this.uStallStart, a0: photoStartAngle, a1: stallStartAngle },
      { u0: this.uStallStart, u1: this.uFlip, a0: stallStartAngle, a1: peakAngle },
    ];

    const segScale: number[] = [];
    for (const seg of segmentMilestones) {
      const subSteps = 160;
      const duSeg = (seg.u1 - seg.u0) / subSteps;
      let rawInt = 0;
      for (let j = 0; j <= subSteps; j++) {
        const uSample = seg.u0 + j * duSeg;
        const w = j === 0 || j === subSteps ? 0.5 : 1.0;
        rawInt += w * evalForwardVelocity(uSample);
      }
      rawInt *= duSeg * durationSec;
      const desiredDisp = seg.a1 - seg.a0;
      segScale.push(rawInt > 1e-8 ? desiredDisp / rawInt : 1.0);
    }

    const pullbackDurSec = COUNTDOWN_DURATION_SEC - PULLBACK_START_SEC;
    const du = 1 / CURVE_SAMPLES;
    const dtStep = du * durationSec;
    this.curveAngles[0] = startAngle;
    this.curveVelocities[0] = 0;

    let runningAngle = startAngle;
    let activeSegIdx = 0;

    for (let i = 1; i <= CURVE_SAMPLES; i++) {
      const u = i * du;
      const uPrev = (i - 1) * du;

      if (u <= this.uLaunch) {
        if (u <= this.uPullbackStart) {
          this.curveAngles[i] = startAngle;
          this.curveVelocities[i] = 0;
          runningAngle = startAngle;
        } else {
          const t = (u - this.uPullbackStart) / (this.uLaunch - this.uPullbackStart);
          const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
          const angle = startAngle - PULLBACK_RAD * ease;
          const vel = (-PULLBACK_RAD * 0.5 * Math.PI * Math.sin(Math.PI * t)) / pullbackDurSec;
          this.curveAngles[i] = angle;
          this.curveVelocities[i] = vel;
          runningAngle = angle;
        }
        continue;
      }

      if (u <= this.uFlip) {
        while (
          activeSegIdx < segmentMilestones.length - 1 &&
          u > segmentMilestones[activeSegIdx].u1
        ) {
          activeSegIdx++;
        }

        const uMid = 0.5 * (uPrev + u);
        let midSegIdx = activeSegIdx;
        while (midSegIdx > 0 && uMid < segmentMilestones[midSegIdx].u0) {
          midSegIdx--;
        }
        const scale = segScale[midSegIdx];
        const vMid = evalForwardVelocity(uMid) * scale;
        const vCurr = evalForwardVelocity(u) * segScale[activeSegIdx];

        if (uPrev < this.uLaunch) {
          const frac = (u - this.uLaunch) / du;
          runningAngle = pullbackAngle + vMid * (dtStep * frac);
        } else {
          runningAngle += vMid * dtStep;
        }

        if (i < CURVE_SAMPLES && u + du > this.uFlip) {
          runningAngle = peakAngle;
        }
        this.curveAngles[i] = runningAngle;
        this.curveVelocities[i] = vCurr;
        continue;
      }

      // Gentle backward rollback off the brass flapper: peakAngle -> targetAngle
      const s = clamp((u - this.uFlip) / (1 - this.uFlip), 0, 1);
      // Breathless 8% apex hold, then smooth cosine ease backward to rest cleanly at 94%
      const rStart = 0.08;
      const rEnd = 0.94;
      if (s <= rStart) {
        this.curveAngles[i] = peakAngle;
        this.curveVelocities[i] = 0;
      } else if (s >= rEnd) {
        this.curveAngles[i] = targetAngle;
        this.curveVelocities[i] = 0;
      } else {
        const rt = (s - rStart) / (rEnd - rStart);
        const ease = 0.5 - 0.5 * Math.cos(Math.PI * rt);
        const dEaseDt = 0.5 * Math.PI * Math.sin(Math.PI * rt);
        this.curveAngles[i] = peakAngle - rollbackDist * ease;
        this.curveVelocities[i] = (-rollbackDist * dEaseDt) / ((rEnd - rStart) * dtRollback);
      }
    }

    // Keep crestMargin referenced cleanly for readability and guarantee exact terminal landing
    void crestMargin;
    this.curveAngles[CURVE_SAMPLES] = targetAngle;
    this.curveVelocities[CURVE_SAMPLES] = 0;
  }

  private sampleCurve(progress: number): { angle: number; velocity: number } {
    const p = clamp(progress, 0, 1);
    const fIdx = p * CURVE_SAMPLES;
    const i0 = Math.min(CURVE_SAMPLES - 1, Math.floor(fIdx));
    const i1 = i0 + 1;
    const frac = fIdx - i0;
    const angle =
      this.curveAngles[i0] + (this.curveAngles[i1] - this.curveAngles[i0]) * frac;
    const velocity =
      this.curveVelocities[i0] +
      (this.curveVelocities[i1] - this.curveVelocities[i0]) * frac;
    return { angle, velocity };
  }

  private getPhaseForProgress(progress: number): AppPhase {
    if (progress < this.uLaunch) {
      return 'countdown';
    }
    if (progress < this.uTension) {
      return 'spinning';
    }
    if (progress < this.uPhoto) {
      return 'tension';
    }
    if (progress < 1) {
      return 'photofinish';
    }
    return 'celebration';
  }

  private getCountdownBeatIndexForSec(elapsedSec: number): number {
    let idx = 0;
    for (let i = 0; i < COUNTDOWN_BEATS.length; i++) {
      if (elapsedSec >= COUNTDOWN_BEATS[i].timeSec) {
        idx = i;
      }
    }
    return idx;
  }

  /**
   * Computes physical 3D derailment transform and full multi-act Elf Rescue choreography
   * across [0, 53.80s], ending cleanly in 'respin_ready' (waiting for Spacebar!).
   */
  private evaluateDerailment(dt: number, emitEvents: boolean): SpinUpdate {
    const t = clamp(this.derailElapsed, 0, DERAIL_TOTAL_DURATION);
    const dir = this.derailDir;
    const count = Math.max(1, this.participantCount);
    const delta = TWO_PI / count;
    const crashX = dir * DERAIL_CRASH_DIST_X;
    const crashZ = DERAIL_CRASH_OFFSET_Z;
    const crashOffsetY = getCrashOffsetY(dir);
    const crashTiltX = DERAIL_CRASH_TILT_X;
    const crashTiltY = -dir * DERAIL_CRASH_TILT_Y_MAG;
    const crashPos = this.getCrashPos(dir);

    let offsetX = 0;
    let offsetY = 0;
    let offsetZ = 0;
    let tiltX = 0;
    let tiltY = 0;
    let wobbleIntensity = 0;
    let isDetached = false;
    let stage: DerailStage = 'wobble';
    let stageProgress = 0;
    let phase: AppPhase = 'derailing';
    let pegPassEvents = 0;
    let tensionFactor = 0;

    if (t < DERAIL_WOBBLE_END) {
      // Stage 1: Wobble & axle bearing failure (0.00s -> 1.15s)
      stage = 'wobble';
      phase = 'derailing';
      isDetached = false;
      const s = clamp(t / DERAIL_WOBBLE_END, 0, 1);
      stageProgress = s;
      wobbleIntensity = smoothstep(0, 1, s);
      tensionFactor = 0.72 * (1 - 0.3 * s);

      const oscAngle = t * (15 + 9 * s);
      const amp = 0.21 * Math.pow(s, 1.35);
      tiltX = Math.sin(oscAngle) * amp;
      tiltY = Math.cos(oscAngle * 1.18) * amp * 0.9;
      offsetZ = 0.44 * Math.pow(s, 1.8);
      offsetX = Math.sin(oscAngle * 1.7) * 0.09 * s;
      offsetY = Math.cos(oscAngle * 1.3) * 0.05 * s;

      // Wheel continues spinning on axle while shuddering loose
      const spinVel = Math.max(0.35, this.derailStartVel * (1 - 0.28 * s));
      this.currentAngularVelocity = spinVel;
      this.currentSpinAngle += spinVel * dt;
      this.derailPrevOffsetX = 0;

      const currPegFloor = Math.floor((Math.PI / 2 + this.currentSpinAngle) / delta);
      pegPassEvents = emitEvents ? Math.abs(currPegFloor - this.lastPegFloor) : 0;
      this.lastPegFloor = currPegFloor;

      if (emitEvents) {
        if (!this.derailWobbleFired) {
          this.derailWobbleFired = true;
          this.callbacks.onDerailWobble?.();
        }
        if (s > 0.25) {
          this.triggerCameraShake(0.14 * s);
        }
      }
    } else if (t < DERAIL_CRASH_TIME) {
      // Stage 2: Detached runaway roll far off the raised stage steps into the snow (1.15s -> 3.60s)
      stage = 'rolling';
      phase = 'derailing';
      isDetached = true;
      wobbleIntensity = 1.0;

      const rt = t - DERAIL_WOBBLE_END;
      const rollDur = DERAIL_CRASH_TIME - DERAIL_WOBBLE_END; // 2.45s
      const rn = clamp(rt / rollDur, 0, 1);
      stageProgress = rn;

      // Smooth curved path sideways & forward past stage steps into snow (clear of HeroGiftBox at (0,0,3.6))
      offsetX = crashX * (1 - Math.pow(1 - rn, 1.85));
      offsetZ = 0.44 + (crashZ - 0.44) * (1 - Math.pow(1 - rn, 2.15));

      // Couple wheel spin rotation directly to horizontal roll distance (true non-slip rolling!)
      const deltaX = offsetX - this.derailPrevOffsetX;
      this.derailPrevOffsetX = offsetX;
      const rollDeltaAngle = deltaX / WHEEL_RADIUS;
      this.currentSpinAngle += rollDeltaAngle;
      this.currentAngularVelocity = dt > 1e-5 ? rollDeltaAngle / dt : 0;
      this.lastPegFloor = Math.floor((Math.PI / 2 + this.currentSpinAngle) / delta);

      // Step-aware floor height matching StageEnvironment decks -> Tier 2 -> Tier 3 -> snow
      const radialDist = Math.hypot(offsetX, offsetZ);
      const step1Drop = smoothstep(5.35, 5.65, radialDist);
      const step2Drop = smoothstep(6.25, 6.55, radialDist);
      const step3Drop = smoothstep(7.4, 7.75, radialDist);
      const stageFloorY = -(step1Drop * 0.265 + step2Drop * 0.24 + step3Drop * 0.205);
      const rollingFloorOffsetY = DERAIL_FLOOR_OFFSET_Y + stageFloorY;

      // Piecewise gravity & 3 stage-step bounces dropping into outer snow
      if (rt < DERAIL_BOUNCE1_TIME) {
        offsetY = DERAIL_POP_VY * rt - 0.5 * DERAIL_GRAVITY * rt * rt;
      } else if (rt < DERAIL_BOUNCE2_TIME) {
        const bt = rt - DERAIL_BOUNCE1_TIME;
        offsetY = rollingFloorOffsetY + DERAIL_BOUNCE1_VY * bt - 0.5 * DERAIL_GRAVITY * bt * bt;
      } else if (rt < DERAIL_BOUNCE3_TIME) {
        const bt = rt - DERAIL_BOUNCE2_TIME;
        offsetY = rollingFloorOffsetY + DERAIL_BOUNCE2_VY * bt - 0.5 * DERAIL_GRAVITY * bt * bt;
      } else if (rt < DERAIL_BOUNCE_SETTLE_TIME) {
        const bt = rt - DERAIL_BOUNCE3_TIME;
        offsetY = rollingFloorOffsetY + DERAIL_BOUNCE3_VY * bt - 0.5 * DERAIL_GRAVITY * bt * bt;
      } else {
        offsetY = rollingFloorOffsetY;
      }
      offsetY = Math.max(rollingFloorOffsetY, offsetY);

      // Rolling coin-wobble gradually escalating into dramatic near-flat topple in the snow
      const toppleStart = 1.68;
      if (rt < toppleStart) {
        const wobblePhase = rt / toppleStart;
        tiltX = 0.16 * Math.sin(rt * 11.2) * (0.35 + 0.65 * wobblePhase);
        tiltY = dir * (0.22 + 0.12 * Math.sin(rt * 7.0));
      } else {
        const ts = smoothstep(toppleStart, rollDur, rt);
        const coinShake = Math.sin((rt - toppleStart) * 15) * 0.08 * (1 - ts);
        tiltX = 0.12 * (1 - ts) + crashTiltX * ts + coinShake;
        tiltY = dir * 0.24 * (1 - ts) + crashTiltY * ts;
        offsetY = rollingFloorOffsetY + (crashOffsetY - rollingFloorOffsetY) * ts * ts;
      }

      if (emitEvents) {
        if (!this.derailDetachFired) {
          this.derailDetachFired = true;
          this.triggerCameraShake(0.45);
          this.callbacks.onDerailDetach?.();
        }
        if (!this.derailBounce1Fired && rt >= DERAIL_BOUNCE1_TIME) {
          this.derailBounce1Fired = true;
          this.triggerCameraShake(0.42);
          this.callbacks.onDerailBounce?.(1.0);
        }
        if (!this.derailBounce2Fired && rt >= DERAIL_BOUNCE2_TIME) {
          this.derailBounce2Fired = true;
          this.triggerCameraShake(0.32);
          this.callbacks.onDerailBounce?.(0.75);
        }
        if (!this.derailBounce3Fired && rt >= DERAIL_BOUNCE3_TIME) {
          this.derailBounce3Fired = true;
          this.triggerCameraShake(0.22);
          this.callbacks.onDerailBounce?.(0.48);
        }
      }
    } else if (t < DERAIL_ELF_PEEK_START) {
      // Stage 3: Comedic dramatic pause after crash (3.60s -> 5.00s, 1.40s)
      stage = 'crashed';
      phase = 'derailing';
      isDetached = true;
      wobbleIntensity = 0.25;

      const ct = t - DERAIL_CRASH_TIME;
      stageProgress = clamp(ct / (DERAIL_ELF_PEEK_START - DERAIL_CRASH_TIME), 0, 1);
      const clatter = Math.exp(-7.5 * ct) * Math.sin(ct * 20);
      offsetX = crashX;
      offsetY = crashOffsetY + Math.abs(clatter) * 0.06;
      offsetZ = crashZ;
      tiltX = crashTiltX + clatter * 0.055;
      tiltY = crashTiltY + clatter * 0.04;
      this.currentAngularVelocity = 0;

      if (emitEvents && !this.derailCrashFired) {
        this.derailCrashFired = true;
        this.triggerCameraShake(0.48);
        this.callbacks.onDerailCrash?.();
      }
    } else if (t < DERAIL_ELF_INSPECT_START) {
      // Stage 4: Elf Peek (5.00s -> 7.40s, 2.40s): 3 cute elves shyly peek out behind trees & stand
      stage = 'elf_peek';
      phase = 'derailing';
      isDetached = true;
      wobbleIntensity = 0.12;
      stageProgress = clamp(
        (t - DERAIL_ELF_PEEK_START) / (DERAIL_ELF_INSPECT_START - DERAIL_ELF_PEEK_START),
        0,
        1
      );

      offsetX = crashX;
      offsetY = crashOffsetY;
      offsetZ = crashZ;
      tiltX = crashTiltX;
      tiltY = crashTiltY;
      this.currentAngularVelocity = 0;

      if (emitEvents && !this.elfPeekFired) {
        this.elfPeekFired = true;
        this.callbacks.onElfPeek?.();
      }
    } else if (t < DERAIL_ELF_CALL_START) {
      // Stage 5: Elf Inspect & Huddle Discussion (7.40s -> 12.60s, 5.20s)
      stage = 'elf_inspect';
      phase = 'derailing';
      isDetached = true;
      wobbleIntensity = 0.08;
      stageProgress = clamp(
        (t - DERAIL_ELF_INSPECT_START) / (DERAIL_ELF_CALL_START - DERAIL_ELF_INSPECT_START),
        0,
        1
      );

      offsetX = crashX;
      offsetY = crashOffsetY;
      offsetZ = crashZ;
      tiltX = crashTiltX;
      tiltY = crashTiltY;
      this.currentAngularVelocity = 0;

      if (emitEvents && !this.elfInspectFired) {
        this.elfInspectFired = true;
        this.callbacks.onElfInspect?.();
      }
    } else if (t < DERAIL_ELF_REPAIR_START) {
      // Stage 6: Helpdesk Phone Call (12.60s -> 39.60s, 27.00s):
      // dial (2.4s) -> iPhone marimba ring (4.6s) -> ~19.2s elf-brabbel call -> hangup & lightbulb!
      stage = 'elf_call';
      phase = 'derailing';
      isDetached = true;
      wobbleIntensity = 0.06;
      stageProgress = clamp(
        (t - DERAIL_ELF_CALL_START) / (DERAIL_ELF_REPAIR_START - DERAIL_ELF_CALL_START),
        0,
        1
      );

      offsetX = crashX;
      offsetY = crashOffsetY;
      offsetZ = crashZ;
      tiltX = crashTiltX;
      tiltY = crashTiltY;
      this.currentAngularVelocity = 0;

      if (emitEvents) {
        if (!this.elfCallDialFired) {
          this.elfCallDialFired = true;
          this.callbacks.onElfCallDial?.();
        }
        if (!this.elfCallRingFired && stageProgress >= ELF_CALL_DIAL_END) {
          this.elfCallRingFired = true;
          this.callbacks.onElfCallRing?.();
        }
        if (!this.elfCallTalkFired && stageProgress >= ELF_CALL_RING_END) {
          this.elfCallTalkFired = true;
          this.callbacks.onElfCallTalk?.();
        }
        if (!this.elfCallHangupFired && stageProgress >= ELF_CALL_TALK_END) {
          this.elfCallHangupFired = true;
          this.callbacks.onElfCallHangup?.();
        }
        if (!this.elfLightbulbFired && stageProgress >= ELF_CALL_TALK_END) {
          this.elfLightbulbFired = true;
          this.callbacks.onElfLightbulb?.();
        }
      }
    } else if (t < DERAIL_ELF_MOUNT_START) {
      // Stage 7: Extended 3-Act Elf Repair Workshop (39.60s -> 49.60s, 10.00s): 10 strikes!
      stage = 'elf_repair';
      phase = 'recovering';
      isDetached = true;
      const repairDur = DERAIL_ELF_MOUNT_START - DERAIL_ELF_REPAIR_START;
      stageProgress = clamp((t - DERAIL_ELF_REPAIR_START) / repairDur, 0, 1);
      wobbleIntensity = Math.max(0, 0.35 * (1 - stageProgress));

      // Sum crisp comedic jolt impulses from each mallet whack so you see the wheel bounce on every hit!
      let jolt = 0;
      for (const hitP of ELF_REPAIR_HIT_PROGRESS) {
        if (stageProgress >= hitP) {
          const dtHit = (stageProgress - hitP) * repairDur;
          jolt += Math.exp(-12 * dtHit) * Math.sin(dtHit * 38);
        }
      }

      offsetX = crashX + jolt * 0.04;
      offsetY = crashOffsetY + Math.abs(jolt) * 0.09;
      offsetZ = crashZ;
      tiltX = crashTiltX + jolt * 0.075;
      tiltY = crashTiltY + jolt * 0.045;
      this.currentAngularVelocity = 0;

      if (emitEvents) {
        if (!this.elfRepairStartFired) {
          this.elfRepairStartFired = true;
          this.callbacks.onDerailRecoverStart?.();
          this.callbacks.onElfRepairStart?.();
        }
        if (!this.elfRepairChatterFired && stageProgress >= ELF_REPAIR_MID_CHATTER_PROGRESS) {
          this.elfRepairChatterFired = true;
          this.callbacks.onElfRepairChatter?.();
        }
        while (
          this.elfRepairHitsFired < ELF_REPAIR_HIT_PROGRESS.length &&
          stageProgress >= ELF_REPAIR_HIT_PROGRESS[this.elfRepairHitsFired]
        ) {
          this.elfRepairHitsFired++;
          this.triggerCameraShake(0.16);
          this.callbacks.onElfRepairHit?.();
        }
      }
    } else if (t < DERAIL_TOTAL_DURATION) {
      // Stage 8: Elf Mount (49.60s -> 53.80s, 4.20s): heave upright, carry back from snow, & lock onto axle!
      stage = 'elf_mount';
      phase = 'recovering';
      const mountDur = DERAIL_TOTAL_DURATION - DERAIL_ELF_MOUNT_START;
      stageProgress = clamp((t - DERAIL_ELF_MOUNT_START) / mountDur, 0, 1);
      wobbleIntensity = 0;

      if (emitEvents && !this.elfMountStartFired) {
        this.elfMountStartFired = true;
        this.callbacks.onElfMountStart?.();
      }

      if (stageProgress < 0.24) {
        // Sub-phase A (0.00 -> 0.24): Heave fallen wheel upright from outer snow with effort bounce
        const a = smoothstep(0, 0.24, stageProgress);
        const effortHop = Math.sin(Math.PI * a) * 0.22;
        offsetX = crashX;
        offsetY = crashOffsetY + (-0.65 - crashOffsetY) * a + effortHop;
        offsetZ = crashZ;
        tiltX = crashTiltX * (1 - a);
        tiltY = crashTiltY * (1 - a);
        isDetached = true;
      } else if (stageProgress < 0.84) {
        // Sub-phase B (0.24 -> 0.84): Carry upright wheel together back up the steps with walking bob
        const b = clamp((stageProgress - 0.24) / 0.6, 0, 1);
        const eb = smoothstep(0, 1, b);
        const walkBob = Math.abs(Math.sin(b * Math.PI * 8)) * 0.14 * (1 - 0.35 * eb);
        offsetX = crashX * (1 - eb);
        offsetZ = crashZ + (0.25 - crashZ) * eb;
        offsetY = -0.65 * (1 - eb) + walkBob;
        tiltX = Math.sin(b * Math.PI * 8) * 0.035 * (1 - eb);
        tiltY = Math.cos(b * Math.PI * 8) * 0.04 * (1 - eb);
        isDetached = true;
      } else if (stageProgress < ELF_MOUNT_LOCK_PROGRESS) {
        // Sub-phase C (0.84 -> 0.94): Final heave-push straight onto the stand axle
        const c = smoothstep(0.84, ELF_MOUNT_LOCK_PROGRESS, stageProgress);
        offsetX = 0;
        offsetZ = 0.25 * (1 - c);
        offsetY = 0.06 * Math.sin(Math.PI * c);
        tiltX = 0;
        tiltY = 0;
        isDetached = true;
      } else {
        // Sub-phase D (0.94 -> 1.00): Locked cleanly onto stand axle while elves cheer!
        offsetX = 0;
        offsetY = 0;
        offsetZ = 0;
        tiltX = 0;
        tiltY = 0;
        isDetached = false;

        if (emitEvents && !this.derailLockedFired) {
          this.derailLockedFired = true;
          this.triggerCameraShake(0.24);
          this.callbacks.onDerailLocked?.();
        }
      }

      this.currentAngularVelocity = 0;
      this.lastPegFloor = Math.floor((Math.PI / 2 + this.currentSpinAngle) / delta);
    } else {
      // Stage 9 (t >= 53.80s): Pause cleanly in 'respin_ready' waiting for Spacebar!
      stage = 'respin_ready';
      phase = 'respin_ready';
      stageProgress = 1;
      isDetached = false;
      wobbleIntensity = 0;
      offsetX = 0;
      offsetY = 0;
      offsetZ = 0;
      tiltX = 0;
      tiltY = 0;
      this.currentAngularVelocity = 0;

      if (emitEvents && !this.derailLockedFired) {
        this.derailLockedFired = true;
        this.triggerCameraShake(0.24);
        this.callbacks.onDerailLocked?.();
      }
    }

    const derailTransform: DerailTransform = {
      offsetX,
      offsetY,
      offsetZ,
      tiltX,
      tiltY,
      wobbleIntensity,
      isDetached,
      stage,
      rollDir: dir,
      stageProgress,
      crashPos,
    };
    this.currentDerail = derailTransform;

    if (emitEvents && phase !== this.lastEmittedPhase) {
      this.lastEmittedPhase = phase;
      this.callbacks.onPhaseChange?.(phase);
    }

    const localAngle = (((Math.PI / 2 + this.currentSpinAngle) % TWO_PI) + TWO_PI) % TWO_PI;
    const currentSliceIndex = getSliceIndexAtAngle(this.currentSpinAngle, count);
    const pointerPhaseInSlice = clamp(
      (localAngle - currentSliceIndex * delta) / delta,
      0,
      0.999999
    );

    const update: SpinUpdate = {
      spinAngle: this.currentSpinAngle,
      angularVelocity: this.currentAngularVelocity,
      progress: DERAIL_TRIGGER_PROGRESS,
      phase,
      currentSliceIndex,
      tensionFactor,
      pegPassEvents,
      nearMissIntensity: 0,
      pointerPhaseInSlice,
      derail: derailTransform,
    };

    // At 16.45s, pause cleanly in 'respin_ready' (NO automatic respin!) waiting for Spacebar
    if (emitEvents && t >= DERAIL_TOTAL_DURATION && !this.respinReadyFired) {
      this.respinReadyFired = true;
      this.derailActive = false;
      this.spinning = false;
      this.callbacks.onRespinReady?.();
    }

    return update;
  }

  private buildUpdateFromProgress(progress: number, emitEvents: boolean): SpinUpdate {
    const p = clamp(progress, 0, 1);
    const durationSec = this.activeResult?.durationSec ?? 21.5;
    const elapsedSec = p * durationSec;
    const { angle, velocity } = this.sampleCurve(p);
    const count = Math.max(1, this.participantCount);
    const delta = TWO_PI / count;

    const currPegFloor = Math.floor((Math.PI / 2 + angle) / delta);
    let pegPassEvents = emitEvents ? Math.abs(currPegFloor - this.lastPegFloor) : 0;
    // Suppress any spurious peg events during 'hold' edge-of-pin stall & gentle backward rollback
    if (this.activeFinishStyle === 'hold' && p >= this.uStallStart) {
      pegPassEvents = 0;
    }
    this.lastPegFloor = currPegFloor;

    this.currentSpinAngle = angle;
    this.currentAngularVelocity = velocity;

    const phase = this.getPhaseForProgress(p);
    const localAngle = (((Math.PI / 2 + angle) % TWO_PI) + TWO_PI) % TWO_PI;
    const currentSliceIndex = getSliceIndexAtAngle(angle, count);
    const pointerPhaseInSlice = clamp(
      (localAngle - currentSliceIndex * delta) / delta,
      0,
      0.999999
    );

    // Tension ramp: builds across Act 3 (0.15 -> 0.75), climbs to 1.0 during Act 4 crawl,
    // stays pinned at peak 1.0 across the entire Schijnstop fake-stop stall for pounding heartbeat!
    let tensionFactor = 0;
    if (p >= this.uTension && p < this.uPhoto) {
      const t = (p - this.uTension) / (this.uPhoto - this.uTension);
      tensionFactor = 0.15 + 0.6 * smoothstep(0, 1, t);
    } else if (p >= this.uPhoto && p < this.uStallStart) {
      const t = (p - this.uPhoto) / (this.uStallStart - this.uPhoto);
      tensionFactor = 0.75 + 0.23 * smoothstep(0, 1, t);
    } else if (p >= this.uStallStart && p < this.uFlip) {
      const t = (p - this.uStallStart) / (this.uFlip - this.uStallStart);
      tensionFactor = 0.98 + 0.02 * smoothstep(0, 0.2, t);
    } else if (p >= this.uFlip && p < 1) {
      const t = (p - this.uFlip) / (1 - this.uFlip);
      tensionFactor = 0.85 * (1 - 0.7 * t);
    }

    // Near-miss intensity peaks at 1.0 across the entire fake-stop peg hover & surprise flip
    const distToPeg = Math.min(pointerPhaseInSlice, 1 - pointerPhaseInSlice);
    const pegProximity = clamp(1 - distToPeg / 0.16, 0, 1);
    let nearMissIntensity = 0;
    if (p >= this.uTension && p < 1) {
      const stallBoost =
        p >= this.uStallStart && p <= this.uFlip + 0.015
          ? 0.85 + 0.15 * Math.sin(elapsedSec * 7.5)
          : 0;
      nearMissIntensity = clamp(
        Math.max(pegProximity * (0.35 + 0.65 * tensionFactor), stallBoost),
        0,
        1
      );
    }

    if (emitEvents) {
      // Timed 2.75s Get Ready countdown beats
      if (p < this.uLaunch) {
        const beatIdx = this.getCountdownBeatIndexForSec(elapsedSec);
        if (beatIdx > this.lastCountdownStep) {
          this.lastCountdownStep = beatIdx;
          const beat = COUNTDOWN_BEATS[beatIdx];
          this.callbacks.onCountdownTick?.(beat.label);
          this.triggerCameraShake(beat.shake);
        }
      } else if (!this.launchDropFired) {
        // Exact t = 2.75s explosive launch drop!
        this.launchDropFired = true;
        this.callbacks.onCountdownTick?.(null);
        this.callbacks.onLaunchDrop?.();
        this.triggerCameraShake(0.38);
      }

      if (phase !== this.lastEmittedPhase) {
        this.lastEmittedPhase = phase;
        this.callbacks.onPhaseChange?.(phase);
      }

      // Fly-by whoosh triggers across Act 2 fly-by passes
      if (p >= this.uLaunch && p < this.uTension) {
        const spinU = (p - this.uLaunch) / Math.max(1e-5, this.uTension - this.uLaunch);
        if (spinU >= 0.14) {
          const flybyIdx = spinU < 0.44 ? 0 : spinU < 0.74 ? 1 : 2;
          if (flybyIdx !== this.lastFlybyIndex) {
            this.lastFlybyIndex = flybyIdx;
            this.callbacks.onFlybyWhoosh?.(flybyIdx);
          }
        }
      }

      // Finale cliffhanger climax: either unexpected flip across peg ('flip') or edge-of-pin hold ('hold')
      if (this.activeFinishStyle === 'hold') {
        if (!this.cliffhangerHoldFired && p >= this.uFlip) {
          this.cliffhangerHoldFired = true;
          this.triggerCameraShake(0.14);
          this.callbacks.onCliffhangerHold?.();
        }
      } else if (!this.finalPegClearedFired && p >= this.uFlip) {
        this.finalPegClearedFired = true;
        this.triggerCameraShake(0.32);
        this.callbacks.onFinalPegClear?.();
      }
    }

    if (p >= 1) {
      this.spinning = false;
    }

    return {
      spinAngle: angle,
      angularVelocity: velocity,
      progress: p,
      phase,
      currentSliceIndex,
      tensionFactor,
      pegPassEvents,
      nearMissIntensity,
      pointerPhaseInSlice,
      derail: null,
    };
  }

  /**
   * Secret host trigger (key "a"): immediately initiates wheel derailment from the
   * current live spinAngle & velocity during spinning/tension/photofinish (even on respin),
   * or arms derailment during countdown. Returns false if idle or already derailing/recovering.
   */
  triggerManualDerail(): boolean {
    if (!this.spinning || !this.activeResult || this.derailActive) {
      return false;
    }

    const progress = clamp(this.spinElapsed / this.activeResult.durationSec, 0, 1);
    const phase = this.getPhaseForProgress(progress);

    if (phase === 'countdown') {
      this.willDerail = true;
      return true;
    }

    if (phase === 'spinning' || phase === 'tension' || phase === 'photofinish') {
      this.willDerail = true;
      this.derailActive = true;
      this.derailElapsed = 0;
      this.derailPrevOffsetX = 0;
      this.derailDir = cryptoRandomInt(2) === 0 ? 1 : -1;
      this.derailStartVel = Math.max(0.45, Math.abs(this.currentAngularVelocity));
      this.derailWobbleFired = true;
      this.derailDetachFired = false;
      this.derailBounce1Fired = false;
      this.derailBounce2Fired = false;
      this.derailBounce3Fired = false;
      this.derailCrashFired = false;
      this.elfPeekFired = false;
      this.elfInspectFired = false;
      this.elfCallDialFired = false;
      this.elfCallRingFired = false;
      this.elfCallTalkFired = false;
      this.elfCallHangupFired = false;
      this.elfLightbulbFired = false;
      this.elfRepairStartFired = false;
      this.elfRepairChatterFired = false;
      this.elfRepairHitsFired = 0;
      this.elfMountStartFired = false;
      this.derailLockedFired = false;
      this.respinReadyFired = false;

      this.currentDerail = {
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0,
        tiltX: 0,
        tiltY: 0,
        wobbleIntensity: 0.05,
        isDetached: false,
        stage: 'wobble',
        rollDir: this.derailDir,
        stageProgress: 0,
        crashPos: this.getCrashPos(this.derailDir),
      };

      this.callbacks.onCountdownTick?.(null);
      this.callbacks.onDerailWobble?.();
      if (this.lastEmittedPhase !== 'derailing') {
        this.lastEmittedPhase = 'derailing';
        this.callbacks.onPhaseChange?.('derailing');
      }
      return true;
    }

    return false;
  }

  /**
   * Advances the active spin (or active derailment/recovery choreography) by dt seconds.
   */
  updateSpin(dt: number): SpinUpdate | null {
    if (!this.activeResult || !this.spinning) {
      return null;
    }
    const clampedDt = clamp(dt, 0, 0.1);

    if (this.derailActive) {
      this.derailElapsed = Math.min(DERAIL_TOTAL_DURATION, this.derailElapsed + clampedDt);
      return this.evaluateDerailment(clampedDt, true);
    }

    this.spinElapsed = Math.min(this.activeResult.durationSec, this.spinElapsed + clampedDt);
    const progress = this.spinElapsed / this.activeResult.durationSec;

    // Trigger comedic derailment right during tense deceleration (~72.5%) when scheduled
    if (this.willDerail && progress >= DERAIL_TRIGGER_PROGRESS) {
      const sample = this.sampleCurve(DERAIL_TRIGGER_PROGRESS);
      this.currentSpinAngle = sample.angle;
      this.currentAngularVelocity = sample.velocity;
      this.derailStartVel = Math.max(1.4, sample.velocity);
      this.derailActive = true;
      this.derailElapsed = 0;
      this.derailPrevOffsetX = 0;
      return this.evaluateDerailment(clampedDt, true);
    }

    return this.buildUpdateFromProgress(progress, true);
  }

  /**
   * Debug/testing hook: jumps immediately to any derailment or elf-rescue stage
   * ('wobble' | 'rolling' | 'crashed' | 'elf_peek' | 'elf_inspect' | 'elf_call' | 'elf_repair' | 'elf_mount' | 'respin_ready').
   */
  jumpToDerailStage(stage: DerailStage, dir?: 1 | -1): SpinUpdate | null {
    if (!this.activeResult) {
      return null;
    }
    if (stage === 'none') {
      this.clearDerailState();
      return this.buildUpdateFromProgress(this.spinElapsed / this.activeResult.durationSec, false);
    }

    if (dir === 1 || dir === -1) {
      this.derailDir = dir;
    }
    const sample = this.sampleCurve(DERAIL_TRIGGER_PROGRESS);
    this.currentSpinAngle = sample.angle;
    this.currentAngularVelocity = sample.velocity;
    this.derailStartVel = Math.max(1.4, sample.velocity);
    this.willDerail = true;
    this.derailActive = stage !== 'respin_ready';
    this.spinning = stage !== 'respin_ready';
    this.launchDropFired = true;
    this.callbacks.onCountdownTick?.(null);

    const stageTimeMap: Record<Exclude<DerailStage, 'none'>, number> = {
      wobble: 0.72,
      rolling: 2.15,
      crashed: 4.25,
      elf_peek: 6.2,
      elf_inspect: 10.6,
      elf_call: 21.5,
      elf_repair: 43.2,
      elf_mount: 51.6,
      respin_ready: DERAIL_TOTAL_DURATION,
    };

    const t = stageTimeMap[stage];
    this.derailElapsed = t;
    this.derailWobbleFired = t >= 0;
    this.derailDetachFired = t >= DERAIL_WOBBLE_END;
    this.derailBounce1Fired = t >= DERAIL_WOBBLE_END + DERAIL_BOUNCE1_TIME;
    this.derailBounce2Fired = t >= DERAIL_WOBBLE_END + DERAIL_BOUNCE2_TIME;
    this.derailBounce3Fired = t >= DERAIL_WOBBLE_END + DERAIL_BOUNCE3_TIME;
    this.derailCrashFired = t >= DERAIL_CRASH_TIME;
    this.elfPeekFired = t >= DERAIL_ELF_PEEK_START;
    this.elfInspectFired = t >= DERAIL_ELF_INSPECT_START;
    const callP = clamp(
      (t - DERAIL_ELF_CALL_START) / (DERAIL_ELF_REPAIR_START - DERAIL_ELF_CALL_START),
      0,
      1
    );
    this.elfCallDialFired = t >= DERAIL_ELF_CALL_START;
    this.elfCallRingFired = t >= DERAIL_ELF_CALL_START && callP >= ELF_CALL_DIAL_END;
    this.elfCallTalkFired = t >= DERAIL_ELF_CALL_START && callP >= ELF_CALL_RING_END;
    this.elfCallHangupFired = t >= DERAIL_ELF_CALL_START && callP >= ELF_CALL_TALK_END;
    this.elfLightbulbFired =
      t >= DERAIL_ELF_REPAIR_START ||
      (t >= DERAIL_ELF_CALL_START && callP >= ELF_CALL_TALK_END);
    this.elfRepairStartFired = t >= DERAIL_ELF_REPAIR_START;
    const repairP = clamp(
      (t - DERAIL_ELF_REPAIR_START) / (DERAIL_ELF_MOUNT_START - DERAIL_ELF_REPAIR_START),
      0,
      1
    );
    this.elfRepairChatterFired =
      t >= DERAIL_ELF_MOUNT_START ||
      (t >= DERAIL_ELF_REPAIR_START && repairP >= ELF_REPAIR_MID_CHATTER_PROGRESS);
    this.elfRepairHitsFired =
      t >= DERAIL_ELF_MOUNT_START
        ? ELF_REPAIR_HIT_PROGRESS.length
        : ELF_REPAIR_HIT_PROGRESS.filter((hp) => t >= DERAIL_ELF_REPAIR_START && repairP >= hp)
            .length;
    this.elfMountStartFired = t >= DERAIL_ELF_MOUNT_START;
    const mountP = clamp(
      (t - DERAIL_ELF_MOUNT_START) / (DERAIL_TOTAL_DURATION - DERAIL_ELF_MOUNT_START),
      0,
      1
    );
    this.derailLockedFired =
      t >= DERAIL_TOTAL_DURATION ||
      (t >= DERAIL_ELF_MOUNT_START && mountP >= ELF_MOUNT_LOCK_PROGRESS);
    this.respinReadyFired = stage === 'respin_ready';

    const rt = Math.max(0, t - DERAIL_WOBBLE_END);
    const rn = clamp(rt / (DERAIL_CRASH_TIME - DERAIL_WOBBLE_END), 0, 1);
    this.derailPrevOffsetX = this.derailDir * DERAIL_CRASH_DIST_X * (1 - Math.pow(1 - rn, 1.85));

    const update = this.evaluateDerailment(0.016, false);
    this.lastEmittedPhase = update.phase;
    return update;
  }

  /**
   * Debug/testing hook: jumps immediately to normalized progress p in [0, 1].
   */
  jumpToProgress(p: number): SpinUpdate | null {
    if (!this.activeResult) {
      return null;
    }
    const clampedP = clamp(p, 0, 1);
    this.derailActive = false;
    this.currentDerail = null;
    this.spinElapsed = clampedP * this.activeResult.durationSec;
    this.spinning = clampedP < 1;

    // Keep countdown / launch / final-flip triggers accurate if playback continues after jump
    if (clampedP < this.uLaunch) {
      const beatIdx = this.getCountdownBeatIndexForSec(this.spinElapsed);
      this.lastCountdownStep = beatIdx;
      this.launchDropFired = false;
      this.callbacks.onCountdownTick?.(COUNTDOWN_BEATS[beatIdx].label);
    } else {
      this.lastCountdownStep = COUNTDOWN_BEATS.length - 1;
      this.launchDropFired = true;
      this.callbacks.onCountdownTick?.(null);
    }
    this.finalPegClearedFired = clampedP >= this.uFlip;
    this.cliffhangerHoldFired = clampedP >= this.uFlip;

    const update = this.buildUpdateFromProgress(clampedP, false);
    this.lastEmittedPhase = update.phase;
    return update;
  }

  /**
   * Debug/testing hook: completes the spin instantaneously at the exact winning angle.
   */
  forceComplete(): SpinUpdate | null {
    this.willDerail = false;
    this.derailActive = false;
    this.currentDerail = null;
    return this.jumpToProgress(1);
  }

  /**
   * Computes ideal camera position, lookAt target, and FOV for any phase and spin state.
   */
  private computeCameraTargets(
    elapsed: number,
    phase: AppPhase,
    spinUpdate?: SpinUpdate | null
  ): { pos: THREE.Vector3; lookAt: THREE.Vector3; fov: number; responsiveness: number } {
    const pos = this.desiredCamPos;
    const lookAt = this.desiredLookAt;
    let fov = 46;
    let responsiveness = 3.6;

    const u = spinUpdate?.progress ?? 0;

    switch (phase) {
      case 'lobby': {
        if (this.lobbyPanelOpen) {
          // Frame the glowing wheel gracefully on the right 65% of the viewport
          pos.set(
            -1.8 + 0.95 * Math.sin(elapsed * 0.22),
            3.68 + 0.26 * Math.sin(elapsed * 0.17),
            10.65 + 0.35 * Math.cos(elapsed * 0.19)
          );
          lookAt.set(-1.45, 3.38, 0);
        } else {
          pos.set(
            2.05 * Math.sin(elapsed * 0.22),
            3.7 + 0.3 * Math.sin(elapsed * 0.17),
            10.55 + 0.45 * Math.cos(elapsed * 0.19)
          );
          lookAt.set(0, 3.38, 0);
        }
        fov = 46;
        responsiveness = 3.2;
        break;
      }

      case 'countdown': {
        // Dramatic low-angle pre-launch swoop-in synced to the 2.75s Get Ready musical build-up
        const t = smoothstep(0, this.uLaunch, u);
        pos.set(
          -0.85 * (1 - t) + 0.15 * Math.sin(t * Math.PI * 2),
          2.45 - 0.8 * t,
          9.6 - 2.35 * t
        );
        lookAt.set(0, 3.45 + 0.3 * t, 0);
        fov = 46 - 5.5 * t;
        responsiveness = 5.0;
        break;
      }

      case 'spinning': {
        const spinU = clamp((u - this.uLaunch) / Math.max(1e-5, this.uTension - this.uLaunch), 0, 1);
        if (spinU < 0.14) {
          // Act 1 explosive crane surge upward into Fly-By 1 entry
          const t = smoothstep(0, 0.14, spinU);
          pos.set(
            -4.8 * t,
            1.65 + 2.15 * Math.sin(Math.PI * 0.5 * t) - 1.6 * t * t,
            7.25 - 2.85 * t
          );
          lookAt.set(0, 3.55, 0.1);
          fov = 40.5 + 13.5 * t;
          responsiveness = 6.2;
        } else if (spinU < 0.44) {
          // Fly-By 1: High-speed diagonal skim across the golden rim & brass pegs
          const t = (spinU - 0.14) / 0.3;
          this.flyby1Curve.getPoint(clamp(t, 0, 1), pos);
          lookAt.set(0.1 * Math.sin(t * Math.PI), 3.55 + 0.25 * t, 0.2);
          fov = 54 - 4 * t;
          responsiveness = 6.8;
        } else if (spinU < 0.74) {
          // Fly-By 2: Grand amphitheater hero arc showcasing trees, lights & snow vortex
          const t = (spinU - 0.44) / 0.3;
          this.flyby2Curve.getPoint(clamp(t, 0, 1), pos);
          lookAt.set(0, 3.35, 0);
          fov = 50 + 6 * Math.sin(Math.PI * t);
          responsiveness = 5.6;
        } else {
          // Fly-By 3: Swooping side-angle dive right past the spinning wheel face
          const t = (spinU - 0.74) / 0.26;
          this.flyby3Curve.getPoint(clamp(t, 0, 1), pos);
          lookAt.set(0, 3.6 + 0.35 * t, 0.12);
          fov = 50 - 4 * t;
          responsiveness = 6.0;
        }
        break;
      }

      case 'tension': {
        // Act 3: Deliberate spiral zoom-in aiming steadily toward the 12 o'clock pointer
        const t = smoothstep(this.uTension, this.uPhoto, u);
        const azimuth = 0.34 * (1 - t) - 0.06 * Math.sin(Math.PI * t);
        const radius = 6.3 - 2.45 * t;
        pos.set(
          Math.sin(azimuth) * radius,
          4.75 + 0.8 * t,
          Math.cos(azimuth) * radius
        );
        lookAt.set(0, 3.95 + 1.38 * t, 0.14);
        fov = 46 - 8 * t;
        responsiveness = 4.6;
        break;
      }

      case 'photofinish': {
        // Act 4: Extreme close-up locked tight on the bent brass flapper during Schijnstop & surprise flip
        const t = clamp((u - this.uPhoto) / Math.max(1e-5, 1 - this.uPhoto), 0, 1);
        const nearMiss = spinUpdate?.nearMissIntensity ?? 0;
        const inStall = u >= this.uStallStart && u < this.uFlip;
        const swayAmp = inStall ? 0.06 : 0.24 * (1 - 0.65 * t);
        // Subtle rhythmic heartbeat camera micro-pulse (~115 BPM) during the fake-stop stall
        const heartbeatPulse =
          Math.pow(Math.max(0, Math.sin(elapsed * 6.0)), 6) * (inStall ? 0.055 : 0.025) * nearMiss;

        pos.set(
          swayAmp * Math.sin(elapsed * 0.9),
          5.52 + 0.05 * Math.cos(elapsed * 0.7),
          3.34 - 0.34 * t - heartbeatPulse
        );
        lookAt.set(0, 5.26, 0.16);
        fov = 36 - 2.4 * t - 0.9 * nearMiss;
        responsiveness = 5.4;
        break;
      }

      case 'derailing': {
        const derail = spinUpdate?.derail ?? this.currentDerail;
        const dir = derail?.rollDir ?? this.derailDir;
        if (!derail || derail.stage === 'wobble') {
          // Pull back nervously from tense zoom so the shuddering wheel & stand fill the frame
          pos.set(
            0.25 * Math.sin(elapsed * 8.5),
            4.15,
            8.2
          );
          lookAt.set(0, 3.5, 0.2);
          fov = 48;
          responsiveness = 5.2;
        } else if (derail.stage === 'elf_peek') {
          // Wide comedic framing showing empty stand, Christmas trees where elves peek, AND far crashed wheel!
          pos.set(
            dir * 2.55 + 0.16 * Math.sin(elapsed * 0.55),
            3.65,
            13.8
          );
          lookAt.set(dir * 3.25, 1.55, 0.85);
          fov = 53;
          responsiveness = 3.6;
        } else if (derail.stage === 'elf_inspect') {
          // Flattering 3/4 hero shot showcasing expressive elf faces, eyes, huddle & face-up fallen wheel
          pos.set(
            dir * 2.5 + 0.16 * Math.sin(elapsed * 0.65),
            2.15,
            12.2
          );
          lookAt.set(dir * 6.05, 0.05, 5.15);
          fov = 45;
          responsiveness = 3.6;
        } else if (derail.stage === 'elf_call') {
          // Close 3/4 Pixar hero shot showcasing elves' eyes, glowing ElfPhone & face-up fallen wheel behind them
          pos.set(
            dir * 3.15 + 0.12 * Math.sin(elapsed * 0.45),
            1.45,
            10.55
          );
          lookAt.set(dir * 5.2, -0.05, 6.25);
          fov = 42;
          responsiveness = 3.6;
        } else {
          // Panic tracking camera for 'rolling' & 'crashed': frames BOTH empty stand AND runaway wheel in outer snow!
          const wx = derail.offsetX;
          const wy = Math.max(0.25, WHEEL_CENTER.y + derail.offsetY);
          const wz = derail.offsetZ;
          pos.set(
            wx * 0.42 + 0.16 * Math.sin(elapsed * 3.8),
            4.65,
            14.8
          );
          lookAt.set(
            wx * 0.58,
            wy * 0.45 + 0.65,
            wz * 0.55
          );
          fov = 52;
          responsiveness = 4.6;
        }
        break;
      }

      case 'recovering': {
        const derail = spinUpdate?.derail ?? this.currentDerail;
        const dir = derail?.rollDir ?? this.derailDir;
        if (derail?.stage === 'elf_repair') {
          // Side-front 3/4 workshop dolly framing BOTH the elves' faces AND the face-up fallen wheel above bottom UI
          pos.set(
            dir * 2.35 + 0.18 * Math.sin(elapsed * 0.55),
            2.35,
            10.85
          );
          lookAt.set(dir * 7.25, 0.05, 5.05);
          fov = 46;
          responsiveness = 4.0;
        } else {
          // Dynamic tracking shot following the 3 elves carrying the wheel all the way back from outer snow!
          const wx = derail?.offsetX ?? 0;
          const wz = derail?.offsetZ ?? 0;
          const carryT = smoothstep(0.24, ELF_MOUNT_LOCK_PROGRESS, derail?.stageProgress ?? 0);
          pos.set(
            wx * 0.48,
            3.1 + 0.55 * carryT,
            12.2 - 1.8 * carryT
          );
          lookAt.set(
            wx * 0.72,
            1.75 + 1.55 * carryT,
            wz * 0.65
          );
          fov = 49;
          responsiveness = 4.2;
        }
        break;
      }

      case 'respin_ready': {
        // Proud heroic center-front view of the freshly repaired glowing wheel waiting for Spacebar!
        pos.set(
          0.3 * Math.sin(elapsed * 0.3),
          3.6,
          10.4
        );
        lookAt.set(0, 3.3, 0);
        fov = 46;
        responsiveness = 3.2;
        break;
      }

      case 'celebration': {
        // Grand pull-back & tilt-up so the whole winter sky frames 3D fireworks above the wheel
        pos.set(
          0.75 * Math.sin(elapsed * 0.26),
          3.75 + 0.2 * Math.sin(elapsed * 0.2),
          12.6
        );
        lookAt.set(0, 4.55, 0);
        fov = 52;
        responsiveness = 2.8;
        break;
      }

      case 'gift_ready': {
        // Smooth fly-by glide down to hero-frame the glowing Christmas Present at GIFT_POS
        pos.set(
          0.85 * Math.sin(elapsed * 0.35),
          2.28 + 0.12 * Math.sin(elapsed * 0.5),
          GIFT_POS.z + 4.05
        );
        lookAt.set(GIFT_POS.x, GIFT_POS.y + 0.65, GIFT_POS.z);
        fov = 42;
        responsiveness = 3.2;
        break;
      }

      case 'gift_opening': {
        // Dramatic punch-in & upward framing capturing lid pop, light beam & full rising star
        pos.set(
          0.36 * Math.sin(elapsed * 0.65),
          2.35,
          GIFT_POS.z + 5.05
        );
        lookAt.set(GIFT_POS.x, GIFT_POS.y + 1.28, GIFT_POS.z);
        fov = 44;
        responsiveness = 4.4;
        break;
      }

      case 'gift_opened': {
        // Gallery framing: entire open crimson box + full rising 3D star & halo cleanly above bottom UI
        pos.set(
          0.85 * Math.sin(elapsed * 0.3),
          2.75 + 0.08 * Math.sin(elapsed * 0.4),
          GIFT_POS.z + 6.4
        );
        lookAt.set(GIFT_POS.x, GIFT_POS.y + 0.75, GIFT_POS.z);
        fov = 47;
        responsiveness = 3.2;
        break;
      }
    }

    return { pos, lookAt, fov, responsiveness };
  }

  /**
   * Immediately snaps the camera to the ideal framing for a phase (useful for debug skip hooks).
   */
  snapCameraToPhase(
    camera: THREE.PerspectiveCamera,
    phase: AppPhase,
    elapsed = 0,
    spinUpdate?: SpinUpdate | null
  ): void {
    const target = this.computeCameraTargets(elapsed, phase, spinUpdate);
    this.currentCamPos.copy(target.pos);
    this.currentLookAt.copy(target.lookAt);
    this.currentFov = target.fov;
    this.camInitialized = true;

    camera.position.copy(this.currentCamPos);
    if (Math.abs(camera.fov - this.currentFov) > 0.01) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(this.currentLookAt);
  }

  /**
   * Updates the 3D camera with frame-rate-independent critically damped interpolation,
   * dynamic FOV transitions, and subtle micro-shake trauma.
   */
  updateCamera(
    camera: THREE.PerspectiveCamera,
    dt: number,
    elapsed: number,
    phase: AppPhase,
    spinUpdate?: SpinUpdate | null
  ): void {
    const clampedDt = clamp(dt, 0.0001, 0.1);
    const target = this.computeCameraTargets(elapsed, phase, spinUpdate);

    if (!this.camInitialized) {
      this.currentCamPos.copy(target.pos);
      this.currentLookAt.copy(target.lookAt);
      this.currentFov = target.fov;
      this.camInitialized = true;
    } else {
      const alpha = 1 - Math.exp(-target.responsiveness * clampedDt);
      const lookAlpha = 1 - Math.exp(-(target.responsiveness + 1.2) * clampedDt);
      this.currentCamPos.lerp(target.pos, alpha);
      this.currentLookAt.lerp(target.lookAt, lookAlpha);
      this.currentFov += (target.fov - this.currentFov) * alpha;
    }

    // Damped cinematic camera shake
    this.shakeOffset.set(0, 0, 0);
    if (this.shakeIntensity > 0.001) {
      this.shakeTime += clampedDt * 38;
      const amp = this.shakeIntensity * this.shakeIntensity * 0.24;
      this.shakeOffset.set(
        Math.sin(this.shakeTime * 1.13) * amp,
        Math.cos(this.shakeTime * 1.47) * amp,
        Math.sin(this.shakeTime * 0.89) * amp * 0.5
      );
      this.shakeIntensity *= Math.exp(-5.8 * clampedDt);
      if (this.shakeIntensity < 0.002) {
        this.shakeIntensity = 0;
      }
    }

    camera.position.copy(this.currentCamPos).add(this.shakeOffset);

    if (Math.abs(camera.fov - this.currentFov) > 0.02) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }

    camera.lookAt(
      this.currentLookAt.x + this.shakeOffset.x * 0.35,
      this.currentLookAt.y + this.shakeOffset.y * 0.35,
      this.currentLookAt.z
    );
  }
}

export { WHEEL_CENTER };
