import './styles.css';
import * as THREE from 'three';
import {
  type AppPhase,
  type DerailStage,
  type DerailTransform,
  type Participant,
  STAGE_PALETTE,
  type SpinResult,
  type SpinUpdate,
  type SuspensePreset,
  WHEEL_CENTER,
  WHEEL_RADIUS,
  type WinnerRecord,
  getSliceIndexAtAngle,
} from './types';
import { StageEnvironment } from './scene/StageEnvironment';
import { ChristmasWheel } from './wheel/ChristmasWheel';
import {
  COUNTDOWN_DURATION_SEC,
  type FinishStyle,
  SpinChoreographer,
} from './engine/SpinChoreographer';
import { SpecialEffects } from './fx/SpecialEffects';
import { type GiftBoxState, HeroGiftBox } from './fx/HeroGiftBox';
import { ElfRescueSquad } from './fx/ElfRescueSquad';
import { SoundEngine } from './audio/SoundEngine';
import { LobbyOverlay } from './ui/LobbyOverlay';

const STORAGE_KEYS = {
  participants: 'het_grote_kerstrad_participants_v2',
  fullRoster: 'het_grote_kerstrad_full_roster_v2',
  preset: 'het_grote_kerstrad_preset_v2',
  history: 'het_grote_kerstrad_history_v2',
  round: 'het_grote_kerstrad_round_v2',
  muted: 'het_grote_kerstrad_muted_v2',
  volume: 'het_grote_kerstrad_volume_v2',
} as const;

const CELEBRATION_TO_GIFT_DELAY_MS = 4600;
const DEFAULT_REST_ANGLE = 0.22;
const DEFAULT_VOLUME = 0.85;

export interface StartSpinRequest {
  preset?: SuspensePreset;
  forceDerail?: boolean;
  isRespin?: boolean;
  finishStyle?: FinishStyle;
}

export interface XmasRadStateSnapshot {
  phase: AppPhase;
  roundNumber: number;
  preset: SuspensePreset;
  muted: boolean;
  volume: number;
  isRespin: boolean;
  derailStage: DerailStage;
  willDerail: boolean;
  finishStyle: FinishStyle | null;
  participants: Participant[];
  fullRoster: Participant[];
  history: WinnerRecord[];
  currentWinner: Participant | null;
  currentWinnerIndex: number | null;
  spinAngle: number;
  angularVelocity: number;
  spinProgress: number;
  giftLabel: string;
  giftState: GiftBoxState;
}

export interface WinnerPointerAudit {
  spinAngle: number;
  sliceIndex: number;
  wheelSliceIndex: number;
  participant: Participant | null;
  announcedWinner: Participant | null;
  announcedWinnerIndex: number | null;
  matches: boolean;
}

export interface XmasRadDebugApi {
  getState(): XmasRadStateSnapshot;
  setParticipants(input: ReadonlyArray<string | Participant>): Participant[];
  startSpin(optionsOrPreset?: SuspensePreset | StartSpinRequest): SpinResult | null;
  skipToPhase(phase: AppPhase, progressOverride?: number): XmasRadStateSnapshot;
  jumpToDerailStage(stage: DerailStage, dir?: 1 | -1): XmasRadStateSnapshot;
  triggerManualDerail(): boolean;
  awardLastParticipant(): void;
  openGift(): void;
  resetGame(): XmasRadStateSnapshot;
  getWinnerUnderPointer(): WinnerPointerAudit;
}

declare global {
  interface Window {
    __XMAS_RAD__?: XmasRadDebugApi;
  }
}

let idCounter = 1;

function createParticipantId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `p-${Date.now()}-${idCounter}`;
}

function getPaletteForIndex(index: number, total: number): { color: string; accentColor: string } {
  const paletteLen = STAGE_PALETTE.length;
  let paletteIndex = index % paletteLen;
  // Avoid adjacent wrap-around color collision between last slice and slice 0
  if (index === total - 1 && total > 1 && total % paletteLen === 1) {
    paletteIndex = 2;
  }
  const entry = STAGE_PALETTE[paletteIndex];
  return { color: entry.color, accentColor: entry.accentColor };
}

function reassignNonCollidingColors(list: Participant[]): Participant[] {
  return list.map((p, idx) => {
    const colors = getPaletteForIndex(idx, list.length);
    return {
      ...p,
      color: colors.color,
      accentColor: colors.accentColor,
    };
  });
}

function safeReadStorage<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or privacy mode errors
  }
}

function safeRemoveStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

function isValidParticipant(item: unknown): item is Participant {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.color === 'string' &&
    typeof obj.accentColor === 'string'
  );
}

function isValidPreset(value: unknown): value is SuspensePreset {
  return value === 'fast' || value === 'nailbiter' || value === 'extreme';
}

function isValidWinnerRecord(item: unknown): item is WinnerRecord {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.round === 'number' &&
    isValidParticipant(obj.participant) &&
    typeof obj.giftLabel === 'string' &&
    typeof obj.timestamp === 'number'
  );
}

class ChristmasWheelApp {
  private readonly canvasContainer: HTMLElement;
  private readonly uiRoot: HTMLElement;

  private readonly stage: StageEnvironment;
  private readonly wheel: ChristmasWheel;
  private readonly giftBox: HeroGiftBox;
  private readonly elves: ElfRescueSquad;
  private readonly fx: SpecialEffects;
  private readonly choreo: SpinChoreographer;
  private readonly audio: SoundEngine;
  private readonly overlay: LobbyOverlay;

  private phase: AppPhase = 'lobby';
  private participants: Participant[] = [];
  private fullRoster: Participant[] = [];
  private history: WinnerRecord[] = [];
  private preset: SuspensePreset = 'nailbiter';
  private roundNumber = 1;
  private customGiftLabel = '';
  private activeGiftLabel = '';
  private muted = false;
  private volume = DEFAULT_VOLUME;

  private isRespin = false;
  private derailStage: DerailStage = 'none';
  private activeDerail: DerailTransform | null = null;
  private wobbleSparkTimer = 0;

  private currentWinner: Participant | null = null;
  private currentWinnerIndex: number | null = null;
  private winnerRecordedForSpin = false;
  private currentSpinAngle = DEFAULT_REST_ANGLE;
  private currentAngularVelocity = 0;
  private lastSpinUpdate: SpinUpdate | null = null;
  private flipFiredThisFrame = false;

  private celebrationTimer: number | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  private readonly handleResizeBound: () => void;
  private readonly handleKeyDownBound: (ev: KeyboardEvent) => void;
  private readonly handleFirstGestureBound: () => void;
  private readonly handleFullscreenChangeBound: () => void;
  private readonly handleBeforeUnloadBound: () => void;

  constructor(canvasContainer: HTMLElement, uiRoot: HTMLElement) {
    this.canvasContainer = canvasContainer;
    this.uiRoot = uiRoot;

    // 1. Load persisted user-entered settings & participants (clean empty list if none saved)
    this.loadPersistedState();

    // 2. Initialize 3D Stage, Wheel, Hero Gift Box, Elf Rescue Squad, and Special Effects
    this.stage = new StageEnvironment(this.canvasContainer);
    this.wheel = new ChristmasWheel();
    this.giftBox = new HeroGiftBox();
    this.elves = new ElfRescueSquad();
    this.audio = new SoundEngine();
    this.audio.setVolume(this.volume);
    this.audio.setMuted(this.muted);

    this.fx = new SpecialEffects({
      onRocketLaunch: () => {
        this.audio.playFireworkLaunch();
      },
      onRocketExplode: (intensity: number) => {
        this.audio.playFireworkExplosion(intensity);
        this.stage.triggerFlash(0xffe08a, 0.55 * intensity);
        this.choreo.triggerCameraShake(0.14 * intensity);
      },
    });

    this.stage.scene.add(this.wheel.group);
    this.stage.scene.add(this.giftBox.group);
    this.stage.scene.add(this.elves.group);
    this.stage.scene.add(this.fx.group);

    // 3. Initialize Spin Choreographer & Camera Director
    this.choreo = new SpinChoreographer({
      onCountdownTick: (label: string | null) => {
        this.overlay?.setCountdownText(label);
      },
      onLaunchDrop: () => {
        this.audio.playSpinLaunch();
        this.stage.triggerFlash(0xffe08a, 0.65);
      },
      onFlybyWhoosh: () => {
        this.audio.playFlybyWhoosh();
      },
      onPhaseChange: (nextPhase: AppPhase) => {
        this.handleChoreographerPhaseChange(nextPhase);
      },
      onFinalPegClear: () => {
        this.flipFiredThisFrame = true;
        this.audio.playLastSecondFlip();
        this.overlay?.triggerPointerFlipFlash();
        const tipPos = this.wheel.getFlapperTipWorldPosition();
        this.fx.emitPegSparks(tipPos, 1.9);
        this.stage.triggerFlash(0xffd875, 0.65);
      },
      onCliffhangerHold: () => {
        this.audio.playCliffhangerHold();
        this.overlay?.triggerPointerHoldFlash();
        this.stage.triggerFlash(0x52e0a8, 0.45);
      },
      onDerailWobble: () => {
        this.derailStage = 'wobble';
        this.wobbleSparkTimer = 0;
        this.audio.updateSuspense(0, false, 0.016);
        this.audio.playDerailWobble();
        this.stage.setMood('derailing', 0.6);
        this.overlay?.setDerailState('wobble');
      },
      onDerailDetach: () => {
        this.derailStage = 'rolling';
        this.audio.playDerailDetach();
        this.fx.emitDerailSparks(this.wheel.getHubWorldPosition(), 1.0);
        this.stage.triggerFlash(0xff6b2b, 1.3);
        this.overlay?.setDerailState('rolling');
      },
      onDerailBounce: (intensity: number) => {
        this.audio.playDerailBounce(intensity);
        this.fx.emitDerailSparks(this.wheel.getHubWorldPosition(), intensity * 0.7);
      },
      onDerailCrash: () => {
        this.derailStage = 'crashed';
        this.audio.playDerailCrash();
        this.fx.emitCrashBurst(this.wheel.getHubWorldPosition());
        this.overlay?.setDerailState('crashed');
      },
      onElfPeek: () => {
        this.derailStage = 'elf_peek';
        this.audio.playElfPeek();
        this.overlay?.setDerailState('elf_peek');
      },
      onElfInspect: () => {
        this.derailStage = 'elf_inspect';
        this.audio.playElfChatter();
        this.overlay?.setDerailState('elf_inspect');
      },
      onElfCallDial: () => {
        this.derailStage = 'elf_call';
        this.audio.playPhoneDial(2.2);
        this.overlay?.setDerailState('elf_call');
        this.overlay?.setDerailSubtitle(
          'Nummer intikken... even bellen naar de Noordpool-servicedesk!'
        );
      },
      onElfCallRing: () => {
        this.audio.playIphoneRingtone(4.4);
        this.overlay?.setDerailSubtitle(
          'De telefoon gaat over... even wachten tot de helpdesk opneemt!'
        );
      },
      onElfCallTalk: () => {
        this.audio.playHelpdeskConversation(19.0);
        this.overlay?.setDerailSubtitle(
          'Uitgebreid overleg met de Noordpool-helpdesk aan de telefoon...'
        );
      },
      onElfCallHangup: () => {
        this.audio.playPhoneHangup();
        this.overlay?.setDerailSubtitle(
          'Aha! De helpdesk heeft de oplossing! Tijd om verder te repareren!'
        );
      },
      onElfLightbulb: () => {
        this.audio.playElfLightbulb();
      },
      onElfRepairStart: () => {
        this.derailStage = 'elf_repair';
        this.audio.stopElfCallAudio();
        this.stage.setMood('recovering', 0.45);
        this.overlay?.setDerailState('elf_repair');
      },
      onElfRepairChatter: () => {
        this.audio.playElfChatter();
      },
      onElfRepairHit: () => {
        this.audio.playElfRepairTap();
        const hub = this.wheel.getHubWorldPosition();
        const dir = this.activeDerail?.rollDir ?? 1;
        this.fx.emitRepairSparks(
          new THREE.Vector3(hub.x - dir * 1.15, hub.y + 0.35, hub.z + 1.25)
        );
        this.wheel.triggerRepairJolt();
      },
      onElfMountStart: () => {
        this.derailStage = 'elf_mount';
        this.audio.playElfHeave();
        this.overlay?.setDerailState('elf_mount');
      },
      onDerailLocked: () => {
        this.wheel.setDerailTransform(null);
        this.audio.playDerailLock();
        this.audio.playElfCheer();
        this.fx.emitDerailSparks(this.wheel.getHubWorldPosition(), 1.0);
        this.stage.triggerFlash(0xffd26a, 1.1);
      },
      onRespinReady: () => {
        this.blurActiveButton();
        this.phase = 'respin_ready';
        this.derailStage = 'respin_ready';
        this.currentAngularVelocity = 0;
        this.wheel.setDerailTransform(null);
        this.wheel.setPhase('respin_ready', 0);
        this.stage.setMood('respin_ready', 0);
        this.overlay?.setPhase('respin_ready');
        this.overlay?.setDerailState('respin_ready');
      },
    });

    // 4. Initialize Luxury Flemish/Dutch Overlay UI
    this.overlay = new LobbyOverlay(this.uiRoot, {
      onAddNames: (names) => this.addNames(names),
      onRemoveParticipant: (id) => this.removeParticipant(id),
      onRenameParticipant: (id, newName) => this.renameParticipant(id, newName),
      onClearParticipants: () => this.clearParticipants(),
      onShuffleParticipants: () => this.shuffleParticipants(),
      onResetGame: () => {
        this.resetGame();
      },
      onAwardLastParticipant: () => {
        this.awardLastParticipant();
      },
      onRestoreAllParticipants: () => {
        this.restoreAllParticipants();
      },
      onPresetChange: (preset) => this.setPreset(preset),
      onGiftLabelChange: (label) => {
        this.customGiftLabel = label;
      },
      onStartSpin: () => {
        this.startSpin();
      },
      onStartRespin: () => {
        this.startRespinFromReady();
      },
      onOpenGift: () => {
        this.openGift();
      },
      onNextRound: (removeWinner) => this.handleNextRound(removeWinner),
      onEditNames: () => this.handleEditNames(),
      onToggleMute: () => this.toggleMute(),
      onVolumeChange: (volume) => this.setVolume(volume),
      onToggleFullscreen: () => this.toggleFullscreen(),
      onPanelVisibilityChange: (isOpen) => {
        this.choreo.setLobbyOffset(isOpen);
        if (this.phase === 'lobby') {
          this.audio.unlock();
          this.audio.playUiClick();
        }
      },
    });

    // 5. Synchronize initial state to 3D wheel, choreographer, stage, and UI
    this.choreo.setLobbyOffset(true);
    this.choreo.reset(this.currentSpinAngle);
    this.syncParticipantsToAll();
    this.wheel.setDerailTransform(null);
    this.wheel.setSpinAngle(this.currentSpinAngle, 0, 1 / 60);
    this.wheel.setPhase('lobby', 0);
    this.stage.setMood('lobby', 0);
    this.overlay.setPreset(this.preset);
    this.overlay.setVolume(this.volume);
    this.overlay.setMuted(this.muted);
    this.overlay.setFullscreen(Boolean(document.fullscreenElement));
    this.overlay.setRoundNumber(this.roundNumber);
    this.overlay.setHistory(this.history);
    this.overlay.setCountdownText(null);
    this.overlay.setDerailState('none');
    this.overlay.setRespinBadge(false);
    this.overlay.setPhase('lobby');
    this.choreo.snapCameraToPhase(this.stage.camera, 'lobby', 0, null);

    // 6. Bind window events & resize handling
    this.handleResizeBound = () => this.handleResize();
    this.handleKeyDownBound = (ev: KeyboardEvent) => this.handleKeyDown(ev);
    this.handleFirstGestureBound = () => this.audio.unlock();
    this.handleFullscreenChangeBound = () => {
      this.overlay.setFullscreen(Boolean(document.fullscreenElement));
    };
    this.handleBeforeUnloadBound = () => this.dispose();

    window.addEventListener('resize', this.handleResizeBound);
    window.addEventListener('keydown', this.handleKeyDownBound, true);
    window.addEventListener('pointerdown', this.handleFirstGestureBound, { passive: true });
    window.addEventListener('keydown', this.handleFirstGestureBound, { passive: true });
    document.addEventListener('fullscreenchange', this.handleFullscreenChangeBound);
    window.addEventListener('beforeunload', this.handleBeforeUnloadBound);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.canvasContainer);
    }

    // 7. Expose clean inspection & QA debug API
    this.installDebugApi();

    // 8. Start 60fps loop
    this.lastFrameMs = performance.now();
    this.rafId = window.requestAnimationFrame((now) => this.tick(now));
  }

  private loadPersistedState(): void {
    const savedParticipants = safeReadStorage<unknown>(STORAGE_KEYS.participants);
    if (Array.isArray(savedParticipants)) {
      this.participants = savedParticipants.filter(isValidParticipant);
    } else {
      // Fresh visit starts cleanly empty (zero sample names)
      this.participants = [];
    }

    const savedRoster = safeReadStorage<unknown>(STORAGE_KEYS.fullRoster);
    if (Array.isArray(savedRoster)) {
      const validRoster = savedRoster.filter(isValidParticipant);
      this.fullRoster = validRoster.length > 0 ? validRoster : this.participants.map((p) => ({ ...p }));
    } else {
      this.fullRoster = this.participants.map((p) => ({ ...p }));
    }

    const savedPreset = safeReadStorage<unknown>(STORAGE_KEYS.preset);
    if (isValidPreset(savedPreset)) {
      this.preset = savedPreset;
    }

    const savedHistory = safeReadStorage<unknown>(STORAGE_KEYS.history);
    if (Array.isArray(savedHistory)) {
      this.history = savedHistory.filter(isValidWinnerRecord);
    }

    const savedRound = safeReadStorage<unknown>(STORAGE_KEYS.round);
    if (typeof savedRound === 'number' && Number.isFinite(savedRound) && savedRound >= 1) {
      this.roundNumber = Math.floor(savedRound);
    } else {
      this.roundNumber = this.history.length + 1;
    }

    const savedMuted = safeReadStorage<unknown>(STORAGE_KEYS.muted);
    if (typeof savedMuted === 'boolean') {
      this.muted = savedMuted;
    }

    const savedVolume = safeReadStorage<unknown>(STORAGE_KEYS.volume);
    if (typeof savedVolume === 'number' && Number.isFinite(savedVolume)) {
      this.volume = Math.max(0, Math.min(1, savedVolume));
    }
  }

  private persistState(): void {
    safeWriteStorage(STORAGE_KEYS.participants, this.participants);
    safeWriteStorage(STORAGE_KEYS.fullRoster, this.fullRoster);
    safeWriteStorage(STORAGE_KEYS.preset, this.preset);
    safeWriteStorage(STORAGE_KEYS.history, this.history);
    safeWriteStorage(STORAGE_KEYS.round, this.roundNumber);
    safeWriteStorage(STORAGE_KEYS.muted, this.muted);
    safeWriteStorage(STORAGE_KEYS.volume, this.volume);
  }

  private syncParticipantsToAll(): void {
    this.wheel.setParticipants(this.participants);
    this.overlay.setParticipants(this.participants);
  }

  private addNames(rawNames: string[]): void {
    if (this.phase !== 'lobby') {
      return;
    }
    this.audio.unlock();
    this.audio.playUiClick();

    const cleaned = rawNames
      .map((n) => n.trim())
      .filter((n) => n.length > 0)
      .map((n) => (n.length > 32 ? n.slice(0, 32).trim() : n));
    if (cleaned.length === 0) {
      return;
    }

    const additions: Participant[] = cleaned.map((name) => ({
      id: createParticipantId(),
      name,
      color: STAGE_PALETTE[0].color,
      accentColor: STAGE_PALETTE[0].accentColor,
    }));

    this.participants = reassignNonCollidingColors([...this.participants, ...additions]);
    if (this.history.length === 0) {
      this.fullRoster = this.participants.map((p) => ({ ...p }));
    } else {
      const addedIds = new Set(additions.map((a) => a.id));
      const coloredAdditions = this.participants
        .filter((p) => addedIds.has(p.id))
        .map((p) => ({ ...p }));
      this.fullRoster = [...this.fullRoster, ...coloredAdditions];
    }
    this.syncParticipantsToAll();
    this.persistState();
  }

  private removeParticipant(id: string): void {
    if (this.phase !== 'lobby') {
      return;
    }
    this.audio.unlock();
    this.audio.playUiClick();

    this.participants = reassignNonCollidingColors(
      this.participants.filter((p) => p.id !== id)
    );
    const hasWonBefore = this.history.some((record) => record.participant.id === id);
    if (!hasWonBefore) {
      this.fullRoster = this.fullRoster.filter((p) => p.id !== id);
    }
    this.syncParticipantsToAll();
    this.persistState();
  }

  private renameParticipant(id: string, rawNewName: string): void {
    if (this.phase !== 'lobby') {
      return;
    }
    const cleaned = rawNewName.trim().slice(0, 32).trim();
    if (!cleaned) {
      return;
    }

    const target = this.participants.find((p) => p.id === id);
    if (!target || target.name === cleaned) {
      return;
    }

    this.audio.unlock();
    this.audio.playUiClick();

    this.participants = this.participants.map((p) =>
      p.id === id ? { ...p, name: cleaned } : p
    );
    this.fullRoster = this.fullRoster.map((p) =>
      p.id === id ? { ...p, name: cleaned } : p
    );
    this.syncParticipantsToAll();
    this.persistState();
  }

  private clearParticipants(): void {
    if (this.phase !== 'lobby') {
      return;
    }
    this.audio.unlock();
    this.audio.playUiClick();

    this.participants = [];
    this.fullRoster = [];
    this.syncParticipantsToAll();
    this.persistState();
  }

  private shuffleParticipants(): void {
    if (this.phase !== 'lobby' || this.participants.length < 2) {
      return;
    }
    this.audio.unlock();
    this.audio.playUiClick();

    const arr = [...this.participants];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    this.participants = reassignNonCollidingColors(arr);
    // Preserve fullRoster (including removed winners from earlier rounds) once rounds have started
    if (this.history.length === 0) {
      this.fullRoster = this.participants.map((p) => ({ ...p }));
    }
    this.syncParticipantsToAll();
    this.persistState();
  }

  private setPreset(preset: SuspensePreset): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.preset = preset;
    this.overlay.setPreset(preset);
    this.persistState();
  }

  private toggleMute(): void {
    this.audio.unlock();
    const nextMuted = !this.muted;
    if (!nextMuted) {
      this.muted = false;
      if (this.volume <= 0) {
        this.volume = 0.5;
        this.audio.setVolume(this.volume);
        this.overlay.setVolume(this.volume);
      }
      this.audio.setMuted(false);
      this.audio.playUiClick();
    } else {
      this.audio.playUiClick();
      this.muted = true;
      this.audio.setMuted(true);
    }
    this.overlay.setMuted(this.muted);
    this.persistState();
  }

  private setVolume(nextVolume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(nextVolume) ? nextVolume : DEFAULT_VOLUME));
    this.volume = clamped;
    this.audio.unlock();
    this.audio.setVolume(clamped);

    if (clamped > 0 && this.muted) {
      this.muted = false;
      this.audio.setMuted(false);
      this.overlay.setMuted(false);
    } else if (clamped === 0 && !this.muted) {
      this.muted = true;
      this.audio.setMuted(true);
      this.overlay.setMuted(true);
    }

    this.overlay.setVolume(clamped);
    this.persistState();
  }

  private toggleFullscreen(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {
          // Ignore exit rejection
        });
      } else if (typeof document.documentElement.requestFullscreen === 'function') {
        document.documentElement.requestFullscreen().catch(() => {
          // Ignore request rejection when blocked by browser/environment
        });
      }
    } catch {
      // Ignore if Fullscreen API is unavailable
    }
  }

  public awardLastParticipant(): void {
    if (this.participants.length !== 1 || this.choreo.isSpinning()) {
      return;
    }

    this.audio.unlock();
    this.clearCelebrationTimer();
    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();

    this.isRespin = false;
    this.derailStage = 'none';
    this.activeDerail = null;
    this.wobbleSparkTimer = 0;
    this.winnerRecordedForSpin = false;
    this.lastSpinUpdate = null;

    this.activeGiftLabel =
      this.customGiftLabel.trim() || `Kerstpakje #${this.roundNumber}`;

    this.currentWinner = this.participants[0];
    this.currentWinnerIndex = 0;
    this.currentSpinAngle = 0;
    this.currentAngularVelocity = 0;

    this.choreo.reset(0);
    this.elves.reset();
    this.wheel.setDerailTransform(null);
    this.wheel.setSpinAngle(0, 0, 1 / 60);
    this.overlay.setRespinBadge(false);
    this.overlay.setDerailState('none');
    this.overlay.setCountdownText(null);

    this.enterCelebration(false);
  }

  private restoreAllParticipants(): void {
    if (this.phase !== 'lobby') {
      return;
    }
    this.audio.unlock();
    this.audio.playUiClick();

    if (this.fullRoster.length > 0) {
      this.participants = this.fullRoster.map((p) => ({ ...p }));
      this.syncParticipantsToAll();
      this.persistState();
    }
  }

  private clearCelebrationTimer(): void {
    if (this.celebrationTimer !== null) {
      window.clearTimeout(this.celebrationTimer);
      this.celebrationTimer = null;
    }
  }

  /**
   * Full game reset available from ANY phase:
   * cancels active spin/derailment, stops Get Ready song & suspense heartbeat, clears FX & HeroGiftBox,
   * resets round to 1 and winner history to empty, restores all entered names from fullRoster,
   * clears history/round storage, and glides smoothly back to lobby with dock open.
   */
  public resetGame(): XmasRadStateSnapshot {
    this.audio.unlock();
    this.audio.playUiClick();
    this.clearCelebrationTimer();

    // Stop active choreography & audio immediately
    this.choreo.cancel(false);
    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();
    this.audio.updateSuspense(0, false, 0.016);

    // Clear 3D fireworks, confetti, gift box, elves, derail transform, and wheel highlight
    this.fx.clear();
    this.giftBox.reset();
    this.elves.reset();
    this.wheel.setDerailTransform(null);
    this.wheel.highlightWinner(null);

    // Restore full user-entered roster if winners were removed across previous rounds
    if (this.fullRoster.length > 0) {
      this.participants = this.fullRoster.map((p) => ({ ...p }));
    }

    // Reset session progression & derailment flags
    this.phase = 'lobby';
    this.isRespin = false;
    this.derailStage = 'none';
    this.activeDerail = null;
    this.wobbleSparkTimer = 0;
    this.roundNumber = 1;
    this.history = [];
    this.customGiftLabel = '';
    this.activeGiftLabel = '';
    this.currentWinner = null;
    this.currentWinnerIndex = null;
    this.winnerRecordedForSpin = false;
    this.currentAngularVelocity = 0;
    this.lastSpinUpdate = null;

    this.wheel.setPhase('lobby', 0);
    this.wheel.setSpinAngle(this.currentSpinAngle, 0, 1 / 60);
    this.stage.setMood('lobby', 0);
    this.choreo.setLobbyOffset(true);

    // Sync participants, clear gift input even if already on Round 1, and open lobby dock
    this.syncParticipantsToAll();
    this.overlay.setCountdownText(null);
    this.overlay.setDerailState('none');
    this.overlay.setRespinBadge(false);
    this.overlay.setHistory([]);
    this.overlay.setRoundNumber(2);
    this.overlay.setRoundNumber(1);
    this.overlay.setPhase('lobby');

    // Clear round & history in localStorage while keeping user-entered names & settings
    safeRemoveStorage(STORAGE_KEYS.history);
    safeRemoveStorage(STORAGE_KEYS.round);
    safeWriteStorage(STORAGE_KEYS.participants, this.participants);
    safeWriteStorage(STORAGE_KEYS.fullRoster, this.fullRoster);
    safeWriteStorage(STORAGE_KEYS.preset, this.preset);
    safeWriteStorage(STORAGE_KEYS.muted, this.muted);
    safeWriteStorage(STORAGE_KEYS.volume, this.volume);

    return this.getStateSnapshot();
  }

  private blurActiveButton(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.tagName === 'BUTTON') {
      active.blur();
    }
  }

  public startSpin(optionsOrPreset?: SuspensePreset | StartSpinRequest): SpinResult | null {
    if (this.participants.length < 2) {
      return null;
    }

    const opts: StartSpinRequest =
      typeof optionsOrPreset === 'string'
        ? { preset: optionsOrPreset }
        : optionsOrPreset ?? {};

    const isRespin = opts.isRespin === true;

    if (this.choreo.isSpinning() && !isRespin) {
      return this.choreo.getActiveResult();
    }

    // Release focus from collapsed lobby buttons so Spacebar never re-triggers them off-screen
    this.blurActiveButton();

    if (opts.preset && isValidPreset(opts.preset)) {
      this.preset = opts.preset;
      this.overlay.setPreset(opts.preset);
      this.persistState();
    }

    this.audio.unlock();
    this.clearCelebrationTimer();
    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();
    this.audio.playGetReadySong(COUNTDOWN_DURATION_SEC);

    this.isRespin = isRespin;
    this.derailStage = 'none';
    this.activeDerail = null;
    this.wobbleSparkTimer = 0;
    this.activeGiftLabel =
      this.customGiftLabel.trim() || `Kerstpakje #${this.roundNumber}`;
    this.winnerRecordedForSpin = false;
    this.lastSpinUpdate = null;

    this.elves.reset();
    this.wheel.setDerailTransform(null);
    this.wheel.highlightWinner(null);
    this.giftBox.reset();
    this.fx.stopFireworks();

    const result = this.choreo.startSpin(
      this.participants,
      this.preset,
      this.currentSpinAngle,
      {
        forceDerail: isRespin ? false : opts.forceDerail,
        isRespin,
        finishStyle: opts.finishStyle,
      }
    );
    this.currentWinner = result.winner;
    this.currentWinnerIndex = result.winnerIndex;

    this.phase = 'countdown';
    this.stage.setMood('countdown', 0);
    this.wheel.setPhase('countdown', 0);
    this.overlay.setDerailState('none');
    this.overlay.setRespinBadge(isRespin);
    this.overlay.setPhase('countdown', null, this.activeGiftLabel);

    return result;
  }

  private startRespinFromReady(): void {
    if (this.phase !== 'respin_ready') {
      return;
    }
    this.elves.reset();
    this.activeDerail = null;
    this.startSpin({ isRespin: true, forceDerail: false });
  }

  public triggerManualDerail(): boolean {
    if (!this.choreo.isSpinning()) {
      return false;
    }
    this.audio.unlock();
    return this.choreo.triggerManualDerail();
  }

  private handleChoreographerPhaseChange(nextPhase: AppPhase): void {
    if (nextPhase === 'celebration') {
      this.enterCelebration(false);
      return;
    }

    if (nextPhase === 'respin_ready') {
      this.blurActiveButton();
      this.phase = 'respin_ready';
      this.derailStage = 'respin_ready';
      this.wheel.setDerailTransform(null);
      this.wheel.setPhase('respin_ready', 0);
      this.stage.setMood('respin_ready', 0);
      this.overlay.setPhase('respin_ready', null, this.activeGiftLabel);
      this.overlay.setDerailState('respin_ready');
      return;
    }

    this.phase = nextPhase;
    const tension =
      nextPhase === 'derailing'
        ? this.lastSpinUpdate?.tensionFactor ?? 0.7
        : nextPhase === 'recovering'
          ? 0.45
          : this.lastSpinUpdate?.tensionFactor ?? 0;
    this.stage.setMood(nextPhase, tension);
    this.wheel.setPhase(nextPhase, tension);
    this.overlay.setPhase(nextPhase, null, this.activeGiftLabel);
  }

  private ensureWinnerRecorded(): void {
    if (this.winnerRecordedForSpin || !this.currentWinner) {
      return;
    }
    this.winnerRecordedForSpin = true;
    const giftLabel =
      this.activeGiftLabel ||
      this.customGiftLabel.trim() ||
      `Kerstpakje #${this.roundNumber}`;
    const record: WinnerRecord = {
      round: this.roundNumber,
      participant: { ...this.currentWinner },
      giftLabel,
      timestamp: Date.now(),
    };
    this.history = [...this.history, record];
    this.overlay.setHistory(this.history);
    this.persistState();
  }

  private enterCelebration(immediateCard: boolean): void {
    if (this.phase === 'celebration' && !immediateCard) {
      return;
    }
    this.clearCelebrationTimer();

    // Stop Get Ready song & suspense heartbeat immediately on victory
    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();
    this.audio.updateSuspense(0, false, 0.016);

    const activeResult = this.choreo.getActiveResult();
    if (activeResult) {
      this.currentWinner = activeResult.winner;
      this.currentWinnerIndex = activeResult.winnerIndex;
      this.currentSpinAngle = activeResult.targetSpinAngle;
      this.currentAngularVelocity = 0;
      this.wheel.setDerailTransform(null);
      this.wheel.setSpinAngle(this.currentSpinAngle, 0, 1 / 60);
    } else if (this.participants.length > 0 && !this.currentWinner) {
      const idx = getSliceIndexAtAngle(this.currentSpinAngle, this.participants.length);
      this.currentWinnerIndex = idx;
      this.currentWinner = this.participants[idx];
    }

    if (!this.activeGiftLabel) {
      this.activeGiftLabel =
        this.customGiftLabel.trim() || `Kerstpakje #${this.roundNumber}`;
    }

    this.phase = 'celebration';
    this.derailStage = 'none';
    this.activeDerail = null;
    this.elves.reset();
    this.overlay.setDerailState('none');
    this.wheel.highlightWinner(this.currentWinnerIndex);
    this.wheel.setPhase('celebration', 0);
    this.stage.setMood('celebration', 0);
    this.stage.triggerFlash(0xffe188, 1.45);
    this.choreo.triggerCameraShake(0.28);

    this.audio.playVictoryFanfare();
    this.fx.startFireworksShow(11.5);
    this.fx.startConfettiBurst(
      new THREE.Vector3(WHEEL_CENTER.x, WHEEL_CENTER.y + WHEEL_RADIUS * 0.72, 0.65),
      320
    );

    this.ensureWinnerRecorded();

    if (immediateCard) {
      // Trigger phase update twice so celebration card appears immediately without delay beat
      this.overlay.setPhase('celebration', this.currentWinner, this.activeGiftLabel);
      this.overlay.setPhase('celebration', this.currentWinner, this.activeGiftLabel);
    } else {
      this.overlay.setPhase('celebration', this.currentWinner, this.activeGiftLabel);
    }

    // Automatically glide camera smoothly to the Hero 3D Gift Box after fireworks showcase beat
    this.celebrationTimer = window.setTimeout(() => {
      this.celebrationTimer = null;
      if (this.phase === 'celebration') {
        this.enterGiftReady();
      }
    }, CELEBRATION_TO_GIFT_DELAY_MS);
  }

  private enterGiftReady(): void {
    this.clearCelebrationTimer();
    this.audio.stopGetReadySong();
    this.audio.updateSuspense(0, false, 0.016);

    if (!this.currentWinner && this.participants.length > 0) {
      const idx = getSliceIndexAtAngle(this.currentSpinAngle, this.participants.length);
      this.currentWinnerIndex = idx;
      this.currentWinner = this.participants[idx];
    }
    if (!this.activeGiftLabel) {
      this.activeGiftLabel =
        this.customGiftLabel.trim() || `Kerstpakje #${this.roundNumber}`;
    }
    this.ensureWinnerRecorded();

    this.phase = 'gift_ready';
    this.derailStage = 'none';
    this.blurActiveButton();
    this.wheel.setDerailTransform(null);
    this.wheel.highlightWinner(this.currentWinnerIndex);
    this.wheel.setPhase('gift_ready', 0);
    this.stage.setMood('gift_ready', 0);
    this.giftBox.setReady();
    this.overlay.setDerailState('none');
    this.overlay.setPhase('gift_ready', this.currentWinner, this.activeGiftLabel);
  }

  public openGift(): void {
    if (this.phase === 'gift_opening' || this.phase === 'gift_opened') {
      return;
    }

    this.audio.unlock();
    this.clearCelebrationTimer();
    this.audio.stopGetReadySong();

    if (!this.currentWinner && this.participants.length > 0) {
      const idx = getSliceIndexAtAngle(this.currentSpinAngle, this.participants.length);
      this.currentWinnerIndex = idx;
      this.currentWinner = this.participants[idx];
    }
    if (!this.activeGiftLabel) {
      this.activeGiftLabel =
        this.customGiftLabel.trim() || `Kerstpakje #${this.roundNumber}`;
    }
    this.ensureWinnerRecorded();

    if (this.giftBox.getState() === 'idle') {
      this.giftBox.setReady();
    }

    this.phase = 'gift_opening';
    this.stage.setMood('gift_opening', 0);
    this.wheel.setPhase('gift_opening', 0);
    this.overlay.setPhase('gift_opening', this.currentWinner, this.activeGiftLabel);

    this.audio.playGiftAnticipation();
    this.giftBox.open(() => {
      this.audio.playGiftOpen();
      this.stage.triggerFlash(0xffe9a8, 1.55);
      this.choreo.triggerCameraShake(0.32);
      this.fx.startConfettiBurst(this.giftBox.getWorldOrigin(), 380);
      this.fx.launchSalvo(4);
    });
  }

  private enterGiftOpened(): void {
    this.phase = 'gift_opened';
    this.stage.setMood('gift_opened', 0);
    this.wheel.setPhase('gift_opened', 0);
    this.overlay.setPhase('gift_opened', this.currentWinner, this.activeGiftLabel);
  }

  private handleNextRound(removeWinner: boolean): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.clearCelebrationTimer();

    this.ensureWinnerRecorded();

    const winner = this.currentWinner;
    const remainingWithoutWinner = winner
      ? this.participants.filter((p) => p.id !== winner.id)
      : this.participants;

    if (removeWinner && winner) {
      this.participants = remainingWithoutWinner;
    } else if (!removeWinner && remainingWithoutWinner.length < 2 && this.fullRoster.length >= 2) {
      // Restore full roster when user clicked "Iedereen terug op het rad"
      this.participants = this.fullRoster.map((p) => ({ ...p }));
    }

    this.roundNumber += 1;
    this.customGiftLabel = '';
    this.activeGiftLabel = '';

    this.returnToLobby();
  }

  private handleEditNames(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.clearCelebrationTimer();

    if (this.winnerRecordedForSpin) {
      this.roundNumber = Math.max(this.roundNumber + 1, this.history.length + 1);
    }
    this.customGiftLabel = '';
    this.activeGiftLabel = '';

    this.returnToLobby();
  }

  private returnToLobby(): void {
    this.phase = 'lobby';
    this.isRespin = false;
    this.derailStage = 'none';
    this.activeDerail = null;
    this.wobbleSparkTimer = 0;
    this.currentWinner = null;
    this.currentWinnerIndex = null;
    this.winnerRecordedForSpin = false;
    this.currentAngularVelocity = 0;
    this.lastSpinUpdate = null;

    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();
    this.audio.updateSuspense(0, false, 0.016);
    this.fx.clear();
    this.giftBox.reset();
    this.elves.reset();
    this.wheel.setDerailTransform(null);
    this.wheel.highlightWinner(null);
    this.wheel.setPhase('lobby', 0);
    this.stage.setMood('lobby', 0);
    this.choreo.reset(this.currentSpinAngle);

    this.syncParticipantsToAll();
    this.overlay.setCountdownText(null);
    this.overlay.setDerailState('none');
    this.overlay.setRespinBadge(false);
    this.overlay.setRoundNumber(this.roundNumber);
    this.overlay.setHistory(this.history);
    this.overlay.setPhase('lobby');
    this.choreo.setLobbyOffset(true);
    this.persistState();
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement | null;
    const isTypingField =
      target !== null &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (ev.key === 'Escape') {
      if (isTypingField) {
        return;
      }
      if (this.phase === 'lobby') {
        const historyOpen =
          this.uiRoot.querySelector('.kr-history-drawer:not(.is-closed)') !== null;
        if (!historyOpen) {
          this.overlay.togglePanel();
        }
      }
      return;
    }

    if (isTypingField || ev.metaKey || ev.ctrlKey || ev.altKey) {
      return;
    }

    // Discreet host key to trigger wheel derailment on demand during an active spin
    if (ev.key === 'a' || ev.key === 'A') {
      if (this.choreo.isSpinning() && !ev.repeat) {
        this.triggerManualDerail();
      }
      return;
    }

    if (ev.key === 'f' || ev.key === 'F') {
      if (!ev.repeat) {
        ev.preventDefault();
        this.toggleFullscreen();
      }
      return;
    }

    if (ev.key === 'm' || ev.key === 'M') {
      ev.preventDefault();
      this.toggleMute();
      return;
    }

    // In 'respin_ready', Spacebar ALWAYS launches the respin cleanly regardless of button focus
    if (this.phase === 'respin_ready' && ev.code === 'Space') {
      ev.preventDefault();
      if (!ev.repeat) {
        this.startRespinFromReady();
      }
      return;
    }

    const isButtonFocused = target !== null && target.tagName === 'BUTTON';
    if ((ev.code === 'Space' || ev.key === 'Enter') && !isButtonFocused) {
      if (this.phase === 'lobby' && this.participants.length >= 2) {
        ev.preventDefault();
        this.startSpin();
      } else if (this.phase === 'respin_ready') {
        ev.preventDefault();
        this.startRespinFromReady();
      } else if (this.phase === 'gift_ready' || this.phase === 'celebration') {
        ev.preventDefault();
        this.openGift();
      }
    }
  }

  private handleResize(): void {
    if (this.disposed) {
      return;
    }
    const width = this.canvasContainer.clientWidth || window.innerWidth;
    const height = this.canvasContainer.clientHeight || window.innerHeight;
    this.stage.resize(width, height);
  }

  private tick(nowMs: number): void {
    if (this.disposed) {
      return;
    }

    const rawDt = (nowMs - this.lastFrameMs) * 0.001;
    this.lastFrameMs = nowMs;
    const dt = Math.min(Math.max(rawDt, 0.0001), 0.05);
    this.elapsedSec += dt;

    // 1. Advance active spin / derailment / elf rescue choreography
    if (this.choreo.isSpinning()) {
      this.flipFiredThisFrame = false;
      const update = this.choreo.updateSpin(dt);

      if (update) {
        this.lastSpinUpdate = update;
        this.currentSpinAngle = update.spinAngle;
        this.currentAngularVelocity = update.angularVelocity;

        const derail = update.derail ?? null;
        this.activeDerail = derail;
        this.derailStage = derail?.stage ?? 'none';

        // Apply derail transform BEFORE spin angle so detached flapper physics react immediately
        this.wheel.setDerailTransform(
          derail && derail.stage !== 'respin_ready' ? derail : null
        );
        this.wheel.setSpinAngle(update.spinAngle, update.angularVelocity, dt);
        this.wheel.setPhase(update.phase, update.tensionFactor);
        this.stage.setMood(update.phase, update.tensionFactor);

        const activeParticipant = this.participants[update.currentSliceIndex] ?? null;
        this.overlay.setLivePointerParticipant(activeParticipant, update.phase);

        // Periodic hub failure sparks during axle wobble
        if (derail?.stage === 'wobble') {
          this.wobbleSparkTimer += dt;
          if (this.wobbleSparkTimer >= 0.13) {
            this.wobbleSparkTimer = 0;
            this.fx.emitDerailSparks(this.wheel.getHubWorldPosition(), 0.45);
          }
        } else {
          this.wobbleSparkTimer = 0;
        }

        const isDetachedOrRescue =
          derail?.isDetached === true ||
          update.phase === 'derailing' ||
          update.phase === 'recovering' ||
          update.phase === 'respin_ready';

        if (
          update.pegPassEvents > 0 &&
          !this.flipFiredThisFrame &&
          !isDetachedOrRescue
        ) {
          this.audio.playPegTick(update.angularVelocity, update.tensionFactor);
          const tipWorld = this.wheel.getFlapperTipWorldPosition();
          const sparkIntensity = Math.min(
            1.7,
            0.45 + Math.abs(update.angularVelocity) * 0.075 + update.tensionFactor * 0.65
          );
          this.fx.emitPegSparks(tipWorld, sparkIntensity);
        }

        const suspenseActive =
          update.phase === 'tension' || update.phase === 'photofinish';
        this.audio.updateSuspense(update.tensionFactor, suspenseActive, dt);

        if (
          update.progress >= 1 &&
          !this.choreo.isDerailing() &&
          update.phase !== 'respin_ready'
        ) {
          this.enterCelebration(false);
        }
      }
    } else {
      this.currentAngularVelocity = 0;
      this.audio.updateSuspense(0, false, dt);
    }

    // 2. Advance 3D Elf Rescue Squad (continues smoothly in 'respin_ready' so elves wave & hop away!)
    const elfDerail =
      this.phase === 'derailing' ||
      this.phase === 'recovering' ||
      this.phase === 'respin_ready'
        ? this.activeDerail
        : null;
    this.elves.update(dt, this.elapsedSec, elfDerail, this.wheel.getHubWorldPosition());

    // 3. Advance 3D Hero Gift Box & detect completion of opening animation
    this.giftBox.update(dt, this.elapsedSec);
    if (this.phase === 'gift_opening' && this.giftBox.getState() === 'opened') {
      this.enterGiftOpened();
    }

    // 4. Advance 3D wheel effects, special effects, camera director & stage atmosphere
    this.wheel.update(dt, this.elapsedSec);
    this.fx.update(dt, this.elapsedSec);
    this.choreo.updateCamera(
      this.stage.camera,
      dt,
      this.elapsedSec,
      this.phase,
      this.lastSpinUpdate
    );
    this.stage.update(dt, this.elapsedSec, this.currentAngularVelocity);

    // 5. Render HDR scene + bloom
    this.stage.render();

    this.rafId = window.requestAnimationFrame((nextMs) => this.tick(nextMs));
  }

  private getStateSnapshot(): XmasRadStateSnapshot {
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      preset: this.preset,
      muted: this.muted,
      volume: this.volume,
      isRespin: this.isRespin,
      derailStage: this.derailStage,
      willDerail: this.choreo.willCurrentSpinDerail(),
      finishStyle: this.choreo.getActiveFinishStyle(),
      participants: this.participants.map((p) => ({ ...p })),
      fullRoster: this.fullRoster.map((p) => ({ ...p })),
      history: this.history.map((r) => ({ ...r, participant: { ...r.participant } })),
      currentWinner: this.currentWinner ? { ...this.currentWinner } : null,
      currentWinnerIndex: this.currentWinnerIndex,
      spinAngle: this.currentSpinAngle,
      angularVelocity: this.currentAngularVelocity,
      spinProgress: this.lastSpinUpdate?.progress ?? (this.phase === 'lobby' ? 0 : 1),
      giftLabel:
        this.activeGiftLabel ||
        this.customGiftLabel.trim() ||
        `Kerstpakje #${this.roundNumber}`,
      giftState: this.giftBox.getState(),
    };
  }

  private getWinnerUnderPointerAudit(): WinnerPointerAudit {
    const count = this.participants.length;
    const sliceIndex = getSliceIndexAtAngle(this.currentSpinAngle, count);
    const wheelSliceIndex = this.wheel.getSliceIndexAtAngle(this.currentSpinAngle);
    const participant = count > 0 ? this.participants[sliceIndex] ?? null : null;
    const matches =
      this.currentWinner !== null &&
      participant !== null &&
      sliceIndex === wheelSliceIndex &&
      sliceIndex === this.currentWinnerIndex &&
      participant.id === this.currentWinner.id;

    return {
      spinAngle: this.currentSpinAngle,
      sliceIndex,
      wheelSliceIndex,
      participant: participant ? { ...participant } : null,
      announcedWinner: this.currentWinner ? { ...this.currentWinner } : null,
      announcedWinnerIndex: this.currentWinnerIndex,
      matches,
    };
  }

  private jumpToDerailStage(stage: DerailStage, dir?: 1 | -1): XmasRadStateSnapshot {
    this.clearCelebrationTimer();
    this.audio.stopGetReadySong();
    this.audio.stopElfCallAudio();
    this.audio.updateSuspense(0, false, 0.016);

    if (!this.choreo.getActiveResult() && this.participants.length >= 2) {
      this.startSpin({ forceDerail: true, isRespin: false });
      this.audio.stopGetReadySong();
    }

    const update = this.choreo.jumpToDerailStage(stage, dir);
    if (update) {
      this.lastSpinUpdate = update;
      this.currentSpinAngle = update.spinAngle;
      this.currentAngularVelocity = update.angularVelocity;
      this.phase = update.phase;

      const derail = update.derail ?? null;
      this.activeDerail = derail;
      this.derailStage = derail?.stage ?? 'none';
      if (this.phase === 'respin_ready') {
        this.blurActiveButton();
      }

      this.wheel.setDerailTransform(
        derail && derail.stage !== 'respin_ready' ? derail : null
      );
      this.wheel.setSpinAngle(update.spinAngle, update.angularVelocity, 1 / 60);
      this.wheel.setPhase(update.phase, update.tensionFactor);
      this.stage.setMood(update.phase, update.tensionFactor);
      this.overlay.setPhase(update.phase, null, this.activeGiftLabel);
      this.overlay.setDerailState(this.derailStage);
      this.choreo.snapCameraToPhase(this.stage.camera, update.phase, this.elapsedSec, update);

      // Update Elf Rescue Squad synchronously so elves are framed immediately on inspect/screenshot
      this.elves.update(0.016, this.elapsedSec, derail, this.wheel.getHubWorldPosition());

      if (this.derailStage === 'rolling' || this.derailStage === 'wobble') {
        this.fx.emitDerailSparks(this.wheel.getHubWorldPosition(), 1.0);
      } else if (this.derailStage === 'crashed') {
        this.fx.emitCrashBurst(this.wheel.getHubWorldPosition());
      } else if (this.derailStage === 'elf_repair') {
        this.fx.emitRepairSparks(this.wheel.getHubWorldPosition());
        this.wheel.triggerRepairJolt();
      }

      this.fx.update(0.04, this.elapsedSec);
      this.stage.update(0.016, this.elapsedSec, update.angularVelocity);
      this.wheel.update(0.016, this.elapsedSec);
      this.stage.render();
    }

    return this.getStateSnapshot();
  }

  private skipToPhase(targetPhase: AppPhase, progressOverride?: number): XmasRadStateSnapshot {
    this.clearCelebrationTimer();

    if (targetPhase === 'lobby') {
      this.returnToLobby();
      this.choreo.snapCameraToPhase(this.stage.camera, 'lobby', this.elapsedSec, null);
      this.stage.update(0.016, this.elapsedSec, 0);
      this.stage.render();
      return this.getStateSnapshot();
    }

    if (targetPhase === 'derailing') {
      return this.jumpToDerailStage('rolling', 1);
    }

    if (targetPhase === 'recovering') {
      return this.jumpToDerailStage('elf_repair', 1);
    }

    if (targetPhase === 'respin_ready') {
      return this.jumpToDerailStage('respin_ready', 1);
    }

    if (
      targetPhase === 'countdown' ||
      targetPhase === 'spinning' ||
      targetPhase === 'tension' ||
      targetPhase === 'photofinish'
    ) {
      if (!this.choreo.getActiveResult()) {
        this.startSpin({ forceDerail: false });
      }
      if (targetPhase !== 'countdown') {
        this.audio.stopGetReadySong();
      }
      const defaultProgressMap: Record<
        'countdown' | 'spinning' | 'tension' | 'photofinish',
        number
      > = {
        countdown: 0.072,
        spinning: 0.26,
        tension: 0.64,
        photofinish: 0.915,
      };
      const targetProgress =
        progressOverride !== undefined ? progressOverride : defaultProgressMap[targetPhase];
      const update = this.choreo.jumpToProgress(targetProgress);
      if (update) {
        this.lastSpinUpdate = update;
        this.currentSpinAngle = update.spinAngle;
        this.currentAngularVelocity = update.angularVelocity;
        this.phase = update.phase;
        this.derailStage = 'none';
        this.activeDerail = null;

        this.elves.reset();
        this.wheel.setDerailTransform(null);
        this.wheel.setSpinAngle(update.spinAngle, update.angularVelocity, 1 / 60);
        this.wheel.setPhase(update.phase, update.tensionFactor);
        this.stage.setMood(update.phase, update.tensionFactor);
        this.overlay.setDerailState('none');
        this.overlay.setPhase(update.phase, null, this.activeGiftLabel);
        this.overlay.setLivePointerParticipant(
          this.participants[update.currentSliceIndex] ?? null,
          update.phase
        );
        this.choreo.snapCameraToPhase(this.stage.camera, update.phase, this.elapsedSec, update);
        this.stage.update(0.016, this.elapsedSec, update.angularVelocity);
        this.wheel.update(0.016, this.elapsedSec);
        this.stage.render();
      }
      return this.getStateSnapshot();
    }

    // Ensure a completed spin and exact winning angle exist for post-spin phases
    this.audio.stopGetReadySong();
    if (!this.choreo.getActiveResult() && this.participants.length >= 2) {
      this.startSpin({ forceDerail: false });
      this.audio.stopGetReadySong();
    }
    const finalUpdate = this.choreo.forceComplete();
    if (finalUpdate) {
      this.lastSpinUpdate = finalUpdate;
      this.currentSpinAngle = finalUpdate.spinAngle;
      this.currentAngularVelocity = 0;
      this.derailStage = 'none';
      this.activeDerail = null;
      this.elves.reset();
      this.wheel.setDerailTransform(null);
      this.wheel.setSpinAngle(finalUpdate.spinAngle, 0, 1 / 60);
    }

    if (targetPhase === 'celebration') {
      this.enterCelebration(true);
      this.choreo.snapCameraToPhase(this.stage.camera, 'celebration', this.elapsedSec, this.lastSpinUpdate);
      // Pre-step fireworks so opening salvo rockets have burst into full blooms in the night sky
      for (let i = 0; i < 28; i++) {
        this.elapsedSec += 0.04;
        this.fx.update(0.04, this.elapsedSec);
      }
      this.stage.update(0.016, this.elapsedSec, 0);
      this.wheel.update(0.016, this.elapsedSec);
      this.stage.render();
      return this.getStateSnapshot();
    }

    if (targetPhase === 'gift_ready') {
      this.enterGiftReady();
      this.choreo.snapCameraToPhase(this.stage.camera, 'gift_ready', this.elapsedSec, this.lastSpinUpdate);
      // Scale gift box quickly to heroic showcase size
      for (let i = 0; i < 20; i++) {
        this.elapsedSec += 0.05;
        this.giftBox.update(0.05, this.elapsedSec);
      }
      this.stage.update(0.016, this.elapsedSec, 0);
      this.stage.render();
      return this.getStateSnapshot();
    }

    if (targetPhase === 'gift_opening') {
      this.enterGiftReady();
      this.openGift();
      this.choreo.snapCameraToPhase(this.stage.camera, 'gift_opening', this.elapsedSec, this.lastSpinUpdate);
      for (let i = 0; i < 12; i++) {
        this.elapsedSec += 0.05;
        this.giftBox.update(0.05, this.elapsedSec);
      }
      this.stage.update(0.016, this.elapsedSec, 0);
      this.stage.render();
      return this.getStateSnapshot();
    }

    // targetPhase === 'gift_opened'
    this.enterGiftReady();
    this.openGift();
    for (let i = 0; i < 55; i++) {
      this.elapsedSec += 0.05;
      this.giftBox.update(0.05, this.elapsedSec);
      this.fx.update(0.05, this.elapsedSec);
    }
    this.enterGiftOpened();
    this.choreo.snapCameraToPhase(this.stage.camera, 'gift_opened', this.elapsedSec, this.lastSpinUpdate);
    this.stage.update(0.016, this.elapsedSec, 0);
    this.stage.render();
    return this.getStateSnapshot();
  }

  private installDebugApi(): void {
    window.__XMAS_RAD__ = {
      getState: () => this.getStateSnapshot(),
      setParticipants: (input: ReadonlyArray<string | Participant>) => {
        const next: Participant[] = [];
        const rawList = Array.from(input);
        rawList.forEach((item, idx) => {
          if (typeof item === 'string') {
            const trimmed = item.trim();
            if (trimmed.length > 0) {
              const colors = getPaletteForIndex(idx, rawList.length);
              next.push({
                id: createParticipantId(),
                name: trimmed.slice(0, 32),
                color: colors.color,
                accentColor: colors.accentColor,
              });
            }
          } else if (isValidParticipant(item)) {
            next.push({ ...item });
          }
        });
        this.participants = reassignNonCollidingColors(next);
        this.fullRoster = this.participants.map((p) => ({ ...p }));
        this.syncParticipantsToAll();
        this.persistState();
        return this.participants.map((p) => ({ ...p }));
      },
      startSpin: (optionsOrPreset?: SuspensePreset | StartSpinRequest) =>
        this.startSpin(optionsOrPreset),
      skipToPhase: (phase: AppPhase, progressOverride?: number) =>
        this.skipToPhase(phase, progressOverride),
      jumpToDerailStage: (stage: DerailStage, dir?: 1 | -1) =>
        this.jumpToDerailStage(stage, dir),
      triggerManualDerail: () => this.triggerManualDerail(),
      awardLastParticipant: () => this.awardLastParticipant(),
      openGift: () => this.openGift(),
      resetGame: () => this.resetGame(),
      getWinnerUnderPointer: () => this.getWinnerUnderPointerAudit(),
    };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearCelebrationTimer();

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    window.removeEventListener('resize', this.handleResizeBound);
    window.removeEventListener('keydown', this.handleKeyDownBound, true);
    window.removeEventListener('pointerdown', this.handleFirstGestureBound);
    window.removeEventListener('keydown', this.handleFirstGestureBound);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChangeBound);
    window.removeEventListener('beforeunload', this.handleBeforeUnloadBound);

    this.overlay.dispose();
    this.audio.dispose();
    this.fx.dispose();
    this.elves.dispose();
    this.giftBox.dispose();
    this.wheel.dispose();
    this.stage.dispose();
  }
}

function bootstrap(): void {
  const canvasContainer = document.getElementById('canvas-container');
  const uiRoot = document.getElementById('ui-root');
  if (!canvasContainer || !uiRoot) {
    throw new Error('Required root containers (#canvas-container and #ui-root) not found.');
  }
  new ChristmasWheelApp(canvasContainer, uiRoot);
}

bootstrap();
