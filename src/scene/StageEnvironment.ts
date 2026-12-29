import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { AppPhase } from '../types';
import { GIFT_POS, WHEEL_CENTER, WHEEL_RADIUS } from '../types';

interface SpotlightRig {
  basePos: THREE.Vector3;
  pivot: THREE.Group;
  beamMesh: THREE.Mesh;
  beamMat: THREE.ShaderMaterial;
  lensMat: THREE.MeshStandardMaterial;
  currentTarget: THREE.Vector3;
  phaseOffset: number;
  baseColor: THREE.Color;
  altColor: THREE.Color;
}

interface LanternRef {
  flameMesh: THREE.Mesh;
  flameMat: THREE.MeshBasicMaterial;
  glassMat: THREE.MeshStandardMaterial;
  seed: number;
}

interface MoodTarget {
  ambientIntensity: number;
  keyIntensity: number;
  fillIntensity: number;
  rimIntensity: number;
  upliftIntensity: number;
  giftSpotIntensity: number;
  envIntensity: number;
  bloomStrength: number;
  bloomThreshold: number;
  auroraIntensity: number;
  beamOpacity: number;
  beamWidth: number;
  giftHaloIntensity: number;
  snowWindMultiplier: number;
  snowShimmer: number;
  fogDensity: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

interface TreeBoughAnchor {
  tip: THREE.Vector3;
  hang: THREE.Vector3;
  coneSpot: THREE.Vector3;
  azimuth: number;
  tierFrac: number;
}

interface TreeArchetypeData {
  barkGeo: THREE.BufferGeometry;
  foliageGeo: THREE.BufferGeometry;
  snowGeo: THREE.BufferGeometry;
  garlandGeo: THREE.BufferGeometry;
  bulbPoints: Array<{ pos: THREE.Vector3; warmVariant: number }>;
  baubleSpots: Array<{ pos: THREE.Vector3; radius: number; variant: number }>;
  pineconeSpots: Array<{ pos: THREE.Vector3; rotY: number; tilt: number; scale: number }>;
  crownY: number;
}

function mergeStaticGeometries(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized: THREE.BufferGeometry[] = [];
  let totalVerts = 0;
  let allHaveColors = geometries.length > 0;

  for (const g of geometries) {
    const nonIndexed = g.index ? g.toNonIndexed() : g;
    if (!nonIndexed.attributes.normal) {
      nonIndexed.computeVertexNormals();
    }
    const pos = nonIndexed.attributes.position;
    if (!pos || pos.count === 0) {
      if (nonIndexed !== g) nonIndexed.dispose();
      continue;
    }
    if (!nonIndexed.attributes.color) {
      allHaveColors = false;
    }
    totalVerts += pos.count;
    normalized.push(nonIndexed);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = allHaveColors ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (let gi = 0; gi < normalized.length; gi++) {
    const ng = normalized[gi];
    const pos = ng.attributes.position as THREE.BufferAttribute;
    const norm = ng.attributes.normal as THREE.BufferAttribute;
    const uv = ng.attributes.uv as THREE.BufferAttribute | undefined;
    const col = ng.attributes.color as THREE.BufferAttribute | undefined;
    const count = pos.count;

    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    if (uv) {
      uvs.set(uv.array as Float32Array, offset * 2);
    }
    if (colors && col) {
      colors.set(col.array as Float32Array, offset * 3);
    }
    offset += count;

    if (ng !== geometries[gi]) {
      ng.dispose();
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) {
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return merged;
}

const POINTER_WORLD_POS = new THREE.Vector3(
  WHEEL_CENTER.x,
  WHEEL_CENTER.y + WHEEL_RADIUS + 0.08,
  WHEEL_CENTER.z + 0.16
);
const GIFT_TARGET_POS = new THREE.Vector3(GIFT_POS.x, GIFT_POS.y + 0.78, GIFT_POS.z);
const WHEEL_CENTER_VEC = new THREE.Vector3(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);

export class StageEnvironment {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly container: HTMLElement;
  private readonly composer: EffectComposer;
  private readonly composerTarget: THREE.WebGLRenderTarget;
  private readonly bloomPass: UnrealBloomPass;
  private readonly envRenderTarget: THREE.WebGLRenderTarget;

  private readonly disposables: Array<{ dispose: () => void }> = [];

  // Sky & atmosphere uniforms
  private skyMat!: THREE.ShaderMaterial;
  private starMat!: THREE.ShaderMaterial;
  private snowMat!: THREE.ShaderMaterial;
  private groundSparkleMat!: THREE.ShaderMaterial;
  private treeLightsMat!: THREE.ShaderMaterial;
  private giftHaloMat!: THREE.ShaderMaterial;
  private stageRimGlowMat!: THREE.MeshBasicMaterial;
  private stepBulbMat!: THREE.MeshBasicMaterial;
  private garlandBulbMat!: THREE.MeshBasicMaterial;
  private starTopperMat!: THREE.MeshStandardMaterial;
  private starCoreMat!: THREE.MeshStandardMaterial;
  private fairyBulbWarmMat!: THREE.MeshStandardMaterial;
  private fairyBulbAmberMat!: THREE.MeshStandardMaterial;

  // Lights
  private hemiLight!: THREE.HemisphereLight;
  private keySpot!: THREE.SpotLight;
  private fillSpot!: THREE.SpotLight;
  private rimLight!: THREE.DirectionalLight;
  private upliftLight!: THREE.PointLight;
  private giftSpot!: THREE.SpotLight;
  private flashLight!: THREE.PointLight;
  private wingLanternLights: THREE.PointLight[] = [];

  // Animated stage props
  private readonly spotlights: SpotlightRig[] = [];
  private readonly lanterns: LanternRef[] = [];
  private readonly treeTopStars: THREE.Object3D[] = [];
  private fog!: THREE.FogExp2;

  // Dynamic mood & animation state
  private phase: AppPhase = 'lobby';
  private tension = 0;
  private derailElapsed = 0;
  private customSpotlightTarget: THREE.Vector3 | null = null;
  private flashIntensity = 0;
  private readonly flashColor = new THREE.Color(0xffe4a0);
  private readonly tempColor = new THREE.Color();
  private readonly tempColor2 = new THREE.Color();
  private readonly tempVec = new THREE.Vector3();

  private snowFallAccum = 0;
  private snowSwirlAccum = 0;
  private smoothedSpinSpeed = 0;
  private currentAurora = 0.85;
  private currentBeamOpacity = 0.13;
  private currentBeamWidth = 1.0;
  private currentGiftHalo = 0.32;
  private currentSnowShimmer = 0.32;

  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;

    const width = Math.max(1, container.clientWidth || window.innerWidth || 1280);
    const height = Math.max(1, container.clientHeight || window.innerHeight || 720);

    // 1. Scene & winter night atmospheric fog
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x040818);
    this.fog = new THREE.FogExp2(0x09142b, 0.0145);
    this.scene.fog = this.fog;

    // 2. Camera
    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.15, 180);
    this.camera.position.set(0.6, 3.7, 10.8);
    this.camera.lookAt(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);

    // 3. Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    // 4. Procedural Festive Studio IBL Environment Map for lustrous metallic reflections
    this.envRenderTarget = this.createFestiveEnvironmentMap();
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.62;

    // 5. Post-Processing Pipeline (HDR HalfFloat target + tasteful selective UnrealBloomPass)
    const maxSamples = this.renderer.capabilities.isWebGL2
      ? Math.min(4, this.renderer.capabilities.maxSamples || 0)
      : 0;
    this.composerTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: maxSamples,
    });
    this.composer = new EffectComposer(this.renderer, this.composerTarget);
    const renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.42,
      0.44,
      0.92
    );
    const outputPass = new OutputPass();
    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(outputPass);
    this.composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.composer.setSize(width, height);

    // 6. Build the Enchanted Christmas Winter Wonderland
    this.buildSkyAndStars();
    this.buildLights();
    this.buildStageAndWinterGround();
    this.buildBalustradeAndLanterns();
    this.buildChristmasTreesAndPresents();
    this.buildVolumetricSpotlights();
    this.buildFallingSnow();
  }

  private track<T extends { dispose: () => void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }

  /**
   * Generates a warm champagne-gold & arctic-indigo IBL cubemap via PMREMGenerator
   * so brass pegs, golden stage rings, ribbons, and ornaments gleam realistically.
   */
  private createFestiveEnvironmentMap(): THREE.WebGLRenderTarget {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x0a142d);

    const panelGeo = new THREE.PlaneGeometry(1, 1);

    const addLightCard = (
      color: number,
      intensity: number,
      pos: [number, number, number],
      scale: [number, number]
    ): void => {
      const col = new THREE.Color(color).multiplyScalar(intensity);
      const mat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(panelGeo, mat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.scale.set(scale[0], scale[1], 1);
      mesh.lookAt(0, 0, 0);
      envScene.add(mesh);
    };

    // Warm overhead golden gala softboxes
    addLightCard(0xffe1a8, 3.2, [6, 9, 7], [9, 6]);
    addLightCard(0xffc978, 2.5, [-6, 7, 8], [7, 5]);
    // Cool arctic rim panels for crisp metallic edge contrast
    addLightCard(0x74b9ff, 2.2, [-8, 6, -8], [12, 6]);
    addLightCard(0x52e0c4, 1.4, [7, 8, -9], [11, 5]);
    // Subtle crimson festive bounce near stage level
    addLightCard(0xa82438, 1.1, [0, -4, 6], [10, 4]);
    addLightCard(0xffd28a, 1.8, [0, 12, 0], [10, 10]);

    const envRT = pmrem.fromScene(envScene, 0.035);

    // Clean up temporary environment builder assets
    panelGeo.dispose();
    envScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.Material) {
        obj.material.dispose();
      }
    });
    pmrem.dispose();

    return envRT;
  }

  /**
   * Enchanted winter night sky dome with custom Northern Lights (Aurora Borealis),
   * warm distant horizon glow, soft moon halo, and 1,800+ twinkling 3D stars.
   */
  private buildSkyAndStars(): void {
    const skyGeo = this.track(new THREE.SphereGeometry(95, 48, 32));
    this.skyMat = this.track(
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uTime: { value: 0 },
          uAuroraIntensity: { value: 0.85 },
          uFlashColor: { value: new THREE.Color(0xffe4a0) },
          uFlashIntensity: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec3 vWorldDir;
          void main() {
            vWorldDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uAuroraIntensity;
          uniform vec3 uFlashColor;
          uniform float uFlashIntensity;
          varying vec3 vWorldDir;

          float hash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }

          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash(i);
            float b = hash(i + vec2(1.0, 0.0));
            float c = hash(i + vec2(0.0, 1.0));
            float d = hash(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float amp = 0.5;
            for (int i = 0; i < 4; i++) {
              v += amp * noise(p);
              p *= 2.03;
              amp *= 0.5;
            }
            return v;
          }

          void main() {
            vec3 d = normalize(vWorldDir);
            float h = clamp(d.y, 0.0, 1.0);

            // Deep midnight-indigo zenith to royal navy twilight to winter horizon (true linear values)
            vec3 zenith = vec3(0.002, 0.004, 0.018);
            vec3 midSky = vec3(0.006, 0.014, 0.045);
            vec3 horizon = vec3(0.015, 0.030, 0.068);

            vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.30, h));
            col = mix(col, zenith, smoothstep(0.26, 0.86, h));

            // Restrained warm subtle Christmas gala horizon glow behind the amphitheater
            float backFacing = smoothstep(-0.3, 0.85, -d.z);
            float warmBand = exp(-abs(d.y - 0.025) * 12.0) * (0.45 + 0.55 * backFacing);
            col += vec3(0.065, 0.030, 0.012) * warmBand * 0.55;

            // Subtle dark moonlit high-altitude winter wisps
            float cloudN = fbm(vec2(d.x * 3.8 + uTime * 0.014, d.z * 3.8 - uTime * 0.008));
            float cloudMask = smoothstep(0.08, 0.45, h) * smoothstep(0.82, 0.35, h);
            col += vec3(0.010, 0.018, 0.038) * smoothstep(0.55, 0.85, cloudN) * cloudMask * 0.35;

            // Ethereal undulating Christmas Northern Lights (Aurora Borealis)
            float az = atan(d.x, -d.z);
            float curtainBand = smoothstep(0.11, 0.26, h) * smoothstep(0.76, 0.34, h);
            float backArc = smoothstep(-2.4, -0.3, -abs(az));

            // Ribbon 1: flowing emerald & champagne-gold silk curtain
            float wave1 = sin(az * 2.6 + uTime * 0.22 + noise(vec2(az * 2.0, uTime * 0.08)) * 2.4);
            float r1Center = 0.29 + wave1 * 0.075;
            float r1Shape = exp(-pow((h - r1Center) * 10.5, 2.0));
            float r1Rays = 0.55 + 0.45 * noise(vec2(az * 14.0 + uTime * 0.18, h * 4.5 - uTime * 0.22));
            float r1 = r1Shape * r1Rays * curtainBand * backArc;

            // Ribbon 2: higher shimmering teal & warm gold peak ribbon
            float wave2 = cos(az * 3.4 - uTime * 0.17 + fbm(vec2(az * 2.5, uTime * 0.06)) * 2.8);
            float r2Center = 0.41 + wave2 * 0.085;
            float r2Shape = exp(-pow((h - r2Center) * 9.0, 2.0));
            float r2Rays = 0.5 + 0.5 * noise(vec2(az * 18.0 - uTime * 0.24, h * 5.2 - uTime * 0.15));
            float r2 = r2Shape * r2Rays * curtainBand * backArc;

            vec3 auroraEmerald = vec3(0.015, 0.46, 0.28);
            vec3 auroraTeal = vec3(0.03, 0.38, 0.52);
            vec3 auroraGold = vec3(0.68, 0.44, 0.10);
            vec3 auroraViolet = vec3(0.18, 0.08, 0.42);

            float goldShimmer = smoothstep(0.58, 0.92, noise(vec2(az * 6.0 + uTime * 0.14, h * 6.0)));
            vec3 ribbon1Col = mix(auroraEmerald, auroraGold, goldShimmer * 0.62);
            vec3 ribbon2Col = mix(auroraTeal, auroraViolet, smoothstep(0.38, 0.62, h) * 0.55);
            ribbon2Col = mix(ribbon2Col, auroraGold, goldShimmer * 0.35);

            col += (ribbon1Col * r1 * 0.36 + ribbon2Col * r2 * 0.28) * uAuroraIntensity;

            // Soft moon glow in upper-left winter sky
            vec3 moonDir = normalize(vec3(-0.42, 0.46, -0.78));
            float moonDot = max(dot(d, moonDir), 0.0);
            col += vec3(0.45, 0.58, 0.78) * pow(moonDot, 260.0) * 0.45;
            col += vec3(0.06, 0.11, 0.22) * pow(moonDot, 16.0) * 0.18;

            // Dynamic firework / victory sky reflection flash
            float flashMask = smoothstep(0.02, 0.58, h) * (0.45 + 0.55 * backFacing);
            col += uFlashColor * uFlashIntensity * flashMask * 0.24;

            // Below horizon dark velvet fade
            col = mix(vec3(0.002, 0.004, 0.012), col, smoothstep(-0.08, 0.02, d.y));

            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );
    const skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    skyMesh.renderOrder = -10;
    this.scene.add(skyMesh);

    // 1,850 Twinkling 3D Stars across the night dome
    const starCount = 1850;
    const rng = createRng(20251225);
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);
    const phases = new Float32Array(starCount);
    const speeds = new Float32Array(starCount);

    const starPalette = [
      new THREE.Color(0xffffff),
      new THREE.Color(0xfff0c8),
      new THREE.Color(0xd7e8ff),
      new THREE.Color(0xffe19c),
      new THREE.Color(0xbcd8ff),
    ];

    for (let i = 0; i < starCount; i++) {
      const u = rng();
      const v = rng();
      const theta = u * Math.PI * 2;
      // Bias slightly across upper hemisphere (y >= 0.07)
      const sinPhi = 0.07 + Math.pow(v, 0.78) * 0.93;
      const cosPhi = Math.sqrt(Math.max(0, 1 - sinPhi * sinPhi));
      const r = 68 + rng() * 20;

      positions[i * 3] = r * cosPhi * Math.cos(theta);
      positions[i * 3 + 1] = r * sinPhi;
      positions[i * 3 + 2] = r * cosPhi * Math.sin(theta);

      const c = starPalette[Math.floor(rng() * starPalette.length)];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;

      // Occasional bright hero stars
      const isHero = rng() > 0.94;
      sizes[i] = isHero ? 3.2 + rng() * 2.8 : 1.0 + rng() * 1.9;
      phases[i] = rng() * Math.PI * 2;
      speeds[i] = 1.1 + rng() * 2.6;
    }

    const starGeo = this.track(new THREE.BufferGeometry());
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    starGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));

    this.starMat = this.track(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
          uBrightness: { value: 1.0 },
        },
        vertexShader: /* glsl */ `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aPhase;
          attribute float aSpeed;
          uniform float uTime;
          uniform float uPixelRatio;
          varying vec3 vColor;
          varying float vTwinkle;
          varying float vSize;

          void main() {
            vColor = aColor;
            float tw = 0.58 + 0.42 * sin(uTime * aSpeed + aPhase);
            vTwinkle = tw * tw;
            vSize = aSize;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(aSize * uPixelRatio * (0.85 + 0.35 * vTwinkle), 1.5, 11.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uBrightness;
          varying vec3 vColor;
          varying float vTwinkle;
          varying float vSize;

          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float dist = length(p);
            if (dist > 0.5) discard;

            // Core starlight glow + delicate 4-point cross sparkle on hero stars
            float core = exp(-dist * dist * 26.0);
            float halo = smoothstep(0.5, 0.0, dist) * 0.42;
            float crossSpike = 0.0;
            if (vSize > 2.8) {
              float sx = exp(-abs(p.y) * 28.0) * smoothstep(0.5, 0.0, abs(p.x));
              float sy = exp(-abs(p.x) * 28.0) * smoothstep(0.5, 0.0, abs(p.y));
              crossSpike = (sx + sy) * 0.45;
            }

            float alpha = (core + halo + crossSpike) * (0.45 + 0.75 * vTwinkle) * uBrightness;
            gl_FragColor = vec4(vColor * (1.15 + crossSpike * 0.5), clamp(alpha, 0.0, 1.0));
          }
        `,
      })
    );

    const stars = new THREE.Points(starGeo, this.starMat);
    stars.frustumCulled = false;
    this.scene.add(stars);
  }

  /**
   * Theatrical Christmas Gala lighting rig:
   * hemisphere ambient, warm key spot with soft shadows, fill light, arctic rim,
   * warm under-wheel uplift, dedicated Hero Gift spotlight, and sky flash light.
   */
  private buildLights(): void {
    this.hemiLight = new THREE.HemisphereLight(0x7ca3e0, 0x241724, 0.62);
    this.scene.add(this.hemiLight);

    // Warm main key spotlight casting soft shadows onto the stage
    this.keySpot = new THREE.SpotLight(0xfff1d8, 78, 36, Math.PI / 3.4, 0.62, 1.45);
    this.keySpot.position.set(6.2, 11.4, 9.6);
    this.keySpot.target.position.set(WHEEL_CENTER.x, WHEEL_CENTER.y - 0.3, WHEEL_CENTER.z);
    this.keySpot.castShadow = true;
    this.keySpot.shadow.mapSize.set(2048, 2048);
    this.keySpot.shadow.camera.near = 2.0;
    this.keySpot.shadow.camera.far = 30.0;
    this.keySpot.shadow.bias = -0.00045;
    this.keySpot.shadow.normalBias = 0.025;
    this.scene.add(this.keySpot);
    this.scene.add(this.keySpot.target);

    // Soft cool-champagne front-left fill spotlight (no shadows for 60fps)
    this.fillSpot = new THREE.SpotLight(0xdce8ff, 34, 30, Math.PI / 2.8, 0.78, 1.5);
    this.fillSpot.position.set(-7.2, 8.6, 8.2);
    this.fillSpot.target.position.set(0, 2.8, 0.5);
    this.scene.add(this.fillSpot);
    this.scene.add(this.fillSpot.target);

    // Cool arctic rim directional light sculpting crisp winter silhouettes
    this.rimLight = new THREE.DirectionalLight(0x88c4ff, 0.95);
    this.rimLight.position.set(-6.5, 10.5, -10.0);
    this.scene.add(this.rimLight);

    // Warm under-wheel golden uplift light
    this.upliftLight = new THREE.PointLight(0xffb85c, 9.0, 9.5, 1.6);
    this.upliftLight.position.set(0, 0.58, 1.25);
    this.scene.add(this.upliftLight);

    // Dedicated Hero Gift Box spotlight aimed squarely at GIFT_POS
    this.giftSpot = new THREE.SpotLight(0xffe5ae, 8, 18, Math.PI / 5.4, 0.65, 1.4);
    this.giftSpot.position.set(0.6, 7.6, 6.2);
    this.giftSpot.target.position.set(GIFT_POS.x, GIFT_POS.y + 0.55, GIFT_POS.z);
    this.scene.add(this.giftSpot);
    this.scene.add(this.giftSpot.target);

    // Sky reflection / firework flash light
    this.flashLight = new THREE.PointLight(0xffe4a0, 0, 48, 1.3);
    this.flashLight.position.set(0, 11.5, -4.0);
    this.scene.add(this.flashLight);
  }

  /**
   * Generates a procedural dark obsidian & frosted midnight-ice marble texture
   * with inlaid golden festive stage compass markings.
   */
  private createStageDeckTextures(): {
    map: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 1024;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const ctx = colorCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    const cx = size / 2;
    const cy = size / 2;
    const maxR = size / 2;

    // Deep obsidian midnight-ice radial base
    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.04, cx, cy, maxR);
    grad.addColorStop(0, '#131f3b');
    grad.addColorStop(0.38, '#0c152b');
    grad.addColorStop(0.76, '#091022');
    grad.addColorStop(1, '#060a16');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Smooth glossy floor roughness base
    rctx.fillStyle = '#2d2d2d';
    rctx.fillRect(0, 0, size, size);

    // Subtle icy veining & brushed radial grain
    const rng = createRng(991225);
    for (let i = 0; i < 160; i++) {
      const a = rng() * Math.PI * 2;
      const r0 = rng() * maxR * 0.92;
      const len = 45 + rng() * 165;
      const alpha = 0.018 + rng() * 0.032;
      ctx.strokeStyle = `rgba(148, 194, 255, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1 + rng() * 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r0, a, a + len / Math.max(r0, 40));
      ctx.stroke();

      rctx.strokeStyle = `rgba(110, 110, 110, ${(alpha * 3.0).toFixed(3)})`;
      rctx.lineWidth = 2 + rng() * 3;
      rctx.beginPath();
      rctx.arc(cx, cy, r0, a, a + len / Math.max(r0, 40));
      rctx.stroke();
    }

    // Subtle 16-ray gala floor inlaid sunburst lines
    ctx.save();
    ctx.translate(cx, cy);
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const isMajor = i % 2 === 0;
      ctx.strokeStyle = isMajor ? 'rgba(218, 178, 98, 0.20)' : 'rgba(170, 200, 245, 0.07)';
      ctx.lineWidth = isMajor ? 2.2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * maxR * 0.36, Math.sin(angle) * maxR * 0.36);
      ctx.lineTo(Math.cos(angle) * maxR * 0.95, Math.sin(angle) * maxR * 0.95);
      ctx.stroke();
    }

    // Fine inlaid champagne-gold accent circles
    const inlaidRadii = [0.37, 0.58, 0.82, 0.94];
    for (const frac of inlaidRadii) {
      ctx.strokeStyle = 'rgba(232, 193, 110, 0.34)';
      ctx.lineWidth = frac === 0.94 ? 4.5 : 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, maxR * frac, 0, Math.PI * 2);
      ctx.stroke();

      rctx.strokeStyle = '#181818';
      rctx.lineWidth = 4;
      rctx.beginPath();
      rctx.arc(0, 0, maxR * frac, 0, Math.PI * 2);
      rctx.stroke();
    }
    ctx.restore();

    const map = this.track(new THREE.CanvasTexture(colorCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    const roughnessMap = this.track(new THREE.CanvasTexture(roughCanvas));
    roughnessMap.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());

    return { map, roughnessMap };
  }

  /**
   * Generates a subtle crystalline snow ground texture.
   */
  private createSnowTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#c8dbf2';
    ctx.fillRect(0, 0, size, size);

    const rng = createRng(771225);
    for (let i = 0; i < 4200; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 0.6 + rng() * 2.2;
      const bright = rng() > 0.4;
      ctx.fillStyle = bright
        ? `rgba(255, 255, 255, ${(0.12 + rng() * 0.28).toFixed(3)})`
        : `rgba(130, 165, 215, ${(0.08 + rng() * 0.16).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(16, 16);
    return tex;
  }

  /**
   * Builds the circular tiered grand stage platform, inlaid wheel plinth,
   * dedicated brass-rimmed Hero Gift pedestal at GIFT_POS (0, 0, 3.6),
   * perimeter step bulbs, and rolling snowy winter amphitheater ground with sparkles.
   */
  private buildStageAndWinterGround(): void {
    const stageGroup = new THREE.Group();
    this.scene.add(stageGroup);

    const { map: deckMap, roughnessMap: deckRoughMap } = this.createStageDeckTextures();

    const deckTopMat = this.track(
      new THREE.MeshPhysicalMaterial({
        map: deckMap,
        roughnessMap: deckRoughMap,
        metalness: 0.34,
        roughness: 0.18,
        clearcoat: 0.82,
        clearcoatRoughness: 0.14,
      })
    );

    const darkObsidianSideMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x0b1326,
        metalness: 0.45,
        roughness: 0.34,
      })
    );

    const brushedGoldMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe3b859,
        metalness: 0.88,
        roughness: 0.24,
      })
    );

    const antiqueBrassMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xb88b3a,
        metalness: 0.84,
        roughness: 0.32,
      })
    );

    // Main circular stage deck: top surface sits cleanly at y = -0.005 so both
    // the wheel stand at (0, 0, 0) and HeroGiftBox at (0, 0, 3.6) sit flush at y = 0.
    const mainDeckGeo = this.track(new THREE.CylinderGeometry(5.45, 5.58, 0.26, 96));
    const mainDeck = new THREE.Mesh(mainDeckGeo, [
      darkObsidianSideMat,
      deckTopMat,
      darkObsidianSideMat,
    ]);
    mainDeck.position.y = -0.135;
    mainDeck.receiveShadow = true;
    stageGroup.add(mainDeck);

    // Brushed-gold outer rim bevel torus around main stage deck
    const mainRimGeo = this.track(new THREE.TorusGeometry(5.47, 0.055, 16, 120));
    mainRimGeo.rotateX(Math.PI / 2);
    const mainRim = new THREE.Mesh(mainRimGeo, brushedGoldMat);
    mainRim.position.y = -0.025;
    stageGroup.add(mainRim);

    // Concentric raised golden stage trim rings (ultra-low profile flush inlays)
    const concentricRadii = [2.04, 3.24, 5.14];
    for (const r of concentricRadii) {
      const ringGeo = this.track(new THREE.TorusGeometry(r, 0.022, 10, 96));
      ringGeo.rotateX(Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, brushedGoldMat);
      ring.position.y = -0.004;
      stageGroup.add(ring);
    }

    // Wheel-stand inner plinth medallion around (0, 0, 0) flush at y = -0.002
    const wheelPlinthGeo = this.track(new THREE.CylinderGeometry(1.92, 2.02, 0.022, 72));
    const wheelPlinthMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x151e38,
        metalness: 0.42,
        roughness: 0.2,
        clearcoat: 0.75,
        clearcoatRoughness: 0.16,
      })
    );
    const wheelPlinth = new THREE.Mesh(wheelPlinthGeo, wheelPlinthMat);
    wheelPlinth.position.set(0, -0.013, 0);
    wheelPlinth.receiveShadow = true;
    stageGroup.add(wheelPlinth);

    // Subtle warm golden under-glow hairline around inner plinth
    this.stageRimGlowMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xffcf70,
        transparent: true,
        opacity: 0.72,
      })
    );
    const plinthGlowGeo = this.track(new THREE.RingGeometry(2.01, 2.09, 72));
    plinthGlowGeo.rotateX(-Math.PI / 2);
    const plinthGlow = new THREE.Mesh(plinthGlowGeo, this.stageRimGlowMat);
    plinthGlow.position.set(0, 0.001, 0);
    stageGroup.add(plinthGlow);

    // Dedicated Hero Gift Box Brass-Rimmed Mini-Pedestal at GIFT_POS (0, 0, 3.6)
    const giftPedestalGroup = new THREE.Group();
    giftPedestalGroup.position.set(GIFT_POS.x, 0, GIFT_POS.z);
    stageGroup.add(giftPedestalGroup);

    // Royal crimson-obsidian glossy mirror inlay flush at y = -0.002
    const giftPlateGeo = this.track(new THREE.CylinderGeometry(0.95, 1.06, 0.024, 64));
    const giftPlateMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x260c18,
        metalness: 0.35,
        roughness: 0.16,
        clearcoat: 0.9,
        clearcoatRoughness: 0.1,
      })
    );
    const giftPlate = new THREE.Mesh(giftPlateGeo, [
      antiqueBrassMat,
      giftPlateMat,
      darkObsidianSideMat,
    ]);
    giftPlate.position.y = -0.014;
    giftPlate.receiveShadow = true;
    giftPedestalGroup.add(giftPlate);

    // Ornate sculpted brass outer rim collar around the gift pedestal
    const giftRimGeo = this.track(new THREE.TorusGeometry(1.01, 0.036, 14, 72));
    giftRimGeo.rotateX(Math.PI / 2);
    const giftRim = new THREE.Mesh(giftRimGeo, brushedGoldMat);
    giftRim.position.y = -0.004;
    giftPedestalGroup.add(giftRim);

    // Decorative miniature golden studs around gift pedestal rim
    const studGeo = this.track(new THREE.SphereGeometry(0.026, 10, 8));
    const studCount = 16;
    const studInst = this.track(new THREE.InstancedMesh(studGeo, brushedGoldMat, studCount));
    const dummy = new THREE.Object3D();
    for (let i = 0; i < studCount; i++) {
      const a = (i / studCount) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * 1.055, -0.004, Math.sin(a) * 1.055);
      dummy.scale.set(1, 0.75, 1);
      dummy.updateMatrix();
      studInst.setMatrixAt(i, dummy.matrix);
    }
    studInst.instanceMatrix.needsUpdate = true;
    giftPedestalGroup.add(studInst);

    // Animated golden magic halo ring around Hero Gift Pedestal
    const haloGeo = this.track(new THREE.RingGeometry(0.94, 1.38, 72));
    haloGeo.rotateX(-Math.PI / 2);
    this.giftHaloMat = this.track(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 0.42 },
          uColor: { value: new THREE.Color(0xffd26e) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vLocalPos;
          void main() {
            vLocalPos = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uIntensity;
          uniform vec3 uColor;
          varying vec2 vLocalPos;

          void main() {
            float r = length(vLocalPos);
            float angle = atan(vLocalPos.y, vLocalPos.x);

            // Crisp glowing inner brass boundary + soft outward shimmer
            float ringCore = exp(-pow((r - 1.04) * 18.0, 2.0));
            float outerAura = smoothstep(1.38, 0.98, r) * smoothstep(0.92, 1.04, r) * 0.65;
            float sparkleSweep = 0.68 + 0.32 * sin(angle * 6.0 - uTime * 2.4)
                               * (0.75 + 0.25 * cos(angle * 3.0 + uTime * 1.5));

            float alpha = (ringCore * 0.9 + outerAura * 0.8) * sparkleSweep * uIntensity;
            vec3 col = uColor * (0.95 + ringCore * 0.35);
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
          }
        `,
      })
    );
    const giftHalo = new THREE.Mesh(haloGeo, this.giftHaloMat);
    giftHalo.position.y = 0.004;
    giftPedestalGroup.add(giftHalo);

    // Tier 2 Grand Step (y from -0.505 to -0.265)
    const tier2Mat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x0e1930,
        metalness: 0.36,
        roughness: 0.3,
      })
    );
    const tier2Geo = this.track(new THREE.CylinderGeometry(6.35, 6.52, 0.24, 96));
    const tier2 = new THREE.Mesh(tier2Geo, tier2Mat);
    tier2.position.y = -0.385;
    tier2.receiveShadow = true;
    stageGroup.add(tier2);

    const tier2RimGeo = this.track(new THREE.TorusGeometry(6.36, 0.04, 12, 120));
    tier2RimGeo.rotateX(Math.PI / 2);
    const tier2Rim = new THREE.Mesh(tier2RimGeo, antiqueBrassMat);
    tier2Rim.position.y = -0.268;
    stageGroup.add(tier2Rim);

    // 36 Warm Recessed Perimeter Stage Edge Bulbs tucked beneath main deck overhang
    const bulbCount = 36;
    const bulbGeo = this.track(new THREE.SphereGeometry(0.052, 10, 8));
    this.stepBulbMat = this.track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffd785).multiplyScalar(1.85),
      })
    );
    const stepBulbs = this.track(new THREE.InstancedMesh(bulbGeo, this.stepBulbMat, bulbCount));
    for (let i = 0; i < bulbCount; i++) {
      const a = (i / bulbCount) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * 5.56, -0.215, Math.sin(a) * 5.56);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      stepBulbs.setMatrixAt(i, dummy.matrix);
    }
    stepBulbs.instanceMatrix.needsUpdate = true;
    stageGroup.add(stepBulbs);

    // Tier 3 Outer Amphitheater Apron (y from -0.745 to -0.505)
    const tier3Mat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x15223c,
        metalness: 0.22,
        roughness: 0.48,
      })
    );
    const tier3Geo = this.track(new THREE.CylinderGeometry(7.55, 7.9, 0.24, 96));
    const tier3 = new THREE.Mesh(tier3Geo, tier3Mat);
    tier3.position.y = -0.625;
    tier3.receiveShadow = true;
    stageGroup.add(tier3);

    // Rolling Snowy Winter Ground surrounding the amphitheater
    const groundSize = 148;
    const groundSegs = 112;
    const groundGeo = this.track(
      new THREE.PlaneGeometry(groundSize, groundSize, groundSegs, groundSegs)
    );
    groundGeo.rotateX(-Math.PI / 2);

    const posAttr = groundGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      const r = Math.hypot(x, z);

      let y = -0.74;
      if (r > 6.9) {
        const outerMask = smoothstep(6.9, 11.8, r);
        // Organic gentle snowdrifts
        const drift =
          Math.sin(x * 0.16 + 0.4) * Math.cos(z * 0.14 - 0.3) * 0.48 +
          Math.sin(x * 0.08 - z * 0.09) * 0.52 +
          Math.cos(r * 0.22) * 0.22;

        // Keep front camera sightline corridor low & unobstructed
        const frontLow = 1.0 - smoothstep(2.0, 12.0, z) * (1.0 - smoothstep(6.0, 18.0, Math.abs(x))) * 0.72;

        // Soft distant alpine snow hills framing the background horizon
        const backHills =
          smoothstep(-12.0, -44.0, z) *
          (2.6 + Math.sin(x * 0.075) * 1.9 + Math.cos(x * 0.042 + 1.1) * 2.2);
        const sideHills =
          smoothstep(18.0, 48.0, Math.abs(x)) *
          (1.6 + Math.sin(z * 0.085) * 1.1);

        y = -0.74 + outerMask * (Math.max(-0.15, drift * 0.55 + 0.18) * frontLow + backHills + sideHills);
      }
      posAttr.setY(i, y);
    }
    groundGeo.computeVertexNormals();

    const snowTex = this.createSnowTexture();
    const snowGroundMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xcfe2f8,
        map: snowTex,
        roughness: 0.76,
        metalness: 0.04,
      })
    );
    const snowGround = new THREE.Mesh(groundGeo, snowGroundMat);
    snowGround.receiveShadow = true;
    this.scene.add(snowGround);

    // Soft sculpted snowbank collar gently hugging the outer edge of Tier 3
    const bankGeo = this.track(new THREE.TorusGeometry(7.72, 0.26, 12, 96));
    bankGeo.rotateX(Math.PI / 2);
    const bankMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd9e9fb,
        roughness: 0.82,
        metalness: 0.02,
      })
    );
    const snowBank = new THREE.Mesh(bankGeo, bankMat);
    snowBank.position.y = -0.68;
    snowBank.scale.set(1, 0.62, 1);
    snowBank.receiveShadow = true;
    stageGroup.add(snowBank);

    // 720 Crystalline Snow Ground Sparkles glistening subtly in the stage spotlights
    const sparkleCount = 720;
    const rng = createRng(551225);
    const spPos = new Float32Array(sparkleCount * 3);
    const spPhase = new Float32Array(sparkleCount);
    const spSize = new Float32Array(sparkleCount);

    for (let i = 0; i < sparkleCount; i++) {
      const a = rng() * Math.PI * 2;
      const dist = 7.4 + Math.pow(rng(), 0.75) * 20.0;
      const x = Math.cos(a) * dist;
      const z = Math.sin(a) * dist;

      // Approximate terrain height cleanly
      const outerMask = smoothstep(6.9, 11.8, dist);
      const drift =
        Math.sin(x * 0.16 + 0.4) * Math.cos(z * 0.14 - 0.3) * 0.48 +
        Math.sin(x * 0.08 - z * 0.09) * 0.52 +
        Math.cos(dist * 0.22) * 0.22;
      const frontLow =
        1.0 - smoothstep(2.0, 12.0, z) * (1.0 - smoothstep(6.0, 18.0, Math.abs(x))) * 0.72;
      const y = -0.70 + outerMask * Math.max(-0.15, drift * 0.55 + 0.18) * frontLow;

      spPos[i * 3] = x;
      spPos[i * 3 + 1] = y + 0.04;
      spPos[i * 3 + 2] = z;
      spPhase[i] = rng() * Math.PI * 2;
      spSize[i] = 1.6 + rng() * 2.4;
    }

    const spGeo = this.track(new THREE.BufferGeometry());
    spGeo.setAttribute('position', new THREE.BufferAttribute(spPos, 3));
    spGeo.setAttribute('aPhase', new THREE.BufferAttribute(spPhase, 1));
    spGeo.setAttribute('aSize', new THREE.BufferAttribute(spSize, 1));

    this.groundSparkleMat = this.track(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
          uShimmer: { value: 0.45 },
        },
        vertexShader: /* glsl */ `
          attribute float aPhase;
          attribute float aSize;
          uniform float uTime;
          uniform float uPixelRatio;
          varying float vGlint;

          void main() {
            float wave = sin(uTime * 2.3 + aPhase) * sin(uTime * 1.37 + aPhase * 1.9);
            vGlint = pow(max(0.0, wave), 4.0);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            float dist = max(1.0, -mvPos.z);
            gl_PointSize = clamp(aSize * uPixelRatio * (18.0 / dist) * (0.4 + 0.9 * vGlint), 0.0, 9.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uShimmer;
          varying float vGlint;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p);
            if (d > 0.5 || vGlint < 0.04) discard;
            float alpha = exp(-d * d * 24.0) * vGlint * uShimmer;
            gl_FragColor = vec4(vec3(0.88, 0.95, 1.0) * 1.4, alpha);
          }
        `,
      })
    );

    const groundSparkles = new THREE.Points(spGeo, this.groundSparkleMat);
    this.scene.add(groundSparkles);
  }

  /**
   * Builds a sweeping curved festive rear balustrade (brushed gold posts, draped
   * crimson-velvet ropes, warm fairy-light garlands) and 6 snow-dusted stone
   * Christmas lanterns framing the backdrop behind the wheel (all z <= -1.15).
   */
  private buildBalustradeAndLanterns(): void {
    const group = new THREE.Group();
    this.scene.add(group);

    const bronzeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x242c44,
        metalness: 0.72,
        roughness: 0.34,
      })
    );
    const goldMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe2b658,
        metalness: 0.88,
        roughness: 0.24,
      })
    );
    const velvetRopeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x8f1528,
        roughness: 0.78,
        metalness: 0.06,
      })
    );
    this.garlandBulbMat = this.track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffd98a).multiplyScalar(2.0),
      })
    );

    // 9 curved rear balustrade posts along r = 6.95m, spanning -72 deg to +72 deg behind wheel
    const postCount = 9;
    const arcRadius = 6.95;
    const baseY = -0.505;
    const postTopPositions: THREE.Vector3[] = [];

    const postBaseGeo = this.track(new THREE.CylinderGeometry(0.14, 0.19, 0.14, 16));
    const postShaftGeo = this.track(new THREE.CylinderGeometry(0.055, 0.075, 0.92, 16));
    const postCollarGeo = this.track(new THREE.TorusGeometry(0.08, 0.024, 10, 18));
    postCollarGeo.rotateX(Math.PI / 2);
    const postOrbGeo = this.track(new THREE.SphereGeometry(0.105, 16, 12));

    for (let i = 0; i < postCount; i++) {
      const t = i / (postCount - 1);
      const angle = (t - 0.5) * THREE.MathUtils.degToRad(144);
      const x = Math.sin(angle) * arcRadius;
      const z = -Math.cos(angle) * arcRadius;

      const post = new THREE.Group();
      post.position.set(x, baseY, z);

      const pBase = new THREE.Mesh(postBaseGeo, bronzeMat);
      pBase.position.y = 0.07;
      pBase.castShadow = true;
      pBase.receiveShadow = true;
      post.add(pBase);

      const pShaft = new THREE.Mesh(postShaftGeo, bronzeMat);
      pShaft.position.y = 0.56;
      pShaft.castShadow = true;
      post.add(pShaft);

      const pCollar = new THREE.Mesh(postCollarGeo, goldMat);
      pCollar.position.y = 0.98;
      post.add(pCollar);

      const pOrb = new THREE.Mesh(postOrbGeo, goldMat);
      pOrb.position.y = 1.10;
      post.add(pOrb);

      group.add(post);
      postTopPositions.push(new THREE.Vector3(x, baseY + 0.96, z));
    }

    // Draped crimson velvet ropes + glowing warm fairy light garland strands between posts
    const garlandBulbGeo = this.track(new THREE.SphereGeometry(0.036, 8, 8));
    const bulbMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (let i = 0; i < postTopPositions.length - 1; i++) {
      const p0 = postTopPositions[i];
      const p1 = postTopPositions[i + 1];
      const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
      mid.y -= 0.28;

      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p1);
      const ropeGeo = this.track(new THREE.TubeGeometry(curve, 18, 0.034, 8, false));
      const rope = new THREE.Mesh(ropeGeo, velvetRopeMat);
      group.add(rope);

      // 7 glowing warm fairy bulbs tucked along each festive swag
      for (let b = 1; b <= 7; b++) {
        const pt = curve.getPoint(b / 8);
        dummy.position.set(pt.x, pt.y - 0.055, pt.z);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        bulbMatrices.push(dummy.matrix.clone());
      }
    }

    const garlandInst = this.track(
      new THREE.InstancedMesh(garlandBulbGeo, this.garlandBulbMat, bulbMatrices.length)
    );
    for (let i = 0; i < bulbMatrices.length; i++) {
      garlandInst.setMatrixAt(i, bulbMatrices[i]);
    }
    garlandInst.instanceMatrix.needsUpdate = true;
    group.add(garlandInst);

    // 6 Glowing Snow-Dusted Stone Christmas Lantern Pillars
    const stoneMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x3b4861,
        roughness: 0.84,
        metalness: 0.08,
      })
    );
    const ironMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x161c29,
        metalness: 0.76,
        roughness: 0.32,
      })
    );
    const snowCapMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe6f1ff,
        roughness: 0.85,
        metalness: 0.02,
      })
    );

    const plinthGeo = this.track(new THREE.BoxGeometry(0.62, 0.26, 0.62));
    const pillarGeo = this.track(new THREE.CylinderGeometry(0.18, 0.24, 1.18, 8));
    const capGeo = this.track(new THREE.BoxGeometry(0.54, 0.1, 0.54));
    const glassGeo = this.track(new THREE.CylinderGeometry(0.16, 0.14, 0.44, 6));
    const flameGeo = this.track(new THREE.SphereGeometry(0.085, 10, 8));
    const roofGeo = this.track(new THREE.ConeGeometry(0.36, 0.26, 6));
    const snowRoofGeo = this.track(new THREE.ConeGeometry(0.37, 0.14, 6));
    const mullionGeo = this.track(new THREE.CylinderGeometry(0.015, 0.015, 0.46, 6));

    const lanternSpots: Array<{ pos: [number, number, number]; hasLight: boolean }> = [
      { pos: [-5.85, -0.505, -1.2], hasLight: true },
      { pos: [5.85, -0.505, -1.2], hasLight: true },
      { pos: [-7.15, -0.71, -4.3], hasLight: false },
      { pos: [7.15, -0.71, -4.3], hasLight: false },
      { pos: [-3.75, -0.71, -7.25], hasLight: false },
      { pos: [3.75, -0.71, -7.25], hasLight: false },
    ];

    lanternSpots.forEach((spot, idx) => {
      const lantern = new THREE.Group();
      lantern.position.set(spot.pos[0], spot.pos[1], spot.pos[2]);

      const plinth = new THREE.Mesh(plinthGeo, stoneMat);
      plinth.position.y = 0.13;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      lantern.add(plinth);

      const pillar = new THREE.Mesh(pillarGeo, stoneMat);
      pillar.position.y = 0.82;
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      lantern.add(pillar);

      const cap = new THREE.Mesh(capGeo, stoneMat);
      cap.position.y = 1.44;
      lantern.add(cap);

      const glassMat = this.track(
        new THREE.MeshStandardMaterial({
          color: 0xffd794,
          emissive: 0xff9e38,
          emissiveIntensity: 1.5,
          roughness: 0.2,
          transparent: true,
          opacity: 0.85,
        })
      );
      const glass = new THREE.Mesh(glassGeo, glassMat);
      glass.position.y = 1.71;
      lantern.add(glass);

      const flameMat = this.track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(0xfff1bf).multiplyScalar(2.4),
        })
      );
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.y = 1.69;
      flame.scale.set(0.8, 1.35, 0.8);
      lantern.add(flame);

      // 4 dark-iron lantern mullions
      for (let m = 0; m < 4; m++) {
        const ma = (m / 4) * Math.PI * 2 + Math.PI / 4;
        const mul = new THREE.Mesh(mullionGeo, ironMat);
        mul.position.set(Math.cos(ma) * 0.17, 1.71, Math.sin(ma) * 0.17);
        lantern.add(mul);
      }

      const roof = new THREE.Mesh(roofGeo, ironMat);
      roof.position.y = 2.04;
      lantern.add(roof);

      const snowRoof = new THREE.Mesh(snowRoofGeo, snowCapMat);
      snowRoof.position.y = 2.12;
      lantern.add(snowRoof);

      group.add(lantern);
      this.lanterns.push({
        flameMesh: flame,
        flameMat,
        glassMat,
        seed: idx * 1.9 + 0.5,
      });

      if (spot.hasLight) {
        const pt = new THREE.PointLight(0xffad52, 5.2, 7.8, 1.8);
        pt.position.set(spot.pos[0], spot.pos[1] + 1.78, spot.pos[2]);
        this.scene.add(pt);
        this.wingLanternLights.push(pt);
      }
    });
  }

  /**
   * Generates high-resolution procedural PBR maps for Nordmann spruce pine needles:
   * dense multi-directional needle sprays, deep shadowed crevices, frosted tips,
   * matching fibrous bump relief, and matte organic roughness.
   */
  private createPineNeedleTextures(): {
    map: THREE.CanvasTexture;
    bumpMap: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 512;
    const albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = size;
    albedoCanvas.height = size;
    const actx = albedoCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    // Deep recessed spruce shadow bed
    actx.fillStyle = '#07180f';
    actx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#1a1a1a';
    bctx.fillRect(0, 0, size, size);
    rctx.fillStyle = '#e5e5e5';
    rctx.fillRect(0, 0, size, size);

    const rng = createRng(601225);

    // Draw dark woody twig midribs running along V (top-to-bottom)
    for (let t = 0; t < 24; t++) {
      const tx = rng() * size;
      actx.strokeStyle = 'rgba(42, 26, 15, 0.55)';
      actx.lineWidth = 2.5 + rng() * 2.5;
      actx.beginPath();
      actx.moveTo(tx, 0);
      actx.lineTo(tx + (rng() - 0.5) * 32, size);
      actx.stroke();
    }

    // Layer 5,400 individual directional spruce needles in feathery herringbone sprays
    const needlePalette = [
      '#0b2a19',
      '#103823',
      '#174a2f',
      '#1e593a',
      '#246444',
      '#2d6c50',
      '#134028',
      '#39745c',
    ];

    for (let layer = 0; layer < 3; layer++) {
      const count = layer === 0 ? 2000 : layer === 1 ? 2100 : 1300;
      for (let i = 0; i < count; i++) {
        const cx = rng() * size;
        const cy = rng() * size;
        const side = rng() > 0.5 ? 1 : -1;
        const angle = Math.PI * 0.5 + side * (0.28 + rng() * 0.72) + (rng() - 0.5) * 0.25;
        const len = (layer === 0 ? 18 : layer === 1 ? 15 : 12) + rng() * 14;
        const width = layer === 0 ? 2.8 : layer === 1 ? 2.1 : 1.5;

        const isFrosted = layer === 2 && rng() > 0.78;
        const col = isFrosted
          ? rng() > 0.45
            ? '#6f9c92'
            : '#8fb5ae'
          : needlePalette[Math.floor(rng() * needlePalette.length)];

        const bumpVal =
          layer === 0
            ? 85 + Math.floor(rng() * 45)
            : layer === 1
              ? 135 + Math.floor(rng() * 55)
              : 185 + Math.floor(rng() * 65);
        const roughVal = isFrosted ? 202 : 214 + Math.floor(rng() * 28);

        // Tile seamlessly across borders so UVs wrap cleanly
        for (const ox of [-size, 0, size]) {
          for (const oy of [-size, 0, size]) {
            const sx = cx + ox;
            const sy = cy + oy;
            if (sx < -36 || sx > size + 36 || sy < -36 || sy > size + 36) continue;
            const ex = sx + Math.cos(angle) * len;
            const ey = sy + Math.sin(angle) * len;

            actx.strokeStyle = col;
            actx.lineWidth = width;
            actx.lineCap = 'round';
            actx.beginPath();
            actx.moveTo(sx, sy);
            actx.lineTo(ex, ey);
            actx.stroke();

            bctx.strokeStyle = `rgb(${bumpVal},${bumpVal},${bumpVal})`;
            bctx.lineWidth = width;
            bctx.lineCap = 'round';
            bctx.beginPath();
            bctx.moveTo(sx, sy);
            bctx.lineTo(ex, ey);
            bctx.stroke();

            rctx.strokeStyle = `rgb(${roughVal},${roughVal},${roughVal})`;
            rctx.lineWidth = width + 0.5;
            rctx.beginPath();
            rctx.moveTo(sx, sy);
            rctx.lineTo(ex, ey);
            rctx.stroke();
          }
        }
      }
    }

    const setup = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
      const tex = this.track(new THREE.CanvasTexture(canvas));
      if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      return tex;
    };

    return {
      map: setup(albedoCanvas, true),
      bumpMap: setup(bumpCanvas, false),
      roughnessMap: setup(roughCanvas, false),
    };
  }

  /**
   * Generates gnarled dark spruce bark albedo & bump maps for trunks and exposed lower limbs.
   */
  private createSpruceBarkTextures(): {
    map: THREE.CanvasTexture;
    bumpMap: THREE.CanvasTexture;
  } {
    const size = 256;
    const colCanvas = document.createElement('canvas');
    colCanvas.width = size;
    colCanvas.height = size;
    const cctx = colCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    cctx.fillStyle = '#2d1c12';
    cctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#606060';
    bctx.fillRect(0, 0, size, size);

    const rng = createRng(602225);

    // Flaky vertical spruce bark plates & deep dark fissures
    for (let i = 0; i < 240; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const w = 4 + rng() * 14;
      const h = 24 + rng() * 68;
      const isFissure = rng() < 0.34;

      cctx.fillStyle = isFissure
        ? '#140c08'
        : rng() > 0.5
          ? '#3f281a'
          : rng() > 0.25
            ? '#4d3221'
            : '#584031';
      bctx.fillStyle = isFissure ? '#181818' : rng() > 0.4 ? '#b8b8b8' : '#e0e0e0';

      for (const oy of [-size, 0, size]) {
        cctx.fillRect(x, y + oy, w, h);
        bctx.fillRect(x, y + oy, w, h);
      }
    }

    // Subtle frosty snow dusting in tiny bark crevices
    for (let i = 0; i < 120; i++) {
      const x = rng() * size;
      const y = rng() * size;
      cctx.fillStyle = `rgba(190, 212, 232, ${(0.08 + rng() * 0.14).toFixed(3)})`;
      cctx.fillRect(x, y, 2 + rng() * 5, 3 + rng() * 8);
    }

    const map = this.track(new THREE.CanvasTexture(colCanvas));
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(2, 5);

    const bumpMap = this.track(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.repeat.set(2, 5);

    return { map, bumpMap };
  }

  /**
   * Generates powdery fluffy bough snow albedo, bump & micro-sparkle roughness maps.
   */
  private createTreeSnowTextures(): {
    map: THREE.CanvasTexture;
    bumpMap: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 512;
    const colCanvas = document.createElement('canvas');
    colCanvas.width = size;
    colCanvas.height = size;
    const cctx = colCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    cctx.fillStyle = '#ddebf9';
    cctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, size, size);
    rctx.fillStyle = '#c8c8c8';
    rctx.fillRect(0, 0, size, size);

    const rng = createRng(603225);

    // Soft organic powdery snow clumps
    for (let i = 0; i < 420; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 10 + rng() * 28;
      const bright = rng() > 0.35;

      const grad = cctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, bright ? 'rgba(255,255,255,0.22)' : 'rgba(155,188,228,0.16)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      cctx.fillStyle = grad;
      cctx.beginPath();
      cctx.arc(x, y, r, 0, Math.PI * 2);
      cctx.fill();

      const bgrad = bctx.createRadialGradient(x, y, 0, x, y, r);
      bgrad.addColorStop(0, bright ? 'rgba(235,235,235,0.3)' : 'rgba(40,40,40,0.25)');
      bgrad.addColorStop(1, 'rgba(128,128,128,0)');
      bctx.fillStyle = bgrad;
      bctx.beginPath();
      bctx.arc(x, y, r, 0, Math.PI * 2);
      bctx.fill();
    }

    // Crisp micro-crystalline ice glints in roughness map
    for (let i = 0; i < 1600; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const isGlint = rng() > 0.88;
      rctx.fillStyle = isGlint ? '#303030' : '#d2d2d2';
      rctx.fillRect(x, y, isGlint ? 2 : 3, isGlint ? 2 : 3);
    }

    const setup = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
      const tex = this.track(new THREE.CanvasTexture(canvas));
      if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      return tex;
    };

    return {
      map: setup(colCanvas, true),
      bumpMap: setup(bumpCanvas, false),
      roughnessMap: setup(roughCanvas, false),
    };
  }

  /**
   * Builds one sculpted 3D drooping Nordmann spruce pine bough spray in local space
   * (extending outward along +Z with gravity sag, upturned Nordmann tip, serrated
   * feathery edges, vaulted volumetric cross-section, and baked AO vertex colors).
   */
  private buildPineSprayGeometry(
    length: number,
    maxWidth: number,
    thickness: number,
    droop: number,
    tipCurl: number,
    seed: number,
    segs = 6
  ): THREE.BufferGeometry {
    const ringVerts = 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];

    const innerShadow = new THREE.Color(0x28382f);
    const undersideShade = new THREE.Color(0x526b5f);
    const midLush = new THREE.Color(0xd2e6d9);
    const outerTip = new THREE.Color(0xf2faf6);
    const tmpCol = new THREE.Color();

    const rings: Array<Array<{ x: number; y: number; z: number; u: number; v: number; c: THREE.Color }>> = [];

    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const z = u * length;
      // Graceful gravity droop under winter snow + classic Nordmann upward tip curl
      const spineY =
        -Math.sin(u * Math.PI * 0.74) * droop * length -
        u * 0.14 * length +
        Math.pow(u, 3.0) * tipCurl * length;

      // Serrated multi-lobed pine frond silhouette width envelope
      const baseEnv = Math.sin(Math.pow(u, 0.72) * Math.PI * 0.94);
      const serration = 0.84 + 0.16 * Math.sin(u * Math.PI * 5.0 + seed);
      const w = Math.max(0.015, maxWidth * (0.28 * (1 - u) + 0.96 * baseEnv) * serration * (1 - u * 0.12));

      const topH = thickness * (0.72 + 0.28 * Math.sin(u * Math.PI)) * (1 - u * 0.55);
      const botH = thickness * 0.52 * (1 - u * 0.65);

      const radialAO = smoothstep(0.0, 0.58, u);
      const ring: Array<{ x: number; y: number; z: number; u: number; v: number; c: THREE.Color }> = [];

      // 6-vertex vaulted cross-section ordered CCW when looking from +Z toward origin
      const pts: Array<[number, number, number, number]> = [
        [0, spineY + topH, 0.5, 1.0], // 0: top center ridge
        [-w * 0.54, spineY + topH * 0.45, 0.24, 0.94], // 1: left shoulder
        [-w, spineY - botH * 0.22, 0.0, 0.82], // 2: left feathery edge
        [0, spineY - botH, 0.5, 0.45], // 3: shaded underside keel
        [w, spineY - botH * 0.22, 1.0, 0.82], // 4: right feathery edge
        [w * 0.54, spineY + topH * 0.45, 0.76, 0.94], // 5: right shoulder
      ];

      for (let k = 0; k < ringVerts; k++) {
        const [px, py, texU, vertLight] = pts[k];
        // Subtle organic jagged feather offset along outer wing edges
        const edgeJitter =
          (k === 2 || k === 4) ? Math.sin(s * 2.7 + seed + k) * 0.04 * length : 0;

        tmpCol.copy(innerShadow).lerp(midLush, radialAO);
        if (u > 0.62) {
          tmpCol.lerp(outerTip, smoothstep(0.62, 1.0, u) * 0.45);
        }
        if (vertLight < 0.6) {
          tmpCol.lerp(undersideShade, 0.62);
        } else {
          tmpCol.multiplyScalar(vertLight);
        }

        ring.push({
          x: px,
          y: py + (k === 2 || k === 4 ? -0.025 * Math.sin(u * Math.PI) : 0),
          z: z + edgeJitter,
          u: texU * 1.4,
          v: u * length * 1.55,
          c: tmpCol.clone(),
        });
      }
      rings.push(ring);
    }

    const pushVert = (v: { x: number; y: number; z: number; u: number; v: number; c: THREE.Color }): void => {
      positions.push(v.x, v.y, v.z);
      uvs.push(v.u, v.v);
      colors.push(v.c.r, v.c.g, v.c.b);
    };

    // Stitch CCW outward quads along segments
    for (let s = 0; s < segs; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      for (let k = 0; k < ringVerts; k++) {
        const kn = (k + 1) % ringVerts;
        const a = r0[k];
        const b = r0[kn];
        const c = r1[kn];
        const d = r1[k];
        pushVert(a);
        pushVert(b);
        pushVert(c);
        pushVert(a);
        pushVert(c);
        pushVert(d);
      }
    }

    // Tapered feathery tip cap
    const lastRing = rings[segs];
    const tipZ = length * 1.09;
    const tipY =
      (-Math.sin(Math.PI * 0.74) * droop - 0.14 + tipCurl * 1.08) * length + 0.015;
    const tipVert = {
      x: 0,
      y: tipY,
      z: tipZ,
      u: 0.7,
      v: length * 1.7,
      c: outerTip.clone(),
    };
    for (let k = 0; k < ringVerts; k++) {
      const kn = (k + 1) % ringVerts;
      pushVert(lastRing[k]);
      pushVert(lastRing[kn]);
      pushVert(tipVert);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds an organic rounded pillow of heavy winter snow draped cleanly along
   * the upper surface of a drooping Nordmann spruce bough.
   */
  private buildBoughSnowDriftGeometry(
    length: number,
    maxWidth: number,
    boughThickness: number,
    droop: number,
    tipCurl: number,
    startU: number,
    endU: number,
    snowHeight: number,
    seed: number
  ): THREE.BufferGeometry {
    const segs = 5;
    const ringVerts = 6;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];

    const snowCrest = new THREE.Color(0xf6faff);
    const snowEdge = new THREE.Color(0xc5dcf5);
    const snowUnder = new THREE.Color(0x88aad4);

    const rings: Array<Array<{ x: number; y: number; z: number; u: number; v: number; c: THREE.Color }>> = [];

    for (let s = 0; s <= segs; s++) {
      const localT = s / segs;
      const u = THREE.MathUtils.lerp(startU, endU, localT);
      const z = u * length;
      const spineY =
        -Math.sin(u * Math.PI * 0.74) * droop * length -
        u * 0.14 * length +
        Math.pow(u, 3.0) * tipCurl * length;

      const baseEnv = Math.sin(Math.pow(u, 0.72) * Math.PI * 0.94);
      const serration = 0.85 + 0.15 * Math.sin(u * Math.PI * 5.0 + seed);
      const boughW = Math.max(0.02, maxWidth * (0.28 * (1 - u) + 0.96 * baseEnv) * serration * (1 - u * 0.12));
      const boughTopH = boughThickness * (0.72 + 0.28 * Math.sin(u * Math.PI)) * (1 - u * 0.55);

      // Pinch snow cushion smoothly to zero at startU & endU with lumpy pillow fullness in between
      const capEnv = Math.sin(localT * Math.PI);
      const clump = 0.84 + 0.22 * Math.sin(localT * Math.PI * 3.0 + seed * 1.7);
      const sw = boughW * (0.58 + 0.32 * capEnv) * clump;
      const sh = snowHeight * Math.pow(capEnv, 0.65) * clump;
      const baseY = spineY + boughTopH * 0.52;

      const pts: Array<[number, number, number, THREE.Color]> = [
        [0, baseY + sh * 1.28, 0.5, snowCrest],
        [-sw * 0.58, baseY + sh * 0.92, 0.22, snowCrest],
        [-sw, baseY + sh * 0.14, 0.0, snowEdge],
        [0, baseY - sh * 0.12, 0.5, snowUnder],
        [sw, baseY + sh * 0.14, 1.0, snowEdge],
        [sw * 0.58, baseY + sh * 0.92, 0.78, snowCrest],
      ];

      const ring = pts.map(([px, py, tu, col]) => ({
        x: px,
        y: py,
        z,
        u: tu,
        v: localT * 1.4,
        c: col,
      }));
      rings.push(ring);
    }

    const pushVert = (v: { x: number; y: number; z: number; u: number; v: number; c: THREE.Color }): void => {
      positions.push(v.x, v.y, v.z);
      uvs.push(v.u, v.v);
      colors.push(v.c.r, v.c.g, v.c.b);
    };

    for (let s = 0; s < segs; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      for (let k = 0; k < ringVerts; k++) {
        const kn = (k + 1) % ringVerts;
        pushVert(r0[k]);
        pushVert(r0[kn]);
        pushVert(r1[kn]);
        pushVert(r0[k]);
        pushVert(r1[kn]);
        pushVert(r1[k]);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds one complete Blender-grade Nordmann Spruce tree archetype:
   * curved gnarled trunk + exposed lower branch limbs + 10 staggered bough whorls
   * + dense feathered crown spire + organic draped heavy snow drifts + catenary
   * fairy-light garland cables + exact anchor lists for bulbs, baubles & pinecones.
   */
  private createNordmannSpruceArchetype(seed: number): TreeArchetypeData {
    const rng = createRng(seed);
    const barkGeos: THREE.BufferGeometry[] = [];
    const foliageGeos: THREE.BufferGeometry[] = [];
    const snowGeos: THREE.BufferGeometry[] = [];
    const garlandGeos: THREE.BufferGeometry[] = [];

    const anchors: TreeBoughAnchor[] = [];
    const baubleSpots: Array<{ pos: THREE.Vector3; radius: number; variant: number }> = [];
    const pineconeSpots: Array<{ pos: THREE.Vector3; rotY: number; tilt: number; scale: number }> = [];

    // 1. Gently curved gnarled bark trunk (y = 0.0 .. 5.28)
    const trunkHeight = 5.28;
    const trunkGeo = new THREE.CylinderGeometry(0.042, 0.29, trunkHeight, 12, 14, false);
    trunkGeo.translate(0, trunkHeight * 0.5, 0);
    const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      const x = tPos.getX(i);
      const y = tPos.getY(i);
      const z = tPos.getZ(i);
      const hFrac = y / trunkHeight;
      // Subtle organic natural trunk sway & flared root buttress
      const swayX = Math.sin(hFrac * Math.PI * 1.4 + seed) * 0.055 * (1 - hFrac * 0.4);
      const swayZ = Math.cos(hFrac * Math.PI * 1.1 - seed) * 0.045 * (1 - hFrac * 0.4);
      const rootFlare = y < 0.6 ? 1 + (1 - y / 0.6) * 0.26 * (0.7 + 0.3 * Math.sin(Math.atan2(z, x) * 5)) : 1;
      tPos.setXYZ(i, x * rootFlare + swayX, y, z * rootFlare + swayZ);
    }
    trunkGeo.computeVertexNormals();
    barkGeos.push(trunkGeo);

    const getTrunkCenter = (y: number): { x: number; z: number } => {
      const hFrac = Math.min(1, Math.max(0, y / trunkHeight));
      return {
        x: Math.sin(hFrac * Math.PI * 1.4 + seed) * 0.055 * (1 - hFrac * 0.4),
        z: Math.cos(hFrac * Math.PI * 1.1 - seed) * 0.045 * (1 - hFrac * 0.4),
      };
    };

    // 2. 10 Richly Layered Staggered Pine Bough Whorls (96+ drooping sculpted 3D boughs!)
    const whorls = [
      { y: 0.78, count: 13, length: 1.92, width: 0.60, thick: 0.23, droop: 0.24, curl: 0.17, snowProb: 0.88 },
      { y: 1.24, count: 12, length: 1.76, width: 0.56, thick: 0.22, droop: 0.23, curl: 0.17, snowProb: 0.90 },
      { y: 1.70, count: 11, length: 1.56, width: 0.52, thick: 0.20, droop: 0.22, curl: 0.16, snowProb: 0.92 },
      { y: 2.15, count: 10, length: 1.38, width: 0.48, thick: 0.19, droop: 0.21, curl: 0.16, snowProb: 0.94 },
      { y: 2.58, count: 10, length: 1.20, width: 0.44, thick: 0.18, droop: 0.20, curl: 0.15, snowProb: 0.95 },
      { y: 3.00, count: 9, length: 1.03, width: 0.40, thick: 0.17, droop: 0.18, curl: 0.15, snowProb: 0.95 },
      { y: 3.40, count: 8, length: 0.86, width: 0.36, thick: 0.15, droop: 0.17, curl: 0.14, snowProb: 0.96 },
      { y: 3.78, count: 7, length: 0.69, width: 0.31, thick: 0.14, droop: 0.15, curl: 0.13, snowProb: 0.96 },
      { y: 4.14, count: 6, length: 0.53, width: 0.26, thick: 0.13, droop: 0.12, curl: 0.12, snowProb: 0.98 },
      { y: 4.48, count: 6, length: 0.39, width: 0.21, thick: 0.11, droop: 0.09, curl: 0.10, snowProb: 1.0 },
    ];

    const mat4 = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const posVec = new THREE.Vector3();
    const scaleVec = new THREE.Vector3(1, 1, 1);

    const goldenAngle = 2.39996323;

    whorls.forEach((tier, tIdx) => {
      const tierFrac = tIdx / (whorls.length - 1);
      const baseAngle = tIdx * goldenAngle + seed * 0.7;

      for (let b = 0; b < tier.count; b++) {
        const azimuth =
          baseAngle + (b / tier.count) * Math.PI * 2 + (rng() - 0.5) * (0.42 / Math.sqrt(tier.count));
        const yOff = tier.y + (rng() - 0.5) * 0.14;
        const len = tier.length * (0.86 + rng() * 0.26);
        const width = tier.width * (0.88 + rng() * 0.24);
        const thick = tier.thick * (0.9 + rng() * 0.2);
        const droop = tier.droop * (0.85 + rng() * 0.3);
        const curl = tier.curl * (0.85 + rng() * 0.3);
        const pitchTilt = -0.06 + tierFrac * 0.18 + (rng() - 0.5) * 0.09;
        const rollJitter = (rng() - 0.5) * 0.14;

        const trunkC = getTrunkCenter(yOff);
        posVec.set(trunkC.x, yOff, trunkC.z);
        euler.set(-pitchTilt, azimuth, rollJitter, 'YXZ');
        quat.setFromEuler(euler);
        mat4.compose(posVec, quat, scaleVec);

        // Exposed woody branch limb visible beneath the bottom 3 whorls
        if (tIdx < 3 && b % 2 === 0) {
          const limbLen = len * 0.68;
          const limbGeo = new THREE.CylinderGeometry(0.018, 0.046, limbLen, 5, 1, false);
          limbGeo.rotateX(Math.PI / 2);
          limbGeo.translate(0, -thick * 0.42, limbLen * 0.5);
          limbGeo.applyMatrix4(mat4);
          barkGeos.push(limbGeo);
        }

        // Main sculpted pine bough spray
        const mainSpray = this.buildPineSprayGeometry(
          len,
          width,
          thick,
          droop,
          curl,
          seed + tIdx * 17 + b * 3.1
        );
        mainSpray.applyMatrix4(mat4);
        foliageGeos.push(mainSpray);

        // Secondary lateral sub-shoots branching left & right for lush bushy 3D volume
        if (tIdx < 8) {
          const shootPairs = tIdx < 4 ? 2 : 1;
          for (let sp = 0; sp < shootPairs; sp++) {
            const attachU = sp === 0 ? 0.44 : 0.68;
            const attachZ = attachU * len;
            const attachY =
              (-Math.sin(attachU * Math.PI * 0.74) * droop - attachU * 0.14 + Math.pow(attachU, 3.0) * curl) *
              len;
            const subLen = len * (sp === 0 ? 0.48 : 0.34);
            const subW = width * (sp === 0 ? 0.58 : 0.46);

            for (const side of [-1, 1] as const) {
              const subSpray = this.buildPineSprayGeometry(
                subLen,
                subW,
                thick * 0.72,
                droop * 0.75,
                curl * 0.8,
                seed + tIdx * 23 + b * 5 + side * 7 + sp,
                4
              );
              const subMat = new THREE.Matrix4().compose(
                new THREE.Vector3(side * width * 0.14, attachY, attachZ),
                new THREE.Quaternion().setFromEuler(
                  new THREE.Euler(0.06, side * (0.56 - sp * 0.08), side * -0.1, 'YXZ')
                ),
                scaleVec
              );
              subSpray.applyMatrix4(subMat);
              subSpray.applyMatrix4(mat4);
              foliageGeos.push(subSpray);
            }
          }
        }

        // Organic heavy winter snow cushion draped on the upper bough surface
        if (rng() < tier.snowProb) {
          const startU = 0.22 + rng() * 0.14;
          const endU = 0.86 + rng() * 0.14;
          const snowH = (0.055 + tierFrac * 0.025 + rng() * 0.032) * (0.85 + len * 0.15);
          const snowDrift = this.buildBoughSnowDriftGeometry(
            len,
            width,
            thick,
            droop,
            curl,
            startU,
            endU,
            snowH,
            seed + tIdx * 31 + b * 2.7
          );
          snowDrift.applyMatrix4(mat4);
          snowGeos.push(snowDrift);
        }

        // Record exact outer bough tip & underside hanging coordinates for garlands, baubles & pinecones
        const tipLocalY = (-Math.sin(0.92 * Math.PI * 0.74) * droop - 0.92 * 0.14 + Math.pow(0.92, 3.0) * curl) * len;
        const tipWorld = new THREE.Vector3(0, tipLocalY + 0.03, len * 0.94).applyMatrix4(mat4);
        const hangLocalY = (-Math.sin(0.76 * Math.PI * 0.74) * droop - 0.76 * 0.14 + Math.pow(0.76, 3.0) * curl) * len;
        const hangWorld = new THREE.Vector3(0, hangLocalY - thick * 0.55 - 0.04, len * 0.78).applyMatrix4(mat4);
        const coneWorld = new THREE.Vector3(
          (rng() - 0.5) * width * 0.35,
          hangLocalY + thick * 0.12,
          len * (0.62 + rng() * 0.16)
        ).applyMatrix4(mat4);

        anchors.push({
          tip: tipWorld,
          hang: hangWorld,
          coneSpot: coneWorld,
          azimuth: ((azimuth % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2),
          tierFrac,
        });
      }
    });

    // 3. Lush Feathered Spire Crown Tuft (y = 4.72 .. 5.38) right beneath the Bethlehem star
    const crownLevels = [
      { y: 4.74, count: 6, len: 0.34, w: 0.18, tilt: 0.32 },
      { y: 4.98, count: 5, len: 0.26, w: 0.14, tilt: 0.52 },
      { y: 5.18, count: 4, len: 0.19, w: 0.10, tilt: 0.76 },
    ];
    crownLevels.forEach((lvl, li) => {
      const tc = getTrunkCenter(lvl.y);
      for (let c = 0; c < lvl.count; c++) {
        const az = (c / lvl.count) * Math.PI * 2 + li * 1.1 + seed;
        const spray = this.buildPineSprayGeometry(
          lvl.len,
          lvl.w,
          0.085,
          0.05,
          0.08,
          seed + li * 11 + c,
          4
        );
        posVec.set(tc.x, lvl.y, tc.z);
        euler.set(-lvl.tilt, az, 0, 'YXZ');
        quat.setFromEuler(euler);
        mat4.compose(posVec, quat, scaleVec);
        spray.applyMatrix4(mat4);
        foliageGeos.push(spray);

        const capSnow = this.buildBoughSnowDriftGeometry(
          lvl.len,
          lvl.w,
          0.085,
          0.05,
          0.08,
          0.25,
          0.95,
          0.048,
          seed + li * 19 + c
        );
        capSnow.applyMatrix4(mat4);
        snowGeos.push(capSnow);
      }
    });

    // 4. Draped Catenary Fairy-Light Garland Cable spiraling naturally from bough tip to bough tip
    const spiralTurns = 5.4;
    const sampleCount = 34;
    const garlandAnchorPts: THREE.Vector3[] = [];
    for (let s = 0; s < sampleCount; s++) {
      const frac = s / (sampleCount - 1);
      const targetAngle = (frac * spiralTurns * Math.PI * 2 + seed * 0.5) % (Math.PI * 2);
      const targetY = 0.85 + frac * 3.85;

      // Snap smoothly to nearest actual outer bough tip at this height & azimuth!
      let best: TreeBoughAnchor | null = null;
      let bestScore = Infinity;
      for (const a of anchors) {
        let dAng = Math.abs(a.azimuth - targetAngle);
        if (dAng > Math.PI) dAng = Math.PI * 2 - dAng;
        const dy = Math.abs(a.tip.y - targetY);
        const score = dy * 2.2 + dAng * 0.9;
        if (score < bestScore) {
          bestScore = score;
          best = a;
        }
      }
      if (best) {
        // Push outward by 0.04m so garland drapes cleanly over outer needles
        const out = new THREE.Vector3(best.tip.x, 0, best.tip.z).normalize().multiplyScalar(0.045);
        garlandAnchorPts.push(new THREE.Vector3(best.tip.x + out.x, best.tip.y - 0.02, best.tip.z + out.z));
      }
    }

    const bulbPoints: Array<{ pos: THREE.Vector3; warmVariant: number }> = [];
    for (let i = 0; i < garlandAnchorPts.length - 1; i++) {
      const p0 = garlandAnchorPts[i];
      const p1 = garlandAnchorPts[i + 1];
      const span = p0.distanceTo(p1);
      const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
      // Push catenary curve gently outward past the canopy radius & droop naturally with gravity
      const midHoriz = new THREE.Vector3(mid.x, 0, mid.z);
      const r0 = Math.hypot(p0.x, p0.z);
      const r1 = Math.hypot(p1.x, p1.z);
      const targetR = (r0 + r1) * 0.5 + 0.04;
      if (midHoriz.lengthSq() > 0.001) {
        midHoriz.setLength(targetR);
        mid.x = midHoriz.x;
        mid.z = midHoriz.z;
      }
      mid.y -= Math.min(0.24, 0.08 + span * 0.14);

      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p1);
      const cableGeo = new THREE.TubeGeometry(curve, 7, 0.011, 5, false);
      garlandGeos.push(cableGeo);

      // Hang 2 to 3 miniature glass fairy bulbs cleanly along each draped catenary swag
      const bulbsOnSpan = span > 0.62 ? 3 : 2;
      for (let b = 0; b < bulbsOnSpan; b++) {
        const t = (b + 0.5) / bulbsOnSpan;
        const pt = curve.getPoint(t);
        pt.y -= 0.026;
        bulbPoints.push({
          pos: pt,
          warmVariant: (i + b) % 2,
        });
      }
    }

    // 5. Select Hand-Blown Glass Bauble hanging points directly underneath outer boughs
    //    and warm brown Pinecone nestling spots (strictly anchored to real boughs!)
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (a.tierFrac < 0.88 && i % 3 === 1) {
        const rad = (0.088 + rng() * 0.036) * (1.0 - a.tierFrac * 0.28);
        baubleSpots.push({
          pos: new THREE.Vector3(a.hang.x, a.hang.y - rad * 0.85, a.hang.z),
          radius: rad,
          variant: baubleSpots.length % 4,
        });
      } else if (a.tierFrac < 0.82 && i % 6 === 2) {
        pineconeSpots.push({
          pos: a.coneSpot.clone(),
          rotY: a.azimuth + (rng() - 0.5) * 0.6,
          tilt: 0.22 + rng() * 0.35,
          scale: (0.85 + rng() * 0.35) * (1.0 - a.tierFrac * 0.22),
        });
      }
    }

    // Merge all static archetype meshes into 4 ultra-fast BufferGeometries & dispose pieces
    const barkGeo = this.track(mergeStaticGeometries(barkGeos));
    const foliageGeo = this.track(mergeStaticGeometries(foliageGeos));
    const snowGeo = this.track(mergeStaticGeometries(snowGeos));
    const garlandGeo = this.track(mergeStaticGeometries(garlandGeos));

    for (const g of barkGeos) g.dispose();
    for (const g of foliageGeos) g.dispose();
    for (const g of snowGeos) g.dispose();
    for (const g of garlandGeos) g.dispose();

    return {
      barkGeo,
      foliageGeo,
      snowGeo,
      garlandGeo,
      bulbPoints,
      baubleSpots,
      pineconeSpots,
      crownY: 5.42,
    };
  }

  /**
   * Builds a sculpted 3D faceted beveled brass 8-point Bethlehem star geometry
   * with sharp raised ridge pyramids so spotlights catch crisp metallic highlights.
   */
  private createFacetedBethlehemStarGeometry(
    majorR: number,
    minorR: number,
    innerR: number,
    depth: number
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const points = 8; // alternating tall cardinal & medium diagonal rays
    const ring: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < points * 2; i++) {
      const a = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2;
      let r: number;
      if (i % 2 === 1) {
        r = innerR;
      } else {
        const rayIdx = i / 2;
        // Elongate bottom/top cardinal spires slightly for classic Bethlehem silhouette
        r = rayIdx % 2 === 0 ? (rayIdx === 2 ? majorR * 1.12 : majorR) : minorR;
      }
      ring.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }

    const total = ring.length;
    for (let i = 0; i < total; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % total];
      // Front faceted pyramid triangle (+Z apex)
      positions.push(0, 0, depth, p0.x, p0.y, 0, p1.x, p1.y, 0);
      // Back faceted pyramid triangle (-Z apex)
      positions.push(0, 0, -depth, p1.x, p1.y, 0, p0.x, p0.y, 0);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return this.track(geo);
  }

  /**
   * Builds a miniature hand-blown glass teardrop fairy-light bulb geometry.
   */
  private createFairyBulbGeometry(): THREE.BufferGeometry {
    const pts = [
      new THREE.Vector2(0.001, -0.044),
      new THREE.Vector2(0.015, -0.032),
      new THREE.Vector2(0.023, -0.012),
      new THREE.Vector2(0.021, 0.008),
      new THREE.Vector2(0.013, 0.024),
      new THREE.Vector2(0.011, 0.036),
      new THREE.Vector2(0.001, 0.038),
    ];
    return this.track(new THREE.LatheGeometry(pts, 8));
  }

  /**
   * Builds a metallic scalloped ornament crown cap + thin wire hanger loop (unit bauble scale).
   */
  private createBaubleCapAndHangerGeometry(): THREE.BufferGeometry {
    const capGeo = new THREE.CylinderGeometry(0.24, 0.30, 0.24, 8);
    capGeo.translate(0, 1.06, 0);
    const loopGeo = new THREE.TorusGeometry(0.16, 0.034, 6, 12);
    loopGeo.translate(0, 1.32, 0);
    const merged = mergeStaticGeometries([capGeo, loopGeo]);
    capGeo.dispose();
    loopGeo.dispose();
    return this.track(merged);
  }

  /**
   * Builds a sculpted ribbed 3D woodland pinecone geometry.
   */
  private createPineconeGeometry(): THREE.BufferGeometry {
    const pts: THREE.Vector2[] = [];
    const steps = 15;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps; // 0 bottom tip -> 1 top stem
      const env = Math.sin(t * Math.PI) * (0.75 + 0.35 * (1 - t));
      const scaleRidge = 0.78 + 0.26 * Math.abs(Math.sin(t * Math.PI * 5.5));
      const r = Math.max(0.002, 0.068 * env * scaleRidge);
      const y = (t - 0.5) * 0.21;
      pts.push(new THREE.Vector2(r, y));
    }
    return this.track(new THREE.LatheGeometry(pts, 9));
  }

  /**
   * Builds 8 Blender-artist quality Snow-Laden Nordmann Spruce Christmas Trees in a grand
   * crescent behind and flanking the wheel: multi-bough textured pine whorls, draped heavy
   * snow drifts, catenary fairy-light garlands with miniature glass bulbs, hand-blown glass
   * baubles with brass caps & hangers, nestled pinecones, filigree brass Bethlehem star
   * toppers, and clustered wrapped presents around the tree bases.
   */
  private buildChristmasTreesAndPresents(): void {
    const forestGroup = new THREE.Group();
    this.scene.add(forestGroup);

    const rng = createRng(12252025);

    // 1. Shared high-res procedural PBR materials
    const barkTex = this.createSpruceBarkTextures();
    const pineTex = this.createPineNeedleTextures();
    const snowTex = this.createTreeSnowTextures();

    const trunkMat = this.track(
      new THREE.MeshStandardMaterial({
        map: barkTex.map,
        bumpMap: barkTex.bumpMap,
        bumpScale: 0.08,
        roughness: 0.92,
        metalness: 0.03,
      })
    );

    const pineMat = this.track(
      new THREE.MeshStandardMaterial({
        map: pineTex.map,
        bumpMap: pineTex.bumpMap,
        bumpScale: 0.14,
        roughnessMap: pineTex.roughnessMap,
        roughness: 0.9,
        metalness: 0.02,
        vertexColors: true,
      })
    );

    const treeSnowMat = this.track(
      new THREE.MeshStandardMaterial({
        map: snowTex.map,
        bumpMap: snowTex.bumpMap,
        bumpScale: 0.055,
        roughnessMap: snowTex.roughnessMap,
        roughness: 0.8,
        metalness: 0.03,
        vertexColors: true,
      })
    );

    const garlandCableMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x0f2719,
        roughness: 0.65,
        metalness: 0.2,
      })
    );

    // Crisp faceted brushed-brass Bethlehem star + restrained glowing warm amber center jewel
    this.starTopperMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe8be5a,
        emissive: 0xc98b24,
        emissiveIntensity: 0.42,
        metalness: 0.88,
        roughness: 0.22,
      })
    );
    this.starCoreMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xffe49a,
        emissive: 0xffb83c,
        emissiveIntensity: 1.2,
        metalness: 0.35,
        roughness: 0.16,
      })
    );

    // Miniature studio-warm glass fairy-light teardrop bulb materials
    this.fairyBulbWarmMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xfff0c2,
        emissive: 0xffda85,
        emissiveIntensity: 1.65,
        roughness: 0.12,
        metalness: 0.05,
      })
    );
    this.fairyBulbAmberMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xffda94,
        emissive: 0xffb347,
        emissiveIntensity: 1.55,
        roughness: 0.14,
        metalness: 0.05,
      })
    );

    // 2. Build 2 distinct organic Nordmann Spruce tree archetypes (reused cleanly across 8 trees)
    const archetypes = [
      this.createNordmannSpruceArchetype(701),
      this.createNordmannSpruceArchetype(913),
    ];

    // Sculpted filigree brass Bethlehem star topper shared geometries
    const starBodyGeo = this.createFacetedBethlehemStarGeometry(0.38, 0.24, 0.095, 0.075);
    const starRingGeo = this.track(new THREE.TorusGeometry(0.21, 0.016, 10, 32));
    const starStudGeo = this.track(new THREE.SphereGeometry(0.022, 8, 6));
    const starCoreGeo = this.track(new THREE.OctahedronGeometry(0.082, 1));
    const starSpireGeo = this.track(new THREE.ConeGeometry(0.048, 0.19, 10));

    // 8 Hero Christmas trees in a grand winter crescent (z between -3.5 and -9.1, x between -11.3 and +11.2)
    const heroTreeConfigs: Array<{
      x: number;
      y: number;
      z: number;
      scale: number;
      rotY: number;
      arch: number;
    }> = [
      { x: -5.6, y: -0.72, z: -4.2, scale: 1.04, rotY: 0.4, arch: 0 },
      { x: 5.65, y: -0.72, z: -4.3, scale: 1.02, rotY: 1.7, arch: 1 },
      { x: -8.5, y: -0.66, z: -6.5, scale: 1.28, rotY: 2.3, arch: 1 },
      { x: 8.6, y: -0.66, z: -6.3, scale: 1.25, rotY: 0.9, arch: 0 },
      { x: -3.45, y: -0.68, z: -8.9, scale: 1.15, rotY: 3.1, arch: 0 },
      { x: 3.55, y: -0.68, z: -9.1, scale: 1.18, rotY: 4.2, arch: 1 },
      { x: -11.3, y: -0.60, z: -3.5, scale: 1.12, rotY: 1.1, arch: 1 },
      { x: 11.2, y: -0.60, z: -3.7, scale: 1.14, rotY: 2.8, arch: 0 },
    ];

    // Batched instance transform buckets across all 8 trees (minimal draw calls, crisp 60fps!)
    const bulbWarmMatrices: THREE.Matrix4[] = [];
    const bulbAmberMatrices: THREE.Matrix4[] = [];
    const lightPositions: number[] = [];
    const lightPhases: number[] = [];
    const lightColors: number[] = [];

    const baubleRubyMatrices: THREE.Matrix4[] = [];
    const baubleGoldMatrices: THREE.Matrix4[] = [];
    const baublePearlMatrices: THREE.Matrix4[] = [];
    const baubleEmeraldMatrices: THREE.Matrix4[] = [];
    const baubleCapMatrices: THREE.Matrix4[] = [];
    const pineconeMatrices: THREE.Matrix4[] = [];

    const warmCol = new THREE.Color(0xffda85);
    const amberCol = new THREE.Color(0xffb347);
    const dummy = new THREE.Object3D();
    const worldPt = new THREE.Vector3();

    heroTreeConfigs.forEach((cfg) => {
      const arch = archetypes[cfg.arch];
      const tree = new THREE.Group();
      tree.position.set(cfg.x, cfg.y, cfg.z);
      tree.scale.setScalar(cfg.scale);
      tree.rotation.y = cfg.rotY;

      const barkMesh = new THREE.Mesh(arch.barkGeo, trunkMat);
      barkMesh.castShadow = true;
      barkMesh.receiveShadow = true;
      tree.add(barkMesh);

      const foliageMesh = new THREE.Mesh(arch.foliageGeo, pineMat);
      foliageMesh.castShadow = true;
      foliageMesh.receiveShadow = true;
      tree.add(foliageMesh);

      const snowMesh = new THREE.Mesh(arch.snowGeo, treeSnowMat);
      snowMesh.castShadow = false;
      snowMesh.receiveShadow = true;
      tree.add(snowMesh);

      const garlandMesh = new THREE.Mesh(arch.garlandGeo, garlandCableMat);
      tree.add(garlandMesh);

      // Sculpted 3D Filigree Brass Bethlehem Star Topper
      const starGroup = new THREE.Group();
      starGroup.position.y = arch.crownY + 0.14;
      starGroup.rotation.y = -cfg.rotY * 0.45;

      const starSpire = new THREE.Mesh(starSpireGeo, this.starTopperMat);
      starSpire.position.y = -0.25;
      starGroup.add(starSpire);

      const starBody = new THREE.Mesh(starBodyGeo, this.starTopperMat);
      starGroup.add(starBody);

      const starRing = new THREE.Mesh(starRingGeo, this.starTopperMat);
      starGroup.add(starRing);

      for (let st = 0; st < 8; st++) {
        const sa = (st / 8) * Math.PI * 2;
        const stud = new THREE.Mesh(starStudGeo, this.starTopperMat);
        stud.position.set(Math.cos(sa) * 0.21, Math.sin(sa) * 0.21, 0);
        starGroup.add(stud);
      }

      const starCore = new THREE.Mesh(starCoreGeo, this.starCoreMat);
      starGroup.add(starCore);

      tree.add(starGroup);
      this.treeTopStars.push(starGroup);

      forestGroup.add(tree);

      // Compute world transform matrix once for this tree's instanced ornaments, bulbs & pinecones
      tree.updateMatrix();
      const treeMat = tree.matrix;

      // Miniature glass fairy-light teardrop bulbs hanging along the catenary garlands
      for (let bi = 0; bi < arch.bulbPoints.length; bi++) {
        const bp = arch.bulbPoints[bi];
        worldPt.copy(bp.pos).applyMatrix4(treeMat);

        dummy.position.copy(worldPt);
        dummy.rotation.set((rng() - 0.5) * 0.25, rng() * Math.PI * 2, (rng() - 0.5) * 0.25);
        dummy.scale.setScalar(cfg.scale);
        dummy.updateMatrix();

        if (bp.warmVariant === 0) {
          bulbWarmMatrices.push(dummy.matrix.clone());
          lightColors.push(warmCol.r, warmCol.g, warmCol.b);
        } else {
          bulbAmberMatrices.push(dummy.matrix.clone());
          lightColors.push(amberCol.r, amberCol.g, amberCol.b);
        }

        lightPositions.push(worldPt.x, worldPt.y - 0.015 * cfg.scale, worldPt.z);
        lightPhases.push(rng() * Math.PI * 2);
      }

      // Hand-blown glass baubles hanging underneath boughs + metallic crown caps & hangers
      for (let oi = 0; oi < arch.baubleSpots.length; oi++) {
        const bs = arch.baubleSpots[oi];
        worldPt.copy(bs.pos).applyMatrix4(treeMat);

        const s = bs.radius * cfg.scale;
        dummy.position.copy(worldPt);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();

        const m = dummy.matrix.clone();
        baubleCapMatrices.push(m);

        if (bs.variant === 0) {
          baubleRubyMatrices.push(m);
        } else if (bs.variant === 1) {
          baubleGoldMatrices.push(m);
        } else if (bs.variant === 2) {
          baublePearlMatrices.push(m);
        } else {
          baubleEmeraldMatrices.push(m);
        }
      }

      // Woodland pinecones nestled on the spruce boughs
      for (let pi = 0; pi < arch.pineconeSpots.length; pi++) {
        const pc = arch.pineconeSpots[pi];
        worldPt.copy(pc.pos).applyMatrix4(treeMat);

        dummy.position.copy(worldPt);
        dummy.rotation.set(pc.tilt, pc.rotY + cfg.rotY, (rng() - 0.5) * 0.25);
        dummy.scale.setScalar(pc.scale * cfg.scale);
        dummy.updateMatrix();
        pineconeMatrices.push(dummy.matrix.clone());
      }
    });

    const addInstancedBatch = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      matrices: THREE.Matrix4[],
      castShadow = false
    ): void => {
      if (matrices.length === 0) return;
      const inst = this.track(new THREE.InstancedMesh(geo, mat, matrices.length));
      for (let i = 0; i < matrices.length; i++) {
        inst.setMatrixAt(i, matrices[i]);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = castShadow;
      forestGroup.add(inst);
    };

    // 3. Hand-blown glass baubles (4 luxury physical finishes) + scalloped brass caps & wire hangers
    const orbGeo = this.track(new THREE.SphereGeometry(1, 18, 14));
    const capGeo = this.createBaubleCapAndHangerGeometry();

    const rubyBaubleMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xb81228,
        metalness: 0.78,
        roughness: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      })
    );
    const goldBaubleMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xe6bc5a,
        metalness: 0.84,
        roughness: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      })
    );
    const pearlBaubleMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xd8e2ee,
        metalness: 0.68,
        roughness: 0.2,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      })
    );
    const emeraldBaubleMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x13754a,
        metalness: 0.76,
        roughness: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      })
    );
    const baubleCapMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe2b859,
        metalness: 0.9,
        roughness: 0.22,
      })
    );

    addInstancedBatch(orbGeo, rubyBaubleMat, baubleRubyMatrices);
    addInstancedBatch(orbGeo, goldBaubleMat, baubleGoldMatrices);
    addInstancedBatch(orbGeo, pearlBaubleMat, baublePearlMatrices);
    addInstancedBatch(orbGeo, emeraldBaubleMat, baubleEmeraldMatrices);
    addInstancedBatch(capGeo, baubleCapMat, baubleCapMatrices);

    // 4. Sculpted woodland pinecones
    const pineconeGeo = this.createPineconeGeometry();
    const pineconeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x5c3a22,
        roughness: 0.88,
        metalness: 0.04,
      })
    );
    addInstancedBatch(pineconeGeo, pineconeMat, pineconeMatrices);

    // 5. Miniature sculpted teardrop glass fairy-light bulbs along draped garlands
    const fairyBulbGeo = this.createFairyBulbGeometry();
    addInstancedBatch(fairyBulbGeo, this.fairyBulbWarmMat, bulbWarmMatrices);
    addInstancedBatch(fairyBulbGeo, this.fairyBulbAmberMat, bulbAmberMatrices);

    // Subtle delicate filament sparkle halo centered tightly on each 3D glass bulb
    const tlGeo = this.track(new THREE.BufferGeometry());
    tlGeo.setAttribute('position', new THREE.Float32BufferAttribute(lightPositions, 3));
    tlGeo.setAttribute('aColor', new THREE.Float32BufferAttribute(lightColors, 3));
    tlGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(lightPhases, 1));

    this.treeLightsMat = this.track(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
          uIntensity: { value: 1.05 },
          uCelebration: { value: 0.0 },
        },
        vertexShader: /* glsl */ `
          attribute vec3 aColor;
          attribute float aPhase;
          uniform float uTime;
          uniform float uPixelRatio;
          uniform float uCelebration;
          varying vec3 vColor;
          varying float vTwinkle;

          void main() {
            float speed = mix(2.0, 5.4, uCelebration);
            float tw = 0.62 + 0.38 * sin(uTime * speed + aPhase);
            vTwinkle = tw;
            vColor = aColor;

            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            float dist = max(1.2, -mvPos.z);
            gl_PointSize = clamp((16.5 / dist) * uPixelRatio * (0.82 + 0.32 * tw), 1.8, 8.5);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uIntensity;
          varying vec3 vColor;
          varying float vTwinkle;

          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p);
            if (d > 0.5) discard;
            float core = exp(-d * d * 24.0);
            float halo = smoothstep(0.5, 0.0, d) * 0.42;
            float alpha = (core + halo) * (0.42 + 0.45 * vTwinkle);
            gl_FragColor = vec4(vColor * (1.05 + core * 0.75) * uIntensity, clamp(alpha, 0.0, 0.9));
          }
        `,
      })
    );
    const treeLights = new THREE.Points(tlGeo, this.treeLightsMat);
    forestGroup.add(treeLights);

    // Decorative Wrapped 3D Presents clustered around tree bases & rear stage perimeter
    // (100% clear of GIFT_POS (0, 0, 3.6) and all camera fly-by paths!)
    this.buildDecorativePresents(forestGroup, rng);
  }

  private buildDecorativePresents(parent: THREE.Group, rng: () => number): void {
    const boxGeo = this.track(new THREE.BoxGeometry(1, 1, 1));
    const lidGeo = this.track(new THREE.BoxGeometry(1.06, 0.2, 1.06));
    const ribbonXGeo = this.track(new THREE.BoxGeometry(1.08, 1.03, 0.16));
    const ribbonZGeo = this.track(new THREE.BoxGeometry(0.16, 1.03, 1.08));
    const bowLoopGeo = this.track(new THREE.TorusGeometry(0.15, 0.04, 8, 14));

    const wrapPalette = [
      { box: 0xa6182d, ribbon: 0xedc25e },
      { box: 0x145d3f, ribbon: 0xf4d37d },
      { box: 0x1b376b, ribbon: 0xe6efff },
      { box: 0x731838, ribbon: 0xf0c766 },
      { box: 0xe8dfd0, ribbon: 0xb01b2e },
      { box: 0x4b2259, ribbon: 0xf2ce74 },
    ];

    const wrapMats = wrapPalette.map((entry) => ({
      boxMat: this.track(
        new THREE.MeshStandardMaterial({
          color: entry.box,
          roughness: 0.42,
          metalness: 0.12,
        })
      ),
      ribbonMat: this.track(
        new THREE.MeshStandardMaterial({
          color: entry.ribbon,
          roughness: 0.24,
          metalness: 0.78,
        })
      ),
    }));

    // Curated scenic clusters around tree bases & rear stage wings (all z <= -1.6 or |x| >= 4.7)
    const presentSpots: Array<{
      x: number;
      y: number;
      z: number;
      w: number;
      h: number;
      d: number;
      rot: number;
      style: number;
    }> = [
      // Rear-left stage apron cluster
      { x: -4.25, y: -0.265, z: -2.45, w: 0.62, h: 0.52, d: 0.62, rot: 0.35, style: 0 },
      { x: -4.82, y: -0.265, z: -2.95, w: 0.48, h: 0.64, d: 0.48, rot: -0.28, style: 1 },
      { x: -3.62, y: -0.265, z: -2.92, w: 0.52, h: 0.36, d: 0.66, rot: 0.62, style: 4 },
      // Rear-right stage apron cluster
      { x: 4.28, y: -0.265, z: -2.42, w: 0.66, h: 0.56, d: 0.58, rot: -0.4, style: 2 },
      { x: 4.86, y: -0.265, z: -2.88, w: 0.46, h: 0.68, d: 0.46, rot: 0.22, style: 0 },
      { x: 3.65, y: -0.265, z: -2.98, w: 0.54, h: 0.38, d: 0.54, rot: -0.55, style: 3 },
      // Left Hero Tree base cluster
      { x: -5.05, y: -0.72, z: -3.55, w: 0.76, h: 0.62, d: 0.76, rot: 0.48, style: 1 },
      { x: -5.95, y: -0.72, z: -3.28, w: 0.58, h: 0.78, d: 0.58, rot: -0.18, style: 0 },
      { x: -6.48, y: -0.72, z: -3.95, w: 0.68, h: 0.46, d: 0.82, rot: 0.85, style: 4 },
      { x: -4.52, y: -0.72, z: -4.18, w: 0.52, h: 0.52, d: 0.52, rot: 0.14, style: 5 },
      // Right Hero Tree base cluster
      { x: 5.08, y: -0.72, z: -3.58, w: 0.78, h: 0.64, d: 0.72, rot: -0.52, style: 0 },
      { x: 6.02, y: -0.72, z: -3.32, w: 0.56, h: 0.74, d: 0.56, rot: 0.28, style: 2 },
      { x: 6.55, y: -0.72, z: -4.02, w: 0.66, h: 0.44, d: 0.78, rot: -0.76, style: 1 },
      { x: 4.55, y: -0.72, z: -4.25, w: 0.50, h: 0.54, d: 0.50, rot: -0.15, style: 4 },
      // Rear-center stage border accents behind wheel
      { x: -2.25, y: -0.265, z: -4.85, w: 0.64, h: 0.48, d: 0.64, rot: 0.3, style: 3 },
      { x: -1.62, y: -0.265, z: -5.12, w: 0.48, h: 0.62, d: 0.48, rot: -0.45, style: 1 },
      { x: 2.28, y: -0.265, z: -4.82, w: 0.66, h: 0.50, d: 0.60, rot: -0.25, style: 0 },
      { x: 1.65, y: -0.265, z: -5.10, w: 0.46, h: 0.58, d: 0.46, rot: 0.42, style: 5 },
      // Outer left/right wing snow clusters
      { x: -7.55, y: -0.68, z: -5.55, w: 0.85, h: 0.72, d: 0.85, rot: 0.6, style: 2 },
      { x: -8.35, y: -0.68, z: -5.25, w: 0.62, h: 0.54, d: 0.74, rot: -0.35, style: 0 },
      { x: 7.62, y: -0.68, z: -5.45, w: 0.88, h: 0.74, d: 0.82, rot: -0.48, style: 1 },
      { x: 8.42, y: -0.68, z: -5.15, w: 0.64, h: 0.52, d: 0.72, rot: 0.32, style: 3 },
      // Far rear backdrop tree bases
      { x: -3.0, y: -0.68, z: -7.95, w: 0.78, h: 0.64, d: 0.78, rot: 0.22, style: 4 },
      { x: 3.1, y: -0.68, z: -8.15, w: 0.82, h: 0.66, d: 0.76, rot: -0.34, style: 0 },
    ];

    for (const p of presentSpots) {
      const style = wrapMats[p.style % wrapMats.length];
      const gift = new THREE.Group();
      gift.position.set(p.x, p.y, p.z);
      gift.rotation.y = p.rot + (rng() - 0.5) * 0.08;

      const body = new THREE.Mesh(boxGeo, style.boxMat);
      body.scale.set(p.w, p.h, p.d);
      body.position.y = p.h * 0.5;
      body.castShadow = true;
      body.receiveShadow = true;
      gift.add(body);

      const lid = new THREE.Mesh(lidGeo, style.boxMat);
      lid.scale.set(p.w, p.h, p.d);
      lid.position.y = p.h * 0.92;
      gift.add(lid);

      const ribX = new THREE.Mesh(ribbonXGeo, style.ribbonMat);
      ribX.scale.set(p.w, p.h, p.d);
      ribX.position.y = p.h * 0.51;
      gift.add(ribX);

      const ribZ = new THREE.Mesh(ribbonZGeo, style.ribbonMat);
      ribZ.scale.set(p.w, p.h, p.d);
      ribZ.position.y = p.h * 0.51;
      gift.add(ribZ);

      const bowScale = Math.min(p.w, p.d) * 0.85;
      const bow1 = new THREE.Mesh(bowLoopGeo, style.ribbonMat);
      bow1.scale.setScalar(bowScale);
      bow1.position.set(-0.07 * bowScale, p.h + 0.09 * bowScale, 0);
      bow1.rotation.set(0.35, 0.2, 0.55);
      gift.add(bow1);

      const bow2 = new THREE.Mesh(bowLoopGeo, style.ribbonMat);
      bow2.scale.setScalar(bowScale);
      bow2.position.set(0.07 * bowScale, p.h + 0.09 * bowScale, 0);
      bow2.rotation.set(-0.35, -0.2, -0.55);
      gift.add(bow2);

      parent.add(gift);
    }
  }

  /**
   * Builds 4 theatrical sweeping volumetric spotlight rigs around the stage perimeter
   * using custom additive Fresnel + axial-fade hazy cone shaders.
   */
  private buildVolumetricSpotlights(): void {
    const rigGroup = new THREE.Group();
    this.scene.add(rigGroup);

    const housingMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x1b2130,
        metalness: 0.78,
        roughness: 0.32,
      })
    );
    const brassTrimMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd9ad52,
        metalness: 0.86,
        roughness: 0.25,
      })
    );

    const standBaseGeo = this.track(new THREE.CylinderGeometry(0.24, 0.3, 0.16, 16));
    const barrelGeo = this.track(new THREE.CylinderGeometry(0.18, 0.14, 0.48, 16));
    barrelGeo.rotateX(Math.PI / 2);
    const lensGeo = this.track(new THREE.CircleGeometry(0.165, 16));

    // Volumetric cone oriented along +Z from emitter lens (z = 0.18, r = 0.18) out to far end (r = 2.35)
    const beamLength = 18.5;
    const coneGeo = this.track(
      new THREE.CylinderGeometry(2.35, 0.18, beamLength, 64, 1, true)
    );
    coneGeo.rotateX(Math.PI / 2);
    coneGeo.translate(0, 0, beamLength * 0.5 + 0.18);

    const rigConfigs: Array<{
      pos: [number, number, number];
      baseColor: number;
      altColor: number;
      phaseOffset: number;
    }> = [
      { pos: [-6.35, -0.45, 0.15], baseColor: 0xffd788, altColor: 0x72c5ff, phaseOffset: 0.0 },
      { pos: [6.35, -0.45, 0.15], baseColor: 0xffd788, altColor: 0xffb35c, phaseOffset: 1.57 },
      { pos: [-5.35, -0.45, -5.65], baseColor: 0x8ad0ff, altColor: 0xffdf96, phaseOffset: 3.14 },
      { pos: [5.35, -0.45, -5.65], baseColor: 0x8ad0ff, altColor: 0xffd175, phaseOffset: 4.71 },
    ];

    for (const cfg of rigConfigs) {
      const basePos = new THREE.Vector3(cfg.pos[0], cfg.pos[1], cfg.pos[2]);

      const stand = new THREE.Mesh(standBaseGeo, housingMat);
      stand.position.copy(basePos);
      rigGroup.add(stand);

      const pivot = new THREE.Group();
      pivot.position.set(basePos.x, basePos.y + 0.24, basePos.z);
      rigGroup.add(pivot);

      const barrel = new THREE.Mesh(barrelGeo, housingMat);
      pivot.add(barrel);

      const trimRingGeo = this.track(new THREE.TorusGeometry(0.18, 0.018, 8, 20));
      const trimRing = new THREE.Mesh(trimRingGeo, brassTrimMat);
      trimRing.position.z = 0.22;
      pivot.add(trimRing);

      const lensMat = this.track(
        new THREE.MeshStandardMaterial({
          color: cfg.baseColor,
          emissive: cfg.baseColor,
          emissiveIntensity: 2.2,
          roughness: 0.1,
        })
      );
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.z = 0.245;
      pivot.add(lens);

      const beamMat = this.track(
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: THREE.FrontSide,
          blending: THREE.AdditiveBlending,
          uniforms: {
            uColor: { value: new THREE.Color(cfg.baseColor) },
            uOpacity: { value: 0.13 },
            uTime: { value: 0 },
            uPhase: { value: cfg.phaseOffset },
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            varying vec3 vNormalView;
            varying vec3 vViewPos;

            void main() {
              vUv = uv;
              vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
              vViewPos = -mvPos.xyz;
              vNormalView = normalize(normalMatrix * normal);
              gl_Position = projectionMatrix * mvPos;
            }
          `,
          fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            uniform float uPhase;
            varying vec2 vUv;
            varying vec3 vNormalView;
            varying vec3 vViewPos;

            void main() {
              // vUv.y = 0 at emitter lens, 1 at far end of cone
              float along = vUv.y;

              // Smooth axial haze attenuation from emitter out into the winter air
              float startFade = smoothstep(0.0, 0.06, along);
              float endFade = pow(max(0.0, 1.0 - along), 1.65);

              // Fade out smoothly near camera so cones never draw milky bands during close-ups
              float camFade = smoothstep(2.4, 5.8, length(vViewPos));

              // Soft Fresnel edge falloff so cone boundaries look like real misty light
              vec3 viewDir = normalize(vViewPos);
              float ndv = abs(dot(normalize(vNormalView), viewDir));
              float edgeSoft = pow(ndv, 2.2);

              // Delicate atmospheric dust-haze shimmer drifting along the light shaft
              float dust = 0.90 + 0.10 * sin(along * 18.0 - uTime * 1.4 + uPhase)
                         * cos(vUv.x * 12.566 + uTime * 0.6);

              float alpha = startFade * endFade * edgeSoft * camFade * dust * uOpacity;
              gl_FragColor = vec4(uColor * (0.95 + (1.0 - along) * 0.25), clamp(alpha, 0.0, 0.65));
            }
          `,
        })
      );

      const beamMesh = new THREE.Mesh(coneGeo, beamMat);
      beamMesh.frustumCulled = false;
      beamMesh.renderOrder = 2;
      pivot.add(beamMesh);

      const initialTarget = WHEEL_CENTER_VEC.clone();
      pivot.lookAt(initialTarget);

      this.spotlights.push({
        basePos,
        pivot,
        beamMesh,
        beamMat,
        lensMat,
        currentTarget: initialTarget,
        phaseOffset: cfg.phaseOffset,
        baseColor: new THREE.Color(cfg.baseColor),
        altColor: new THREE.Color(cfg.altColor),
      });
    }
  }

  /**
   * Builds a GPU-accelerated 2,200-particle multi-depth 3D falling bokeh snow system
   * with smooth wind swirl modulated by wheel spinSpeed and AppPhase.
   */
  private buildFallingSnow(): void {
    const snowCount = 2200;
    const rng = createRng(311225);

    const basePositions = new Float32Array(snowCount * 3);
    const sizes = new Float32Array(snowCount);
    const speeds = new Float32Array(snowCount);
    const phases = new Float32Array(snowCount);
    const tint = new Float32Array(snowCount);

    for (let i = 0; i < snowCount; i++) {
      // Cylindrical/box volume generously wrapping the amphitheater & camera paths
      basePositions[i * 3] = (rng() - 0.5) * 38.0;
      basePositions[i * 3 + 1] = rng() * 18.5;
      basePositions[i * 3 + 2] = (rng() - 0.5) * 32.0 + 1.0;

      // Multi-depth bokeh size distribution (mostly fine flakes + soft foreground bokeh flakes)
      const isBokeh = rng() > 0.86;
      sizes[i] = isBokeh ? 0.24 + rng() * 0.22 : 0.08 + rng() * 0.14;
      speeds[i] = 0.55 + rng() * 0.95;
      phases[i] = rng() * Math.PI * 2;
      tint[i] = rng();
    }

    const snowGeo = this.track(new THREE.BufferGeometry());
    snowGeo.setAttribute('position', new THREE.BufferAttribute(basePositions, 3));
    snowGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    snowGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    snowGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    snowGeo.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));

    this.snowMat = this.track(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uFallAccum: { value: 0 },
          uSwirlAccum: { value: 0 },
          uTime: { value: 0 },
          uVortexStrength: { value: 0.12 },
          uShimmer: { value: 0.35 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        },
        vertexShader: /* glsl */ `
          attribute float aSize;
          attribute float aSpeed;
          attribute float aPhase;
          attribute float aTint;

          uniform float uFallAccum;
          uniform float uSwirlAccum;
          uniform float uTime;
          uniform float uVortexStrength;
          uniform float uPixelRatio;

          varying float vAlpha;
          varying float vTint;
          varying float vSparkle;

          void main() {
            vec3 pos = position;

            // Seamless vertical wrap across 18.5m height range (-1.2 .. +17.3)
            float spanY = 18.5;
            float y = mod(pos.y - uFallAccum * aSpeed, spanY) - 1.2;

            // Gentle natural snow drift + dynamic vortex swirl around the wheel during fast spin
            float swayX = sin(uTime * 0.72 * aSpeed + aPhase) * 0.65;
            float swayZ = cos(uTime * 0.58 * aSpeed + aPhase * 1.3) * 0.55;

            float x0 = pos.x + swayX;
            float z0 = pos.z + swayZ;

            float swirlAngle = uSwirlAccum * (0.45 + 0.55 * aSpeed);
            float r = length(vec2(x0, z0));
            float vortexWeight = smoothstep(22.0, 2.0, r) * uVortexStrength;
            float rot = swirlAngle * vortexWeight;
            float cs = cos(rot);
            float sn = sin(rot);

            vec3 worldPos = vec3(
              x0 * cs - z0 * sn,
              y,
              x0 * sn + z0 * cs
            );

            vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
            float camDist = length(mvPos.xyz);

            // Fade smoothly near camera lens (avoid harsh popping) and far into night sky
            float nearFade = smoothstep(1.25, 3.0, camDist);
            float farFade = smoothstep(32.0, 12.0, camDist);
            float topFade = smoothstep(17.2, 14.5, y);
            float groundFade = smoothstep(-1.1, 0.2, y);

            vAlpha = nearFade * farFade * topFade * groundFade * 0.72;
            vTint = aTint;
            vSparkle = 0.72 + 0.28 * sin(uTime * 3.2 + aPhase * 2.1);

            gl_PointSize = clamp(aSize * uPixelRatio * (270.0 / max(camDist, 1.2)), 1.5, 22.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uShimmer;
          varying float vAlpha;
          varying float vTint;
          varying float vSparkle;

          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p);
            if (d > 0.5) discard;

            // Soft bokeh snowflake circle with slightly brighter core
            float softCircle = smoothstep(0.5, 0.08, d);
            float core = exp(-d * d * 18.0) * 0.55;

            // Subtle warm-gold vs crisp snow-white shimmer during celebration
            vec3 snowWhite = vec3(0.90, 0.95, 1.0);
            vec3 goldDust = vec3(1.0, 0.87, 0.58);
            vec3 col = mix(snowWhite, goldDust, vTint * uShimmer * 0.75);

            float alpha = (softCircle * 0.65 + core) * vAlpha * vSparkle;
            gl_FragColor = vec4(col * (1.0 + uShimmer * 0.35), clamp(alpha, 0.0, 0.92));
          }
        `,
      })
    );

    const snowPoints = new THREE.Points(snowGeo, this.snowMat);
    snowPoints.frustumCulled = false;
    snowPoints.renderOrder = 3;
    this.scene.add(snowPoints);
  }

  /**
   * Computes desired atmospheric lighting, bloom, spotlight & snow mood values
   * for the active AppPhase and tension level.
   */
  private getMoodTarget(): MoodTarget {
    const t = Math.max(0, Math.min(1, this.tension));

    switch (this.phase) {
      case 'lobby':
        return {
          ambientIntensity: 0.62,
          keyIntensity: 78,
          fillIntensity: 32,
          rimIntensity: 0.92,
          upliftIntensity: 8.6,
          giftSpotIntensity: 8,
          envIntensity: 0.62,
          bloomStrength: 0.42,
          bloomThreshold: 0.92,
          auroraIntensity: 0.92,
          beamOpacity: 0.13,
          beamWidth: 1.0,
          giftHaloIntensity: 0.34,
          snowWindMultiplier: 1.0,
          snowShimmer: 0.32,
          fogDensity: 0.0135,
        };

      case 'countdown':
        return {
          ambientIntensity: 0.5,
          keyIntensity: 84,
          fillIntensity: 24,
          rimIntensity: 1.1,
          upliftIntensity: 10.5,
          giftSpotIntensity: 5,
          envIntensity: 0.58,
          bloomStrength: 0.44,
          bloomThreshold: 0.92,
          auroraIntensity: 0.78,
          beamOpacity: 0.16,
          beamWidth: 0.78,
          giftHaloIntensity: 0.24,
          snowWindMultiplier: 1.4,
          snowShimmer: 0.35,
          fogDensity: 0.0145,
        };

      case 'spinning':
        return {
          ambientIntensity: 0.56,
          keyIntensity: 88,
          fillIntensity: 30,
          rimIntensity: 1.2,
          upliftIntensity: 10.5,
          giftSpotIntensity: 4,
          envIntensity: 0.65,
          bloomStrength: 0.44,
          bloomThreshold: 0.91,
          auroraIntensity: 1.0,
          beamOpacity: 0.17,
          beamWidth: 0.9,
          giftHaloIntensity: 0.22,
          snowWindMultiplier: 2.0,
          snowShimmer: 0.45,
          fogDensity: 0.014,
        };

      case 'tension':
        return {
          ambientIntensity: 0.34 - t * 0.14,
          keyIntensity: 72 - t * 12,
          fillIntensity: 15 - t * 7,
          rimIntensity: 1.1 + t * 0.25,
          upliftIntensity: 7.0 - t * 2.2,
          giftSpotIntensity: 3,
          envIntensity: 0.48 - t * 0.12,
          bloomStrength: 0.41 - t * 0.03,
          bloomThreshold: 0.93,
          auroraIntensity: 0.65 - t * 0.2,
          beamOpacity: 0.14 - t * 0.06,
          beamWidth: 0.68 - t * 0.22,
          giftHaloIntensity: 0.16,
          snowWindMultiplier: 1.15 - t * 0.35,
          snowShimmer: 0.25,
          fogDensity: 0.0165 + t * 0.0035,
        };

      case 'photofinish':
        return {
          ambientIntensity: 0.2,
          keyIntensity: 62,
          fillIntensity: 8,
          rimIntensity: 1.35,
          upliftIntensity: 4.8,
          giftSpotIntensity: 2,
          envIntensity: 0.36,
          bloomStrength: 0.38,
          bloomThreshold: 0.94,
          auroraIntensity: 0.42,
          beamOpacity: 0.045,
          beamWidth: 0.42,
          giftHaloIntensity: 0.12,
          snowWindMultiplier: 0.55,
          snowShimmer: 0.2,
          fogDensity: 0.02,
        };

      case 'derailing': {
        const elfSoft = Math.max(
          smoothstep(3.8, 5.1, this.derailElapsed),
          1 - smoothstep(0.32, 0.55, this.tension)
        );
        return {
          ambientIntensity: THREE.MathUtils.lerp(0.44, 0.6, elfSoft),
          keyIntensity: THREE.MathUtils.lerp(88, 94, elfSoft),
          fillIntensity: THREE.MathUtils.lerp(24, 36, elfSoft),
          rimIntensity: THREE.MathUtils.lerp(1.36, 1.38, elfSoft),
          upliftIntensity: THREE.MathUtils.lerp(10.0, 11.5, elfSoft),
          giftSpotIntensity: THREE.MathUtils.lerp(14, 26, elfSoft),
          envIntensity: THREE.MathUtils.lerp(0.58, 0.72, elfSoft),
          bloomStrength: THREE.MathUtils.lerp(0.45, 0.43, elfSoft),
          bloomThreshold: 0.91,
          auroraIntensity: THREE.MathUtils.lerp(0.58, 0.92, elfSoft),
          beamOpacity: THREE.MathUtils.lerp(0.19, 0.14, elfSoft),
          beamWidth: THREE.MathUtils.lerp(0.86, 0.94, elfSoft),
          giftHaloIntensity: 0.2,
          snowWindMultiplier: THREE.MathUtils.lerp(1.55, 1.0, elfSoft),
          snowShimmer: THREE.MathUtils.lerp(0.38, 0.52, elfSoft),
          fogDensity: THREE.MathUtils.lerp(0.015, 0.0135, elfSoft),
        };
      }

      case 'recovering':
        return {
          ambientIntensity: 0.6,
          keyIntensity: 90,
          fillIntensity: 36,
          rimIntensity: 1.38,
          upliftIntensity: 11.8,
          giftSpotIntensity: 26,
          envIntensity: 0.72,
          bloomStrength: 0.45,
          bloomThreshold: 0.91,
          auroraIntensity: 1.25,
          beamOpacity: 0.15,
          beamWidth: 0.74,
          giftHaloIntensity: 0.34,
          snowWindMultiplier: 1.05,
          snowShimmer: 0.85,
          fogDensity: 0.013,
        };

      case 'respin_ready':
        return {
          ambientIntensity: 0.64,
          keyIntensity: 90,
          fillIntensity: 34,
          rimIntensity: 1.22,
          upliftIntensity: 11.5,
          giftSpotIntensity: 8,
          envIntensity: 0.7,
          bloomStrength: 0.45,
          bloomThreshold: 0.91,
          auroraIntensity: 1.15,
          beamOpacity: 0.16,
          beamWidth: 0.78,
          giftHaloIntensity: 0.34,
          snowWindMultiplier: 1.0,
          snowShimmer: 0.66,
          fogDensity: 0.013,
        };

      case 'celebration':
        return {
          ambientIntensity: 0.66,
          keyIntensity: 94,
          fillIntensity: 36,
          rimIntensity: 1.25,
          upliftIntensity: 12.0,
          giftSpotIntensity: 14,
          envIntensity: 0.72,
          bloomStrength: 0.48,
          bloomThreshold: 0.9,
          auroraIntensity: 1.35,
          beamOpacity: 0.17,
          beamWidth: 1.12,
          giftHaloIntensity: 0.55,
          snowWindMultiplier: 1.35,
          snowShimmer: 0.9,
          fogDensity: 0.012,
        };

      case 'gift_ready':
        return {
          ambientIntensity: 0.48,
          keyIntensity: 52,
          fillIntensity: 20,
          rimIntensity: 1.05,
          upliftIntensity: 6.5,
          giftSpotIntensity: 26,
          envIntensity: 0.62,
          bloomStrength: 0.42,
          bloomThreshold: 0.92,
          auroraIntensity: 1.05,
          beamOpacity: 0.09,
          beamWidth: 0.64,
          giftHaloIntensity: 0.68,
          snowWindMultiplier: 0.85,
          snowShimmer: 0.68,
          fogDensity: 0.014,
        };

      case 'gift_opening':
        return {
          ambientIntensity: 0.44,
          keyIntensity: 46,
          fillIntensity: 18,
          rimIntensity: 1.15,
          upliftIntensity: 7.2,
          giftSpotIntensity: 31,
          envIntensity: 0.66,
          bloomStrength: 0.46,
          bloomThreshold: 0.91,
          auroraIntensity: 1.2,
          beamOpacity: 0.095,
          beamWidth: 0.58,
          giftHaloIntensity: 0.82,
          snowWindMultiplier: 1.2,
          snowShimmer: 0.9,
          fogDensity: 0.0135,
        };

      case 'gift_opened':
        return {
          ambientIntensity: 0.56,
          keyIntensity: 60,
          fillIntensity: 24,
          rimIntensity: 1.1,
          upliftIntensity: 8.2,
          giftSpotIntensity: 28,
          envIntensity: 0.64,
          bloomStrength: 0.44,
          bloomThreshold: 0.92,
          auroraIntensity: 1.3,
          beamOpacity: 0.085,
          beamWidth: 0.78,
          giftHaloIntensity: 0.64,
          snowWindMultiplier: 1.0,
          snowShimmer: 0.82,
          fogDensity: 0.013,
        };
    }
  }

  public setMood(phase: AppPhase, tension = 0): void {
    if (phase !== this.phase) {
      this.customSpotlightTarget = null;
      if (phase === 'derailing') {
        this.derailElapsed = 0;
      }
    }
    this.phase = phase;
    this.tension = Math.max(0, Math.min(1, tension));
  }

  public setSpotlightTarget(target: THREE.Vector3): void {
    if (!this.customSpotlightTarget) {
      this.customSpotlightTarget = target.clone();
    } else {
      this.customSpotlightTarget.copy(target);
    }
  }

  public triggerFlash(color: number, intensity = 1.0): void {
    this.flashColor.setHex(color);
    this.flashIntensity = Math.min(2.5, Math.max(this.flashIntensity, intensity));
  }

  public update(dt: number, elapsed: number, spinSpeed = 0): void {
    if (this.disposed) return;

    const safeDt = Math.min(Math.max(dt, 0.0001), 0.1);
    if (this.phase === 'derailing') {
      this.derailElapsed += safeDt;
    }
    const lerpRate = 1.0 - Math.exp(-3.6 * safeDt);
    const fastLerp = 1.0 - Math.exp(-6.5 * safeDt);
    const mood = this.getMoodTarget();

    // Soften harsh emergency alarm into warm playful theater spotlighting once elves peek/inspect
    const elfPlayfulBlend =
      this.phase === 'derailing'
        ? Math.max(
            smoothstep(3.8, 5.1, this.derailElapsed),
            1 - smoothstep(0.32, 0.55, this.tension)
          )
        : 0;
    const alarmWeight = this.phase === 'derailing' ? 1 - elfPlayfulBlend : 0;

    // Smoothly track spinSpeed for organic snow vortex & spotlight sweeps
    const absSpin = Math.abs(spinSpeed);
    this.smoothedSpinSpeed += (absSpin - this.smoothedSpinSpeed) * fastLerp;

    // Subtle heartbeat pulse during tension & photofinish, or emergency comedy pulse during early derail
    let heartbeat = 0;
    if (this.phase === 'tension' || this.phase === 'photofinish') {
      const rate = this.phase === 'photofinish' ? 2.45 : 1.4 + this.tension * 0.9;
      const beatCycle = (elapsed * rate) % 1.0;
      const lub = Math.exp(-Math.pow((beatCycle - 0.12) * 14.0, 2.0));
      const dub = Math.exp(-Math.pow((beatCycle - 0.28) * 16.0, 2.0)) * 0.7;
      heartbeat = (lub + dub) * (this.phase === 'photofinish' ? 1.0 : 0.45 + this.tension * 0.55);
    }

    const derailAlarmPulse =
      this.phase === 'derailing' ? (0.5 + 0.5 * Math.sin(elapsed * 13.5)) * alarmWeight : 0;

    // 1. Interpolate stage lighting & bloom smoothly
    this.hemiLight.intensity += (mood.ambientIntensity - this.hemiLight.intensity) * lerpRate;
    this.keySpot.intensity +=
      (mood.keyIntensity + heartbeat * 14.0 + derailAlarmPulse * 8.0 - this.keySpot.intensity) *
      lerpRate;
    this.fillSpot.intensity += (mood.fillIntensity - this.fillSpot.intensity) * lerpRate;
    this.rimLight.intensity += (mood.rimIntensity - this.rimLight.intensity) * lerpRate;
    this.upliftLight.intensity += (mood.upliftIntensity - this.upliftLight.intensity) * lerpRate;
    if (this.phase === 'derailing') {
      this.tempColor
        .setHex(0xff5226)
        .lerp(this.tempColor2.setHex(0xffaa33), derailAlarmPulse)
        .lerp(this.tempColor2.setHex(0xffcf7a), elfPlayfulBlend);
    } else if (this.phase === 'recovering') {
      this.tempColor
        .setHex(0xffd778)
        .lerp(this.tempColor2.setHex(0x38e29b), 0.35 + 0.25 * Math.sin(elapsed * 4.0));
    } else if (this.phase === 'respin_ready') {
      this.tempColor.setHex(0xffd275);
    } else {
      this.tempColor.setHex(0xffb85c);
    }
    this.upliftLight.color.lerp(this.tempColor, lerpRate);
    this.giftSpot.intensity += (mood.giftSpotIntensity - this.giftSpot.intensity) * lerpRate;

    // During derailing/recovering, widen giftSpot gently across the front stage so the
    // repair elves receive warm studio key lighting alongside crisp cool-blue arctic rim light!
    const isElfStage = this.phase === 'derailing' || this.phase === 'recovering';
    const desiredSpotAngle = isElfStage ? Math.PI / 2.75 : Math.PI / 5.4;
    this.giftSpot.angle += (desiredSpotAngle - this.giftSpot.angle) * lerpRate;
    this.tempVec.set(
      GIFT_POS.x,
      isElfStage ? 1.15 : GIFT_POS.y + 0.55,
      isElfStage ? 2.15 : GIFT_POS.z
    );
    this.giftSpot.target.position.lerp(this.tempVec, lerpRate);

    this.scene.environmentIntensity +=
      (mood.envIntensity - this.scene.environmentIntensity) * lerpRate;
    this.fog.density += (mood.fogDensity - this.fog.density) * lerpRate;

    this.bloomPass.strength +=
      (mood.bloomStrength + this.flashIntensity * 0.08 - this.bloomPass.strength) * lerpRate;
    this.bloomPass.threshold += (mood.bloomThreshold - this.bloomPass.threshold) * lerpRate;

    // 2. Decay sky & scene flash cleanly
    if (this.flashIntensity > 0.001) {
      this.flashIntensity *= Math.exp(-4.2 * safeDt);
      if (this.flashIntensity < 0.001) this.flashIntensity = 0;
    }
    this.flashLight.color.copy(this.flashColor);
    this.flashLight.intensity = this.flashIntensity * 72.0;

    // 3. Update sky, aurora, stars & ground sparkles
    this.currentAurora += (mood.auroraIntensity - this.currentAurora) * lerpRate;
    this.skyMat.uniforms.uTime.value = elapsed;
    this.skyMat.uniforms.uAuroraIntensity.value = this.currentAurora;
    this.skyMat.uniforms.uFlashColor.value.copy(this.flashColor);
    this.skyMat.uniforms.uFlashIntensity.value = this.flashIntensity;

    this.starMat.uniforms.uTime.value = elapsed;
    this.starMat.uniforms.uBrightness.value =
      this.phase === 'photofinish' ? 0.72 : this.phase === 'celebration' ? 1.25 : 1.0;

    this.currentSnowShimmer += (mood.snowShimmer - this.currentSnowShimmer) * lerpRate;
    this.groundSparkleMat.uniforms.uTime.value = elapsed;
    this.groundSparkleMat.uniforms.uShimmer.value = 0.35 + this.currentSnowShimmer * 0.75;

    // 4. Update tree fairy lights, glowing star toppers & festive stage rims
    const isCelebratory =
      this.phase === 'celebration' ||
      this.phase === 'gift_opening' ||
      this.phase === 'gift_opened';
    const isMagical =
      isCelebratory || this.phase === 'recovering' || this.phase === 'respin_ready';
    const targetCeleb = isMagical ? 1.0 : 0.0;
    this.treeLightsMat.uniforms.uTime.value = elapsed;
    this.treeLightsMat.uniforms.uCelebration.value +=
      (targetCeleb - this.treeLightsMat.uniforms.uCelebration.value) * lerpRate;
    this.treeLightsMat.uniforms.uIntensity.value =
      this.phase === 'photofinish'
        ? 0.7
        : this.phase === 'derailing'
          ? 0.92 + derailAlarmPulse * 0.2 + elfPlayfulBlend * 0.16
          : isMagical
            ? 1.32
            : 1.05;

    // Restrained warm twinkle on sculpted 3D glass fairy bulbs & crisp brass Bethlehem stars
    const bulbBase = isMagical ? 1.95 : this.phase === 'photofinish' ? 1.05 : 1.58;
    this.fairyBulbWarmMat.emissiveIntensity = bulbBase + Math.sin(elapsed * 2.8) * 0.22;
    this.fairyBulbAmberMat.emissiveIntensity = bulbBase * 0.94 + Math.cos(elapsed * 2.3 + 1.1) * 0.22;

    this.starTopperMat.emissiveIntensity =
      (isMagical ? 0.52 : this.phase === 'photofinish' ? 0.24 : 0.38) +
      Math.sin(elapsed * 2.1) * 0.06;
    this.starCoreMat.emissiveIntensity =
      (isMagical ? 1.38 : this.phase === 'photofinish' ? 0.85 : 1.15) +
      Math.sin(elapsed * 2.6) * 0.12;

    for (let i = 0; i < this.treeTopStars.length; i++) {
      this.treeTopStars[i].rotation.y = elapsed * 0.32 + i * 0.8;
    }

    this.currentGiftHalo += (mood.giftHaloIntensity - this.currentGiftHalo) * lerpRate;
    this.giftHaloMat.uniforms.uTime.value = elapsed;
    this.giftHaloMat.uniforms.uIntensity.value =
      this.currentGiftHalo * (0.9 + 0.1 * Math.sin(elapsed * 3.0));

    const stagePulse = isCelebratory
      ? 0.88 + 0.12 * Math.sin(elapsed * 6.0)
      : this.phase === 'derailing'
        ? 0.62 + derailAlarmPulse * 0.32
        : this.phase === 'recovering' || this.phase === 'respin_ready'
          ? 0.78 + 0.14 * Math.sin(elapsed * 3.6)
          : this.phase === 'photofinish'
            ? 0.42 + heartbeat * 0.35
            : 0.68 + 0.08 * Math.sin(elapsed * 1.8);
    this.stageRimGlowMat.opacity = stagePulse;
    if (this.phase === 'derailing') {
      this.stageRimGlowMat.color
        .setHex(derailAlarmPulse > 0.35 ? 0xff6230 : 0xffb344)
        .lerp(this.tempColor2.setHex(0xffd67a), elfPlayfulBlend);
    } else if (this.phase === 'recovering') {
      this.stageRimGlowMat.color.setHex(0x7af0be).lerp(this.tempColor2.setHex(0xffde85), 0.55);
    } else if (this.phase === 'respin_ready') {
      this.stageRimGlowMat.color.setHex(0xffe082);
    } else {
      this.stageRimGlowMat.color.setHex(0xffcf70);
    }

    const bulbScale = isCelebratory
      ? 2.25
      : this.phase === 'respin_ready'
        ? 2.05
        : this.phase === 'photofinish'
          ? 1.15
          : 1.75;
    if (this.phase === 'derailing') {
      const alarmHex = derailAlarmPulse > 0.35 ? 0xff6230 : 0xffb344;
      this.stepBulbMat.color
        .setHex(alarmHex)
        .lerp(this.tempColor2.setHex(0xffd986), elfPlayfulBlend)
        .multiplyScalar(1.55 + derailAlarmPulse * 0.5 + elfPlayfulBlend * 0.25);
      this.garlandBulbMat.color
        .setHex(alarmHex)
        .lerp(this.tempColor2.setHex(0xffdc8e), elfPlayfulBlend)
        .multiplyScalar(1.5 + derailAlarmPulse * 0.45 + elfPlayfulBlend * 0.3);
    } else if (this.phase === 'recovering') {
      const recMix = 0.5 + 0.5 * Math.sin(elapsed * 4.2);
      this.stepBulbMat.color
        .setHex(0xffde86)
        .lerp(this.tempColor2.setHex(0x42eb9e), recMix * 0.45)
        .multiplyScalar(1.95);
      this.garlandBulbMat.color
        .setHex(0xffde86)
        .lerp(this.tempColor2.setHex(0x42eb9e), (1.0 - recMix) * 0.45)
        .multiplyScalar(2.0);
    } else {
      this.stepBulbMat.color.setHex(0xffd785).multiplyScalar(bulbScale);
      this.garlandBulbMat.color.setHex(0xffd98a).multiplyScalar(bulbScale * 1.05);
    }

    // 5. Flicker warm Christmas lanterns organically
    for (let i = 0; i < this.lanterns.length; i++) {
      const l = this.lanterns[i];
      const flick =
        0.88 +
        0.08 * Math.sin(elapsed * 7.3 + l.seed) +
        0.04 * Math.cos(elapsed * 13.1 + l.seed * 2.1);
      l.flameMesh.scale.set(0.78 * flick, 1.32 * flick, 0.78 * flick);
      l.glassMat.emissiveIntensity = (this.phase === 'photofinish' ? 1.0 : 1.55) * flick;
    }
    for (let i = 0; i < this.wingLanternLights.length; i++) {
      const flick = 0.92 + 0.08 * Math.sin(elapsed * 6.8 + i * 2.3);
      this.wingLanternLights[i].intensity = (this.phase === 'photofinish' ? 2.6 : 5.2) * flick;
    }

    // 6. Animate 4 sweeping volumetric spotlights
    this.updateVolumetricSpotlights(safeDt, elapsed, mood, heartbeat, elfPlayfulBlend);

    // 7. Advance falling snow & spin-modulated vortex smoothly
    const fallRate = 0.82 * mood.snowWindMultiplier + Math.min(this.smoothedSpinSpeed, 14) * 0.085;
    const swirlRate =
      0.08 * mood.snowWindMultiplier + Math.min(this.smoothedSpinSpeed, 14) * 0.19;
    this.snowFallAccum += safeDt * fallRate;
    this.snowSwirlAccum += safeDt * swirlRate;

    const targetVortex = Math.min(
      1.0,
      0.1 + Math.min(this.smoothedSpinSpeed / 10.0, 1.0) * 0.85
    );
    this.snowMat.uniforms.uFallAccum.value = this.snowFallAccum;
    this.snowMat.uniforms.uSwirlAccum.value = this.snowSwirlAccum;
    this.snowMat.uniforms.uTime.value = elapsed;
    this.snowMat.uniforms.uVortexStrength.value +=
      (targetVortex - this.snowMat.uniforms.uVortexStrength.value) * lerpRate;
    this.snowMat.uniforms.uShimmer.value = this.currentSnowShimmer;
  }

  private updateVolumetricSpotlights(
    dt: number,
    elapsed: number,
    mood: MoodTarget,
    heartbeat: number,
    elfPlayfulBlend: number
  ): void {
    const beamLerp = 1.0 - Math.exp(-4.0 * dt);
    const targetLerp =
      this.phase === 'derailing' && elfPlayfulBlend < 0.5
        ? 1.0 - Math.exp(-10.5 * dt)
        : 1.0 - Math.exp(-4.8 * dt);

    this.currentBeamOpacity += (mood.beamOpacity - this.currentBeamOpacity) * beamLerp;
    this.currentBeamWidth += (mood.beamWidth - this.currentBeamWidth) * beamLerp;

    const celebrationGold = 0xffe08a;
    const tensionWarm = 0xfff0cc;
    const giftWarmGold = 0xffd578;
    const derailCrimson = 0xff5226;
    const derailAmber = 0xffaa33;
    const elfPlayfulGold = 0xffe29c;
    const recoverGold = 0xffdf88;
    const recoverEmerald = 0x34e89a;
    const respinProudGold = 0xffe394;

    for (let i = 0; i < this.spotlights.length; i++) {
      const rig = this.spotlights[i];
      const p = rig.phaseOffset;

      // Determine desired beam target point based on phase or explicit override
      if (this.customSpotlightTarget) {
        this.tempVec.copy(this.customSpotlightTarget);
        if (this.phase === 'derailing') {
          const jitterAmp = 1 - elfPlayfulBlend;
          this.tempVec.x += Math.sin(elapsed * 11.2 + p * 1.9) * 0.85 * jitterAmp;
          this.tempVec.y += Math.cos(elapsed * 9.7 + p * 2.3) * 0.65 * jitterAmp;
        }
      } else if (this.phase === 'lobby') {
        const sweepX = Math.sin(elapsed * 0.34 + p) * 3.8;
        const sweepY = 4.6 + Math.cos(elapsed * 0.27 + p * 1.2) * 2.1;
        const sweepZ = -1.2 + Math.sin(elapsed * 0.22 + p) * 1.6;
        this.tempVec.set(sweepX, sweepY, sweepZ);
      } else if (this.phase === 'countdown') {
        const sway = Math.sin(elapsed * 2.8 + p) * 0.9;
        this.tempVec.set(sway, WHEEL_CENTER.y + 0.5, 0.2);
      } else if (this.phase === 'spinning') {
        const speedFactor = 0.85 + Math.min(this.smoothedSpinSpeed, 12) * 0.14;
        const sx = Math.sin(elapsed * speedFactor + p) * 5.2;
        const sy = 4.2 + Math.cos(elapsed * speedFactor * 1.3 + p) * 2.8;
        const sz = Math.sin(elapsed * 0.7 + p) * 2.2;
        this.tempVec.set(sx, sy, sz);
      } else if (this.phase === 'tension' || this.phase === 'photofinish') {
        // Converge dramatically onto the 12 o'clock pointer!
        const jitter = this.phase === 'photofinish' ? 0.08 : (1.0 - this.tension) * 0.75;
        this.tempVec.set(
          POINTER_WORLD_POS.x + Math.sin(elapsed * 1.6 + p) * jitter,
          POINTER_WORLD_POS.y + Math.cos(elapsed * 1.3 + p) * jitter * 0.6,
          POINTER_WORLD_POS.z
        );
      } else if (this.phase === 'derailing') {
        // Rapid erratic emergency-comedy sweeps initially, softening into playful theater framing for elves
        const panicScale = 1 - elfPlayfulBlend * 0.65;
        const panicX =
          Math.sin(elapsed * (4.6 - elfPlayfulBlend * 3.1) + p * 1.3) * (5.2 * panicScale + 1.2) +
          Math.cos(elapsed * 11.4 + p * 2.7) * 1.45 * (1 - elfPlayfulBlend);
        const panicY =
          THREE.MathUtils.lerp(3.4, 2.2, elfPlayfulBlend) +
          Math.cos(elapsed * (5.3 - elfPlayfulBlend * 3.6) + p * 1.7) * (2.2 * panicScale) +
          Math.sin(elapsed * 13.1 + p) * 0.75 * (1 - elfPlayfulBlend);
        const panicZ =
          THREE.MathUtils.lerp(0.8, 1.5, elfPlayfulBlend) +
          Math.sin(elapsed * 3.2 + p * 2.1) * (2.0 * panicScale);
        this.tempVec.set(panicX, Math.max(0.6, panicY), panicZ);
      } else if (this.phase === 'recovering') {
        // Magical festive recovery beams converging warmly back onto WHEEL_CENTER
        const swirlR = 0.42;
        this.tempVec.set(
          WHEEL_CENTER.x + Math.cos(elapsed * 2.2 + p) * swirlR,
          WHEEL_CENTER.y + 0.15 + Math.sin(elapsed * 2.6 + p) * 0.35,
          WHEEL_CENTER.z + Math.sin(elapsed * 2.2 + p) * swirlR
        );
      } else if (this.phase === 'respin_ready') {
        // Proud golden festive spotlights framed squarely on the freshly repaired wheel
        const breatheX = Math.sin(elapsed * 0.65 + p) * 0.55;
        const breatheY = Math.cos(elapsed * 0.55 + p) * 0.4;
        this.tempVec.set(
          WHEEL_CENTER.x + breatheX,
          WHEEL_CENTER.y + breatheY,
          WHEEL_CENTER.z + 0.15
        );
      } else if (this.phase === 'celebration') {
        // Jubilant golden beams fanning skyward across wheel & fireworks sky
        const sideSign = i % 2 === 0 ? -1 : 1;
        const fx = sideSign * (1.4 + Math.sin(elapsed * 1.15 + p) * 3.6);
        const fy = 6.8 + Math.cos(elapsed * 0.9 + p) * 2.2;
        const fz = -2.2 + Math.sin(elapsed * 0.65 + p) * 2.0;
        this.tempVec.set(fx, fy, fz);
      } else {
        // gift_ready, gift_opening, gift_opened: converge warmly on Hero Gift Box!
        const breathe = this.phase === 'gift_opening' ? 0.12 : 0.22;
        this.tempVec.set(
          GIFT_TARGET_POS.x + Math.sin(elapsed * 0.9 + p) * breathe,
          GIFT_TARGET_POS.y + (this.phase === 'gift_opened' ? 0.45 : 0.0),
          GIFT_TARGET_POS.z + Math.cos(elapsed * 0.8 + p) * breathe
        );
      }

      rig.currentTarget.lerp(this.tempVec, targetLerp);
      rig.pivot.lookAt(rig.currentTarget);

      // Update cone width & beam color
      rig.beamMesh.scale.set(this.currentBeamWidth, this.currentBeamWidth, 1.0);

      if (this.phase === 'derailing') {
        const alarmMix = 0.5 + 0.5 * Math.sin(elapsed * 12.0 + p * 1.5);
        this.tempColor
          .setHex(derailCrimson)
          .lerp(this.tempColor2.setHex(derailAmber), alarmMix)
          .lerp(this.tempColor2.setHex(elfPlayfulGold), elfPlayfulBlend);
      } else if (this.phase === 'recovering') {
        const isEmeraldBeam = i % 2 === 1;
        const magicBlend = 0.5 + 0.5 * Math.sin(elapsed * 2.4 + p);
        this.tempColor
          .setHex(isEmeraldBeam ? recoverEmerald : recoverGold)
          .lerp(
            this.tempColor2.setHex(isEmeraldBeam ? recoverGold : recoverEmerald),
            magicBlend * 0.35
          );
      } else if (this.phase === 'respin_ready') {
        this.tempColor.setHex(respinProudGold).lerp(rig.baseColor, 0.2);
      } else if (this.phase === 'celebration') {
        this.tempColor.setHex(celebrationGold).lerp(rig.baseColor, 0.25);
      } else if (this.phase === 'tension' || this.phase === 'photofinish') {
        this.tempColor.setHex(tensionWarm);
      } else if (
        this.phase === 'gift_ready' ||
        this.phase === 'gift_opening' ||
        this.phase === 'gift_opened'
      ) {
        this.tempColor.setHex(giftWarmGold);
      } else if (this.phase === 'spinning') {
        const blend = 0.5 + 0.5 * Math.sin(elapsed * 1.8 + p);
        this.tempColor.copy(rig.baseColor).lerp(rig.altColor, blend);
      } else {
        this.tempColor.copy(rig.baseColor);
      }

      const colorLerp =
        this.phase === 'derailing' && elfPlayfulBlend < 0.5 ? 1.0 - Math.exp(-9.0 * dt) : beamLerp;
      rig.beamMat.uniforms.uColor.value.lerp(this.tempColor, colorLerp);
      rig.beamMat.uniforms.uTime.value = elapsed;
      const pulseBoost =
        this.phase === 'derailing'
          ? Math.sin(elapsed * 14.0 + p) * 0.04 * (1 - elfPlayfulBlend)
          : this.phase === 'recovering'
            ? Math.sin(elapsed * 4.2 + p) * 0.025
            : this.phase === 'respin_ready'
              ? Math.sin(elapsed * 2.2 + p) * 0.015
              : this.phase === 'tension' || this.phase === 'photofinish'
                ? heartbeat * 0.015
                : this.phase === 'celebration'
                  ? Math.sin(elapsed * 3.8 + p) * 0.02
                  : 0;
      rig.beamMat.uniforms.uOpacity.value = Math.max(0.02, this.currentBeamOpacity + pulseBoost);

      rig.lensMat.color.copy(rig.beamMat.uniforms.uColor.value);
      rig.lensMat.emissive.copy(rig.beamMat.uniforms.uColor.value);
      rig.lensMat.emissiveIntensity = 1.9 + pulseBoost * 4.5;
    }
  }

  public render(): void {
    if (this.disposed) return;
    this.composer.render();
  }

  public resize(width: number, height: number): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);

    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);

    this.starMat.uniforms.uPixelRatio.value = dpr;
    this.snowMat.uniforms.uPixelRatio.value = dpr;
    this.groundSparkleMat.uniforms.uPixelRatio.value = dpr;
    this.treeLightsMat.uniforms.uPixelRatio.value = dpr;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;

    this.envRenderTarget.dispose();
    this.composerTarget.dispose();
    this.composer.dispose();
    this.renderer.dispose();

    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
