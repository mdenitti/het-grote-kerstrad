export const WHEEL_CENTER = { x: 0, y: 3.4, z: 0 } as const;
export const WHEEL_RADIUS = 2.6;
export const GIFT_POS = { x: 0, y: 0.0, z: 3.6 } as const;

export type AppPhase =
  | 'lobby'
  | 'countdown'
  | 'spinning'
  | 'tension'
  | 'photofinish'
  | 'derailing'
  | 'recovering'
  | 'respin_ready'
  | 'celebration'
  | 'gift_ready'
  | 'gift_opening'
  | 'gift_opened';

export type DerailStage =
  | 'none'
  | 'wobble'
  | 'rolling'
  | 'crashed'
  | 'elf_peek'
  | 'elf_inspect'
  | 'elf_call'
  | 'elf_repair'
  | 'elf_mount'
  | 'respin_ready';

export interface DerailTransform {
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  tiltX: number;
  tiltY: number;
  wobbleIntensity: number; // 0..1
  isDetached: boolean;
  stage: DerailStage;
  rollDir: 1 | -1;
  stageProgress: number; // 0..1 within current stage
  crashPos: { x: number; y: number; z: number };
}

export type SuspensePreset = 'fast' | 'nailbiter' | 'extreme';

export interface Participant {
  id: string;
  name: string;
  color: string;
  accentColor: string;
}

export interface WinnerRecord {
  round: number;
  participant: Participant;
  giftLabel: string;
  timestamp: number;
}

export interface SpinResult {
  winnerIndex: number;
  winner: Participant;
  targetSpinAngle: number;
  durationSec: number;
}

export interface SpinUpdate {
  spinAngle: number;
  angularVelocity: number;
  progress: number;
  phase: AppPhase;
  currentSliceIndex: number;
  tensionFactor: number;
  pegPassEvents: number;
  nearMissIntensity: number;
  pointerPhaseInSlice: number;
  derail?: DerailTransform | null;
}

export interface FireworksCallbacks {
  onRocketLaunch?: () => void;
  onRocketExplode?: (intensity: number) => void;
}

export interface StagePaletteEntry {
  readonly color: string;
  readonly accentColor: string;
}

export const STAGE_PALETTE: readonly StagePaletteEntry[] = [
  { color: '#9e1b2c', accentColor: '#f5d27a' }, // Festive Crimson & Gold
  { color: '#145a3d', accentColor: '#f3d991' }, // Emerald Holly & Champagne
  { color: '#1a3263', accentColor: '#e8c468' }, // Royal Midnight Navy & Gold
  { color: '#6b1630', accentColor: '#f7d88b' }, // Deep Burgundy & Warm Gold
  { color: '#1d4d3e', accentColor: '#e7ca78' }, // Pine Forest Green & Brass
  { color: '#4d1f54', accentColor: '#f2cf7c' }, // Winter Plum & Gilded Cream
  { color: '#17486e', accentColor: '#f6d889' }, // Frost Sapphire & Champagne
  { color: '#842028', accentColor: '#f4d584' }, // Ruby Velvet & Gold
] as const;

/**
 * Returns the 0-based slice index currently positioned under the 12 o'clock pointer.
 *
 * Coordinate convention:
 * - The wheel sits in the XY plane facing +Z.
 * - The 12 o'clock pointer is at +PI/2 radians.
 * - Clockwise rotation increases spinAngle >= 0, mapped to wheelGroup.rotation.z = -spinAngle.
 * - Slice i spans local angle [i * delta, (i + 1) * delta], where delta = (2 * PI) / count.
 */
export function getSliceIndexAtAngle(spinAngle: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  const twoPi = Math.PI * 2;
  const delta = twoPi / count;
  const localAngle = (((Math.PI / 2 + spinAngle) % twoPi) + twoPi) % twoPi;
  return Math.floor(localAngle / delta) % count;
}
