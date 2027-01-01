import * as THREE from 'three';
import type { DerailStage, DerailTransform } from '../types';
import { WHEEL_CENTER, WHEEL_RADIUS } from '../types';
import {
  ELF_CALL_DIAL_END,
  ELF_CALL_RING_END,
  ELF_CALL_TALK_END,
  ELF_REPAIR_HIT_PROGRESS,
} from '../engine/SpinChoreographer';

type BubbleKind = 'none' | 'question' | 'chatter' | 'phone' | 'lightbulb' | 'repair' | 'check';

// Strict perimeter clearance around fallen wheel (outer mahogany barrel r = 2.94m -> +0.48m margin)
const WHEEL_CRASH_CLEAR_RADIUS = 3.42;

type ElfRole = 'chef' | 'inspector' | 'helper';

type FacialMood =
  | 'neutral'
  | 'curious'
  | 'confused'
  | 'talking'
  | 'eureka'
  | 'focused'
  | 'effort'
  | 'happy';

interface PBRTexturePair {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

interface ElfRig {
  role: ElfRole;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headPivot: THREE.Group;
  hatTipPivot: THREE.Group;
  hatBaseRotZ: number;
  hatTipVelZ: number;
  hatTipAngleZ: number;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  leftKneePivot: THREE.Group;
  rightKneePivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  // Expressive facial rig controls
  leftUpperLid: THREE.Group;
  rightUpperLid: THREE.Group;
  leftLowerLid: THREE.Group;
  rightLowerLid: THREE.Group;
  leftBrowPivot: THREE.Group;
  rightBrowPivot: THREE.Group;
  mouthGroup: THREE.Group;
  mouthUpperLip: THREE.Mesh;
  mouthLowerLip: THREE.Mesh;
  mouthInterior: THREE.Mesh;
  // Blink animation state (asynchronous per elf)
  blinkTimer: number;
  blinkInterval: number;
  blinkDuration: number;
  // Role props & floating comic speech bubble
  propRight: THREE.Group | null;
  propLeft: THREE.Group | null;
  phoneProp: THREE.Group | null;
  bubbleSprite: THREE.Sprite;
  bubbleMat: THREE.SpriteMaterial;
  bubbleKind: BubbleKind;
  bubbleScale: number;
  // Spatial interpolation state
  currentPos: THREE.Vector3;
  currentRotY: number;
  lastWorldY: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(t) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

function seededNoise(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Matches StageEnvironment's circular tiered stage + outer snow terrain height smoothly
 * so elf boots always rest cleanly on the deck, steps, or snow without floating or sinking.
 */
function getStageFloorY(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r <= 7.55) {
    const step1 = smoothstep(5.25, 5.65, r);
    const step2 = smoothstep(6.15, 6.55, r);
    const step3 = smoothstep(7.25, 7.55, r);
    return -(step1 * 0.265 + step2 * 0.24 + step3 * 0.21);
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
 * Guarantees a point (x, z) stays at least minR meters away from circle center (cx, cz).
 */
function clampOutsideCircle(
  x: number,
  z: number,
  cx: number,
  cz: number,
  minR: number
): [number, number] {
  const dx = x - cx;
  const dz = z - cz;
  const d = Math.hypot(dx, dz);
  if (d >= minR) {
    return [x, z];
  }
  if (d < 1e-4) {
    return [cx, cz + minR];
  }
  const s = minR / d;
  return [cx + dx * s, cz + dz * s];
}

/**
 * Interpolates smoothly from start to end while detouring along a circular perimeter
 * outside minR around (cx, cz) so elves never walk through the wheel.
 */
function interpolateAroundCircle(
  start: [number, number],
  end: [number, number],
  cx: number,
  cz: number,
  minR: number,
  t: number
): [number, number] {
  const clampedT = clamp01(t);
  const linX = THREE.MathUtils.lerp(start[0], end[0], clampedT);
  const linZ = THREE.MathUtils.lerp(start[1], end[1], clampedT);
  const dLin = Math.hypot(linX - cx, linZ - cz);

  if (dLin >= minR) {
    return [linX, linZ];
  }

  // Smooth polar arc detour keeping minimum radius strictly >= minR
  const a0 = Math.atan2(start[1] - cz, start[0] - cx);
  let dA = ((Math.atan2(end[1] - cz, end[0] - cx) - a0 + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (dA < -Math.PI) dA += Math.PI * 2;
  const r0 = Math.max(minR, Math.hypot(start[0] - cx, start[1] - cz));
  const r1 = Math.max(minR, Math.hypot(end[0] - cx, end[1] - cz));
  const arcR = Math.max(minR + 0.08, THREE.MathUtils.lerp(r0, r1, clampedT));
  const ang = a0 + dA * clampedT;
  const ax = cx + Math.cos(ang) * arcR;
  const az = cz + Math.sin(ang) * arcR;
  return clampOutsideCircle(ax, az, cx, cz, minR);
}

/**
 * Interpolates along a pure circular arc around (cx, cz) at radius r from angle a0 to a1.
 */
function pointOnCircle(
  cx: number,
  cz: number,
  radius: number,
  angle: number
): [number, number] {
  return [cx + Math.cos(angle) * radius, cz + Math.sin(angle) * radius];
}

/**
 * Pixar / Blender-artist grade 3D Christmas Elf Rescue Squad.
 * Three distinct tactile sculpted elves (Chef-Elf, Inspecteur-Elf, Hulp-Elf) with
 * procedural wool/velvet/shearling/leather/skin/iris PBR textures, articulated
 * multi-joint limbs, blinking eyes, acting eyebrows, animated talking mouths,
 * slouching spring-bouncing elf hats, and detailed workshop tools.
 */
export class ElfRescueSquad {
  public readonly group: THREE.Group;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly elves: ElfRig[] = [];
  private readonly bubbleTextures: Record<Exclude<BubbleKind, 'none'>, THREE.CanvasTexture>;

  // Shared PBR textures & materials
  private readonly shearlingPair: PBRTexturePair;
  private readonly leatherDarkPair: PBRTexturePair;
  private readonly leatherBootRedPair: PBRTexturePair;
  private readonly leatherBootGreenPair: PBRTexturePair;
  private readonly hickoryPair: PBRTexturePair;
  private readonly tightsPair: PBRTexturePair;
  private readonly scarfPair: PBRTexturePair;
  private readonly skinBumpMap: THREE.CanvasTexture;
  private readonly clipboardPaperTex: THREE.CanvasTexture;

  private readonly furMat: THREE.MeshPhysicalMaterial;
  private readonly beltLeatherMat: THREE.MeshPhysicalMaterial;
  private readonly brushedGoldMat: THREE.MeshPhysicalMaterial;
  private readonly forgedSteelMat: THREE.MeshPhysicalMaterial;
  private readonly hickoryMat: THREE.MeshStandardMaterial;
  private readonly tightsMat: THREE.MeshPhysicalMaterial;
  private readonly scarfMat: THREE.MeshPhysicalMaterial;
  private readonly corneaMat: THREE.MeshPhysicalMaterial;
  private readonly scleraMat: THREE.MeshStandardMaterial;
  private readonly catchlightMat: THREE.MeshBasicMaterial;
  private readonly lipMat: THREE.MeshStandardMaterial;
  private readonly mouthInteriorMat: THREE.MeshStandardMaterial;

  private readonly tempPos = new THREE.Vector3();

  private lastStage: DerailStage = 'none';
  private lastProgress = 0;
  private lastDir: 1 | -1 = 1;
  private isExiting = false;
  private respinExitTimer = 0;
  private disposed = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ElfRescueSquad';
    this.group.visible = false;

    // 1. Procedural Canvas2D comic speech bubbles (toned editorial parchment to prevent bloom blowout)
    this.bubbleTextures = {
      question: this.createBubbleTexture('question'),
      chatter: this.createBubbleTexture('chatter'),
      phone: this.createBubbleTexture('phone'),
      lightbulb: this.createBubbleTexture('lightbulb'),
      repair: this.createBubbleTexture('repair'),
      check: this.createBubbleTexture('check'),
    };

    // 2. Shared Procedural PBR Texture Suite
    this.shearlingPair = this.createShearlingFurTextures();
    this.leatherDarkPair = this.createStitchedLeatherTextures('#382015', '#24120b', '#8d653a');
    this.leatherBootRedPair = this.createStitchedLeatherTextures('#6d1522', '#470b14', '#b68945');
    this.leatherBootGreenPair = this.createStitchedLeatherTextures('#163c28', '#0c2618', '#b68945');
    this.hickoryPair = this.createHickoryWoodTextures();
    this.tightsPair = this.createKnittedTightsTextures('#b81c32', '#eee6d6', '#175c3a');
    this.scarfPair = this.createKnittedTightsTextures('#ad192d', '#efe7d6', '#d6a548');
    this.skinBumpMap = this.createSkinMicroBumpTexture();
    this.clipboardPaperTex = this.createClipboardPaperTexture();

    // 3. Shared Tactile Physical Materials
    this.furMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xf4eee2,
        map: this.shearlingPair.map,
        bumpMap: this.shearlingPair.bumpMap,
        bumpScale: 0.022,
        roughness: 0.94,
        metalness: 0.0,
        sheen: 0.65,
        sheenRoughness: 0.72,
        sheenColor: new THREE.Color('#fff9ee'),
      })
    );

    this.beltLeatherMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: this.leatherDarkPair.map,
        bumpMap: this.leatherDarkPair.bumpMap,
        bumpScale: 0.016,
        roughness: 0.54,
        metalness: 0.05,
        clearcoat: 0.14,
        clearcoatRoughness: 0.55,
      })
    );

    this.brushedGoldMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xe6bc56,
        metalness: 0.9,
        roughness: 0.24,
        clearcoat: 0.28,
        clearcoatRoughness: 0.18,
      })
    );

    this.forgedSteelMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xadb6c4,
        metalness: 0.88,
        roughness: 0.3,
        clearcoat: 0.18,
        clearcoatRoughness: 0.25,
      })
    );

    this.hickoryMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: this.hickoryPair.map,
        bumpMap: this.hickoryPair.bumpMap,
        bumpScale: 0.014,
        roughness: 0.66,
        metalness: 0.04,
      })
    );

    this.tightsMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: this.tightsPair.map,
        bumpMap: this.tightsPair.bumpMap,
        bumpScale: 0.016,
        roughness: 0.86,
        metalness: 0.0,
        sheen: 0.45,
        sheenRoughness: 0.7,
        sheenColor: new THREE.Color('#fff4e8'),
      })
    );

    this.scarfMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: this.scarfPair.map,
        bumpMap: this.scarfPair.bumpMap,
        bumpScale: 0.018,
        roughness: 0.88,
        metalness: 0.0,
        sheen: 0.55,
        sheenRoughness: 0.65,
        sheenColor: new THREE.Color('#ffeed8'),
      })
    );

    this.scleraMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf1ece2,
        roughness: 0.24,
        metalness: 0.02,
      })
    );

    this.corneaMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        roughness: 0.04,
        metalness: 0.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );

    this.catchlightMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xfffdf8,
      })
    );

    this.lipMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xc96566,
        roughness: 0.44,
        metalness: 0.02,
      })
    );

    this.mouthInteriorMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x4b151e,
        roughness: 0.75,
        metalness: 0.0,
      })
    );

    // 4. Sculpt the 3 Distinct Pixar Repair Elves
    this.elves.push(this.buildElf('chef'));
    this.elves.push(this.buildElf('inspector'));
    this.elves.push(this.buildElf('helper'));

    for (const elf of this.elves) {
      this.group.add(elf.root);
    }
  }

  private track<T extends { dispose: () => void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }

  // =========================================================================
  // PROCEDURAL CANVAS2D PBR TEXTURES
  // =========================================================================

  private createVelvetWoolTextures(
    baseHex: string,
    shadowHex: string,
    sheenHex: string
  ): PBRTexturePair {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mCtx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    mCtx.fillStyle = baseHex;
    mCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    // Soft organic fabric mottling so wool feels hand-dyed, never flat CG plastic
    for (let i = 0; i < 65; i++) {
      const x = seededNoise(i * 3.1) * size;
      const y = seededNoise(i * 5.7) * size;
      const r = 18 + seededNoise(i * 9.3) * 34;
      const grad = mCtx.createRadialGradient(x, y, 2, x, y, r);
      grad.addColorStop(0, i % 2 === 0 ? `${shadowHex}30` : `${sheenHex}22`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      mCtx.fillStyle = grad;
      mCtx.beginPath();
      mCtx.arc(x, y, r, 0, Math.PI * 2);
      mCtx.fill();
    }

    // Fine diagonal woven wool twill ribs (matching albedo & bump)
    mCtx.lineWidth = 2;
    bCtx.lineWidth = 2;
    for (let d = -size; d < size * 2; d += 6) {
      mCtx.strokeStyle = d % 12 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,248,235,0.06)';
      mCtx.beginPath();
      mCtx.moveTo(d, 0);
      mCtx.lineTo(d + size, size);
      mCtx.stroke();

      bCtx.strokeStyle = d % 12 === 0 ? '#626262' : '#9c9c9c';
      bCtx.beginPath();
      bCtx.moveTo(d, 0);
      bCtx.lineTo(d + size, size);
      bCtx.stroke();
    }

    // Subtle opposing weft fibers for genuine textile depth
    for (let y = 0; y < size; y += 5) {
      mCtx.fillStyle = y % 10 === 0 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.03)';
      mCtx.fillRect(0, y, size, 1.5);
      bCtx.fillStyle = y % 10 === 0 ? 'rgba(90,90,90,0.45)' : 'rgba(175,175,175,0.35)';
      bCtx.fillRect(0, y, size, 1.5);
    }

    const map = this.track(new THREE.CanvasTexture(mapCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(2.5, 2.5);

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.repeat.set(2.5, 2.5);

    return { map, bumpMap };
  }

  private createShearlingFurTextures(): PBRTexturePair {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mCtx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    mCtx.fillStyle = '#e7dfd0';
    mCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#686868';
    bCtx.fillRect(0, 0, size, size);

    // Hundreds of overlapping soft curled wool tufts
    for (let i = 0; i < 340; i++) {
      const x = seededNoise(i * 1.7 + 11) * size;
      const y = seededNoise(i * 2.9 + 23) * size;
      const r = 6 + seededNoise(i * 4.3 + 7) * 11;
      const bright = seededNoise(i * 7.1) > 0.35;

      const mg = mCtx.createRadialGradient(x - r * 0.2, y - r * 0.2, 1, x, y, r);
      mg.addColorStop(0, bright ? '#faf5ea' : '#ebe3d3');
      mg.addColorStop(0.7, '#ded4c2');
      mg.addColorStop(1, 'rgba(180,168,148,0)');
      mCtx.fillStyle = mg;
      mCtx.beginPath();
      mCtx.arc(x, y, r, 0, Math.PI * 2);
      mCtx.fill();

      const bg = bCtx.createRadialGradient(x, y, 1, x, y, r);
      bg.addColorStop(0, '#ededed');
      bg.addColorStop(0.7, '#999999');
      bg.addColorStop(1, 'rgba(85,85,85,0)');
      bCtx.fillStyle = bg;
      bCtx.beginPath();
      bCtx.arc(x, y, r, 0, Math.PI * 2);
      bCtx.fill();
    }

    const map = this.track(new THREE.CanvasTexture(mapCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(2, 2);

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.repeat.set(2, 2);

    return { map, bumpMap };
  }

  private createStitchedLeatherTextures(
    baseHex: string,
    grainHex: string,
    stitchHex: string
  ): PBRTexturePair {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mCtx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    mCtx.fillStyle = baseHex;
    mCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#7c7c7c';
    bCtx.fillRect(0, 0, size, size);

    // Organic pebbled leather grain + warm edge patina
    for (let i = 0; i < 480; i++) {
      const x = seededNoise(i * 3.3 + 5) * size;
      const y = seededNoise(i * 5.1 + 17) * size;
      const rx = 2.5 + seededNoise(i * 7.9) * 5;
      const ry = 2 + seededNoise(i * 11.3) * 4;
      mCtx.fillStyle = i % 3 === 0 ? `${grainHex}55` : 'rgba(255,220,175,0.06)';
      mCtx.beginPath();
      mCtx.ellipse(x, y, rx, ry, seededNoise(i) * Math.PI, 0, Math.PI * 2);
      mCtx.fill();

      bCtx.fillStyle = i % 3 === 0 ? '#555555' : '#a8a8a8';
      bCtx.beginPath();
      bCtx.ellipse(x, y, rx, ry, seededNoise(i) * Math.PI, 0, Math.PI * 2);
      bCtx.fill();
    }

    // Crisp horizontal saddle-stitching rows near top & bottom borders
    const stitchRows = [26, size - 26];
    for (const sy of stitchRows) {
      mCtx.strokeStyle = 'rgba(0,0,0,0.45)';
      mCtx.lineWidth = 3;
      mCtx.beginPath();
      mCtx.moveTo(0, sy);
      mCtx.lineTo(size, sy);
      mCtx.stroke();

      mCtx.strokeStyle = stitchHex;
      mCtx.lineWidth = 2.4;
      mCtx.setLineDash([10, 7]);
      mCtx.beginPath();
      mCtx.moveTo(0, sy);
      mCtx.lineTo(size, sy);
      mCtx.stroke();
      mCtx.setLineDash([]);

      bCtx.strokeStyle = '#d4d4d4';
      bCtx.lineWidth = 3;
      bCtx.setLineDash([10, 7]);
      bCtx.beginPath();
      bCtx.moveTo(0, sy);
      bCtx.lineTo(size, sy);
      bCtx.stroke();
      bCtx.setLineDash([]);
    }

    const map = this.track(new THREE.CanvasTexture(mapCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;

    return { map, bumpMap };
  }

  private createKnittedTightsTextures(
    colorA: string,
    colorB: string,
    accentStripe: string
  ): PBRTexturePair {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mCtx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    // Festive knitted horizontal stripes with thin accent pinstripe
    const stripes = 8;
    const stripeH = size / stripes;
    for (let i = 0; i < stripes; i++) {
      const y = i * stripeH;
      mCtx.fillStyle = i % 2 === 0 ? colorA : colorB;
      mCtx.fillRect(0, y, size, stripeH + 1);
      if (i % 2 === 1) {
        mCtx.fillStyle = accentStripe;
        mCtx.fillRect(0, y + stripeH * 0.42, size, stripeH * 0.16);
      }
    }

    // Vertical knitted wool rib stitch columns + V-stitch knit texture
    bCtx.fillStyle = '#7e7e7e';
    bCtx.fillRect(0, 0, size, size);
    const colW = 8;
    for (let x = 0; x < size; x += colW) {
      mCtx.fillStyle = 'rgba(0,0,0,0.12)';
      mCtx.fillRect(x, 0, 2, size);
      mCtx.fillStyle = 'rgba(255,250,240,0.08)';
      mCtx.fillRect(x + 3, 0, 2, size);

      bCtx.fillStyle = '#4c4c4c';
      bCtx.fillRect(x, 0, 2, size);
      bCtx.fillStyle = '#bcbcbc';
      bCtx.fillRect(x + 3, 0, 3, size);

      // Little knitted V-chevrons down each rib
      bCtx.strokeStyle = '#929292';
      bCtx.lineWidth = 1.4;
      for (let y = 0; y < size; y += 8) {
        bCtx.beginPath();
        bCtx.moveTo(x + 1, y);
        bCtx.lineTo(x + 4, y + 4);
        bCtx.lineTo(x + 7, y);
        bCtx.stroke();
      }
    }

    const map = this.track(new THREE.CanvasTexture(mapCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;

    return { map, bumpMap };
  }

  private createHickoryWoodTextures(): PBRTexturePair {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mCtx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    mCtx.fillStyle = '#8d582e';
    mCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 84; i++) {
      const y = (i / 84) * size;
      mCtx.strokeStyle = i % 3 === 0 ? 'rgba(65,32,12,0.34)' : 'rgba(195,142,82,0.22)';
      mCtx.lineWidth = 1.5 + (i % 3);
      mCtx.beginPath();
      mCtx.moveTo(0, y);
      for (let x = 0; x <= size; x += 32) {
        mCtx.lineTo(x, y + Math.sin(x * 0.04 + i * 0.45) * 3.5);
      }
      mCtx.stroke();

      bCtx.strokeStyle = i % 3 === 0 ? '#5c5c5c' : '#a4a4a4';
      bCtx.lineWidth = 1.5;
      bCtx.beginPath();
      bCtx.moveTo(0, y);
      for (let x = 0; x <= size; x += 32) {
        bCtx.lineTo(x, y + Math.sin(x * 0.04 + i * 0.45) * 3.5);
      }
      bCtx.stroke();
    }

    const map = this.track(new THREE.CanvasTexture(mapCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;

    return { map, bumpMap };
  }

  private createSkinMicroBumpTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 420; i++) {
      const x = seededNoise(i * 2.3) * size;
      const y = seededNoise(i * 4.7) * size;
      ctx.fillStyle = i % 2 === 0 ? '#8c8c8c' : '#747474';
      ctx.fillRect(x, y, 2, 2);
    }
    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    return tex;
  }

  /**
   * Hand-painted warm Pixar skin albedo texture mapped directly onto our sculpted
   * LatheGeometry head (u = 0.5 faces +Z front center; v = 0 chin -> 1 crown).
   */
  private createPaintedSkinTexture(
    baseHex: string,
    warmSubsurfaceHex: string,
    freckleSeed: number
  ): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Vertical warm peach complexion gradient (slightly warmer under jaw & around crown)
    const vGrad = ctx.createLinearGradient(0, size, 0, 0);
    vGrad.addColorStop(0.0, warmSubsurfaceHex);
    vGrad.addColorStop(0.24, baseHex);
    vGrad.addColorStop(0.72, baseHex);
    vGrad.addColorStop(1.0, warmSubsurfaceHex);
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, size, size);

    const cx = size * 0.5; // Front center of face (+Z)

    // Soft orbital eye-socket warmth so eyes sit deeply & expressively
    for (const side of [-1, 1] as const) {
      const ex = cx + side * 44;
      const ey = size * 0.44;
      const sock = ctx.createRadialGradient(ex, ey, 6, ex, ey, 40);
      sock.addColorStop(0, 'rgba(176, 108, 86, 0.24)');
      sock.addColorStop(1, 'rgba(176, 108, 86, 0)');
      ctx.fillStyle = sock;
      ctx.beginPath();
      ctx.arc(ex, ey, 40, 0, Math.PI * 2);
      ctx.fill();
    }

    // Lush feathered Pixar rosy cheeks (soft watercolor subsurface flush!)
    for (const side of [-1, 1] as const) {
      const rx = cx + side * 64;
      const ry = size * 0.56;
      const blush = ctx.createRadialGradient(rx, ry, 4, rx, ry, 54);
      blush.addColorStop(0, 'rgba(232, 102, 98, 0.46)');
      blush.addColorStop(0.55, 'rgba(236, 122, 112, 0.22)');
      blush.addColorStop(1, 'rgba(236, 122, 112, 0)');
      ctx.fillStyle = blush;
      ctx.beginPath();
      ctx.ellipse(rx, ry, 56, 40, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle warm rose flush across nose bridge & chin apple
    const noseGlow = ctx.createRadialGradient(cx, size * 0.53, 2, cx, size * 0.53, 30);
    noseGlow.addColorStop(0, 'rgba(226, 114, 102, 0.26)');
    noseGlow.addColorStop(1, 'rgba(226, 114, 102, 0)');
    ctx.fillStyle = noseGlow;
    ctx.beginPath();
    ctx.arc(cx, size * 0.53, 30, 0, Math.PI * 2);
    ctx.fill();

    // Adorable warm cinnamon freckles dusted across nose & upper cheeks
    ctx.fillStyle = 'rgba(148, 82, 54, 0.36)';
    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const fx = cx + side * (22 + seededNoise(freckleSeed + i * 3.1) * 52);
      const fy = size * (0.51 + seededNoise(freckleSeed + i * 5.3) * 0.08);
      const fr = 1.6 + seededNoise(freckleSeed + i * 7.7) * 1.9;
      ctx.beginPath();
      ctx.arc(fx, fy, fr, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Hand-painted detailed radial iris texture with limbal ring, fibrous spokes,
   * lower subsurface crescent light bounce, and crisp dark pupil.
   */
  private createIrisTexture(
    irisMainHex: string,
    limbalDarkHex: string,
    innerGlowHex: string
  ): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const r = size * 0.46;

    // Warm sclera backdrop around outer perimeter
    ctx.fillStyle = '#f2ede3';
    ctx.fillRect(0, 0, size, size);

    // Iris radial base gradient
    const baseGrad = ctx.createRadialGradient(cx, cy, r * 0.28, cx, cy, r);
    baseGrad.addColorStop(0, innerGlowHex);
    baseGrad.addColorStop(0.55, irisMainHex);
    baseGrad.addColorStop(0.88, limbalDarkHex);
    baseGrad.addColorStop(1, '#10141c');
    ctx.fillStyle = baseGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // 72 radiating delicate iris stroma fibers
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.94, 0, Math.PI * 2);
    ctx.clip();
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255,248,225,0.22)' : 'rgba(10,16,24,0.22)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r * 0.34, cy + Math.sin(a) * r * 0.34);
      ctx.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92);
      ctx.stroke();
    }

    // Lower luminous caustic crescent (classic Pixar animated eye bounce!)
    const bounceGrad = ctx.createRadialGradient(cx, cy + r * 0.38, 4, cx, cy + r * 0.32, r * 0.65);
    bounceGrad.addColorStop(0, `${innerGlowHex}cc`);
    bounceGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = bounceGrad;
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.25, r * 0.65, 0, Math.PI * 2);
    ctx.fill();

    // Soft upper eyelid ambient shadow casting over top of iris
    const topShade = ctx.createLinearGradient(0, cy - r, 0, cy + r * 0.1);
    topShade.addColorStop(0, 'rgba(12, 16, 26, 0.56)');
    topShade.addColorStop(1, 'rgba(12, 16, 26, 0)');
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();

    // Crisp jet-black pupil
    ctx.fillStyle = '#0c0d12';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.44, 0, Math.PI * 2);
    ctx.fill();

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createClipboardPaperTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 320;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#ece2cc';
    ctx.fillRect(0, 0, w, h);

    // Subtle paper border
    ctx.strokeStyle = '#c4b393';
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    // Header bar
    ctx.fillStyle = '#8f1b2b';
    ctx.fillRect(22, 26, w - 44, 30);
    ctx.fillStyle = '#f5e7c4';
    ctx.font = '800 18px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KERSTRAD CHECK', w * 0.5, 41);

    // 4 neat checked items + 1 red alert item
    for (let row = 0; row < 5; row++) {
      const y = 84 + row * 36;
      ctx.strokeStyle = '#6d5b44';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(26, y - 10, 20, 20);

      if (row < 3) {
        // Crisp green checkmark
        ctx.strokeStyle = '#187c49';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(29, y);
        ctx.lineTo(35, y + 7);
        ctx.lineTo(44, y - 7);
        ctx.stroke();
      } else if (row === 3) {
        // Crimson exclamation mark for the broken axle!
        ctx.fillStyle = '#b91c2f';
        ctx.font = '900 22px sans-serif';
        ctx.fillText('!', 36, y + 1);
      }

      // Handwritten text line strokes
      ctx.strokeStyle = row === 3 ? '#9a1e2e' : '#4a3d2e';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(58, y);
      ctx.lineTo(row === 3 ? 215 : 170 + (row % 2) * 38, y);
      ctx.stroke();
    }

    // Miniature wheel repair sketch at bottom of sheet
    ctx.strokeStyle = '#5c4630';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(w * 0.5, 274, 24, 0, Math.PI * 2);
    ctx.stroke();
    for (let s = 0; s < 4; s++) {
      const a = (s * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(w * 0.5 - Math.cos(a) * 24, 274 - Math.sin(a) * 24);
      ctx.lineTo(w * 0.5 + Math.cos(a) * 24, 274 + Math.sin(a) * 24);
      ctx.stroke();
    }

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Draws crisp non-blown-out comic speech bubbles using warm editorial parchment
   * (`#dfd2b5`) and dark mahogany ink (`#2a1810`) so bloom NEVER turns them white.
   */
  private createBubbleTexture(kind: Exclude<BubbleKind, 'none'>): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, size, size);

    const bx = 28;
    const by = 22;
    const bw = 200;
    const bh = 166;
    const rad = 36;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx + rad, by);
    ctx.lineTo(bx + bw - rad, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + rad);
    ctx.lineTo(bx + bw, by + bh - rad);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - rad, by + bh);
    ctx.lineTo(size * 0.5 + 20, by + bh);
    ctx.lineTo(size * 0.5, by + bh + 38);
    ctx.lineTo(size * 0.5 - 20, by + bh);
    ctx.lineTo(bx + rad, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - rad);
    ctx.lineTo(bx, by + rad);
    ctx.quadraticCurveTo(bx, by, bx + rad, by);
    ctx.closePath();

    // Toned warm parchment fill (kept well below bloom luminance threshold)
    const bgGrad = ctx.createRadialGradient(size * 0.5, by + bh * 0.4, 14, size * 0.5, by + bh * 0.5, 130);
    if (kind === 'lightbulb') {
      bgGrad.addColorStop(0, '#e8d7a6');
      bgGrad.addColorStop(1, '#d3bc7e');
    } else {
      bgGrad.addColorStop(0, '#dfd2b5');
      bgGrad.addColorStop(1, '#cab996');
    }
    ctx.shadowColor = 'rgba(10, 8, 16, 0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Crisp dark mahogany outer ink outline + subtle inner antique-gold trim
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#2a1810';
    ctx.stroke();

    ctx.lineWidth = 3.5;
    ctx.strokeStyle = kind === 'check' ? '#1e7a4a' : '#b8852b';
    ctx.stroke();
    ctx.restore();

    const cx = size * 0.5;
    const cy = by + bh * 0.5;

    if (kind === 'question') {
      ctx.font = '900 112px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 7;
      ctx.strokeStyle = '#2a1810';
      ctx.strokeText('?', cx, cy + 6);
      ctx.fillStyle = '#a81c2e';
      ctx.fillText('?', cx, cy + 6);
    } else if (kind === 'chatter') {
      const dotColors = ['#166640', '#b57b16', '#a81c2e'];
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = dotColors[i];
        ctx.beginPath();
        ctx.arc(cx - 46 + i * 46, cy + 8, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = '#2a1810';
        ctx.stroke();
      }
      ctx.strokeStyle = '#5c411f';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 52, cy - 32);
      ctx.lineTo(cx + 52, cy - 32);
      ctx.stroke();
    } else if (kind === 'phone') {
      // Crisp retro-handset icon + animated-looking emerald ringing wave arcs
      ctx.save();
      ctx.translate(cx - 12, cy + 8);
      ctx.rotate(-0.62);
      ctx.fillStyle = '#146e40';
      ctx.strokeStyle = '#2a1810';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(-24, -52, 48, 30, 10);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(-24, 22, 48, 30, 10);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(-12, -30, 24, 60, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Ringing acoustic arcs on upper-right side of handset
      ctx.strokeStyle = '#b9780f';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx + 12, cy - 16, 26, -Math.PI * 0.42, Math.PI * 0.1);
      ctx.stroke();
      ctx.strokeStyle = '#a81c2e';
      ctx.beginPath();
      ctx.arc(cx + 12, cy - 16, 44, -Math.PI * 0.46, Math.PI * 0.14);
      ctx.stroke();
    } else if (kind === 'lightbulb') {
      ctx.strokeStyle = '#b9780f';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 43, cy - 8 + Math.sin(a) * 43);
        ctx.lineTo(cx + Math.cos(a) * 60, cy - 8 + Math.sin(a) * 60);
        ctx.stroke();
      }
      const bulbGrad = ctx.createRadialGradient(cx - 6, cy - 16, 4, cx, cy - 8, 34);
      bulbGrad.addColorStop(0, '#f7e5a0');
      bulbGrad.addColorStop(0.55, '#e8b52c');
      bulbGrad.addColorStop(1, '#c2780c');
      ctx.fillStyle = bulbGrad;
      ctx.beginPath();
      ctx.arc(cx, cy - 10, 32, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3a220c';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = '#4f5a6e';
      ctx.fillRect(cx - 14, cy + 20, 28, 17);
      ctx.fillStyle = '#2d3544';
      ctx.fillRect(cx - 10, cy + 37, 20, 9);
      ctx.fillStyle = '#5a2404';
      ctx.font = '900 38px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', cx, cy - 8);
    } else if (kind === 'repair') {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.68);
      ctx.fillStyle = '#c48f24';
      ctx.strokeStyle = '#2a1810';
      ctx.lineWidth = 5;
      ctx.fillRect(-52, -11, 90, 22);
      ctx.strokeRect(-52, -11, 90, 22);
      ctx.beginPath();
      ctx.arc(42, 0, 27, 0.52, Math.PI * 2 - 0.52);
      ctx.lineTo(30, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      const drawStar = (sx: number, sy: number, r: number): void => {
        ctx.fillStyle = '#c98f1c';
        ctx.strokeStyle = '#2a1810';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const radPt = i % 2 === 0 ? r : r * 0.36;
          const a = (i / 8) * Math.PI * 2;
          const px = sx + Math.cos(a) * radPt;
          const py = sy + Math.sin(a) * radPt;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      };
      drawStar(cx - 50, cy - 36, 17);
      drawStar(cx + 52, cy + 36, 14);
    } else {
      ctx.strokeStyle = '#146e40';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 46, cy + 6);
      ctx.lineTo(cx - 12, cy + 40);
      ctx.lineTo(cx + 50, cy - 30);
      ctx.stroke();

      ctx.fillStyle = '#d49a24';
      ctx.strokeStyle = '#2a1810';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 20 : 8;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        const px = cx - 50 + Math.cos(a) * r;
        const py = cy - 38 + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // =========================================================================
  // SCULPTED PIXAR-GRADE GEOMETRY HELPERS
  // =========================================================================

  /**
   * Builds a fluffy ring of overlapping shearling wool puffs around a torus core
   * so hat cuffs, collars, hems, and sleeve cuffs have rich organic silhouettes.
   */
  private buildFluffyFurRing(
    radius: number,
    tubeRadius: number,
    puffCount: number,
    seedOffset: number
  ): THREE.Group {
    const g = new THREE.Group();
    const coreGeo = this.track(new THREE.TorusGeometry(radius, tubeRadius * 0.72, 10, 24));
    coreGeo.rotateX(Math.PI / 2);
    const core = new THREE.Mesh(coreGeo, this.furMat);
    core.castShadow = true;
    g.add(core);

    const puffGeo = this.track(new THREE.IcosahedronGeometry(tubeRadius * 0.92, 1));
    for (let i = 0; i < puffCount; i++) {
      const a = (i / puffCount) * Math.PI * 2;
      const jitterR = radius + (seededNoise(seedOffset + i * 3.7) - 0.5) * tubeRadius * 0.35;
      const jitterY = (seededNoise(seedOffset + i * 5.9) - 0.5) * tubeRadius * 0.32;
      const scale = 0.85 + seededNoise(seedOffset + i * 9.1) * 0.32;

      const puff = new THREE.Mesh(puffGeo, this.furMat);
      puff.position.set(Math.cos(a) * jitterR, jitterY, Math.sin(a) * jitterR);
      puff.scale.set(scale * 1.12, scale * 0.88, scale * 1.05);
      puff.rotation.set(i * 0.7, a, i * 0.4);
      puff.castShadow = true;
      g.add(puff);
    }
    return g;
  }

  /**
   * Builds a fluffy clustered wool pom-pom from overlapping shearling tufts.
   */
  private buildFluffyPomPom(radius: number): THREE.Group {
    const g = new THREE.Group();
    const coreGeo = this.track(new THREE.IcosahedronGeometry(radius * 0.78, 1));
    const core = new THREE.Mesh(coreGeo, this.furMat);
    core.castShadow = true;
    g.add(core);

    const tuftGeo = this.track(new THREE.IcosahedronGeometry(radius * 0.52, 1));
    const dirs: Array<[number, number, number]> = [
      [1, 0.2, 0],
      [-1, 0.2, 0],
      [0, 0.2, 1],
      [0, 0.2, -1],
      [0.65, 0.75, 0.65],
      [-0.65, 0.75, 0.65],
      [0.65, 0.75, -0.65],
      [-0.65, 0.75, -0.65],
      [0, -0.7, 0.25],
    ];
    for (let i = 0; i < dirs.length; i++) {
      const [dx, dy, dz] = dirs[i];
      const tuft = new THREE.Mesh(tuftGeo, this.furMat);
      const dist = radius * 0.48;
      tuft.position.set(dx * dist, dy * dist, dz * dist);
      tuft.rotation.set(i * 0.9, i * 1.3, 0);
      g.add(tuft);
    }
    return g;
  }

  /**
   * Builds an anatomically sculpted Pixar-style head geometry via custom LatheGeometry
   * plus organic front-face sculpting (soft cheek apples, subtle chin taper, orbital brow).
   * Uses phiStart = PI so u = 0.5 maps cleanly to +Z (front center of the face).
   */
  private createSculptedPixarHeadGeometry(): THREE.BufferGeometry {
    const profile: THREE.Vector2[] = [
      new THREE.Vector2(0.001, -0.175), // Neck-chin junction
      new THREE.Vector2(0.078, -0.168), // Tapered soft chin
      new THREE.Vector2(0.132, -0.132), // Jawline
      new THREE.Vector2(0.176, -0.072), // Lower cheek fullness
      new THREE.Vector2(0.194, -0.015), // Apple of cheeks
      new THREE.Vector2(0.192, 0.045), // Eye level
      new THREE.Vector2(0.188, 0.098), // Subtle brow ridge
      new THREE.Vector2(0.174, 0.145), // Forehead curve
      new THREE.Vector2(0.134, 0.184), // Upper cranium
      new THREE.Vector2(0.068, 0.204),
      new THREE.Vector2(0.001, 0.21), // Crown apex
    ];

    const geo = new THREE.LatheGeometry(profile, 32, Math.PI, Math.PI * 2);
    const pos = geo.attributes.position;

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      const y = pos.getY(i);
      let z = pos.getZ(i);

      // Gentle cranial oval lengthening front-to-back & subtle Pixar cheek sculpting
      z *= 0.98;
      x *= 1.03;

      if (z > 0) {
        const frontFactor = z / Math.max(0.001, Math.hypot(x, z));

        // Soft cheek apples protruding charmingly below the eyes
        const cheekBand = Math.exp(-Math.pow((y + 0.032) / 0.055, 2));
        const cheekSide = Math.exp(-Math.pow((Math.abs(x) - 0.105) / 0.065, 2));
        z += frontFactor * cheekBand * cheekSide * 0.022;
        x += Math.sign(x) * cheekBand * cheekSide * 0.012;

        // Deeper recessed orbital eye sockets so our multi-layer eyes nest cleanly without hiding!
        const eyeBand = Math.exp(-Math.pow((y - 0.026) / 0.044, 2));
        const eyeSide = Math.exp(-Math.pow((Math.abs(x) - 0.068) / 0.044, 2));
        z -= frontFactor * eyeBand * eyeSide * 0.026;

        // Gentle warm brow prominence above eyes
        const browBand = Math.exp(-Math.pow((y - 0.086) / 0.028, 2));
        z += frontFactor * browBand * 0.01;

        // Soft tapered Pixar chin forward projection
        const chinBand = Math.exp(-Math.pow((y + 0.135) / 0.042, 2));
        const chinCenter = Math.exp(-Math.pow(x / 0.065, 2));
        z += frontFactor * chinBand * chinCenter * 0.016;
      }

      pos.setXYZ(i, x, y, z);
    }

    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a custom sculpted pointy elf ear with outer helix rim, recessed inner
   * concha bowl, and gracefully tapered elf tip.
   */
  private buildPointyElfEar(
    side: -1 | 1,
    skinMat: THREE.Material,
    earTipMat: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();

    const earShape = new THREE.Shape();
    earShape.moveTo(0, -0.042);
    earShape.bezierCurveTo(0.035, -0.048, 0.095, -0.018, 0.155, 0.042);
    earShape.quadraticCurveTo(0.172, 0.058, 0.152, 0.062);
    earShape.bezierCurveTo(0.095, 0.068, 0.035, 0.058, 0, 0.038);
    earShape.closePath();

    const earGeo = this.track(
      new THREE.ExtrudeGeometry(earShape, {
        depth: 0.016,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.007,
        bevelSegments: 3,
      })
    );
    earGeo.translate(0, 0, -0.008);
    const outerEar = new THREE.Mesh(earGeo, skinMat);
    outerEar.castShadow = true;
    g.add(outerEar);

    // Subtle recessed inner ear bowl tinted warmly with subsurface rose flush
    const innerShape = new THREE.Shape();
    innerShape.moveTo(0.014, -0.022);
    innerShape.bezierCurveTo(0.046, -0.024, 0.088, -0.004, 0.122, 0.032);
    innerShape.bezierCurveTo(0.082, 0.042, 0.04, 0.034, 0.014, 0.02);
    innerShape.closePath();

    const innerGeo = this.track(new THREE.ShapeGeometry(innerShape, 12));
    const innerBowl = new THREE.Mesh(innerGeo, earTipMat);
    innerBowl.position.set(0, 0, 0.014);
    g.add(innerBowl);

    g.scale.x = side;
    return g;
  }

  /**
   * Builds a sculpted organic slouching elf hat tube along a curved spine with
   * natural fabric fold rings (ZERO rigid cones!).
   */
  private createSlouchHatGeometry(
    points: THREE.Vector3[],
    radii: number[],
    radialSegments = 20
  ): THREE.BufferGeometry {
    const curve = new THREE.CatmullRomCurve3(points);
    const tubularSegments = 24;

    // Parallel-transport (Bishop) rotation-minimizing frames: 100% twist-free across
    // curve inflection points (unlike computeFrenetFrames which flips 180 deg and pinches!).
    const tangents: THREE.Vector3[] = [];
    const normals: THREE.Vector3[] = [];
    const binormals: THREE.Vector3[] = [];

    for (let i = 0; i <= tubularSegments; i++) {
      tangents.push(curve.getTangentAt(i / tubularSegments).normalize());
    }

    const t0 = tangents[0];
    const ref = Math.abs(t0.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const n0 = ref.clone().addScaledVector(t0, -ref.dot(t0)).normalize();
    const b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
    normals.push(n0);
    binormals.push(b0);

    const stepQuat = new THREE.Quaternion();
    for (let i = 1; i <= tubularSegments; i++) {
      const prevT = tangents[i - 1];
      const currT = tangents[i];
      stepQuat.setFromUnitVectors(prevT, currT);
      const currN = normals[i - 1].clone().applyQuaternion(stepQuat);
      currN.addScaledVector(currT, -currN.dot(currT)).normalize();
      const currB = new THREE.Vector3().crossVectors(currT, currN).normalize();
      normals.push(currN);
      binormals.push(currB);
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= tubularSegments; i++) {
      const t = i / tubularSegments;
      const center = curve.getPointAt(t);
      const N = normals[i];
      const B = binormals[i];

      // Interpolate radius smoothly + add organic fabric slouch fold ripples
      const fIdx = t * (radii.length - 1);
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(radii.length - 1, i0 + 1);
      const frac = fIdx - i0;
      const baseR = THREE.MathUtils.lerp(radii[i0], radii[i1], frac);
      const foldRipple = 1 + Math.sin(t * Math.PI * 5.0) * 0.045 * Math.sin(t * Math.PI);
      const r = Math.max(0.004, baseR * foldRipple);

      for (let j = 0; j <= radialSegments; j++) {
        const u = j / radialSegments;
        const angle = u * Math.PI * 2;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);

        const vx = center.x + r * (cosA * N.x + sinA * B.x);
        const vy = center.y + r * (cosA * N.y + sinA * B.y);
        const vz = center.z + r * (cosA * N.z + sinA * B.z);
        positions.push(vx, vy, vz);
        uvs.push(u * 2, t * 2);
      }
    }

    const stride = radialSegments + 1;
    for (let i = 0; i < tubularSegments; i++) {
      for (let j = 0; j < radialSegments; j++) {
        const a = i * stride + j;
        const b = (i + 1) * stride + j;
        const c = (i + 1) * stride + (j + 1);
        const d = i * stride + (j + 1);
        indices.push(a, d, b);
        indices.push(b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a sculpted festive scalloped zig-zag elf capelet collar with gleaming
   * brass jingle bells hanging at every point.
   */
  private buildScallopedCollar(
    collarMat: THREE.Material,
    pointsCount = 8
  ): THREE.Group {
    const g = new THREE.Group();
    const outerR = 0.275;
    const innerValleyR = 0.195;
    const neckR = 0.135;

    const positions: number[] = [];
    const uvs: number[] = [];
    const total = pointsCount * 2;
    const bellGeo = this.track(new THREE.SphereGeometry(0.022, 10, 8));

    for (let i = 0; i < total; i++) {
      const a0 = (i / total) * Math.PI * 2;
      const a1 = ((i + 1) / total) * Math.PI * 2;
      const r0 = i % 2 === 0 ? outerR : innerValleyR;
      const r1 = (i + 1) % 2 === 0 ? outerR : innerValleyR;
      const y0 = i % 2 === 0 ? -0.075 : -0.022;
      const y1 = (i + 1) % 2 === 0 ? -0.075 : -0.022;

      const nx0 = Math.cos(a0) * neckR;
      const nz0 = Math.sin(a0) * neckR;
      const nx1 = Math.cos(a1) * neckR;
      const nz1 = Math.sin(a1) * neckR;

      const ox0 = Math.cos(a0) * r0;
      const oz0 = Math.sin(a0) * r0;
      const ox1 = Math.cos(a1) * r1;
      const oz1 = Math.sin(a1) * r1;

      positions.push(
        nx0, 0.028, nz0,
        ox0, y0, oz0,
        ox1, y1, oz1,

        nx0, 0.028, nz0,
        ox1, y1, oz1,
        nx1, 0.028, nz1
      );
      uvs.push(0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1);

      // Gleaming brass jingle bell dangling at every outer scalloped tip
      if (i % 2 === 0) {
        const bell = new THREE.Mesh(bellGeo, this.brushedGoldMat);
        bell.position.set(ox0 * 1.02, y0 - 0.02, oz0 * 1.02);
        g.add(bell);
      }
    }

    const collarGeo = this.track(new THREE.BufferGeometry());
    collarGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    collarGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    collarGeo.computeVertexNormals();

    // Double-sided velvet capelet material clone
    const doubleMat = this.track((collarMat as THREE.MeshPhysicalMaterial).clone());
    doubleMat.side = THREE.DoubleSide;
    const mesh = new THREE.Mesh(collarGeo, doubleMat);
    mesh.castShadow = true;
    g.add(mesh);

    return g;
  }

  /**
   * Builds stylized sculpted hair tufts peeking naturally from beneath the elf hat.
   */
  private buildStylizedHair(role: ElfRole, hairMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();

    const addLock = (pts: Array<[number, number, number]>, rStart: number, rEnd: number): void => {
      const vecs = pts.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      const lockGeo = this.track(
        this.createSlouchHatGeometry(vecs, [rStart, (rStart + rEnd) * 0.62, rEnd], 8)
      );
      const mesh = new THREE.Mesh(lockGeo, hairMat);
      mesh.castShadow = true;
      g.add(mesh);
    };

    if (role === 'chef') {
      // Tousled warm copper-auburn side curls & wispy bangs
      addLock([[-0.07, 0.135, 0.165], [-0.03, 0.11, 0.195], [0.025, 0.088, 0.188]], 0.028, 0.008);
      addLock([[0.04, 0.14, 0.168], [0.088, 0.118, 0.185], [0.125, 0.09, 0.162]], 0.026, 0.008);
      addLock([[-0.11, 0.132, 0.138], [-0.145, 0.098, 0.145], [-0.165, 0.055, 0.11]], 0.03, 0.01);
      // Sideburn curls framing ears
      for (const s of [-1, 1] as const) {
        addLock([[s * 0.168, 0.11, 0.055], [s * 0.196, 0.068, 0.045], [s * 0.182, 0.02, 0.068]], 0.032, 0.011);
        addLock([[s * 0.15, 0.1, -0.08], [s * 0.165, 0.035, -0.11], [s * 0.135, -0.035, -0.12]], 0.034, 0.012);
      }
      // Back nape curls
      addLock([[0, 0.09, -0.165], [0.01, 0.02, -0.192], [-0.01, -0.05, -0.175]], 0.044, 0.016);
    } else if (role === 'inspector') {
      // Neat golden-blonde swept fringe & tidy side locks
      addLock([[-0.105, 0.142, 0.145], [-0.02, 0.125, 0.194], [0.085, 0.102, 0.178]], 0.034, 0.01);
      addLock([[-0.125, 0.135, 0.12], [-0.065, 0.108, 0.182], [0.01, 0.092, 0.188]], 0.026, 0.008);
      for (const s of [-1, 1] as const) {
        addLock([[s * 0.165, 0.115, 0.05], [s * 0.192, 0.055, 0.035], [s * 0.175, -0.005, 0.055]], 0.028, 0.01);
        addLock([[s * 0.14, 0.1, -0.09], [s * 0.155, 0.025, -0.125], [s * 0.12, -0.045, -0.13]], 0.032, 0.012);
      }
      addLock([[0, 0.095, -0.165], [0, 0.02, -0.192], [0, -0.055, -0.172]], 0.046, 0.016);
    } else {
      // Playful spiky chestnut-brown fringe & cheeky tufts!
      addLock([[-0.08, 0.14, 0.16], [-0.055, 0.115, 0.205], [-0.025, 0.088, 0.208]], 0.026, 0.007);
      addLock([[0.0, 0.145, 0.168], [0.018, 0.118, 0.212], [0.045, 0.094, 0.206]], 0.028, 0.007);
      addLock([[0.072, 0.138, 0.152], [0.108, 0.116, 0.186], [0.142, 0.095, 0.166]], 0.025, 0.007);
      for (const s of [-1, 1] as const) {
        addLock([[s * 0.165, 0.115, 0.06], [s * 0.202, 0.085, 0.055], [s * 0.212, 0.045, 0.065]], 0.026, 0.008);
        addLock([[s * 0.145, 0.1, -0.08], [s * 0.17, 0.04, -0.11], [s * 0.155, -0.02, -0.12]], 0.032, 0.01);
      }
      addLock([[0, 0.09, -0.165], [0, 0.02, -0.195], [0.02, -0.045, -0.175]], 0.042, 0.014);
    }

    return g;
  }

  // =========================================================================
  // SCULPT FULL PIXAR REPAIR ELF CHARACTER
  // =========================================================================

  private buildElf(role: ElfRole): ElfRig {
    const root = new THREE.Group();
    root.name = `Elf_${role}`;
    const bodyPivot = new THREE.Group();
    root.add(bodyPivot);

    // Distinct tailored Christmas wool/velvet palettes per role
    const tunicPair =
      role === 'chef'
        ? this.createVelvetWoolTextures('#186e42', '#0a3a21', '#4aa876')
        : role === 'inspector'
          ? this.createVelvetWoolTextures('#104d3c', '#072b21', '#3b8c76')
          : this.createVelvetWoolTextures('#17683e', '#0b3820', '#449e6f');

    const crimsonVelvetPair = this.createVelvetWoolTextures('#a6192c', '#5e0a16', '#df5a6b');
    const hatPair =
      role === 'inspector'
        ? crimsonVelvetPair
        : role === 'chef'
          ? this.createVelvetWoolTextures('#176d41', '#09381f', '#48a674')
          : crimsonVelvetPair;

    const tunicMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: tunicPair.map,
        bumpMap: tunicPair.bumpMap,
        bumpScale: 0.014,
        roughness: 0.84,
        metalness: 0.02,
        sheen: 0.78,
        sheenRoughness: 0.55,
        sheenColor: new THREE.Color('#d8f2e0'),
      })
    );

    const crimsonVelvetMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: crimsonVelvetPair.map,
        bumpMap: crimsonVelvetPair.bumpMap,
        bumpScale: 0.014,
        roughness: 0.82,
        metalness: 0.02,
        sheen: 0.82,
        sheenRoughness: 0.5,
        sheenColor: new THREE.Color('#ffadb8'),
      })
    );

    const hatMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: hatPair.map,
        bumpMap: hatPair.bumpMap,
        bumpScale: 0.015,
        roughness: 0.84,
        metalness: 0.02,
        sheen: 0.76,
        sheenRoughness: 0.56,
        sheenColor: new THREE.Color(role === 'chef' ? '#d8f2e0' : '#ffbdc6'),
      })
    );

    const bootPair = role === 'helper' ? this.leatherBootGreenPair : this.leatherBootRedPair;
    const bootMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: bootPair.map,
        bumpMap: bootPair.bumpMap,
        bumpScale: 0.016,
        roughness: 0.5,
        metalness: 0.06,
        clearcoat: 0.16,
        clearcoatRoughness: 0.48,
      })
    );

    const soleMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x20130c,
        roughness: 0.78,
        metalness: 0.05,
      })
    );

    // Warm hand-painted skin material (subtle blush + freckles + subsurface peach sheen)
    const skinTex = this.createPaintedSkinTexture(
      role === 'chef' ? '#f3c6a8' : role === 'inspector' ? '#f6ceb4' : '#f1c0a2',
      '#dfa084',
      role === 'chef' ? 11 : role === 'inspector' ? 37 : 71
    );
    const headSkinMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: skinTex,
        bumpMap: this.skinBumpMap,
        bumpScale: 0.004,
        roughness: 0.58,
        metalness: 0.01,
        sheen: 0.28,
        sheenRoughness: 0.65,
        sheenColor: new THREE.Color('#ffcab4'),
      })
    );

    const plainSkinMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: role === 'chef' ? 0xf3c6a8 : role === 'inspector' ? 0xf6ceb4 : 0xf1c0a2,
        roughness: 0.58,
        metalness: 0.01,
        sheen: 0.26,
        sheenRoughness: 0.65,
        sheenColor: new THREE.Color('#ffcab4'),
      })
    );

    const noseTipMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xeda696,
        roughness: 0.52,
        metalness: 0.01,
        sheen: 0.35,
        sheenRoughness: 0.55,
        sheenColor: new THREE.Color('#ffb8ac'),
      })
    );

    const hairColor =
      role === 'chef' ? 0x9b441f : role === 'inspector' ? 0xd4a448 : 0x542e1b;
    const hairMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: hairColor,
        roughness: 0.5,
        metalness: 0.04,
        sheen: 0.42,
        sheenRoughness: 0.45,
        sheenColor: new THREE.Color(role === 'inspector' ? '#fff0c4' : '#e0a578'),
      })
    );

    const gloveMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: role === 'helper' ? 0xc99636 : 0x9e182a,
        map: crimsonVelvetPair.map,
        bumpMap: crimsonVelvetPair.bumpMap,
        bumpScale: 0.012,
        roughness: 0.78,
        metalness: 0.02,
        sheen: 0.6,
        sheenRoughness: 0.55,
      })
    );

    // =====================================================================
    // 1. ARTICULATED MULTI-JOINT LEGS & SCULPTED CURLED-TOE LEATHER BOOTS
    //    (Boot soles rest cleanly at local y = 0.000!)
    // =====================================================================
    const thighGeo = this.track(new THREE.CylinderGeometry(0.06, 0.052, 0.17, 14));
    const shinGeo = this.track(new THREE.CylinderGeometry(0.052, 0.046, 0.15, 14));
    const bootShaftGeo = this.track(new THREE.CylinderGeometry(0.066, 0.06, 0.115, 14));
    const bootVampGeo = this.track(new THREE.SphereGeometry(0.068, 14, 12));
    const heelGeo = this.track(new THREE.CylinderGeometry(0.052, 0.056, 0.036, 12));
    const soleGeo = this.track(new THREE.BoxGeometry(0.115, 0.022, 0.185));
    const laceGeo = this.track(new THREE.BoxGeometry(0.046, 0.008, 0.01));
    const toeBellGeo = this.track(new THREE.SphereGeometry(0.024, 10, 8));

    // Sculpted gracefully upturned curled elf toe curve!
    const curledToeGeo = this.track(
      this.createSlouchHatGeometry(
        [
          new THREE.Vector3(0, -0.235, 0.075),
          new THREE.Vector3(0, -0.242, 0.145),
          new THREE.Vector3(0, -0.215, 0.198),
          new THREE.Vector3(0, -0.168, 0.218),
        ],
        [0.054, 0.044, 0.028, 0.01],
        12
      )
    );

    const buildLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group } => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.108, 0.44, 0);

      const thigh = new THREE.Mesh(thighGeo, this.tightsMat);
      thigh.position.y = -0.085;
      thigh.castShadow = true;
      hip.add(thigh);

      const knee = new THREE.Group();
      knee.position.set(0, -0.16, 0);
      hip.add(knee);

      const shin = new THREE.Mesh(shinGeo, this.tightsMat);
      shin.position.y = -0.075;
      shin.castShadow = true;
      knee.add(shin);

      // Folded shearling-lined leather boot cuff
      const bootFurCuff = this.buildFluffyFurRing(0.068, 0.022, 10, side * 13 + 7);
      bootFurCuff.position.y = -0.132;
      knee.add(bootFurCuff);

      const shaft = new THREE.Mesh(bootShaftGeo, bootMat);
      shaft.position.y = -0.192;
      shaft.castShadow = true;
      knee.add(shaft);

      // Tiny criss-cross gold boot laces on front of boot ankle
      for (let l = 0; l < 2; l++) {
        const lace = new THREE.Mesh(laceGeo, this.brushedGoldMat);
        lace.position.set(0, -0.172 - l * 0.026, 0.063);
        knee.add(lace);
      }

      const vamp = new THREE.Mesh(bootVampGeo, bootMat);
      vamp.scale.set(0.92, 0.72, 1.38);
      vamp.position.set(0, -0.236, 0.038);
      vamp.castShadow = true;
      knee.add(vamp);

      // Stacked dark boot heel & sole touching local y = -0.28 -> world y = 0.44 - 0.16 - 0.28 = 0.000!
      const heel = new THREE.Mesh(heelGeo, soleMat);
      heel.position.set(0, -0.262, -0.012);
      knee.add(heel);

      const sole = new THREE.Mesh(soleGeo, soleMat);
      sole.position.set(0, -0.269, 0.032);
      knee.add(sole);

      // Sculpted upturned curled elf toe + gleaming brass jingle bell
      const toe = new THREE.Mesh(curledToeGeo, bootMat);
      toe.castShadow = true;
      knee.add(toe);

      const toeBell = new THREE.Mesh(toeBellGeo, this.brushedGoldMat);
      toeBell.position.set(0, -0.155, 0.222);
      knee.add(toeBell);

      return { hip, knee };
    };

    const leftLeg = buildLeg(-1);
    const rightLeg = buildLeg(1);
    bodyPivot.add(leftLeg.hip, rightLeg.hip);

    // =====================================================================
    // 2. TAILORED VELVET TUNIC, FLUFFY HEM, SCALLOPED COLLAR & TOOL BELT
    // =====================================================================
    const tunicProfile: THREE.Vector2[] = [
      new THREE.Vector2(0.01, 0.39),
      new THREE.Vector2(0.285, 0.395), // Flared pleated skirt hem
      new THREE.Vector2(0.258, 0.48),
      new THREE.Vector2(0.206, 0.575), // Cinched tailored waist under belt
      new THREE.Vector2(0.225, 0.69), // Sculpted chest
      new THREE.Vector2(0.21, 0.8), // Padded shoulders
      new THREE.Vector2(0.145, 0.865), // Neckline
      new THREE.Vector2(0.068, 0.88),
    ];
    const tunicGeo = this.track(new THREE.LatheGeometry(tunicProfile, 26));
    // Add subtle skirt pleat flutes around lower hem
    const tPos = tunicGeo.attributes.position;
    for (let i = 0; i < tPos.count; i++) {
      const vx = tPos.getX(i);
      const vy = tPos.getY(i);
      const vz = tPos.getZ(i);
      if (vy < 0.56) {
        const pleatWeight = smoothstep(0.56, 0.4, vy);
        const angle = Math.atan2(vz, vx);
        const flute = 1 + Math.sin(angle * 10) * 0.032 * pleatWeight;
        tPos.setXYZ(i, vx * flute, vy, vz * flute);
      }
    }
    tunicGeo.computeVertexNormals();

    const tunicMesh = new THREE.Mesh(tunicGeo, tunicMat);
    tunicMesh.castShadow = true;
    tunicMesh.receiveShadow = true;
    bodyPivot.add(tunicMesh);

    // Hulp-Elf wears a tailored buttoned crimson velvet waistcoat layered over emerald sleeves!
    if (role === 'helper') {
      const vestProfile: THREE.Vector2[] = [
        new THREE.Vector2(0.218, 0.56),
        new THREE.Vector2(0.236, 0.69),
        new THREE.Vector2(0.218, 0.805),
        new THREE.Vector2(0.155, 0.86),
      ];
      const vestGeo = this.track(new THREE.LatheGeometry(vestProfile, 24));
      const vest = new THREE.Mesh(vestGeo, crimsonVelvetMat);
      vest.castShadow = true;
      bodyPivot.add(vest);
    }

    // Stitched front button placket + beveled brass coat buttons
    const placketGeo = this.track(new THREE.BoxGeometry(0.052, 0.25, 0.02));
    const placket = new THREE.Mesh(placketGeo, role === 'helper' ? crimsonVelvetMat : tunicMat);
    placket.position.set(0, 0.72, 0.216);
    placket.rotation.x = -0.06;
    bodyPivot.add(placket);

    const btnGeo = this.track(new THREE.CylinderGeometry(0.021, 0.024, 0.014, 14));
    btnGeo.rotateX(Math.PI / 2);
    for (let b = 0; b < 3; b++) {
      const btn = new THREE.Mesh(btnGeo, this.brushedGoldMat);
      btn.position.set(0, 0.64 + b * 0.072, 0.224 - b * 0.005);
      bodyPivot.add(btn);
    }

    // Fluffy clustered shearling skirt hem
    const hemFur = this.buildFluffyFurRing(0.282, 0.04, 20, role === 'chef' ? 3 : role === 'inspector' ? 29 : 53);
    hemFur.position.y = 0.405;
    bodyPivot.add(hemFur);

    // Stitched brown leather belt + beveled 3D brass buckle + prong + hip leather tool pouch!
    const beltGeo = this.track(new THREE.CylinderGeometry(0.218, 0.232, 0.078, 24));
    const belt = new THREE.Mesh(beltGeo, this.beltLeatherMat);
    belt.position.y = 0.57;
    belt.castShadow = true;
    bodyPivot.add(belt);

    const buckleGroup = new THREE.Group();
    buckleGroup.position.set(0, 0.57, 0.222);
    bodyPivot.add(buckleGroup);

    const bTopGeo = this.track(new THREE.BoxGeometry(0.118, 0.022, 0.028));
    const bSideGeo = this.track(new THREE.BoxGeometry(0.022, 0.096, 0.028));
    const bTop = new THREE.Mesh(bTopGeo, this.brushedGoldMat);
    bTop.position.y = 0.037;
    const bBot = new THREE.Mesh(bTopGeo, this.brushedGoldMat);
    bBot.position.y = -0.037;
    const bLeft = new THREE.Mesh(bSideGeo, this.brushedGoldMat);
    bLeft.position.x = -0.048;
    const bRight = new THREE.Mesh(bSideGeo, this.brushedGoldMat);
    bRight.position.x = 0.048;
    const bProng = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.052, 0.012, 0.032)),
      this.brushedGoldMat
    );
    bProng.position.x = -0.018;
    buckleGroup.add(bTop, bBot, bLeft, bRight, bProng);

    // Stitched leather side utility pouch with protruding miniature workshop tool!
    const pouchGroup = new THREE.Group();
    const pouchSide = role === 'inspector' ? -1 : 1;
    pouchGroup.position.set(pouchSide * 0.235, 0.54, 0.055);
    pouchGroup.rotation.y = pouchSide * 1.25;
    bodyPivot.add(pouchGroup);

    const pouchBody = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.105, 0.115, 0.055)),
      this.beltLeatherMat
    );
    pouchBody.castShadow = true;
    pouchGroup.add(pouchBody);

    const pouchFlap = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.11, 0.042, 0.062)),
      this.beltLeatherMat
    );
    pouchFlap.position.set(0, 0.042, 0.004);
    pouchGroup.add(pouchFlap);

    const pouchStud = new THREE.Mesh(
      this.track(new THREE.SphereGeometry(0.013, 8, 8)),
      this.brushedGoldMat
    );
    pouchStud.position.set(0, 0.035, 0.034);
    pouchGroup.add(pouchStud);

    // Tiny protruding brass screwdriver tucked cleanly in the side leather pouch
    const miniTool = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.012, 0.014, 0.085, 8)),
      this.hickoryMat
    );
    miniTool.position.set(0.025, 0.078, -0.005);
    miniTool.rotation.z = -0.22;
    pouchGroup.add(miniTool);

    // Festive scalloped zig-zag elf capelet collar with brass jingle bells + shearling neck trim
    const capeletMat = role === 'chef' ? crimsonVelvetMat : role === 'helper' ? tunicMat : crimsonVelvetMat;
    const scallopedCollar = this.buildScallopedCollar(capeletMat, 8);
    scallopedCollar.position.y = 0.85;
    bodyPivot.add(scallopedCollar);

    const neckFur = this.buildFluffyFurRing(0.145, 0.034, 14, 83);
    neckFur.position.y = 0.875;
    bodyPivot.add(neckFur);

    // Sculpted neck cylinder bridging torso to Pixar head
    const neck = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.068, 0.078, 0.11, 14)),
      plainSkinMat
    );
    neck.position.y = 0.915;
    bodyPivot.add(neck);

    // Inspecteur-Elf signature draped knitted red-and-cream striped scarf with tasseled tails!
    if (role === 'inspector') {
      const scarfLoopGeo = this.track(new THREE.TorusGeometry(0.165, 0.044, 12, 24));
      scarfLoopGeo.rotateX(Math.PI / 2);
      const scarfLoop = new THREE.Mesh(scarfLoopGeo, this.scarfMat);
      scarfLoop.position.y = 0.895;
      scarfLoop.castShadow = true;
      bodyPivot.add(scarfLoop);

      // Front draped scarf tail with fringe tassels
      const frontTailGeo = this.track(
        this.createSlouchHatGeometry(
          [
            new THREE.Vector3(0.095, 0.885, 0.145),
            new THREE.Vector3(0.118, 0.77, 0.212),
            new THREE.Vector3(0.132, 0.65, 0.228),
            new THREE.Vector3(0.125, 0.56, 0.242),
          ],
          [0.042, 0.045, 0.048, 0.044],
          10
        )
      );
      const frontTail = new THREE.Mesh(frontTailGeo, this.scarfMat);
      frontTail.scale.set(1.0, 1.0, 0.55);
      frontTail.position.z = 0.11;
      frontTail.castShadow = true;
      bodyPivot.add(frontTail);

      // Back draped scarf tail
      const backTailGeo = this.track(
        this.createSlouchHatGeometry(
          [
            new THREE.Vector3(-0.085, 0.88, -0.145),
            new THREE.Vector3(-0.105, 0.76, -0.195),
            new THREE.Vector3(-0.115, 0.64, -0.21),
          ],
          [0.038, 0.042, 0.044],
          10
        )
      );
      const backTail = new THREE.Mesh(backTailGeo, this.scarfMat);
      backTail.scale.set(1.0, 1.0, 0.55);
      backTail.position.z = -0.09;
      bodyPivot.add(backTail);

      // Tiny cream knitted fringe tassels at front scarf tip
      const tasselGeo = this.track(new THREE.CylinderGeometry(0.006, 0.005, 0.045, 6));
      for (let t = -1; t <= 1; t++) {
        const tassel = new THREE.Mesh(tasselGeo, this.furMat);
        tassel.position.set(0.125 + t * 0.022, 0.53, 0.24);
        bodyPivot.add(tassel);
      }
    }

    // =====================================================================
    // 3. ARTICULATED MULTI-JOINT ARMS (Shoulder -> Elbow -> Fur Cuff -> Gloved Hand)
    // =====================================================================
    const shoulderCapGeo = this.track(new THREE.SphereGeometry(0.068, 12, 10));
    const upperArmGeo = this.track(new THREE.CylinderGeometry(0.058, 0.05, 0.155, 12));
    const forearmGeo = this.track(new THREE.CylinderGeometry(0.05, 0.044, 0.15, 12));
    const palmGeo = this.track(new THREE.SphereGeometry(0.058, 12, 10));
    const fingerBlockGeo = this.track(new THREE.CapsuleGeometry(0.036, 0.038, 6, 10));
    const thumbGeo = this.track(new THREE.CapsuleGeometry(0.019, 0.034, 6, 8));

    const buildArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.228, 0.795, 0.015);

      const cap = new THREE.Mesh(shoulderCapGeo, tunicMat);
      shoulder.add(cap);

      const upperArm = new THREE.Mesh(upperArmGeo, tunicMat);
      upperArm.position.y = -0.075;
      upperArm.castShadow = true;
      shoulder.add(upperArm);

      const elbow = new THREE.Group();
      elbow.position.set(0, -0.15, 0);
      shoulder.add(elbow);

      const forearm = new THREE.Mesh(forearmGeo, tunicMat);
      forearm.position.y = -0.072;
      forearm.castShadow = true;
      elbow.add(forearm);

      const wristFur = this.buildFluffyFurRing(0.054, 0.022, 9, side * 31 + 5);
      wristFur.position.y = -0.142;
      elbow.add(wristFur);

      // Sculpted gloved hand with contoured palm, curled finger pad & thumb
      const palm = new THREE.Mesh(palmGeo, gloveMat);
      palm.scale.set(0.92, 1.05, 0.85);
      palm.position.set(0, -0.19, 0.008);
      palm.castShadow = true;
      elbow.add(palm);

      const fingers = new THREE.Mesh(fingerBlockGeo, gloveMat);
      fingers.position.set(0, -0.222, 0.022);
      fingers.rotation.x = 0.35;
      fingers.rotation.z = Math.PI / 2;
      elbow.add(fingers);

      const thumb = new THREE.Mesh(thumbGeo, gloveMat);
      thumb.position.set(-side * 0.044, -0.185, 0.036);
      thumb.rotation.set(0.45, 0, side * 0.48);
      elbow.add(thumb);

      return { shoulder, elbow };
    };

    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);
    bodyPivot.add(leftArm.shoulder, rightArm.shoulder);

    // Attach Blender-grade role-specific workshop props cleanly to forearm/hand
    let propRight: THREE.Group | null = null;
    let propLeft: THREE.Group | null = null;
    let phoneProp: THREE.Group | null = null;

    if (role === 'chef') {
      propRight = this.buildForgedMechanicWrench();
      propRight.position.set(0, -0.2, 0.045);
      rightArm.elbow.add(propRight);

      phoneProp = this.buildElfSmartphone();
      phoneProp.position.set(0.02, -0.21, 0.085);
      phoneProp.visible = false;
      rightArm.elbow.add(phoneProp);
    } else if (role === 'inspector') {
      propRight = this.buildMagnifyingGlass();
      propRight.position.set(0, -0.2, 0.045);
      rightArm.elbow.add(propRight);

      propLeft = this.buildClipboard();
      propLeft.position.set(0.02, -0.2, 0.055);
      leftArm.elbow.add(propLeft);
    } else {
      propRight = this.buildRepairMallet();
      propRight.position.set(0, -0.2, 0.045);
      rightArm.elbow.add(propRight);
    }

    // =====================================================================
    // 4. ANATOMICALLY SCULPTED PIXAR HEAD, MULTI-LAYER EYES, BLINKING LIDS,
    //    ACTING EYEBROWS, TALKING MOUTH, STYLIZED HAIR & SLOUCHING ELF HAT
    // =====================================================================
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 1.095, 0.012);
    bodyPivot.add(headPivot);

    const headGeo = this.track(this.createSculptedPixarHeadGeometry());
    const headMesh = new THREE.Mesh(headGeo, headSkinMat);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    headPivot.add(headMesh);

    // Sculpted upturned Pixar nose (bridge + warm rosy rounded tip + tiny nostrils)
    const noseGroup = new THREE.Group();
    noseGroup.position.set(0, -0.015, 0.186);
    headPivot.add(noseGroup);

    const noseBridge = new THREE.Mesh(
      this.track(new THREE.CapsuleGeometry(0.018, 0.026, 6, 10)),
      plainSkinMat
    );
    noseBridge.position.set(0, 0.012, -0.008);
    noseBridge.rotation.x = -0.32;
    noseGroup.add(noseBridge);

    const noseTip = new THREE.Mesh(
      this.track(new THREE.SphereGeometry(0.029, 14, 10)),
      noseTipMat
    );
    noseTip.scale.set(1.12, 0.88, 1.08);
    noseTip.position.set(0, -0.003, 0.012);
    noseTip.castShadow = true;
    noseGroup.add(noseTip);

    // Unique hand-painted iris texture per elf!
    const irisTex =
      role === 'chef'
        ? this.createIrisTexture('#b87424', '#4d2708', '#f0bf62')
        : role === 'inspector'
          ? this.createIrisTexture('#2c74b4', '#0e2d52', '#8dd4fa')
          : this.createIrisTexture('#23854d', '#0b381f', '#80e6a4');

    const irisMat = this.track(
      new THREE.MeshStandardMaterial({
        map: irisTex,
        roughness: 0.14,
        metalness: 0.06,
      })
    );

    const scleraGeo = this.track(new THREE.SphereGeometry(0.044, 18, 14));
    const irisCapGeo = this.track(this.createCurvedIrisCapGeometry(0.0448, 0.58));
    const corneaDomeGeo = this.track(new THREE.SphereGeometry(0.0462, 18, 12));
    const catchMainGeo = this.track(new THREE.SphereGeometry(0.0078, 8, 6));
    const catchSubGeo = this.track(new THREE.SphereGeometry(0.0044, 6, 6));
    const upperLidGeo = this.track(
      new THREE.SphereGeometry(0.0478, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52)
    );
    const lowerLidGeo = this.track(
      new THREE.SphereGeometry(0.0474, 18, 8, 0, Math.PI * 2, Math.PI * 0.64, Math.PI * 0.36)
    );
    const lashRimGeo = this.track(new THREE.TorusGeometry(0.0478, 0.0052, 6, 18, Math.PI * 0.92));
    const lashMat = this.track(new THREE.MeshStandardMaterial({ color: 0x22140f, roughness: 0.7 }));

    const buildEye = (
      side: -1 | 1
    ): { upperLid: THREE.Group; lowerLid: THREE.Group } => {
      const eyeGroup = new THREE.Group();
      // Positioned proudly in the recessed orbital socket so sclera, curved iris cap,
      // pupil, and twin catchlights read unmistakably from both front and 3/4 angles!
      eyeGroup.position.set(side * 0.068, 0.026, 0.148);
      eyeGroup.scale.set(1.0, 1.0, 0.92);
      eyeGroup.rotation.y = side * 0.22;
      headPivot.add(eyeGroup);

      const sclera = new THREE.Mesh(scleraGeo, this.scleraMat);
      eyeGroup.add(sclera);

      // Curved spherical iris cap sits 0.8mm outside sclera (never occluded by sphere!)
      const iris = new THREE.Mesh(irisCapGeo, irisMat);
      eyeGroup.add(iris);

      const cornea = new THREE.Mesh(corneaDomeGeo, this.corneaMat);
      eyeGroup.add(cornea);

      // Twin crisp glossy specular catchlights sitting cleanly outside the iris cap
      const catchMain = new THREE.Mesh(catchMainGeo, this.catchlightMat);
      catchMain.position.set(0.01, 0.012, 0.0436);
      eyeGroup.add(catchMain);

      const catchSub = new THREE.Mesh(catchSubGeo, this.catchlightMat);
      catchSub.position.set(-0.009, -0.008, 0.044);
      eyeGroup.add(catchSub);

      // Animated curved upper eyelid + dark eyelash rim
      const upperLid = new THREE.Group();
      const upperShell = new THREE.Mesh(upperLidGeo, plainSkinMat);
      upperLid.add(upperShell);

      const lash = new THREE.Mesh(lashRimGeo, lashMat);
      lash.rotation.x = Math.PI / 2;
      lash.rotation.z = Math.PI * 0.04;
      upperLid.add(lash);
      upperLid.rotation.x = -0.64; // Wide expressive open Pixar eye at rest
      eyeGroup.add(upperLid);

      // Animated curved lower eyelid for warm cheerful squinting
      const lowerLid = new THREE.Group();
      const lowerShell = new THREE.Mesh(lowerLidGeo, plainSkinMat);
      lowerLid.add(lowerShell);
      lowerLid.rotation.x = 0.22;
      eyeGroup.add(lowerLid);

      return { upperLid, lowerLid };
    };

    const leftEye = buildEye(-1);
    const rightEye = buildEye(1);

    // Articulated sculpted curved eyebrows in matching hair color!
    const buildBrow = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.068, 0.092, 0.178);
      pivot.rotation.y = side * 0.2;
      headPivot.add(pivot);

      const browCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-side * 0.034, -0.005, 0.004),
        new THREE.Vector3(0, 0.009, 0.012),
        new THREE.Vector3(side * 0.036, -0.007, -0.004),
      ]);
      const browGeo = this.track(new THREE.TubeGeometry(browCurve, 10, 0.011, 8, false));
      const brow = new THREE.Mesh(browGeo, hairMat);
      brow.scale.set(1, 0.85, 0.72);
      pivot.add(brow);
      return pivot;
    };

    const leftBrowPivot = buildBrow(-1);
    const rightBrowPivot = buildBrow(1);

    // Expressive animated sculpted mouth (upper Cupid's bow lip + lower lip + dark mouth interior)
    const mouthGroup = new THREE.Group();
    mouthGroup.position.set(0, -0.072, 0.172);
    headPivot.add(mouthGroup);

    const upperLipCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.044, 0.006, -0.008),
      new THREE.Vector3(-0.015, 0.001, 0.008),
      new THREE.Vector3(0, 0.004, 0.011),
      new THREE.Vector3(0.015, 0.001, 0.008),
      new THREE.Vector3(0.044, 0.006, -0.008),
    ]);
    const mouthUpperLip = new THREE.Mesh(
      this.track(new THREE.TubeGeometry(upperLipCurve, 12, 0.0082, 8, false)),
      this.lipMat
    );
    mouthGroup.add(mouthUpperLip);

    const lowerLipCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.04, 0.004, -0.008),
      new THREE.Vector3(0, -0.013, 0.009),
      new THREE.Vector3(0.04, 0.004, -0.008),
    ]);
    const mouthLowerLip = new THREE.Mesh(
      this.track(new THREE.TubeGeometry(lowerLipCurve, 12, 0.0095, 8, false)),
      this.lipMat
    );
    mouthGroup.add(mouthLowerLip);

    const mouthInterior = new THREE.Mesh(
      this.track(new THREE.SphereGeometry(0.032, 12, 10)),
      this.mouthInteriorMat
    );
    mouthInterior.scale.set(1.12, 0.45, 0.45);
    mouthInterior.position.set(0, -0.004, -0.004);
    mouthInterior.visible = false;
    mouthGroup.add(mouthInterior);

    // Sculpted stylized hair tufts peeking naturally from under the hat!
    const hairGroup = this.buildStylizedHair(role, hairMat);
    headPivot.add(hairGroup);

    // Detailed sculpted pointy elf ears!
    for (const side of [-1, 1] as const) {
      const ear = this.buildPointyElfEar(side, plainSkinMat, noseTipMat);
      ear.position.set(side * 0.184, 0.005, -0.005);
      ear.rotation.y = side * -0.34;
      ear.rotation.z = side * 0.08;
      headPivot.add(ear);
    }

    // Hulp-Elf signature yellow wooden carpenter pencil tucked adorably behind their right ear!
    if (role === 'helper') {
      const pencil = this.buildCarpenterPencil();
      pencil.position.set(0.202, 0.045, -0.005);
      pencil.rotation.set(0.32, 0.18, -0.18);
      headPivot.add(pencil);
    }

    // Organic slouching knitted/velvet elf hat with clustered fur cuff & bouncing pom-pom!
    const hatGroup = new THREE.Group();
    hatGroup.position.set(0, 0.138, -0.014);
    hatGroup.rotation.x = -0.16;
    headPivot.add(hatGroup);

    const hatFurCuff = this.buildFluffyFurRing(0.188, 0.052, 18, role === 'chef' ? 19 : role === 'inspector' ? 43 : 67);
    hatGroup.add(hatFurCuff);

    const hatLowerGeo = this.track(
      this.createSlouchHatGeometry(
        [
          new THREE.Vector3(0, 0.0, 0),
          new THREE.Vector3(0, 0.11, -0.025),
          new THREE.Vector3(role === 'inspector' ? 0.035 : -0.035, 0.23, -0.065),
        ],
        [0.195, 0.155, 0.098],
        22
      )
    );
    const hatLower = new THREE.Mesh(hatLowerGeo, hatMat);
    hatLower.castShadow = true;
    hatGroup.add(hatLower);

    // Chef-Elf signature steampunk workshop brass goggles pushed onto the fur hat cuff!
    if (role === 'chef') {
      const goggles = this.buildSteampunkGoggles();
      goggles.position.set(0, 0.042, 0.0);
      hatGroup.add(goggles);
    }

    // Organic drooping slouching upper hat tail + fluffy multi-sphere pom-pom
    const hatBaseRotZ = role === 'chef' ? -0.44 : role === 'inspector' ? 0.42 : -0.34;
    const hatTipPivot = new THREE.Group();
    hatTipPivot.position.set(role === 'inspector' ? 0.035 : -0.035, 0.225, -0.065);
    hatTipPivot.rotation.z = hatBaseRotZ;
    hatTipPivot.rotation.x = -0.22;
    hatGroup.add(hatTipPivot);

    const hatTailGeo = this.track(
      this.createSlouchHatGeometry(
        [
          new THREE.Vector3(0, 0.0, 0),
          new THREE.Vector3(role === 'inspector' ? 0.05 : -0.05, 0.12, -0.04),
          new THREE.Vector3(role === 'inspector' ? 0.12 : -0.12, 0.21, -0.09),
          new THREE.Vector3(role === 'inspector' ? 0.18 : -0.18, 0.24, -0.14),
        ],
        [0.098, 0.072, 0.042, 0.015],
        16
      )
    );
    const hatTail = new THREE.Mesh(hatTailGeo, hatMat);
    hatTail.castShadow = true;
    hatTipPivot.add(hatTail);

    const pomPom = this.buildFluffyPomPom(0.064);
    pomPom.position.set(role === 'inspector' ? 0.185 : -0.185, 0.245, -0.145);
    hatTipPivot.add(pomPom);

    // =====================================================================
    // 5. CRISP NON-BLOWN-OUT COMIC SPEECH / THOUGHT BUBBLE SPRITE
    // =====================================================================
    const bubbleMat = this.track(
      new THREE.SpriteMaterial({
        map: this.bubbleTextures.question,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        toneMapped: true,
      })
    );
    const bubbleSprite = new THREE.Sprite(bubbleMat);
    bubbleSprite.position.set(0, 1.98, 0.06);
    bubbleSprite.scale.set(0.001, 0.001, 1);
    bubbleSprite.renderOrder = 20;
    bubbleSprite.visible = false;
    root.add(bubbleSprite);

    return {
      role,
      root,
      bodyPivot,
      headPivot,
      hatTipPivot,
      hatBaseRotZ,
      hatTipVelZ: 0,
      hatTipAngleZ: 0,
      leftLegPivot: leftLeg.hip,
      rightLegPivot: rightLeg.hip,
      leftKneePivot: leftLeg.knee,
      rightKneePivot: rightLeg.knee,
      leftArmPivot: leftArm.shoulder,
      rightArmPivot: rightArm.shoulder,
      leftElbowPivot: leftArm.elbow,
      rightElbowPivot: rightArm.elbow,
      leftUpperLid: leftEye.upperLid,
      rightUpperLid: rightEye.upperLid,
      leftLowerLid: leftEye.lowerLid,
      rightLowerLid: rightEye.lowerLid,
      leftBrowPivot,
      rightBrowPivot,
      mouthGroup,
      mouthUpperLip,
      mouthLowerLip,
      mouthInterior,
      blinkTimer: role === 'chef' ? 0.8 : role === 'inspector' ? 2.1 : 3.3,
      blinkInterval: role === 'chef' ? 3.2 : role === 'inspector' ? 4.1 : 2.8,
      blinkDuration: 0.16,
      propRight,
      propLeft,
      phoneProp,
      bubbleSprite,
      bubbleMat,
      bubbleKind: 'none',
      bubbleScale: 0,
      currentPos: new THREE.Vector3(),
      currentRotY: 0,
      lastWorldY: 0,
    };
  }

  // =========================================================================
  // BLENDER-GRADE HERO PROPS
  // =========================================================================

  /**
   * Builds a curved spherical iris cap facing +Z with planar UV mapping so the
   * iris texture wraps cleanly outside the sclera surface without z-fighting or occlusion.
   */
  private createCurvedIrisCapGeometry(radius: number, thetaLength: number): THREE.BufferGeometry {
    const geo = new THREE.SphereGeometry(radius, 22, 12, 0, Math.PI * 2, 0, thetaLength);
    geo.rotateX(Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const maxR = Math.max(0.0001, radius * Math.sin(thetaLength));
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      uv.setXY(i, 0.5 + x / (2 * maxR), 0.5 + y / (2 * maxR));
    }
    uv.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Miniature iPhone-style smartphone ("ElfPhone") for calling the North Pole Helpdesk.
   * Features a brushed-gold/dark-titanium body, glowing Canvas2D active-call screen,
   * and signature triple-lens rear camera module.
   */
  private buildElfSmartphone(): THREE.Group {
    const g = new THREE.Group();

    const bodyMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x20242c,
        metalness: 0.78,
        roughness: 0.24,
        clearcoat: 0.45,
        clearcoatRoughness: 0.18,
      })
    );

    const chassis = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.118, 0.228, 0.018)),
      bodyMat
    );
    chassis.castShadow = true;
    g.add(chassis);

    // Subtle brushed-gold perimeter rim
    const trim = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.124, 0.234, 0.012)),
      this.brushedGoldMat
    );
    g.add(trim);

    // Procedural active-call screen texture (toned so bloom never blows it out)
    const sc = document.createElement('canvas');
    sc.width = 160;
    sc.height = 304;
    const ctx = sc.getContext('2d')!;
    const bg = ctx.createLinearGradient(0, 0, 0, 304);
    bg.addColorStop(0, '#0f283e');
    bg.addColorStop(1, '#091826');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 160, 304);

    // Dynamic Island pill at top of screen
    ctx.fillStyle = '#05070b';
    ctx.beginPath();
    ctx.roundRect(52, 12, 56, 16, 8);
    ctx.fill();

    // Header text
    ctx.fillStyle = '#f2d98c';
    ctx.font = '800 13px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('NOORDPOOL', 80, 62);
    ctx.fillStyle = '#d9e8f5';
    ctx.font = '700 14px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('HELPDESK', 80, 82);

    // Animated-looking audio waveform bars
    ctx.fillStyle = '#38d388';
    const bars = [14, 28, 42, 24, 38, 18, 30];
    bars.forEach((h, idx) => {
      ctx.beginPath();
      ctx.roundRect(30 + idx * 15, 134 - h * 0.5, 8, h, 4);
      ctx.fill();
    });

    // Emerald call circle + end-call hint
    ctx.fillStyle = '#1b8a52';
    ctx.beginPath();
    ctx.arc(80, 224, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f4f8ff';
    ctx.font = '900 12px sans-serif';
    ctx.fillText('BEL', 80, 229);

    const screenTex = this.track(new THREE.CanvasTexture(sc));
    screenTex.colorSpace = THREE.SRGBColorSpace;
    const screenMat = this.track(
      new THREE.MeshBasicMaterial({
        map: screenTex,
        toneMapped: true,
      })
    );
    const screenPlane = new THREE.Mesh(
      this.track(new THREE.PlaneGeometry(0.106, 0.21)),
      screenMat
    );
    screenPlane.position.z = 0.01;
    g.add(screenPlane);

    // Recognizable triple-lens rear iPhone camera bump
    const camBump = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.056, 0.058, 0.008)),
      bodyMat
    );
    camBump.position.set(-0.024, 0.072, -0.011);
    g.add(camBump);

    const lensGeo = this.track(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 12));
    lensGeo.rotateX(Math.PI / 2);
    const lensMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x101824, metalness: 0.92, roughness: 0.08 })
    );
    const lensPos: Array<[number, number]> = [
      [-0.036, 0.084],
      [-0.036, 0.06],
      [-0.014, 0.072],
    ];
    for (const [lx, ly] of lensPos) {
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(lx, ly, -0.015);
      g.add(lens);
    }

    // Scale up slightly for clear hero readability from the 3/4 camera angle
    g.scale.setScalar(1.32);
    g.rotation.set(-Math.PI * 0.12, -0.35, 0.1);
    return g;
  }

  /**
   * Steampunk workshop brass goggles pushed onto Chef-Elf's hat cuff.
   */
  private buildSteampunkGoggles(): THREE.Group {
    const g = new THREE.Group();

    const strapGeo = this.track(new THREE.TorusGeometry(0.196, 0.02, 10, 26));
    strapGeo.rotateX(Math.PI / 2);
    const strap = new THREE.Mesh(strapGeo, this.beltLeatherMat);
    g.add(strap);

    const lensMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x3ea8be,
        emissive: 0x3a6a78,
        emissiveIntensity: 0.35,
        roughness: 0.06,
        metalness: 0.25,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
      })
    );

    const barrelGeo = this.track(new THREE.CylinderGeometry(0.054, 0.058, 0.048, 20));
    barrelGeo.rotateX(Math.PI / 2);
    const bezelGeo = this.track(new THREE.TorusGeometry(0.054, 0.011, 10, 20));
    const lensGeo = this.track(
      new THREE.SphereGeometry(0.049, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.42)
    );
    lensGeo.rotateX(Math.PI / 2);
    const rivetGeo = this.track(new THREE.SphereGeometry(0.008, 8, 6));

    for (const side of [-1, 1] as const) {
      const eyeCup = new THREE.Group();
      eyeCup.position.set(side * 0.068, 0.012, 0.196);
      eyeCup.rotation.y = side * 0.28;
      g.add(eyeCup);

      const barrel = new THREE.Mesh(barrelGeo, this.brushedGoldMat);
      eyeCup.add(barrel);

      const bezel = new THREE.Mesh(bezelGeo, this.brushedGoldMat);
      bezel.position.z = 0.024;
      eyeCup.add(bezel);

      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.z = 0.004;
      eyeCup.add(lens);

      // Tiny brass barrel rivets
      for (let r = 0; r < 4; r++) {
        const a = (r * Math.PI) / 2 + Math.PI / 4;
        const rivet = new THREE.Mesh(rivetGeo, this.forgedSteelMat);
        rivet.position.set(Math.cos(a) * 0.058, Math.sin(a) * 0.058, 0.006);
        eyeCup.add(rivet);
      }
    }

    // Center brass nose bridge linking the two goggle barrels
    const bridge = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.01, 0.01, 0.044, 8)),
      this.brushedGoldMat
    );
    bridge.rotation.z = Math.PI / 2;
    bridge.position.set(0, 0.014, 0.208);
    g.add(bridge);

    return g;
  }

  /**
   * Forged brushed-steel & brass open-end mechanic wrench for Chef-Elf.
   */
  private buildForgedMechanicWrench(): THREE.Group {
    const g = new THREE.Group();

    // Beveled forged steel shaft with recessed I-beam channel along local +Z
    const beamGeo = this.track(new THREE.BoxGeometry(0.048, 0.022, 0.36));
    const beam = new THREE.Mesh(beamGeo, this.forgedSteelMat);
    beam.position.set(0, -0.02, 0.17);
    beam.castShadow = true;
    g.add(beam);

    // Raised upper & lower flange edges creating authentic I-beam profile
    const flangeGeo = this.track(new THREE.BoxGeometry(0.012, 0.032, 0.28));
    for (const side of [-1, 1] as const) {
      const flange = new THREE.Mesh(flangeGeo, this.forgedSteelMat);
      flange.position.set(side * 0.02, -0.02, 0.17);
      g.add(flange);
    }

    // Brass grip collar near handle base
    const collarGeo = this.track(new THREE.BoxGeometry(0.054, 0.034, 0.058));
    const collar = new THREE.Mesh(collarGeo, this.brushedGoldMat);
    collar.position.set(0, -0.02, 0.06);
    g.add(collar);

    // Sculpted beveled U-jaw mechanic wrench head at front tip
    const jawShape = new THREE.Shape();
    jawShape.absarc(0, 0, 0.095, 0.52, Math.PI * 2 - 0.52, false);
    jawShape.lineTo(0.026, -0.044);
    jawShape.lineTo(0.018, 0);
    jawShape.lineTo(0.026, 0.044);
    jawShape.closePath();

    const jawGeo = this.track(
      new THREE.ExtrudeGeometry(jawShape, {
        depth: 0.026,
        bevelEnabled: true,
        bevelThickness: 0.006,
        bevelSize: 0.005,
        bevelSegments: 2,
      })
    );
    jawGeo.rotateX(Math.PI / 2);
    jawGeo.rotateY(-Math.PI / 2 + 0.18);
    const jaw = new THREE.Mesh(jawGeo, this.brushedGoldMat);
    jaw.position.set(0, -0.008, 0.39);
    jaw.castShadow = true;
    g.add(jaw);

    // Closed box-end ring at rear tail
    const ringGeo = this.track(new THREE.TorusGeometry(0.042, 0.014, 8, 14));
    ringGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, this.forgedSteelMat);
    ring.position.set(0, -0.02, -0.035);
    g.add(ring);

    return g;
  }

  /**
   * Turned mahogany & brass magnifying glass with convex glossy lens for Inspecteur-Elf.
   */
  private buildMagnifyingGlass(): THREE.Group {
    const g = new THREE.Group();

    const handleProfile: THREE.Vector2[] = [
      new THREE.Vector2(0.002, 0),
      new THREE.Vector2(0.022, 0.012),
      new THREE.Vector2(0.028, 0.07),
      new THREE.Vector2(0.022, 0.15),
      new THREE.Vector2(0.026, 0.195),
      new THREE.Vector2(0.016, 0.21),
    ];
    const handleGeo = this.track(new THREE.LatheGeometry(handleProfile, 14));
    handleGeo.rotateX(Math.PI / 2);
    const handle = new THREE.Mesh(handleGeo, this.hickoryMat);
    handle.position.set(0, -0.02, 0.01);
    handle.castShadow = true;
    g.add(handle);

    // Brass ferrule & pommel cap
    const ferruleGeo = this.track(new THREE.CylinderGeometry(0.024, 0.026, 0.038, 12));
    ferruleGeo.rotateX(Math.PI / 2);
    const ferrule = new THREE.Mesh(ferruleGeo, this.brushedGoldMat);
    ferrule.position.set(0, -0.02, 0.21);
    g.add(ferrule);

    const rimGeo = this.track(new THREE.TorusGeometry(0.118, 0.019, 12, 26));
    rimGeo.rotateX(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, this.brushedGoldMat);
    rim.position.set(0, -0.02, 0.34);
    rim.castShadow = true;
    g.add(rim);

    // Glossy convex glass lens
    const lensMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xdaf4ff,
        roughness: 0.04,
        metalness: 0.08,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        transparent: true,
        opacity: 0.45,
      })
    );
    const lensGeo = this.track(new THREE.SphereGeometry(0.112, 18, 12));
    const lens = new THREE.Mesh(lensGeo, lensMat);
    lens.scale.set(1, 0.14, 1);
    lens.position.set(0, -0.02, 0.34);
    g.add(lens);

    return g;
  }

  /**
   * Detailed wooden clipboard with readable checklist sheet & brass clip for Inspecteur-Elf.
   */
  private buildClipboard(): THREE.Group {
    const g = new THREE.Group();

    const boardGeo = this.track(new THREE.BoxGeometry(0.22, 0.02, 0.28));
    const board = new THREE.Mesh(boardGeo, this.hickoryMat);
    board.position.set(0, -0.02, 0.15);
    board.rotation.x = 0.28;
    board.castShadow = true;
    g.add(board);

    const paperMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.clipboardPaperTex,
        roughness: 0.9,
        metalness: 0.0,
      })
    );
    const paperGeo = this.track(new THREE.PlaneGeometry(0.18, 0.23));
    paperGeo.rotateX(-Math.PI / 2);
    const paper = new THREE.Mesh(paperGeo, paperMat);
    paper.position.set(0, -0.008, 0.15);
    paper.rotation.x = 0.28;
    g.add(paper);

    const clipBase = new THREE.Mesh(
      this.track(new THREE.BoxGeometry(0.088, 0.02, 0.032)),
      this.brushedGoldMat
    );
    clipBase.position.set(0, 0.026, 0.258);
    clipBase.rotation.x = 0.28;
    g.add(clipBase);

    const clipArch = new THREE.Mesh(
      this.track(new THREE.TorusGeometry(0.022, 0.006, 6, 12, Math.PI)),
      this.brushedGoldMat
    );
    clipArch.position.set(0, 0.038, 0.268);
    clipArch.rotation.x = 0.28;
    g.add(clipArch);

    return g;
  }

  /**
   * Turned hickory handle & beveled forged-steel/brass repair mallet for Hulp-Elf.
   */
  private buildRepairMallet(): THREE.Group {
    const g = new THREE.Group();

    const handleProfile: THREE.Vector2[] = [
      new THREE.Vector2(0.002, 0),
      new THREE.Vector2(0.028, 0.02),
      new THREE.Vector2(0.022, 0.12),
      new THREE.Vector2(0.026, 0.28),
      new THREE.Vector2(0.024, 0.42),
    ];
    const handleGeo = this.track(new THREE.LatheGeometry(handleProfile, 12));
    handleGeo.rotateX(Math.PI / 2);
    const handle = new THREE.Mesh(handleGeo, this.hickoryMat);
    handle.position.set(0, -0.02, -0.02);
    handle.castShadow = true;
    g.add(handle);

    // Beveled octagonal forged-steel mallet barrel (axis along Y so flat face whacks downward!)
    const barrelGeo = this.track(new THREE.CylinderGeometry(0.086, 0.086, 0.23, 8));
    const barrel = new THREE.Mesh(barrelGeo, this.forgedSteelMat);
    barrel.position.set(0, -0.02, 0.39);
    barrel.castShadow = true;
    g.add(barrel);

    // Polished brass strike caps & reinforcing rings on both faces
    const capGeo = this.track(new THREE.CylinderGeometry(0.074, 0.084, 0.026, 14));
    const ringGeo = this.track(new THREE.TorusGeometry(0.087, 0.014, 8, 16));
    ringGeo.rotateX(Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const cap = new THREE.Mesh(capGeo, this.brushedGoldMat);
      cap.position.set(0, -0.02 + side * 0.125, 0.39);
      if (side < 0) cap.rotation.x = Math.PI;
      g.add(cap);

      const ring = new THREE.Mesh(ringGeo, this.brushedGoldMat);
      ring.position.set(0, -0.02 + side * 0.088, 0.39);
      g.add(ring);
    }

    return g;
  }

  /**
   * Tiny yellow wooden carpenter pencil tucked behind Hulp-Elf's ear!
   */
  private buildCarpenterPencil(): THREE.Group {
    const g = new THREE.Group();
    const yellowMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xe6b428, roughness: 0.45, metalness: 0.05 })
    );
    const woodMat = this.track(new THREE.MeshStandardMaterial({ color: 0xd9b382, roughness: 0.78 }));
    const leadMat = this.track(new THREE.MeshStandardMaterial({ color: 0x26282e, roughness: 0.5 }));
    const eraserMat = this.track(new THREE.MeshStandardMaterial({ color: 0xe07e86, roughness: 0.75 }));

    const shaft = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.011, 0.011, 0.17, 6)),
      yellowMat
    );
    shaft.rotation.x = Math.PI / 2;
    g.add(shaft);

    const cone = new THREE.Mesh(
      this.track(new THREE.ConeGeometry(0.011, 0.032, 6)),
      woodMat
    );
    cone.rotation.x = Math.PI / 2;
    cone.position.z = 0.101;
    g.add(cone);

    const tip = new THREE.Mesh(
      this.track(new THREE.ConeGeometry(0.0045, 0.012, 6)),
      leadMat
    );
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 0.118;
    g.add(tip);

    const ferrule = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.0115, 0.0115, 0.018, 10)),
      this.brushedGoldMat
    );
    ferrule.rotation.x = Math.PI / 2;
    ferrule.position.z = -0.092;
    g.add(ferrule);

    const eraser = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.011, 0.011, 0.018, 10)),
      eraserMat
    );
    eraser.rotation.x = Math.PI / 2;
    eraser.position.z = -0.108;
    g.add(eraser);

    return g;
  }

  // =========================================================================
  // FACIAL EXPRESSION, BLINKING & SECONDARY HAT-BOUNCE CONTROLLERS
  // =========================================================================

  private updateFacialActing(
    elf: ElfRig,
    mood: FacialMood,
    dt: number,
    elapsed: number,
    idx: number
  ): void {
    // 1. Asynchronous natural blinking (every 2.4..4.8s)
    elf.blinkTimer += dt;
    let blinkClose = 0;
    if (elf.blinkTimer >= elf.blinkInterval) {
      const bElapsed = elf.blinkTimer - elf.blinkInterval;
      if (bElapsed < elf.blinkDuration) {
        blinkClose = Math.sin((bElapsed / elf.blinkDuration) * Math.PI);
      } else {
        elf.blinkTimer = 0;
        elf.blinkInterval = 2.4 + seededNoise(elapsed * 1.7 + idx * 13.7) * 2.4;
      }
    }

    // 2. Mood-driven eyebrows, eyelids & animated mouth
    let leftBrowY = 0.088;
    let rightBrowY = 0.088;
    let leftBrowRotZ = -0.1;
    let rightBrowRotZ = 0.1;
    let upperLidRest = -0.64;
    let lowerLidSquint = 0.22;
    let mouthOpen = 0.0;
    let mouthWidth = 1.0;
    let lipCurve = 1.0; // >0 smile, <0 focused/concerned

    switch (mood) {
      case 'curious': {
        leftBrowY = 0.1;
        rightBrowY = 0.088;
        leftBrowRotZ = -0.22;
        rightBrowRotZ = -0.06;
        upperLidRest = -0.68;
        mouthOpen = 0.12;
        mouthWidth = 0.82;
        break;
      }
      case 'confused': {
        leftBrowY = 0.086;
        rightBrowY = 0.088;
        leftBrowRotZ = 0.24;
        rightBrowRotZ = -0.22;
        upperLidRest = -0.54;
        lowerLidSquint = 0.12;
        mouthOpen = 0.06;
        mouthWidth = 0.75;
        lipCurve = -0.5;
        break;
      }
      case 'talking': {
        // Animated expressive chatter syllables & brow lifts!
        const talkSyllable = Math.pow(0.5 + 0.5 * Math.sin(elapsed * 18.5 + idx * 2.3), 1.5);
        const browAccent = Math.sin(elapsed * 7.2 + idx * 1.7) * 0.008;
        leftBrowY = 0.097 + browAccent;
        rightBrowY = 0.095 - browAccent * 0.4;
        leftBrowRotZ = -0.14;
        rightBrowRotZ = 0.14;
        upperLidRest = -0.64;
        mouthOpen = 0.18 + talkSyllable * 0.68;
        mouthWidth = 0.86 + (1 - talkSyllable) * 0.22;
        break;
      }
      case 'eureka': {
        // Wide-eyed amazement + sky-high eyebrows + joyful "O!" mouth!
        leftBrowY = 0.11;
        rightBrowY = 0.11;
        leftBrowRotZ = -0.26;
        rightBrowRotZ = 0.26;
        upperLidRest = -0.74;
        mouthOpen = 0.82;
        mouthWidth = 0.72;
        break;
      }
      case 'focused': {
        // Determined angled workshop brows while hammering & cranking wrench
        leftBrowY = 0.084;
        rightBrowY = 0.084;
        leftBrowRotZ = 0.28;
        rightBrowRotZ = -0.28;
        upperLidRest = -0.5;
        lowerLidSquint = 0.08;
        mouthOpen = 0.08;
        mouthWidth = 0.84;
        lipCurve = -0.3;
        break;
      }
      case 'effort': {
        // Strained heave face: squinted eyes + "O!" effort mouth!
        leftBrowY = 0.083;
        rightBrowY = 0.083;
        leftBrowRotZ = 0.22;
        rightBrowRotZ = -0.22;
        upperLidRest = -0.44;
        lowerLidSquint = 0.02;
        mouthOpen = 0.62 + Math.sin(elapsed * 12 + idx) * 0.15;
        mouthWidth = 0.74;
        break;
      }
      case 'happy': {
        // Cheerful high brows + warm squinting lower lids + big beaming grin!
        leftBrowY = 0.106;
        rightBrowY = 0.106;
        leftBrowRotZ = -0.2;
        rightBrowRotZ = 0.2;
        upperLidRest = -0.68;
        lowerLidSquint = -0.02;
        mouthOpen = 0.56;
        mouthWidth = 1.24;
        lipCurve = 1.35;
        break;
      }
      default:
        break;
    }

    const blend = 1 - Math.exp(-16 * dt);
    const upperLidTarget = THREE.MathUtils.lerp(upperLidRest, 0.56, blinkClose);
    elf.leftUpperLid.rotation.x += (upperLidTarget - elf.leftUpperLid.rotation.x) * Math.min(1, dt * 32);
    elf.rightUpperLid.rotation.x += (upperLidTarget - elf.rightUpperLid.rotation.x) * Math.min(1, dt * 32);
    elf.leftLowerLid.rotation.x += (lowerLidSquint - elf.leftLowerLid.rotation.x) * blend;
    elf.rightLowerLid.rotation.x += (lowerLidSquint - elf.rightLowerLid.rotation.x) * blend;

    elf.leftBrowPivot.position.y += (leftBrowY - elf.leftBrowPivot.position.y) * blend;
    elf.rightBrowPivot.position.y += (rightBrowY - elf.rightBrowPivot.position.y) * blend;
    elf.leftBrowPivot.rotation.z += (leftBrowRotZ - elf.leftBrowPivot.rotation.z) * blend;
    elf.rightBrowPivot.rotation.z += (rightBrowRotZ - elf.rightBrowPivot.rotation.z) * blend;

    // Animated sculpted mouth morph
    elf.mouthGroup.scale.x += (mouthWidth - elf.mouthGroup.scale.x) * blend;
    elf.mouthUpperLip.position.y += (mouthOpen * 0.008 - elf.mouthUpperLip.position.y) * blend;
    elf.mouthLowerLip.position.y += (-mouthOpen * 0.022 - elf.mouthLowerLip.position.y) * blend;
    elf.mouthLowerLip.scale.y += ((lipCurve >= 0 ? 1.0 : -0.45) - elf.mouthLowerLip.scale.y) * blend;

    if (mouthOpen > 0.14) {
      elf.mouthInterior.visible = true;
      elf.mouthInterior.scale.set(
        0.9 + mouthOpen * 0.22,
        0.25 + mouthOpen * 0.72,
        0.45
      );
      elf.mouthInterior.position.y = -mouthOpen * 0.006;
    } else {
      elf.mouthInterior.visible = false;
    }
  }

  /**
   * Drives bouncy secondary spring inertia on each slouching elf hat tail & pom-pom
   * responding to vertical hops and energetic head motion.
   */
  private updateHatSpring(elf: ElfRig, dt: number, elapsed: number, idx: number): void {
    const worldY = elf.root.position.y;
    const verticalVel = (worldY - elf.lastWorldY) / Math.max(dt, 0.005);
    elf.lastWorldY = worldY;

    const impulse = THREE.MathUtils.clamp(-verticalVel * 0.25, -4.5, 4.5);
    const windSway = Math.sin(elapsed * 5.2 + idx * 1.9) * 0.06;
    const springK = 88;
    const dampingC = 6.8;
    const accel = -springK * (elf.hatTipAngleZ - windSway) - dampingC * elf.hatTipVelZ + impulse;
    elf.hatTipVelZ += accel * dt;
    elf.hatTipAngleZ = THREE.MathUtils.clamp(elf.hatTipAngleZ + elf.hatTipVelZ * dt, -0.32, 0.32);

    elf.hatTipPivot.rotation.z = elf.hatBaseRotZ + elf.hatTipAngleZ;
  }

  private setElfBubble(
    elf: ElfRig,
    kind: BubbleKind,
    dt: number,
    elapsed: number,
    idx: number,
    instant = false
  ): void {
    if (kind !== elf.bubbleKind) {
      elf.bubbleKind = kind;
      if (kind !== 'none') {
        elf.bubbleMat.map = this.bubbleTextures[kind];
        elf.bubbleMat.needsUpdate = true;
      }
    }

    const targetScale = kind === 'none' ? 0 : kind === 'lightbulb' ? 0.82 : 0.64;
    if (instant) {
      elf.bubbleScale = targetScale;
    } else {
      const rate = 1 - Math.exp(-12 * dt);
      elf.bubbleScale += (targetScale - elf.bubbleScale) * rate;
    }

    if (elf.bubbleScale < 0.02) {
      elf.bubbleSprite.visible = false;
    } else {
      elf.bubbleSprite.visible = true;
      const pulse = kind === 'lightbulb' ? 1.0 + Math.sin(elapsed * 11) * 0.08 : 1.0;
      const s = elf.bubbleScale * pulse;
      elf.bubbleSprite.scale.set(s, s, 1);
      elf.bubbleSprite.position.y = 1.98 + Math.sin(elapsed * 4.5 + idx * 1.6) * 0.055;
    }
  }

  private applyPose(
    elf: ElfRig,
    x: number,
    y: number,
    z: number,
    rotY: number,
    instant: boolean,
    dt: number
  ): void {
    const posLerp = instant ? 1 : 1 - Math.exp(-10 * dt);
    const rotLerp = instant ? 1 : 1 - Math.exp(-11 * dt);
    elf.currentPos.lerp(this.tempPos.set(x, y, z), posLerp);
    elf.currentRotY = instant ? rotY : lerpAngle(elf.currentRotY, rotY, rotLerp);
    elf.root.position.copy(elf.currentPos);
    elf.root.rotation.y = elf.currentRotY;
    elf.root.scale.setScalar(1);
  }

  private angleToward(fromX: number, fromZ: number, toX: number, toZ: number): number {
    return Math.atan2(toX - fromX, toZ - fromZ);
  }

  private setPropsVisibility(elf: ElfRig, visible: boolean, showPhone = false): void {
    if (elf.phoneProp) {
      elf.phoneProp.visible = showPhone;
    }
    if (elf.propRight) {
      elf.propRight.visible = visible && !showPhone;
    }
    if (elf.propLeft) {
      elf.propLeft.visible = visible;
    }
  }

  // =========================================================================
  // PUBLIC API (EXACT SIGNATURE PRESERVED)
  // =========================================================================

  public update(
    dt: number,
    elapsed: number,
    derail: DerailTransform | null,
    wheelHubWorldPos: THREE.Vector3
  ): void {
    if (this.disposed) return;

    const safeDt = Math.min(Math.max(dt, 0.0001), 0.1);
    const stage: DerailStage = derail ? derail.stage : 'none';

    if (stage === 'respin_ready') {
      if (this.lastStage !== 'respin_ready') {
        this.isExiting = true;
        this.respinExitTimer = 0;
        if (derail) this.lastDir = derail.rollDir;
      }
      this.lastStage = 'respin_ready';
    } else if (stage === 'none' && this.lastStage === 'elf_mount') {
      this.isExiting = true;
      this.respinExitTimer = 0;
      this.lastStage = 'respin_ready';
    } else if (
      stage === 'none' ||
      stage === 'wobble' ||
      stage === 'rolling' ||
      stage === 'crashed'
    ) {
      if (stage === 'none' && this.isExiting) {
        // Keep running graceful wave & scurry-away exit until hidden
      } else {
        this.group.visible = false;
        this.isExiting = false;
        this.respinExitTimer = 0;
        this.lastStage = stage;
        if (derail) this.lastDir = derail.rollDir;
        return;
      }
    } else {
      this.isExiting = false;
      this.respinExitTimer = 0;
    }

    if (this.isExiting) {
      this.updateRespinReadyExit(safeDt, elapsed);
      return;
    }

    if (!derail) {
      this.group.visible = false;
      return;
    }

    const stageChanged = stage !== this.lastStage;
    const p = clamp01(derail.stageProgress);
    const jumpedProgress = !stageChanged && Math.abs(p - this.lastProgress) > 0.22;
    const instantSnap =
      jumpedProgress ||
      (stageChanged &&
        (this.lastStage === 'none' ||
          this.lastStage === 'wobble' ||
          this.lastStage === 'rolling' ||
          this.lastStage === 'crashed' ||
          p > 0.2));

    this.lastStage = stage;
    this.lastProgress = p;
    this.lastDir = derail.rollDir;
    this.group.visible = true;

    const dir = derail.rollDir;
    const crashX = derail.crashPos.x;
    const crashZ = derail.crashPos.z;

    if (stage === 'elf_peek') {
      this.updateElfPeek(safeDt, elapsed, p, dir, crashX, crashZ, instantSnap);
    } else if (stage === 'elf_inspect') {
      this.updateElfInspect(safeDt, elapsed, p, dir, crashX, crashZ, instantSnap);
    } else if (stage === 'elf_call') {
      this.updateElfCall(safeDt, elapsed, p, dir, crashX, crashZ, instantSnap);
    } else if (stage === 'elf_repair') {
      this.updateElfRepair(safeDt, elapsed, p, dir, crashX, crashZ, instantSnap);
    } else if (stage === 'elf_mount') {
      this.updateElfMount(safeDt, elapsed, p, dir, derail, wheelHubWorldPos, instantSnap);
    }
  }

  // =========================================================================
  // 5-STAGE CHOREOGRAPHY (3/4 CAMERA-FRIENDLY PIXAR BLOCKING)
  // =========================================================================

  /**
   * Stage 1: Elves shyly pop out from behind flanking trees & empty stand,
   * peek curiously with lifted brows & `?` bubbles, double-take, and step onto stage.
   */
  private updateElfPeek(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    crashX: number,
    crashZ: number,
    instant: boolean
  ): void {
    const spots: Array<{
      hide: [number, number];
      peek: [number, number];
      step: [number, number];
      leanSign: number;
    }> = [
      {
        hide: [dir * 5.35, -3.95],
        peek: [dir * 4.55, -2.95],
        step: [dir * 4.15, -1.65],
        leanSign: -dir,
      },
      {
        hide: [-dir * 0.95, -1.25],
        peek: [-dir * 1.55, -0.35],
        step: [dir * 0.45, 0.35],
        leanSign: dir,
      },
      {
        hide: [dir * 3.15, -4.35],
        peek: [dir * 2.95, -3.25],
        step: [dir * 2.85, -1.85],
        leanSign: dir,
      },
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      const sp = spots[i];
      this.setPropsVisibility(elf, true);

      const localP = clamp01((p - i * 0.06) / (1 - i * 0.06));
      let x = sp.hide[0];
      let z = sp.hide[1];
      let leanZ = 0;
      let walkAmp = 0;

      if (localP < 0.34) {
        const t = easeOutBack(localP / 0.34);
        x = THREE.MathUtils.lerp(sp.hide[0], sp.peek[0], t);
        z = THREE.MathUtils.lerp(sp.hide[1], sp.peek[1], t);
        leanZ = sp.leanSign * 0.28 * t;
      } else if (localP < 0.54) {
        const duck = Math.sin(((localP - 0.34) / 0.2) * Math.PI);
        x = THREE.MathUtils.lerp(sp.peek[0], sp.hide[0], duck * 0.36);
        z = THREE.MathUtils.lerp(sp.peek[1], sp.hide[1], duck * 0.36);
        leanZ = sp.leanSign * (0.28 - duck * 0.14);
      } else {
        const t = easeInOutQuad((localP - 0.54) / 0.46);
        x = THREE.MathUtils.lerp(sp.peek[0], sp.step[0], t);
        z = THREE.MathUtils.lerp(sp.peek[1], sp.step[1], t);
        leanZ = sp.leanSign * (1 - t) * 0.18;
        walkAmp = Math.sin(t * Math.PI);
      }

      const floorY = getStageFloorY(x, z);
      const stride = Math.sin(elapsed * 13 + i * 2.1) * walkAmp;
      const hop = Math.abs(stride) * 0.11;
      const rotY = this.angleToward(x, z, crashX, crashZ);

      this.applyPose(elf, x, floorY + hop, z, rotY, instant, dt);

      elf.bodyPivot.position.y = 0;
      elf.bodyPivot.rotation.set(walkAmp * 0.12, 0, leanZ);
      elf.leftLegPivot.rotation.x = stride * 0.65;
      elf.rightLegPivot.rotation.x = -stride * 0.65;
      elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.55;
      elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.55;
      elf.leftArmPivot.rotation.set(-0.2 - stride * 0.45, 0, 0.25);
      elf.rightArmPivot.rotation.set(-0.35 + stride * 0.45, 0, -0.25);
      elf.leftElbowPivot.rotation.x = -0.35;
      elf.rightElbowPivot.rotation.x = -0.45;
      elf.headPivot.rotation.set(0.08, Math.sin(elapsed * 3.8 + i) * 0.22, -leanZ * 0.5);

      this.updateFacialActing(elf, 'curious', dt, elapsed, i);
      this.updateHatSpring(elf, dt, elapsed, i);
      this.setElfBubble(elf, localP > 0.18 ? 'question' : 'none', dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 2:
   * - 0.00..0.32: Bouncy elf scurry AROUND the wheel perimeter to front-inner rim stations
   * - 0.32..0.64: Inspecting outer rim arc (r = 3.52m, strictly outside wheel!) with wrench & magnifying glass
   * - 0.64..1.00: Open-front horseshoe huddle outside wheel deciding to call the helpdesk!
   */
  private updateElfInspect(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    crashX: number,
    crashZ: number,
    instant: boolean
  ): void {
    const startSpots: Array<[number, number]> = [
      [dir * 4.15, -1.65],
      [dir * 0.45, 0.35],
      [dir * 2.85, -1.85],
    ];

    // All 3 inspection stations sit cleanly OUTSIDE the fallen wheel (r = 3.54m > 2.94m barrel!)
    // Polar angles facing front-inner (-dir, +Z) side toward camera
    const inspectArcR = WHEEL_CRASH_CLEAR_RADIUS + 0.12; // 3.54m
    const toWorldArc = (deg: number, r = inspectArcR): [number, number] => {
      const a = THREE.MathUtils.degToRad(deg);
      return [crashX - dir * Math.cos(a) * r, crashZ + Math.sin(a) * r];
    };

    const inspectSpots: Array<[number, number]> = [
      toWorldArc(24), // Chef-Elf inner-front rim
      toWorldArc(54), // Inspecteur-Elf front-center rim
      toWorldArc(84), // Hulp-Elf outer-front rim
    ];

    // Open-front horseshoe huddle strictly OUTSIDE the wheel (all spots r >= 3.92m from crashPos!)
    const huddleCx = crashX - dir * 3.35;
    const huddleCz = crashZ + 2.65;
    const huddleSpots: Array<[number, number]> = [
      // Chef-Elf at center-back of horseshoe facing 3/4 toward camera & teammates
      clampOutsideCircle(huddleCx, huddleCz - 0.25, crashX, crashZ, 3.85),
      // Inspecteur-Elf on camera-left wing angled 3/4 inward
      clampOutsideCircle(huddleCx - dir * 0.88, huddleCz + 0.34, crashX, crashZ, 3.95),
      // Hulp-Elf on camera-right wing (clear of Chef-Elf's face ray!)
      clampOutsideCircle(huddleCx + dir * 0.94, huddleCz + 0.24, crashX, crashZ, 3.88),
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true, false);

      let x = inspectSpots[i][0];
      let z = inspectSpots[i][1];
      let rotY = this.angleToward(x, z, crashX, crashZ);
      let hop = 0;
      let bubble: BubbleKind = 'none';
      let mood: FacialMood = 'curious';

      if (p < 0.32) {
        const t = easeInOutQuad(p / 0.32);
        const pt = interpolateAroundCircle(
          startSpots[i],
          inspectSpots[i],
          crashX,
          crashZ,
          WHEEL_CRASH_CLEAR_RADIUS + 0.06,
          t
        );
        x = pt[0];
        z = pt[1];
        const nextPt = interpolateAroundCircle(
          startSpots[i],
          inspectSpots[i],
          crashX,
          crashZ,
          WHEEL_CRASH_CLEAR_RADIUS + 0.06,
          Math.min(1, t + 0.05)
        );
        rotY =
          t < 0.94
            ? this.angleToward(x, z, nextPt[0], nextPt[1])
            : this.angleToward(x, z, crashX, crashZ);

        const stride = Math.sin(elapsed * 18 + i * 2.1);
        hop = Math.abs(stride) * 0.14;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.2, 0, Math.sin(elapsed * 9 + i) * 0.08);
        elf.leftLegPivot.rotation.x = stride * 0.85;
        elf.rightLegPivot.rotation.x = -stride * 0.85;
        elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.65;
        elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.65;
        elf.leftArmPivot.rotation.set(-stride * 0.72, 0, 0.24);
        elf.rightArmPivot.rotation.set(stride * 0.72 - 0.35, 0, -0.24);
        elf.leftElbowPivot.rotation.x = -0.5;
        elf.rightElbowPivot.rotation.x = -0.5;
        elf.headPivot.rotation.set(-0.06, 0, 0);
        bubble = 'question';
        mood = 'curious';
      } else if (p < 0.64) {
        const sub = (p - 0.32) / 0.32;
        if (elf.role === 'inspector') {
          // Walks gracefully along the outer circular perimeter arc (NEVER through the wheel!)
          const deg = 54 + Math.sin(sub * Math.PI * 1.5) * 16;
          const pt = toWorldArc(deg, inspectArcR + 0.08);
          x = pt[0];
          z = pt[1];
          rotY = this.angleToward(x, z, crashX - dir * 0.5, crashZ + 0.65);
          elf.bodyPivot.rotation.set(0.2, 0, 0);
          elf.rightArmPivot.rotation.set(-1.12 + Math.sin(elapsed * 5) * 0.12, -0.2, -0.15);
          elf.rightElbowPivot.rotation.x = -0.52;
          elf.leftArmPivot.rotation.set(-0.62, 0.22, 0.24);
          elf.leftElbowPivot.rotation.x = -0.68;
          elf.headPivot.rotation.set(-0.08, Math.sin(elapsed * 4.5) * 0.22, 0.14);
          mood = 'curious';
        } else if (elf.role === 'chef') {
          const deg = 24 + Math.sin(sub * Math.PI) * 10;
          const pt = toWorldArc(deg, inspectArcR);
          x = pt[0];
          z = pt[1];
          rotY = this.angleToward(x, z, crashX, crashZ + 1.0);
          elf.bodyPivot.rotation.set(0.18, 0, Math.sin(elapsed * 3.2) * 0.08);
          elf.rightArmPivot.rotation.set(-0.82 + Math.sin(elapsed * 4.2) * 0.16, 0, -0.22);
          elf.rightElbowPivot.rotation.x = -0.58;
          elf.leftArmPivot.rotation.set(-0.55, 0.15, 0.38);
          elf.leftElbowPivot.rotation.x = -0.75;
          elf.headPivot.rotation.set(-0.06, Math.sin(elapsed * 3.6) * 0.24, Math.sin(elapsed * 3.2) * 0.2);
          mood = 'confused';
        } else {
          const lookAtStand = Math.sin(sub * Math.PI * 3.0) > 0;
          rotY = lookAtStand
            ? this.angleToward(x, z, WHEEL_CENTER.x, WHEEL_CENTER.z + 2.5)
            : this.angleToward(x, z, crashX, crashZ + 0.9);
          elf.bodyPivot.rotation.set(0.08, 0, 0);
          elf.leftArmPivot.rotation.set(-1.65 + Math.sin(elapsed * 10) * 0.12, 0, 0.35);
          elf.leftElbowPivot.rotation.x = -1.15;
          elf.rightArmPivot.rotation.set(-0.32, 0, -0.22);
          elf.rightElbowPivot.rotation.x = -0.35;
          elf.headPivot.rotation.set(-0.06, Math.sin(elapsed * 5.2) * 0.32, 0.12);
          mood = 'confused';
        }
        const stride = elf.role === 'inspector' ? Math.sin(elapsed * 10) * 0.45 : 0;
        elf.leftLegPivot.rotation.x = stride;
        elf.rightLegPivot.rotation.x = -stride;
        elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.4;
        elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.4;
        elf.bodyPivot.position.y = 0;
        bubble = 'question';
      } else {
        const gatherT = easeInOutQuad(clamp01((p - 0.64) / 0.14));
        const pt = interpolateAroundCircle(
          inspectSpots[i],
          huddleSpots[i],
          crashX,
          crashZ,
          WHEEL_CRASH_CLEAR_RADIUS + 0.08,
          gatherT
        );
        x = pt[0];
        z = pt[1];

        // Open-front horseshoe huddle discussing the issue & deciding to call the helpdesk!
        rotY =
          i === 0
            ? this.angleToward(x, z, huddleCx - dir * 1.15, huddleCz + 3.2)
            : this.angleToward(x, z, huddleSpots[0][0], huddleSpots[0][1] + 0.45);
        const talkPhase = elapsed * 12 + i * 2.2;
        const nod = Math.sin(talkPhase) * 0.16;
        const gesture = Math.sin(elapsed * 9.5 + i * 1.8);
        hop =
          gatherT < 0.99
            ? Math.abs(Math.sin(elapsed * 16 + i)) * 0.08
            : Math.abs(Math.sin(talkPhase * 0.5)) * 0.035;

        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.12, 0, Math.sin(elapsed * 6 + i) * 0.05);
        elf.leftLegPivot.rotation.x = gatherT < 0.99 ? gesture * 0.5 : 0;
        elf.rightLegPivot.rotation.x = gatherT < 0.99 ? -gesture * 0.5 : 0;
        elf.leftKneePivot.rotation.x = gatherT < 0.99 ? Math.max(0, -gesture) * 0.45 : 0;
        elf.rightKneePivot.rotation.x = gatherT < 0.99 ? Math.max(0, gesture) * 0.45 : 0;
        elf.leftArmPivot.rotation.set(-0.85 + gesture * 0.38, 0.25, 0.35);
        elf.rightArmPivot.rotation.set(-0.9 - gesture * 0.38, -0.25, -0.35);
        elf.leftElbowPivot.rotation.x = -0.68 - gesture * 0.22;
        elf.rightElbowPivot.rotation.x = -0.68 + gesture * 0.22;
        elf.headPivot.rotation.set(nod, Math.sin(elapsed * 5 + i) * 0.2, Math.cos(elapsed * 4.5 + i) * 0.1);
        bubble = i === 0 || i === 1 ? 'chatter' : 'none';
        mood = p > 0.88 && i === 0 ? 'confused' : 'talking';
      }

      const safePt = clampOutsideCircle(x, z, crashX, crashZ, WHEEL_CRASH_CLEAR_RADIUS);
      const floorY = getStageFloorY(safePt[0], safePt[1]);
      this.applyPose(elf, safePt[0], floorY + hop, safePt[1], rotY, instant, dt);
      this.updateFacialActing(elf, mood, dt, elapsed, i);
      this.updateHatSpring(elf, dt, elapsed, i);
      this.setElfBubble(elf, bubble, dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 3 (NEW - 27.0s): Helpdesk Phone Call!
   * - dial (0..ELF_CALL_DIAL_END): Chef taps numbers on glowing ElfPhone
   * - ring (ELF_CALL_DIAL_END..ELF_CALL_RING_END): Raises phone to ear, bounces to iPhone ringtone
   * - talk (ELF_CALL_RING_END..ELF_CALL_TALK_END): ~19.2s lively elf-brabbel phone consultation
   * - eureka (ELF_CALL_TALK_END..1.0): Hangs up, reveals wrench, jumps with lightbulb!
   */
  private updateElfCall(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    crashX: number,
    crashZ: number,
    instant: boolean
  ): void {
    const huddleCx = crashX - dir * 3.35;
    const huddleCz = crashZ + 2.65;
    const baseSpots: Array<[number, number]> = [
      clampOutsideCircle(huddleCx, huddleCz - 0.25, crashX, crashZ, 3.85),
      clampOutsideCircle(huddleCx - dir * 0.88, huddleCz + 0.34, crashX, crashZ, 3.95),
      clampOutsideCircle(huddleCx + dir * 0.94, huddleCz + 0.24, crashX, crashZ, 3.88),
    ];

    const isDial = p < ELF_CALL_DIAL_END;
    const isRing = p >= ELF_CALL_DIAL_END && p < ELF_CALL_RING_END;
    const isTalk = p >= ELF_CALL_RING_END && p < ELF_CALL_TALK_END;
    const isEureka = p >= ELF_CALL_TALK_END;

    // Approximate active conversation speaker window inside the ~19.2s call (0..1 normalized talkT)
    const talkT = isTalk
      ? clamp01((p - ELF_CALL_RING_END) / (ELF_CALL_TALK_END - ELF_CALL_RING_END))
      : 0;
    const talkSec = talkT * 19.2;
    const chefSpeaking =
      (talkSec >= 1.72 && talkSec < 3.65) ||
      (talkSec >= 5.75 && talkSec < 7.45) ||
      (talkSec >= 15.15 && talkSec < 16.55) ||
      (talkSec >= 18.0 && talkSec <= 19.2);
    const inspectorSpeaking = talkSec >= 7.62 && talkSec < 8.65;
    const helperSpeaking = talkSec >= 11.65 && talkSec < 12.6;

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      const showPhone = elf.role === 'chef' && !isEureka;
      this.setPropsVisibility(elf, true, showPhone);

      let x = baseSpots[i][0];
      let z = baseSpots[i][1];
      let hop = 0;
      let rotY = this.angleToward(x, z, huddleCx - dir * 1.45, huddleCz + 3.65);
      let mood: FacialMood = 'curious';
      let bubble: BubbleKind = 'none';

      if (elf.role === 'chef') {
        if (isDial) {
          // Holding phone in front of chest & tapping keypad with left gloved hand
          const tap = Math.sin(elapsed * 22);
          elf.bodyPivot.position.y = 0;
          elf.bodyPivot.rotation.set(0.14, 0, 0);
          elf.rightArmPivot.rotation.set(-1.18, -0.22, -0.18);
          elf.rightElbowPivot.rotation.x = -0.68;
          elf.leftArmPivot.rotation.set(-1.12 + tap * 0.14, 0.34, 0.18);
          elf.leftElbowPivot.rotation.x = -0.78 - tap * 0.12;
          elf.headPivot.rotation.set(0.18, 0, 0);
          elf.leftLegPivot.rotation.x = 0;
          elf.rightLegPivot.rotation.x = 0;
          elf.leftKneePivot.rotation.x = 0;
          elf.rightKneePivot.rotation.x = 0;
          mood = 'focused';
          bubble = 'phone';
        } else if (isRing) {
          // Holding ElfPhone against right ear, bouncing impatiently to the iPhone marimba ringtone!
          const bounce = Math.abs(Math.sin(elapsed * 9.5));
          hop = bounce * 0.08;
          elf.bodyPivot.position.y = 0;
          elf.bodyPivot.rotation.set(-0.04, 0, Math.sin(elapsed * 5.2) * 0.08);
          elf.rightArmPivot.rotation.set(-2.35, -0.35, -0.32);
          elf.rightElbowPivot.rotation.x = -0.95;
          elf.leftArmPivot.rotation.set(-0.42, 0.1, 0.42);
          elf.leftElbowPivot.rotation.x = -0.58;
          elf.headPivot.rotation.set(-0.05, Math.sin(elapsed * 3.8) * 0.16, 0.18);
          elf.leftLegPivot.rotation.x = 0;
          elf.rightLegPivot.rotation.x = 0;
          elf.leftKneePivot.rotation.x = 0;
          elf.rightKneePivot.rotation.x = 0;
          mood = 'curious';
          bubble = 'phone';
        } else if (isTalk) {
          // Gentle pacing strictly outside wheel rim while holding phone to ear!
          const paceOffset = Math.sin(talkT * Math.PI * 3.2) * 0.28;
          const paced = clampOutsideCircle(
            baseSpots[0][0] - dir * paceOffset * 0.65,
            baseSpots[0][1] + Math.cos(talkT * Math.PI * 3.2) * 0.18,
            crashX,
            crashZ,
            3.62
          );
          x = paced[0];
          z = paced[1];
          rotY = this.angleToward(
            x,
            z,
            huddleCx - dir * 1.45 + Math.sin(talkT * 5) * 0.5,
            huddleCz + 3.65
          );
          const stride = Math.sin(elapsed * 6.5) * 0.28;
          hop = Math.abs(stride) * 0.04;
          const gesture = Math.sin(elapsed * 10.5);

          elf.bodyPivot.position.y = 0;
          elf.bodyPivot.rotation.set(0.06, 0, Math.sin(elapsed * 3.5) * 0.06);
          elf.rightArmPivot.rotation.set(-2.35, -0.35, -0.32);
          elf.rightElbowPivot.rotation.x = -0.95;
          elf.leftArmPivot.rotation.set(
            chefSpeaking ? -1.05 + gesture * 0.35 : -0.45,
            0.25,
            0.35
          );
          elf.leftElbowPivot.rotation.x = chefSpeaking ? -0.65 - gesture * 0.25 : -0.5;
          elf.headPivot.rotation.set(
            chefSpeaking ? Math.sin(elapsed * 12) * 0.12 : Math.sin(elapsed * 4.5) * 0.14,
            Math.sin(elapsed * 2.8) * 0.14,
            0.16
          );
          elf.leftLegPivot.rotation.x = stride;
          elf.rightLegPivot.rotation.x = -stride;
          elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.35;
          elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.35;
          mood = chefSpeaking ? 'talking' : talkSec > 16.5 ? 'happy' : 'curious';
          bubble = 'phone';
        } else {
          // Hang-up + EUREKA lightbulb! Wrench pops back out!
          const eurekaT = clamp01((p - ELF_CALL_TALK_END) / (1 - ELF_CALL_TALK_END));
          hop = Math.sin(clamp01(eurekaT * 2.2) * Math.PI) * 0.28;
          elf.bodyPivot.position.y = 0;
          elf.bodyPivot.rotation.set(-0.08, 0, 0);
          elf.rightArmPivot.rotation.set(-2.55, 0, -0.28);
          elf.rightElbowPivot.rotation.x = -0.18;
          elf.leftArmPivot.rotation.set(-1.35, 0, 0.45);
          elf.leftElbowPivot.rotation.x = -0.45;
          elf.headPivot.rotation.set(-0.1, 0, 0);
          elf.leftLegPivot.rotation.x = 0;
          elf.rightLegPivot.rotation.x = 0;
          elf.leftKneePivot.rotation.x = 0;
          elf.rightKneePivot.rotation.x = 0;
          mood = 'eureka';
          bubble = 'lightbulb';
        }
      } else if (elf.role === 'inspector') {
        rotY = this.angleToward(x, z, huddleCx - dir * 0.35, huddleCz + 2.8);
        if (isEureka) {
          hop = Math.abs(Math.sin(elapsed * 11 + i)) * 0.14;
          elf.leftArmPivot.rotation.set(-2.05 + Math.sin(elapsed * 12) * 0.22, 0, 0.42);
          elf.rightArmPivot.rotation.set(-2.05 - Math.sin(elapsed * 12) * 0.22, 0, -0.42);
          elf.leftElbowPivot.rotation.x = -0.3;
          elf.rightElbowPivot.rotation.x = -0.3;
          elf.bodyPivot.rotation.set(0.02, 0, 0);
          elf.headPivot.rotation.set(Math.sin(elapsed * 14) * 0.16, 0, 0);
          mood = 'happy';
          bubble = 'none';
        } else {
          // Leaning in attentively checking clipboard notes while helpdesk talks!
          const nod = Math.sin(elapsed * 4.8 + 1.0) * 0.14;
          elf.bodyPivot.rotation.set(0.14, 0, -dir * 0.08);
          elf.leftArmPivot.rotation.set(-0.92, 0.28, 0.22);
          elf.leftElbowPivot.rotation.x = -0.68;
          elf.rightArmPivot.rotation.set(
            inspectorSpeaking ? -1.15 + Math.sin(elapsed * 14) * 0.2 : -0.62,
            -0.18,
            -0.18
          );
          elf.rightElbowPivot.rotation.x = -0.58;
          elf.headPivot.rotation.set(nod, Math.sin(elapsed * 3.1) * 0.18, 0.08);
          mood = inspectorSpeaking ? 'talking' : isDial ? 'curious' : 'confused';
          bubble = inspectorSpeaking ? 'chatter' : 'none';
        }
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        elf.bodyPivot.position.y = 0;
      } else {
        // Helper-Elf: eagerly listening, pointing at the fallen wheel, asking about the mallet!
        rotY = this.angleToward(x, z, huddleCx - dir * 0.65, huddleCz + 3.0);
        if (isEureka) {
          hop = Math.abs(Math.sin(elapsed * 11 + i)) * 0.16;
          elf.leftArmPivot.rotation.set(-2.05 - Math.sin(elapsed * 12) * 0.22, 0, 0.42);
          elf.rightArmPivot.rotation.set(-2.05 + Math.sin(elapsed * 12) * 0.22, 0, -0.42);
          elf.leftElbowPivot.rotation.x = -0.3;
          elf.rightElbowPivot.rotation.x = -0.3;
          elf.bodyPivot.rotation.set(0.02, 0, 0);
          elf.headPivot.rotation.set(Math.sin(elapsed * 14) * 0.16, 0, 0);
          mood = 'happy';
          bubble = 'none';
        } else {
          const swing = helperSpeaking ? Math.sin(elapsed * 13) * 0.3 : 0;
          elf.bodyPivot.rotation.set(0.1, 0, dir * 0.08);
          elf.leftArmPivot.rotation.set(-1.35 + Math.sin(elapsed * 3.5) * 0.1, 0.15, 0.35);
          elf.leftElbowPivot.rotation.x = -0.95;
          elf.rightArmPivot.rotation.set(-0.85 + swing, -0.15, -0.22);
          elf.rightElbowPivot.rotation.x = -0.5;
          elf.headPivot.rotation.set(Math.sin(elapsed * 4.2 + 2) * 0.12, Math.sin(elapsed * 3.6) * 0.2, -0.1);
          mood = helperSpeaking ? 'talking' : 'curious';
          bubble = helperSpeaking ? 'chatter' : 'none';
        }
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        elf.bodyPivot.position.y = 0;
      }

      const safePt = clampOutsideCircle(x, z, crashX, crashZ, WHEEL_CRASH_CLEAR_RADIUS);
      const floorY = getStageFloorY(safePt[0], safePt[1]);
      this.applyPose(elf, safePt[0], floorY + hop, safePt[1], rotY, instant, dt);
      this.updateFacialActing(elf, mood, dt, elapsed, i);
      this.updateHatSpring(elf, dt, elapsed, i);
      this.setElfBubble(elf, bubble, dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 4 (EXTENDED 10.0s): 3 distinct repair acts around the outer perimeter arc (r = 3.46m).
   * Elves NEVER step inside the wheel and smoothly arc around the rim between acts,
   * synchronized with all 10 mallet/wrench strikes in ELF_REPAIR_HIT_PROGRESS!
   */
  private updateElfRepair(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    crashX: number,
    crashZ: number,
    instant: boolean
  ): void {
    const rimR = WHEEL_CRASH_CLEAR_RADIUS + 0.04; // 3.46m strictly outside outer rim
    const toArcPt = (deg: number, r = rimR): [number, number] => {
      const a = THREE.MathUtils.degToRad(deg);
      return [crashX - dir * Math.cos(a) * r, crashZ + Math.sin(a) * r];
    };

    // 3 act sector angles (deg on inner-front arc so side-front 3/4 camera reads ALL faces & tools!)
    const actDegs: Array<[number, number, number]> = [
      [12, 36, 62], // Act R1 (0.00..0.34): initial rim hammering & wrench loosening
      [22, 48, 72], // Act R2 (0.34..0.68): elves arc sideways to next rim section & confer
      [14, 40, 66], // Act R3 (0.68..1.00): final rapid tightening & quality sign-off!
    ];

    let sectorDegs: [number, number, number] = actDegs[0];
    let isWalkingArc = false;
    if (p < 0.28) {
      sectorDegs = actDegs[0];
    } else if (p < 0.36) {
      const t = easeInOutQuad((p - 0.28) / 0.08);
      sectorDegs = [
        THREE.MathUtils.lerp(actDegs[0][0], actDegs[1][0], t),
        THREE.MathUtils.lerp(actDegs[0][1], actDegs[1][1], t),
        THREE.MathUtils.lerp(actDegs[0][2], actDegs[1][2], t),
      ];
      isWalkingArc = true;
    } else if (p < 0.63) {
      sectorDegs = actDegs[1];
    } else if (p < 0.71) {
      const t = easeInOutQuad((p - 0.63) / 0.08);
      sectorDegs = [
        THREE.MathUtils.lerp(actDegs[1][0], actDegs[2][0], t),
        THREE.MathUtils.lerp(actDegs[1][1], actDegs[2][1], t),
        THREE.MathUtils.lerp(actDegs[1][2], actDegs[2][2], t),
      ];
      isWalkingArc = true;
    } else {
      sectorDegs = actDegs[2];
    }

    // Exact mallet swing curve synchronized to all 10 hits in SpinChoreographer
    let hammerArmX = -1.1;
    let hammerElbowX = -0.55;
    let hammerBodyPitch = 0.1;
    let hammerHop = 0;
    for (const ht of ELF_REPAIR_HIT_PROGRESS) {
      const dist = p - ht;
      if (dist >= -0.045 && dist <= 0.032) {
        if (dist < 0) {
          const w = 1 + dist / 0.045;
          const wind = Math.sin(w * Math.PI * 0.85);
          hammerArmX = -1.1 - wind * 1.65;
          hammerElbowX = -0.55 - wind * 0.45;
          hammerBodyPitch = -0.12 * wind;
          hammerHop = wind * 0.08;
        } else {
          const strike = clamp01(dist / 0.015);
          const rebound = clamp01((dist - 0.015) / 0.017);
          hammerArmX = THREE.MathUtils.lerp(-2.5, -0.35, strike) - rebound * 0.6;
          hammerElbowX = THREE.MathUtils.lerp(-0.9, -0.15, strike) - rebound * 0.3;
          hammerBodyPitch = THREE.MathUtils.lerp(0.0, 0.32, strike) - rebound * 0.16;
        }
        break;
      }
    }

    const order: ElfRole[] = ['chef', 'inspector', 'helper'];
    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true, false);

      const degIdx = order.indexOf(elf.role);
      const deg = sectorDegs[degIdx >= 0 ? degIdx : i];
      const pt = toArcPt(deg, rimR + (elf.role === 'inspector' ? 0.14 : 0));
      const x = pt[0];
      const z = pt[1];
      // Cheat stance open toward camera side while aiming tools cleanly at wheel rim
      const rotY =
        elf.role === 'inspector'
          ? this.angleToward(x, z, crashX - dir * 2.2, crashZ + 3.4)
          : elf.role === 'helper'
            ? this.angleToward(x, z, crashX - dir * 1.1, crashZ + 2.6)
            : this.angleToward(x, z, crashX - dir * 0.65, crashZ + 1.85);
      const floorY = getStageFloorY(x, z);
      let hop = 0;
      let bubble: BubbleKind = 'none';
      let mood: FacialMood = 'focused';

      if (isWalkingArc) {
        const stride = Math.sin(elapsed * 16 + i * 1.9);
        hop = Math.abs(stride) * 0.1;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.16, 0, Math.sin(elapsed * 8 + i) * 0.06);
        elf.leftLegPivot.rotation.x = stride * 0.72;
        elf.rightLegPivot.rotation.x = -stride * 0.72;
        elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.55;
        elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.55;
        elf.leftArmPivot.rotation.set(-0.6 - stride * 0.4, 0.1, 0.25);
        elf.rightArmPivot.rotation.set(-0.6 + stride * 0.4, -0.1, -0.25);
        elf.leftElbowPivot.rotation.x = -0.5;
        elf.rightElbowPivot.rotation.x = -0.5;
        elf.headPivot.rotation.set(0, 0, 0);
        mood = 'focused';
        bubble = 'none';
      } else if (elf.role === 'chef') {
        const crank = Math.sin(elapsed * 15);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.2 + crank * 0.07, 0, crank * 0.1);
        elf.rightArmPivot.rotation.set(-1.15 + crank * 0.58, -0.22, -0.22);
        elf.rightElbowPivot.rotation.x = -0.45 + crank * 0.18;
        elf.leftArmPivot.rotation.set(-0.98 - crank * 0.3, 0.22, 0.32);
        elf.leftElbowPivot.rotation.x = -0.58;
        elf.headPivot.rotation.set(-0.06, crank * 0.1, crank * 0.08);
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        bubble = 'repair';
        mood = 'focused';
      } else if (elf.role === 'helper') {
        hop = hammerHop;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(hammerBodyPitch, 0, 0);
        elf.rightArmPivot.rotation.set(hammerArmX, 0, -0.15);
        elf.rightElbowPivot.rotation.x = hammerElbowX;
        elf.leftArmPivot.rotation.set(-0.62, 0, 0.45);
        elf.leftElbowPivot.rotation.x = -0.55;
        elf.headPivot.rotation.set(hammerBodyPitch * 0.35, 0, 0);
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        bubble = p > 0.9 ? 'check' : 'none';
        mood = p > 0.9 ? 'happy' : 'focused';
      } else {
        const checkOsc = Math.sin(elapsed * 9);
        hop = Math.max(0, Math.sin(elapsed * 7.5)) * 0.045;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.08, 0, 0);
        elf.leftArmPivot.rotation.set(-0.82, 0.32, 0.22);
        elf.leftElbowPivot.rotation.x = -0.68;
        elf.rightArmPivot.rotation.set(-0.88 + checkOsc * 0.25, -0.22, -0.15);
        elf.rightElbowPivot.rotation.x = -0.55;
        elf.headPivot.rotation.set(Math.sin(elapsed * 10) * 0.16, 0.14, 0);
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        bubble = p > 0.34 && p < 0.46 ? 'chatter' : p > 0.88 ? 'check' : 'repair';
        mood = p > 0.88 ? 'happy' : 'talking';
      }

      const safePt = clampOutsideCircle(x, z, crashX, crashZ, WHEEL_CRASH_CLEAR_RADIUS);
      this.applyPose(elf, safePt[0], floorY + hop, safePt[1], rotY, instant, dt);
      this.updateFacialActing(elf, mood, dt, elapsed, i);
      this.updateHatSpring(elf, dt, elapsed, i);
      this.setElfBubble(elf, bubble, dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 5: Brace knees behind tilted footprint -> heave wheel upright -> synchronized waddle-march
   * back up the stage steps -> push locked onto stand (`KLIK!`) -> joyful victory leap!
   */
  private updateElfMount(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    derail: DerailTransform,
    wheelHubWorldPos: THREE.Vector3,
    instant: boolean
  ): void {
    const formationOffsetsX = [0.0, -1.16, 1.16];
    const formationOffsetsZ = [0.68, 0.56, 0.56];

    const cheerSpots: Array<[number, number]> = [
      [-2.35, 1.85],
      [-3.35, 1.35],
      [2.95, 1.65],
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      let mood: FacialMood = 'effort';

      if (p < 0.24) {
        this.setPropsVisibility(elf, false, false);
        const t = p / 0.24;
        const crouch = Math.sin(clamp01(t / 0.55) * Math.PI);
        const lift = smoothstep(0.32, 1.0, t);

        // Stay cleanly outside the wheel's live tilted footprint as it rises upright!
        const tiltClearZ = Math.max(
          formationOffsetsZ[i],
          WHEEL_RADIUS * Math.sin(Math.abs(derail.tiltX)) * 0.88 + 0.36
        );
        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + tiltClearZ;
        const floorY = getStageFloorY(x, z);
        const rotY = Math.PI;

        this.applyPose(elf, x, floorY, z, rotY, instant, dt);
        elf.bodyPivot.position.y = -crouch * 0.14;
        elf.bodyPivot.rotation.set(0.26 * (1 - lift) - 0.12 * lift, 0, 0);
        elf.leftLegPivot.rotation.x = -crouch * 0.52;
        elf.rightLegPivot.rotation.x = -crouch * 0.52;
        elf.leftKneePivot.rotation.x = crouch * 0.95;
        elf.rightKneePivot.rotation.x = crouch * 0.95;
        const armLift = THREE.MathUtils.lerp(-1.05, -2.72, lift);
        elf.leftArmPivot.rotation.set(armLift, 0, 0.22);
        elf.rightArmPivot.rotation.set(armLift, 0, -0.22);
        elf.leftElbowPivot.rotation.x = -0.35 * (1 - lift);
        elf.rightElbowPivot.rotation.x = -0.35 * (1 - lift);
        elf.headPivot.rotation.set(-0.28 * lift, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
        mood = 'effort';
      } else if (p < 0.84) {
        this.setPropsVisibility(elf, false, false);
        const marchP = (p - 0.24) / 0.6;
        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + formationOffsetsZ[i];
        const floorY = getStageFloorY(x, z);

        const travelAngle = Math.atan2(-dir * 0.85, -0.25);
        const stepWave = Math.sin(marchP * Math.PI * 16 + i * 0.55);
        const waddleHop = Math.abs(stepWave) * 0.1;

        this.applyPose(elf, x, floorY + waddleHop, z, travelAngle, instant, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(-0.08, 0, stepWave * 0.1);
        elf.leftLegPivot.rotation.x = stepWave * 0.72;
        elf.rightLegPivot.rotation.x = -stepWave * 0.72;
        elf.leftKneePivot.rotation.x = Math.max(0, -stepWave) * 0.55;
        elf.rightKneePivot.rotation.x = Math.max(0, stepWave) * 0.55;
        elf.leftArmPivot.rotation.set(-2.85, 0, 0.25);
        elf.rightArmPivot.rotation.set(-2.85, 0, -0.25);
        elf.leftElbowPivot.rotation.x = -0.12;
        elf.rightElbowPivot.rotation.x = -0.12;
        elf.headPivot.rotation.set(-0.2, 0, -stepWave * 0.08);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
        mood = 'effort';
      } else if (p < 0.94) {
        this.setPropsVisibility(elf, false, false);
        const pushT = (p - 0.84) / 0.1;
        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + formationOffsetsZ[i] + 0.08;
        const floorY = getStageFloorY(x, z);

        this.applyPose(elf, x, floorY, z, Math.PI, instant, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.22 * pushT, 0, 0);
        elf.leftLegPivot.rotation.x = -0.25;
        elf.rightLegPivot.rotation.x = 0.25;
        elf.leftKneePivot.rotation.x = 0.3;
        elf.rightKneePivot.rotation.x = 0.1;
        elf.leftArmPivot.rotation.set(-2.4 + pushT * 0.4, 0, 0.22);
        elf.rightArmPivot.rotation.set(-2.4 + pushT * 0.4, 0, -0.22);
        elf.leftElbowPivot.rotation.x = -0.15;
        elf.rightElbowPivot.rotation.x = -0.15;
        elf.headPivot.rotation.set(-0.24, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
        mood = 'effort';
      } else {
        this.setPropsVisibility(elf, true, false);
        const cheerT = clamp01((p - 0.94) / 0.06);
        const x = THREE.MathUtils.lerp(
          wheelHubWorldPos.x + formationOffsetsX[i],
          cheerSpots[i][0],
          easeInOutQuad(cheerT)
        );
        const z = THREE.MathUtils.lerp(
          wheelHubWorldPos.z + formationOffsetsZ[i],
          cheerSpots[i][1],
          easeInOutQuad(cheerT)
        );
        const floorY = getStageFloorY(x, z);
        const jump = Math.abs(Math.sin(elapsed * 10 + i * 1.1)) * 0.26;

        this.applyPose(elf, x, floorY + jump, z, 0, instant, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(-0.08, 0, Math.sin(elapsed * 10 + i) * 0.08);
        elf.leftLegPivot.rotation.x = -jump * 1.1;
        elf.rightLegPivot.rotation.x = -jump * 1.1;
        elf.leftKneePivot.rotation.x = jump * 1.4;
        elf.rightKneePivot.rotation.x = jump * 1.4;
        elf.leftArmPivot.rotation.set(-2.55, 0, 0.45 + Math.sin(elapsed * 16 + i) * 0.24);
        elf.rightArmPivot.rotation.set(-2.55, 0, -0.45 - Math.sin(elapsed * 16 + i) * 0.24);
        elf.leftElbowPivot.rotation.x = -0.22;
        elf.rightElbowPivot.rotation.x = -0.22;
        elf.headPivot.rotation.set(-0.1, 0, 0);
        this.setElfBubble(elf, 'check', dt, elapsed, i, instant);
        mood = 'happy';
      }

      this.updateFacialActing(elf, mood, dt, elapsed, i);
      this.updateHatSpring(elf, dt, elapsed, i);
    }
  }

  /**
   * Stage 6 (`respin_ready`): Proud cheerful wave flanking the repaired wheel
   * for ~1.15s, then happily scurry WIDE AROUND the mounted wheel/stand behind the trees!
   */
  private updateRespinReadyExit(dt: number, elapsed: number): void {
    const wasHidden = !this.group.visible;
    const firstFrame = this.respinExitTimer === 0;
    this.respinExitTimer += dt;
    this.group.visible = true;

    const waveDuration = 1.15;
    const totalDuration = 2.55;

    if (this.respinExitTimer >= totalDuration) {
      this.group.visible = false;
      this.isExiting = false;
      return;
    }

    const waveSpots: Array<[number, number]> = [
      [-2.35, 1.85],
      [-3.35, 1.35],
      [2.95, 1.65],
    ];
    // Wide clearance waypoints past |x| >= 4.15m so elves NEVER clip the mounted wheel/stand!
    const detourWaypoints: Array<[number, number]> = [
      [-4.15, 0.4],
      [-4.45, 0.2],
      [4.15, 0.4],
    ];
    const exitSpots: Array<[number, number]> = [
      [-5.6, -4.1],
      [-6.1, -4.3],
      [5.6, -4.1],
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true, false);

      if (this.respinExitTimer < waveDuration) {
        const x = waveSpots[i][0];
        const z = waveSpots[i][1];
        const floorY = getStageFloorY(x, z);
        const hop = Math.abs(Math.sin(elapsed * 8.5 + i * 1.4)) * 0.16;

        this.applyPose(elf, x, floorY + hop, z, 0, firstFrame && wasHidden, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(-0.04, 0, Math.sin(elapsed * 7 + i) * 0.06);
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.leftKneePivot.rotation.x = 0;
        elf.rightKneePivot.rotation.x = 0;
        elf.leftArmPivot.rotation.set(-2.45, 0, 0.42 + Math.sin(elapsed * 15 + i) * 0.32);
        elf.rightArmPivot.rotation.set(-2.45, 0, -0.42 - Math.sin(elapsed * 15 + i) * 0.32);
        elf.leftElbowPivot.rotation.x = -0.25;
        elf.rightElbowPivot.rotation.x = -0.25;
        elf.headPivot.rotation.set(-0.08, Math.sin(elapsed * 4 + i) * 0.15, 0);
        this.setElfBubble(elf, 'check', dt, elapsed, i, firstFrame && wasHidden);
        this.updateFacialActing(elf, 'happy', dt, elapsed, i);
      } else {
        const exitT = clamp01(
          (this.respinExitTimer - waveDuration) / (totalDuration - waveDuration)
        );
        let x: number;
        let z: number;
        let rotY: number;
        if (exitT < 0.42) {
          const s = easeInOutQuad(exitT / 0.42);
          x = THREE.MathUtils.lerp(waveSpots[i][0], detourWaypoints[i][0], s);
          z = THREE.MathUtils.lerp(waveSpots[i][1], detourWaypoints[i][1], s);
          rotY = this.angleToward(
            waveSpots[i][0],
            waveSpots[i][1],
            detourWaypoints[i][0],
            detourWaypoints[i][1]
          );
        } else {
          const s = easeInOutQuad((exitT - 0.42) / 0.58);
          x = THREE.MathUtils.lerp(detourWaypoints[i][0], exitSpots[i][0], s);
          z = THREE.MathUtils.lerp(detourWaypoints[i][1], exitSpots[i][1], s);
          rotY = this.angleToward(
            detourWaypoints[i][0],
            detourWaypoints[i][1],
            exitSpots[i][0],
            exitSpots[i][1]
          );
        }
        const floorY = getStageFloorY(x, z);

        const stride = Math.sin(elapsed * 18 + i * 2.0);
        const hop = Math.abs(stride) * 0.15;

        this.applyPose(elf, x, floorY + hop, z, rotY, false, dt);
        const fadeScale = 1 - smoothstep(0.76, 1.0, exitT);
        elf.root.scale.setScalar(Math.max(0.001, fadeScale));

        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.2, 0, 0);
        elf.leftLegPivot.rotation.x = stride * 0.85;
        elf.rightLegPivot.rotation.x = -stride * 0.85;
        elf.leftKneePivot.rotation.x = Math.max(0, -stride) * 0.65;
        elf.rightKneePivot.rotation.x = Math.max(0, stride) * 0.65;
        elf.leftArmPivot.rotation.set(-stride * 0.7, 0, 0.25);
        elf.rightArmPivot.rotation.set(stride * 0.7, 0, -0.25);
        elf.leftElbowPivot.rotation.x = -0.45;
        elf.rightElbowPivot.rotation.x = -0.45;
        elf.headPivot.rotation.set(0, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
        this.updateFacialActing(elf, 'happy', dt, elapsed, i);
      }

      this.updateHatSpring(elf, dt, elapsed, i);
    }
  }

  public reset(): void {
    this.group.visible = false;
    this.lastStage = 'none';
    this.lastProgress = 0;
    this.isExiting = false;
    this.respinExitTimer = 0;
    for (const elf of this.elves) {
      elf.bubbleKind = 'none';
      elf.bubbleScale = 0;
      elf.bubbleSprite.visible = false;
      if (elf.phoneProp) elf.phoneProp.visible = false;
      if (elf.propRight) elf.propRight.visible = true;
      if (elf.propLeft) elf.propLeft.visible = true;
      elf.hatTipVelZ = 0;
      elf.hatTipAngleZ = 0;
      elf.root.scale.setScalar(1);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
