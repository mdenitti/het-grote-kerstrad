import * as THREE from 'three';
import type { FireworksCallbacks } from '../types';

type FireworkStyle = 'willow' | 'chrysanthemum' | 'doubleRing' | 'glitterCrackle';

const MAX_PARTICLES = 4800;
const MAX_ROCKETS = 24;
const MAX_CONFETTI = 600;
const FLASH_LIGHT_COUNT = 3;

interface RisingRocket {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  targetY: number;
  age: number;
  maxAge: number;
  style: FireworkStyle;
  primaryColor: THREE.Color;
  secondaryColor: THREE.Color;
  trailTimer: number;
}

interface FlashLightSlot {
  light: THREE.PointLight;
  intensity: number;
}

interface ConfettiPiece {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  age: number;
  maxAge: number;
  flutterFreq: number;
  flutterPhase: number;
  flutterAmp: number;
  scale: number;
}

const FIREWORK_PALETTES: ReadonlyArray<[number, number]> = [
  [0xffd56b, 0xfff3cc], // Champagne Gold & Ivory
  [0xff3355, 0xffd26a], // Festive Crimson & Gold
  [0x26e28a, 0xfff1b8], // Emerald & Warm Gold
  [0x4ea8ff, 0xe8f4ff], // Frost Sapphire & Silver
  [0xff6240, 0xffe07d], // Warm Ruby Amber & Gold
  [0xd67bff, 0xfff0c9], // Winter Plum & Champagne
];

const CONFETTI_COLORS = [
  0xffd66b,
  0xd9263c,
  0x1fa365,
  0xf2f4f8,
  0xe8a838,
  0xb52b54,
];

function createStarGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    ctx.clearRect(0, 0, size, size);

    // Soft radial luminous glow
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.16, 'rgba(255, 250, 232, 0.92)');
    grad.addColorStop(0.42, 'rgba(255, 235, 190, 0.36)');
    grad.addColorStop(0.75, 'rgba(255, 210, 140, 0.08)');
    grad.addColorStop(1.0, 'rgba(255, 200, 120, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Crisp subtle 4-point star flare
    ctx.save();
    ctx.translate(half, half);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      ctx.rotate(Math.PI * 0.5);
      const flare = ctx.createLinearGradient(-half * 0.85, 0, half * 0.85, 0);
      flare.addColorStop(0, 'rgba(255, 255, 255, 0)');
      flare.addColorStop(0.5, 'rgba(255, 252, 240, 0.65)');
      flare.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = flare;
      ctx.fillRect(-half * 0.85, -2.4, half * 1.7, 4.8);
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

const PARTICLE_VERT = `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;

varying vec3 vColor;
varying float vAlpha;

uniform float uPixelRatio;

void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mvPosition.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (290.0 / dist), 1.5, 118.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PARTICLE_FRAG = `
uniform sampler2D uTexture;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 tex = texture2D(uTexture, gl_PointCoord);
  float alpha = tex.a * vAlpha;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(vColor * tex.rgb * 1.45, alpha);
}
`;

export class SpecialEffects {
  readonly group = new THREE.Group();

  private callbacks: FireworksCallbacks;

  // Pooled GPU particle system (shared by fireworks rockets, shells, trails & flapper sparks)
  private readonly particlePositions = new Float32Array(MAX_PARTICLES * 3);
  private readonly particleColors = new Float32Array(MAX_PARTICLES * 3);
  private readonly particleSizes = new Float32Array(MAX_PARTICLES);
  private readonly particleAlphas = new Float32Array(MAX_PARTICLES);

  private readonly pVelX = new Float32Array(MAX_PARTICLES);
  private readonly pVelY = new Float32Array(MAX_PARTICLES);
  private readonly pVelZ = new Float32Array(MAX_PARTICLES);
  private readonly pAge = new Float32Array(MAX_PARTICLES);
  private readonly pMaxAge = new Float32Array(MAX_PARTICLES);
  private readonly pGravity = new Float32Array(MAX_PARTICLES);
  private readonly pDrag = new Float32Array(MAX_PARTICLES);
  private readonly pBaseSize = new Float32Array(MAX_PARTICLES);
  private readonly pTwinkleFreq = new Float32Array(MAX_PARTICLES);
  private readonly pTwinklePhase = new Float32Array(MAX_PARTICLES);
  private readonly pTrailRate = new Float32Array(MAX_PARTICLES);
  private readonly pActive = new Uint8Array(MAX_PARTICLES);
  private particleCursor = 0;

  private readonly particleGeometry: THREE.BufferGeometry;
  private readonly particleMaterial: THREE.ShaderMaterial;
  private readonly particlePoints: THREE.Points;
  private readonly glowTexture: THREE.CanvasTexture;

  // Rising rockets
  private readonly rockets: RisingRocket[] = [];

  // Dynamic sky illumination point lights
  private readonly flashLights: FlashLightSlot[] = [];

  // Multi-wave fireworks show scheduler
  private showActive = false;
  private showTimeLeft = 0;
  private showNextBurstTimer = 0;
  private showFinaleFired = false;

  // 3D festive confetti instanced mesh
  private readonly confettiGeometry: THREE.PlaneGeometry;
  private readonly confettiMaterial: THREE.MeshStandardMaterial;
  private readonly confettiMesh: THREE.InstancedMesh;
  private readonly confettiPieces: ConfettiPiece[] = [];
  private confettiCursor = 0;
  private readonly dummyObj = new THREE.Object3D();

  // Temp colors and vectors (zero per-frame allocations)
  private readonly tmpColor = new THREE.Color();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();

  constructor(callbacks: FireworksCallbacks = {}) {
    this.callbacks = callbacks;
    this.group.name = 'SpecialEffectsGroup';

    this.glowTexture = createStarGlowTexture();

    // Setup GPU Points particle system
    this.particleGeometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.particlePositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.particleColors, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(this.particleSizes, 1);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(this.particleAlphas, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);

    this.particleGeometry.setAttribute('position', posAttr);
    this.particleGeometry.setAttribute('aColor', colAttr);
    this.particleGeometry.setAttribute('aSize', sizeAttr);
    this.particleGeometry.setAttribute('aAlpha', alphaAttr);

    this.particleMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: this.glowTexture },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.particlePoints = new THREE.Points(this.particleGeometry, this.particleMaterial);
    this.particlePoints.frustumCulled = false;
    this.group.add(this.particlePoints);

    // Setup rising rocket pool
    for (let i = 0; i < MAX_ROCKETS; i++) {
      this.rockets.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        targetY: 8,
        age: 0,
        maxAge: 1.2,
        style: 'chrysanthemum',
        primaryColor: new THREE.Color(0xffd56b),
        secondaryColor: new THREE.Color(0xfff4d0),
        trailTimer: 0,
      });
    }

    // Setup dynamic burst illumination lights
    for (let i = 0; i < FLASH_LIGHT_COUNT; i++) {
      const light = new THREE.PointLight(0xffd56b, 0, 32, 1.5);
      light.position.set(0, 8, -5);
      this.group.add(light);
      this.flashLights.push({ light, intensity: 0 });
    }

    // Setup 3D metallic confetti instanced mesh
    this.confettiGeometry = new THREE.PlaneGeometry(0.115, 0.056);
    this.confettiMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0.68,
      roughness: 0.24,
      side: THREE.DoubleSide,
    });
    this.confettiMesh = new THREE.InstancedMesh(
      this.confettiGeometry,
      this.confettiMaterial,
      MAX_CONFETTI
    );
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < MAX_CONFETTI; i++) {
      this.confettiMesh.setMatrixAt(i, this.dummyObj.matrix);
      this.tmpColor.setHex(CONFETTI_COLORS[i % CONFETTI_COLORS.length]);
      this.confettiMesh.setColorAt(i, this.tmpColor);
      this.confettiPieces.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        age: 0,
        maxAge: 4,
        flutterFreq: 3,
        flutterPhase: 0,
        flutterAmp: 0.5,
        scale: 1,
      });
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    if (this.confettiMesh.instanceColor) {
      this.confettiMesh.instanceColor.needsUpdate = true;
    }
    this.group.add(this.confettiMesh);
  }

  setCallbacks(callbacks: FireworksCallbacks): void {
    this.callbacks = callbacks;
  }

  /**
   * Starts a dramatic multi-wave 3D fireworks show with opening salvo, sustained waves,
   * and a grand fan finale.
   */
  startFireworksShow(durationSec = 10.5): void {
    this.showActive = true;
    this.showTimeLeft = Math.max(2.0, durationSec);
    this.showNextBurstTimer = 0.55;
    this.showFinaleFired = false;

    // Immediate celebratory 5-rocket opening salvo across the winter sky
    this.launchSalvo(5);
  }

  stopFireworks(): void {
    this.showActive = false;
    this.showTimeLeft = 0;
  }

  /**
   * Launches a fan salvo of rockets distributed cleanly across the stage backdrop.
   */
  launchSalvo(count = 5): void {
    const safeCount = Math.max(1, Math.min(8, count));
    const styles: FireworkStyle[] = [
      'willow',
      'chrysanthemum',
      'doubleRing',
      'glitterCrackle',
    ];
    for (let i = 0; i < safeCount; i++) {
      const spread = safeCount === 1 ? 0 : (i / (safeCount - 1)) * 2 - 1;
      const originX = spread * 5.6 + (Math.random() - 0.5) * 0.6;
      const style = styles[(i + Math.floor(Math.random() * styles.length)) % styles.length];
      this.launchFirework(originX, style);
    }
  }

  /**
   * Launches a single physical rising firework rocket from a rear stage launcher.
   */
  launchFirework(originX?: number, forcedStyle?: FireworkStyle): void {
    const rocket = this.rockets.find((r) => !r.active);
    if (!rocket) {
      return;
    }

    const x = originX !== undefined ? originX : (Math.random() * 2 - 1) * 5.8;
    const z = -3.0 - Math.random() * 3.4;
    const targetY = 6.0 + Math.random() * 3.6;
    const flightDuration = 0.54 + Math.random() * 0.3;
    const gravity = 4.6;
    const vy = (targetY - 0.5 + 0.5 * gravity * flightDuration * flightDuration) / flightDuration;

    const palette =
      FIREWORK_PALETTES[Math.floor(Math.random() * FIREWORK_PALETTES.length)];
    const styles: FireworkStyle[] = [
      'willow',
      'chrysanthemum',
      'doubleRing',
      'glitterCrackle',
    ];
    const style = forcedStyle ?? styles[Math.floor(Math.random() * styles.length)];

    rocket.active = true;
    rocket.pos.set(x, 0.5, z);
    rocket.vel.set((Math.random() - 0.5) * 1.6, vy, (Math.random() - 0.5) * 0.8);
    rocket.targetY = targetY;
    rocket.age = 0;
    rocket.maxAge = flightDuration;
    rocket.style = style;
    rocket.primaryColor.setHex(palette[0]);
    rocket.secondaryColor.setHex(palette[1]);
    rocket.trailTimer = 0;

    this.callbacks.onRocketLaunch?.();
  }

  /**
   * Emits hot golden impact sparks tangentially when a brass peg smacks the 12 o'clock flapper.
   */
  emitPegSparks(worldPos: THREE.Vector3, intensity = 1): void {
    const clamped = Math.max(0.2, Math.min(2.0, intensity));
    const count = Math.round(7 + clamped * 11);

    for (let i = 0; i < count; i++) {
      // Spray mostly right & slightly up/down tangentially with clockwise rim motion
      const vx = (1.1 + Math.random() * 2.8) * clamped;
      const vy = (-0.5 + Math.random() * 2.1) * clamped;
      const vz = (0.3 + Math.random() * 1.4) * clamped;

      const hotMix = Math.random();
      this.tmpColor.setRGB(
        1.0,
        0.78 + hotMix * 0.22,
        0.22 + hotMix * 0.62
      );

      this.spawnParticle(
        worldPos.x + (Math.random() - 0.5) * 0.04,
        worldPos.y + (Math.random() - 0.5) * 0.04,
        worldPos.z + (Math.random() - 0.5) * 0.04,
        vx,
        vy,
        vz,
        this.tmpColor,
        0.16 + Math.random() * 0.14,
        0.24 + Math.random() * 0.3,
        6.8,
        1.6,
        0,
        0
      );
    }
  }

  /**
   * Emits hot orange-gold metallic sparks spraying radially from a failing axle or stage bounce.
   */
  emitDerailSparks(worldPos: THREE.Vector3, intensity = 1): void {
    const clamped = Math.max(0.25, Math.min(2.0, intensity));
    const count = Math.round(14 + clamped * 24);

    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.25) * Math.PI * 0.65;
      const speed = (2.0 + Math.random() * 4.8) * clamped;
      const vx = Math.cos(theta) * Math.cos(phi) * speed;
      const vy = (Math.sin(phi) + 0.55) * speed;
      const vz = (Math.sin(theta) * Math.cos(phi) + 0.35) * speed;

      const heat = Math.random();
      this.tmpColor.setRGB(
        1.0,
        0.46 + heat * 0.44,
        0.08 + heat * heat * 0.38
      );

      this.spawnParticle(
        worldPos.x + (Math.random() - 0.5) * 0.24,
        worldPos.y + (Math.random() - 0.5) * 0.24,
        worldPos.z + (Math.random() - 0.5) * 0.24,
        vx,
        vy,
        vz,
        this.tmpColor,
        0.26 + Math.random() * 0.22,
        0.32 + Math.random() * 0.42,
        7.8,
        1.35,
        12,
        0
      );
    }
  }

  /**
   * Emits a snowy powder puff + tumbling golden rim sparks when the runaway wheel crashes.
   */
  emitCrashBurst(worldPos: THREE.Vector3): void {
    // 1. Billowing ice-white & frost-blue snow cloud puff at stage edge
    const snowCount = 48;
    for (let i = 0; i < snowCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const horiz = 1.4 + Math.random() * 3.8;
      const up = 0.9 + Math.random() * 3.1;
      const cool = Math.random();
      this.tmpColor.setRGB(
        0.78 + cool * 0.2,
        0.88 + cool * 0.12,
        1.0
      );

      this.spawnParticle(
        worldPos.x + (Math.random() - 0.5) * 1.4,
        Math.max(0.18, worldPos.y - 0.6 + Math.random() * 0.8),
        worldPos.z + (Math.random() - 0.5) * 1.2,
        Math.cos(angle) * horiz,
        up,
        Math.sin(angle) * horiz,
        this.tmpColor,
        0.65 + Math.random() * 0.65,
        0.75 + Math.random() * 0.75,
        1.9,
        2.3,
        0,
        0
      );
    }

    // 2. Tumbling golden & amber rim impact sparks
    const sparkCount = 40;
    for (let i = 0; i < sparkCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 2.2 + Math.random() * 4.5;
      const mix = Math.random();
      this.tmpColor.setRGB(1.0, 0.65 + mix * 0.3, 0.16 + mix * 0.32);

      this.spawnParticle(
        worldPos.x + (Math.random() - 0.5) * 0.8,
        Math.max(0.2, worldPos.y - 0.3 + Math.random() * 0.7),
        worldPos.z + (Math.random() - 0.5) * 0.6,
        Math.cos(angle) * speed,
        1.6 + Math.random() * 3.6,
        Math.sin(angle) * speed,
        this.tmpColor,
        0.28 + Math.random() * 0.22,
        0.42 + Math.random() * 0.48,
        6.8,
        1.3,
        18,
        0
      );
    }
  }

  /**
   * Emits swirling golden & emerald Christmas magic stardust around the levitating wheel.
   */
  emitMagicRecoverySwirl(worldPos: THREE.Vector3): void {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 0.85 + Math.random() * 1.95;
      const px = worldPos.x + Math.cos(angle) * radius;
      const py = worldPos.y + (Math.random() - 0.5) * 1.6;
      const pz = worldPos.z + Math.sin(angle) * radius * 0.65;

      // Tangential swirl velocity + gentle upward levitation drift
      const swirlSpeed = 1.6 + Math.random() * 1.8;
      const vx = -Math.sin(angle) * swirlSpeed;
      const vy = 1.1 + Math.random() * 1.9;
      const vz = Math.cos(angle) * swirlSpeed * 0.6;

      if (i % 3 === 0) {
        // Festive emerald-mint magic sparkle
        this.tmpColor.setRGB(0.22, 0.96, 0.58);
      } else {
        // Champagne-gold Christmas stardust
        this.tmpColor.setRGB(1.0, 0.84 + Math.random() * 0.14, 0.38 + Math.random() * 0.28);
      }

      this.spawnParticle(
        px,
        py,
        pz,
        vx,
        vy,
        vz,
        this.tmpColor,
        0.3 + Math.random() * 0.24,
        0.55 + Math.random() * 0.52,
        -0.4,
        1.45,
        20 + Math.random() * 10,
        0
      );
    }
  }

  /**
   * Emits a joyful burst of golden & bright cyan workshop repair sparks and cartoon twinkle stars
   * whenever the Christmas elves hammer or crank the wrench on the wheel.
   */
  emitRepairSparks(worldPos: THREE.Vector3): void {
    const sparkCount = 26;
    for (let i = 0; i < sparkCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const upSpeed = 1.6 + Math.random() * 3.8;
      const radialSpeed = 1.4 + Math.random() * 3.4;
      const isCyan = i % 3 === 0;

      if (isCyan) {
        // Bright festive ice-cyan electric twinkle spark
        this.tmpColor.setRGB(0.48 + Math.random() * 0.32, 0.94 + Math.random() * 0.06, 1.0);
      } else {
        // Radiant champagne-gold hammer spark
        this.tmpColor.setRGB(1.0, 0.82 + Math.random() * 0.16, 0.22 + Math.random() * 0.38);
      }

      this.spawnParticle(
        worldPos.x + (Math.random() - 0.5) * 0.45,
        worldPos.y + (Math.random() - 0.5) * 0.35,
        worldPos.z + (Math.random() - 0.5) * 0.45,
        Math.cos(theta) * radialSpeed,
        upSpeed,
        Math.sin(theta) * radialSpeed,
        this.tmpColor,
        0.32 + Math.random() * 0.26,
        0.36 + Math.random() * 0.42,
        6.2,
        1.65,
        24 + Math.random() * 14,
        0
      );
    }

    // Extra crisp bright cartoon star glints hovering briefly around the impact spot
    const starCount = 8;
    for (let i = 0; i < starCount; i++) {
      const angle = (i / starCount) * Math.PI * 2 + Math.random() * 0.3;
      const r = 0.25 + Math.random() * 0.45;
      this.tmpColor.setRGB(1.0, 0.96, 0.78);
      this.spawnParticle(
        worldPos.x + Math.cos(angle) * r,
        worldPos.y + 0.15 + Math.random() * 0.4,
        worldPos.z + Math.sin(angle) * r,
        Math.cos(angle) * 0.9,
        1.2 + Math.random() * 1.1,
        Math.sin(angle) * 0.9,
        this.tmpColor,
        0.56 + Math.random() * 0.22,
        0.38 + Math.random() * 0.25,
        1.2,
        2.8,
        32,
        0
      );
    }
  }

  /**
   * Triggers a festive fountain burst of tumbling 3D metallic confetti & ribbon rectangles.
   */
  startConfettiBurst(origin?: THREE.Vector3, count = 260): void {
    const ox = origin ? origin.x : 0;
    const oy = origin ? origin.y : 5.35;
    const oz = origin ? origin.z : 0.6;
    const spawnCount = Math.min(MAX_CONFETTI, Math.max(40, count));

    for (let i = 0; i < spawnCount; i++) {
      const piece = this.confettiPieces[this.confettiCursor];
      this.confettiCursor = (this.confettiCursor + 1) % MAX_CONFETTI;

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.6 + Math.random() * 4.8;
      const upSpeed = 3.2 + Math.random() * 5.2;

      piece.active = true;
      piece.pos.set(
        ox + (Math.random() - 0.5) * 0.6,
        oy + (Math.random() - 0.5) * 0.3,
        oz + (Math.random() - 0.5) * 0.5
      );
      piece.vel.set(
        Math.cos(angle) * speed,
        upSpeed,
        Math.sin(angle) * speed * 0.85 + 0.5
      );
      piece.rot.set(
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2
      );
      piece.rotVel.set(
        (Math.random() - 0.5) * 11,
        (Math.random() - 0.5) * 11,
        (Math.random() - 0.5) * 9
      );
      piece.age = 0;
      piece.maxAge = 4.2 + Math.random() * 2.6;
      piece.flutterFreq = 2.6 + Math.random() * 3.8;
      piece.flutterPhase = Math.random() * Math.PI * 2;
      piece.flutterAmp = 0.6 + Math.random() * 1.1;
      piece.scale = 0.75 + Math.random() * 0.75;
    }
  }

  /**
   * Immediately clears active particles, rockets, confetti, and flash lights.
   */
  clear(): void {
    this.stopFireworks();
    for (const r of this.rockets) {
      r.active = false;
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pActive[i] = 0;
      this.particleAlphas[i] = 0;
      this.particleSizes[i] = 0;
    }
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < MAX_CONFETTI; i++) {
      this.confettiPieces[i].active = false;
      this.confettiMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    for (const slot of this.flashLights) {
      slot.intensity = 0;
      slot.light.intensity = 0;
    }
    this.markParticleAttributesDirty();
  }

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: THREE.Color,
    size: number,
    maxAge: number,
    gravity: number,
    drag: number,
    twinkleFreq: number,
    trailRate: number
  ): void {
    const idx = this.particleCursor;
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

    const i3 = idx * 3;
    this.particlePositions[i3] = x;
    this.particlePositions[i3 + 1] = y;
    this.particlePositions[i3 + 2] = z;

    this.particleColors[i3] = color.r;
    this.particleColors[i3 + 1] = color.g;
    this.particleColors[i3 + 2] = color.b;

    this.particleSizes[idx] = size;
    this.particleAlphas[idx] = 1.0;

    this.pVelX[idx] = vx;
    this.pVelY[idx] = vy;
    this.pVelZ[idx] = vz;
    this.pAge[idx] = 0;
    this.pMaxAge[idx] = maxAge;
    this.pGravity[idx] = gravity;
    this.pDrag[idx] = drag;
    this.pBaseSize[idx] = size;
    this.pTwinkleFreq[idx] = twinkleFreq;
    this.pTwinklePhase[idx] = Math.random() * Math.PI * 2;
    this.pTrailRate[idx] = trailRate;
    this.pActive[idx] = 1;
  }

  private detonateRocket(rocket: RisingRocket): void {
    const origin = rocket.pos;
    const primary = rocket.primaryColor;
    const secondary = rocket.secondaryColor;

    // Flash illumination light at burst site
    this.triggerFlashLight(origin, primary, rocket.style === 'willow' ? 38 : 34);

    // Hot white core flash burst
    this.tmpColor.setRGB(1.0, 0.98, 0.9);
    for (let i = 0; i < 12; i++) {
      this.spawnParticle(
        origin.x + (Math.random() - 0.5) * 0.25,
        origin.y + (Math.random() - 0.5) * 0.25,
        origin.z + (Math.random() - 0.5) * 0.25,
        (Math.random() - 0.5) * 1.4,
        (Math.random() - 0.5) * 1.4,
        (Math.random() - 0.5) * 1.4,
        this.tmpColor,
        1.35 + Math.random() * 0.65,
        0.26 + Math.random() * 0.14,
        0.4,
        4.0,
        0,
        0
      );
    }

    switch (rocket.style) {
      case 'willow': {
        // 1. Golden Willow: lush long cascading gold trails with gravity droop
        const count = 152;
        const goldColor = new THREE.Color(0xffd268);
        const amberColor = new THREE.Color(0xffa93c);
        for (let i = 0; i < count; i++) {
          this.randomUnitSphere(this.tmpVecA);
          const speed = 3.4 + Math.random() * 3.9;
          this.tmpColor.copy(goldColor).lerp(amberColor, Math.random() * 0.65);
          this.spawnParticle(
            origin.x,
            origin.y,
            origin.z,
            this.tmpVecA.x * speed,
            this.tmpVecA.y * speed + 0.6,
            this.tmpVecA.z * speed,
            this.tmpColor,
            0.62 + Math.random() * 0.3,
            2.15 + Math.random() * 0.9,
            2.65,
            0.95,
            8 + Math.random() * 6,
            18 // Sheds cascading willow tail embers
          );
        }
        break;
      }

      case 'chrysanthemum': {
        // 2. Festive Chrysanthemum: dense vibrant spherical jewel-tone burst
        const count = 180;
        for (let i = 0; i < count; i++) {
          this.randomUnitSphere(this.tmpVecA);
          const shellJitter = 0.86 + Math.random() * 0.26;
          const speed = 5.6 * shellJitter;
          this.tmpColor.copy(primary).lerp(secondary, Math.random() * 0.35);
          this.spawnParticle(
            origin.x,
            origin.y,
            origin.z,
            this.tmpVecA.x * speed,
            this.tmpVecA.y * speed,
            this.tmpVecA.z * speed,
            this.tmpColor,
            0.66 + Math.random() * 0.28,
            1.5 + Math.random() * 0.65,
            1.8,
            1.55,
            0,
            12
          );
        }
        break;
      }

      case 'doubleRing': {
        // 3. Double-Ring Starburst: tilted 3D luminous outer ring + contrasting inner core
        const ringCount = 96;
        const coreCount = 74;

        // Tilt plane gently so ring reads unmistakably from the front stage camera
        const tiltX = (Math.random() - 0.5) * 0.55;
        const tiltY = (Math.random() - 0.5) * 0.65;
        const euler = new THREE.Euler(tiltX, tiltY, 0);

        for (let i = 0; i < ringCount; i++) {
          const theta = (i / ringCount) * Math.PI * 2;
          this.tmpVecA.set(Math.cos(theta), Math.sin(theta), (Math.random() - 0.5) * 0.08);
          this.tmpVecA.applyEuler(euler);
          const speed = 6.0 + (Math.random() - 0.5) * 0.45;
          this.spawnParticle(
            origin.x,
            origin.y,
            origin.z,
            this.tmpVecA.x * speed,
            this.tmpVecA.y * speed,
            this.tmpVecA.z * speed,
            primary,
            0.7 + Math.random() * 0.24,
            1.6 + Math.random() * 0.45,
            1.4,
            1.5,
            10,
            10
          );
        }

        for (let i = 0; i < coreCount; i++) {
          this.randomUnitSphere(this.tmpVecA);
          const speed = 2.7 + Math.random() * 1.1;
          this.spawnParticle(
            origin.x,
            origin.y,
            origin.z,
            this.tmpVecA.x * speed,
            this.tmpVecA.y * speed,
            this.tmpVecA.z * speed,
            secondary,
            0.56 + Math.random() * 0.22,
            1.4 + Math.random() * 0.5,
            1.35,
            1.7,
            16,
            0
          );
        }
        break;
      }

      case 'glitterCrackle': {
        // 4. Glitter Crackle: energetic burst with rapid strobing micro-sparks
        const count = 148;
        for (let i = 0; i < count; i++) {
          this.randomUnitSphere(this.tmpVecA);
          const speed = 3.2 + Math.random() * 4.5;
          const isStrobe = i % 2 === 0;
          this.tmpColor.copy(isStrobe ? secondary : primary);
          this.spawnParticle(
            origin.x,
            origin.y,
            origin.z,
            this.tmpVecA.x * speed,
            this.tmpVecA.y * speed,
            this.tmpVecA.z * speed,
            this.tmpColor,
            isStrobe ? 0.76 : 0.56,
            1.55 + Math.random() * 0.85,
            1.65,
            1.75,
            isStrobe ? 34 + Math.random() * 20 : 12,
            0
          );
        }
        break;
      }
    }

    const intensity =
      rocket.style === 'willow' || rocket.style === 'doubleRing' ? 1.0 : 0.85;
    this.callbacks.onRocketExplode?.(intensity);
  }

  private randomUnitSphere(out: THREE.Vector3): THREE.Vector3 {
    const u = Math.random();
    const v = Math.random();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const sinPhi = Math.sin(phi);
    return out.set(
      sinPhi * Math.cos(theta),
      Math.cos(phi),
      sinPhi * Math.sin(theta)
    );
  }

  private triggerFlashLight(pos: THREE.Vector3, color: THREE.Color, intensity: number): void {
    // Pick the currently dimmest light slot
    let chosen = this.flashLights[0];
    for (let i = 1; i < this.flashLights.length; i++) {
      if (this.flashLights[i].intensity < chosen.intensity) {
        chosen = this.flashLights[i];
      }
    }
    chosen.light.position.copy(pos);
    chosen.light.color.copy(color);
    chosen.intensity = intensity;
    chosen.light.intensity = intensity;
  }

  private markParticleAttributesDirty(): void {
    (this.particleGeometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeometry.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number, elapsed: number): void {
    const clampedDt = Math.min(0.06, Math.max(0.0001, dt));

    // 1. Multi-wave fireworks show scheduler
    if (this.showActive) {
      this.showTimeLeft -= clampedDt;
      this.showNextBurstTimer -= clampedDt;

      if (!this.showFinaleFired && this.showTimeLeft <= 1.8) {
        this.showFinaleFired = true;
        this.launchSalvo(5);
      } else if (this.showNextBurstTimer <= 0 && this.showTimeLeft > 1.8) {
        if (Math.random() < 0.35) {
          this.launchSalvo(2);
        } else {
          this.launchFirework();
        }
        this.showNextBurstTimer = 0.45 + Math.random() * 0.5;
      }

      if (this.showTimeLeft <= 0) {
        this.showActive = false;
      }
    }

    // 2. Update rising rockets and golden rising ember trails
    for (const rocket of this.rockets) {
      if (!rocket.active) {
        continue;
      }
      rocket.age += clampedDt;
      rocket.vel.y -= 4.6 * clampedDt;
      rocket.pos.addScaledVector(rocket.vel, clampedDt);

      // Rising golden rocket head + shimmering trail
      rocket.trailTimer += clampedDt;
      const trailStep = 0.016;
      while (rocket.trailTimer >= trailStep) {
        rocket.trailTimer -= trailStep;
        this.tmpColor.setRGB(1.0, 0.86, 0.45);
        this.spawnParticle(
          rocket.pos.x + (Math.random() - 0.5) * 0.08,
          rocket.pos.y,
          rocket.pos.z + (Math.random() - 0.5) * 0.08,
          (Math.random() - 0.5) * 0.55,
          -0.8 - Math.random() * 0.9,
          (Math.random() - 0.5) * 0.55,
          this.tmpColor,
          0.36 + Math.random() * 0.18,
          0.34 + Math.random() * 0.22,
          2.1,
          2.2,
          0,
          0
        );
      }

      if (rocket.age >= rocket.maxAge || rocket.pos.y >= rocket.targetY || rocket.vel.y <= 0.4) {
        rocket.active = false;
        this.detonateRocket(rocket);
      }
    }

    // 3. Update GPU particles (fireworks shells, willow trails, glitter crackle & flapper sparks)
    let anyParticleActive = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.pActive[i] === 0) {
        continue;
      }

      const age = this.pAge[i] + clampedDt;
      const maxAge = this.pMaxAge[i];
      if (age >= maxAge) {
        this.pActive[i] = 0;
        this.particleAlphas[i] = 0;
        this.particleSizes[i] = 0;
        anyParticleActive = true;
        continue;
      }

      anyParticleActive = true;
      this.pAge[i] = age;

      const dragFactor = Math.exp(-this.pDrag[i] * clampedDt);
      const vx = this.pVelX[i] * dragFactor;
      const vy = (this.pVelY[i] - this.pGravity[i] * clampedDt) * dragFactor;
      const vz = this.pVelZ[i] * dragFactor;

      this.pVelX[i] = vx;
      this.pVelY[i] = vy;
      this.pVelZ[i] = vz;

      const i3 = i * 3;
      const nx = this.particlePositions[i3] + vx * clampedDt;
      const ny = this.particlePositions[i3 + 1] + vy * clampedDt;
      const nz = this.particlePositions[i3 + 2] + vz * clampedDt;
      this.particlePositions[i3] = nx;
      this.particlePositions[i3 + 1] = ny;
      this.particlePositions[i3 + 2] = nz;

      const life = age / maxAge;
      let alpha = Math.pow(1 - life, 1.45);
      const twinkleFreq = this.pTwinkleFreq[i];
      if (twinkleFreq > 0) {
        const strobe = 0.42 + 0.58 * Math.sin(age * twinkleFreq + this.pTwinklePhase[i]);
        alpha *= strobe;
      }

      this.particleAlphas[i] = alpha;
      this.particleSizes[i] = this.pBaseSize[i] * (1.0 - life * 0.48);

      // Willow / chrysanthemum cascading ember tail shedding
      const trailRate = this.pTrailRate[i];
      if (trailRate > 0 && life < 0.72 && Math.random() < trailRate * clampedDt) {
        this.tmpColor.setRGB(
          this.particleColors[i3] * 0.95,
          this.particleColors[i3 + 1] * 0.85,
          this.particleColors[i3 + 2] * 0.65
        );
        this.spawnParticle(
          nx,
          ny,
          nz,
          vx * 0.14 + (Math.random() - 0.5) * 0.2,
          vy * 0.14 - 0.2,
          vz * 0.14 + (Math.random() - 0.5) * 0.2,
          this.tmpColor,
          this.pBaseSize[i] * 0.54,
          0.32 + Math.random() * 0.24,
          1.4,
          3.2,
          0,
          0
        );
      }
    }

    if (anyParticleActive) {
      this.markParticleAttributesDirty();
    }

    // 4. Decay dynamic burst illumination PointLights
    for (const slot of this.flashLights) {
      if (slot.intensity > 0.05) {
        slot.intensity *= Math.exp(-5.4 * clampedDt);
        slot.light.intensity = slot.intensity;
      } else if (slot.light.intensity !== 0) {
        slot.intensity = 0;
        slot.light.intensity = 0;
      }
    }

    // 5. Update 3D metallic confetti storm
    let confettiDirty = false;
    for (let i = 0; i < MAX_CONFETTI; i++) {
      const piece = this.confettiPieces[i];
      if (!piece.active) {
        continue;
      }
      confettiDirty = true;
      piece.age += clampedDt;
      if (piece.age >= piece.maxAge) {
        piece.active = false;
        this.dummyObj.scale.set(0, 0, 0);
        this.dummyObj.updateMatrix();
        this.confettiMesh.setMatrixAt(i, this.dummyObj.matrix);
        continue;
      }

      // Aerodynamic drag + gravity + gentle sinusoidal paper flutter
      const airDrag = Math.exp(-1.85 * clampedDt);
      piece.vel.x *= airDrag;
      piece.vel.z *= airDrag;
      piece.vel.y = Math.max(-1.65, piece.vel.y - 5.2 * clampedDt);

      const flutterX =
        Math.sin(elapsed * piece.flutterFreq + piece.flutterPhase) * piece.flutterAmp;
      const flutterZ =
        Math.cos(elapsed * piece.flutterFreq * 0.83 + piece.flutterPhase) * piece.flutterAmp * 0.7;

      piece.pos.x += (piece.vel.x + flutterX) * clampedDt;
      piece.pos.y += piece.vel.y * clampedDt;
      piece.pos.z += (piece.vel.z + flutterZ) * clampedDt;

      // Rest softly on stage floor
      if (piece.pos.y < 0.04) {
        piece.pos.y = 0.04;
        piece.vel.multiplyScalar(0.5);
        piece.rotVel.multiplyScalar(0.5);
      }

      piece.rot.x += piece.rotVel.x * clampedDt;
      piece.rot.y += piece.rotVel.y * clampedDt;
      piece.rot.z += piece.rotVel.z * clampedDt;

      const fadeOut =
        piece.age > piece.maxAge - 0.8
          ? Math.max(0, (piece.maxAge - piece.age) / 0.8)
          : 1;
      const s = piece.scale * fadeOut;

      this.dummyObj.position.copy(piece.pos);
      this.dummyObj.rotation.copy(piece.rot);
      this.dummyObj.scale.set(s, s, s);
      this.dummyObj.updateMatrix();
      this.confettiMesh.setMatrixAt(i, this.dummyObj.matrix);
    }

    if (confettiDirty) {
      this.confettiMesh.instanceMatrix.needsUpdate = true;
    }

    // Keep references used cleanly without unused field warnings
    void this.tmpVecB;
    void this.tmpAxis;
  }

  dispose(): void {
    this.clear();
    this.particleGeometry.dispose();
    this.particleMaterial.dispose();
    this.glowTexture.dispose();
    this.confettiGeometry.dispose();
    this.confettiMaterial.dispose();
  }
}
