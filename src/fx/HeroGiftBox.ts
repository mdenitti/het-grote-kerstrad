import * as THREE from 'three';
import { GIFT_POS } from '../types';

export type GiftBoxState = 'idle' | 'ready' | 'opening' | 'opened';

const PHASE_A_DURATION = 1.1; // Trembling & golden seam light leak before lid pops
const PHASE_OPEN_COMPLETE = 2.55; // Transition into 'opened' celebratory hover

const SPARKLE_COUNT = 120;

const LIGHT_BEAM_VERT = `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const LIGHT_BEAM_FRAG = `
uniform float uIntensity;
uniform float uTime;
uniform vec3 uColor;

varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  // Soft vertical fade from glowing base to ethereal upper mist
  float vFade = smoothstep(0.0, 0.16, vUv.y) * pow(1.0 - vUv.y, 1.45);
  // Soft radial edge falloff so cylinder edges never look sharp
  float edge = pow(max(0.0, dot(normalize(vNormalView), normalize(vViewDir))), 1.75);
  // Gentle upward shimmering gold rays
  float rays = 0.78 + 0.22 * sin(vUv.x * 25.1327 + uTime * 1.6) * sin(vUv.y * 10.0 - uTime * 2.8);
  float alpha = vFade * edge * rays * uIntensity;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(uColor * 0.9, alpha);
}
`;

const SPARKLE_VERT = `
attribute float aSize;
attribute float aAlpha;

varying float vAlpha;

uniform float uPixelRatio;

void main() {
  vAlpha = aAlpha;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uPixelRatio * (210.0 / max(1.0, -mvPos.z)), 1.0, 48.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const SPARKLE_FRAG = `
uniform sampler2D uTexture;
uniform vec3 uColor;

varying float vAlpha;

void main() {
  vec4 tex = texture2D(uTexture, gl_PointCoord);
  float alpha = tex.a * vAlpha;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(uColor * tex.rgb, alpha);
}
`;

function createVelvetDamaskTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Rich deep crimson velvet base gradient
    const bg = ctx.createRadialGradient(size * 0.5, size * 0.5, 40, size * 0.5, size * 0.5, size * 0.72);
    bg.addColorStop(0, '#9e172a');
    bg.addColorStop(0.65, '#7e1020');
    bg.addColorStop(1, '#5d0b17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    // Subtle golden Christmas damask diamond & star filigree lattice
    ctx.strokeStyle = 'rgba(245, 206, 118, 0.14)';
    ctx.lineWidth = 1.5;
    const step = 64;
    for (let y = 0; y <= size; y += step) {
      for (let x = 0; x <= size; x += step) {
        const cx = x + (y % (step * 2) === 0 ? 0 : step * 0.5);
        const cy = y;
        // Tiny 4-point snowflake star motif
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy);
        ctx.lineTo(cx + 10, cy);
        ctx.moveTo(cx, cy - 10);
        ctx.lineTo(cx, cy + 10);
        ctx.moveTo(cx - 6, cy - 6);
        ctx.lineTo(cx + 6, cy + 6);
        ctx.moveTo(cx + 6, cy - 6);
        ctx.lineTo(cx - 6, cy + 6);
        ctx.stroke();

        // Subtle diamond border
        ctx.strokeStyle = 'rgba(245, 206, 118, 0.07)';
        ctx.beginPath();
        ctx.moveTo(cx, cy - 28);
        ctx.lineTo(cx + 28, cy);
        ctx.lineTo(cx, cy + 28);
        ctx.lineTo(cx - 28, cy);
        ctx.closePath();
        ctx.stroke();
        ctx.strokeStyle = 'rgba(245, 206, 118, 0.14)';
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createSparkleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.25, 'rgba(255, 244, 205, 0.85)');
    grad.addColorStop(0.6, 'rgba(255, 214, 120, 0.22)');
    grad.addColorStop(1.0, 'rgba(255, 200, 100, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(half - 1.2, 4, 2.4, size - 8);
    ctx.fillRect(4, half - 1.2, size - 8, 2.4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createEightPointStarGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const points = 8;
  const outerR = 0.42;
  const innerR = 0.17;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? (i % 4 === 0 ? outerR : outerR * 0.78) : innerR;
    const angle = (i * Math.PI) / points + Math.PI / 2;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;
    if (i === 0) {
      shape.moveTo(x, y);
    } else {
      shape.lineTo(x, y);
    }
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.09,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.032,
    bevelThickness: 0.038,
  });
  geo.center();
  return geo;
}

export class HeroGiftBox {
  readonly group = new THREE.Group();

  private state: GiftBoxState = 'idle';
  private openElapsed = 0;
  private lidPopFired = false;
  private onLidPopCallback: (() => void) | null = null;

  // Scale interpolation so box stays compact during spin and heroic during unwrap
  private currentScale = 0.68;

  // Hierarchical sub-groups for expressive choreography
  private readonly boxRig = new THREE.Group();
  private readonly bodyGroup = new THREE.Group();
  private readonly lidGroup = new THREE.Group();
  private readonly bowGroup = new THREE.Group();
  private readonly starGroup = new THREE.Group();

  // Glow & volumetric light elements
  private readonly haloRingMat: THREE.MeshBasicMaterial;
  private readonly seamGlowMat: THREE.MeshBasicMaterial;
  private readonly innerFloorMat: THREE.MeshBasicMaterial;
  private readonly lightBeamMat: THREE.ShaderMaterial;
  private readonly lightBeamOuterMat: THREE.ShaderMaterial;
  private readonly lightBeamGroup = new THREE.Group();
  private readonly innerLight: THREE.PointLight;
  private readonly starHaloMesh: THREE.Mesh;

  // Orbiting golden starlight particles
  private readonly sparklePositions = new Float32Array(SPARKLE_COUNT * 3);
  private readonly sparkleSizes = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleAlphas = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleAngles = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleRadii = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleHeights = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleSpeeds = new Float32Array(SPARKLE_COUNT);
  private readonly sparkleGeo: THREE.BufferGeometry;
  private readonly sparkleMat: THREE.ShaderMaterial;

  // Owned GPU resources for clean dispose()
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly baseRestY = 0.016;
  private readonly lidRestY = 0.94;

  constructor() {
    this.group.name = 'HeroGiftBox';
    this.group.position.set(GIFT_POS.x, GIFT_POS.y, GIFT_POS.z);

    // Textures
    const velvetTex = createVelvetDamaskTexture();
    const sparkleTex = createSparkleTexture();
    this.textures.push(velvetTex, sparkleTex);

    // Luxury PBR Materials
    const velvetMat = new THREE.MeshStandardMaterial({
      map: velvetTex,
      roughness: 0.52,
      metalness: 0.12,
    });
    const innerVelvetMat = new THREE.MeshStandardMaterial({
      color: 0x3b0710,
      roughness: 0.8,
      metalness: 0.05,
    });
    const goldRibbonMat = new THREE.MeshStandardMaterial({
      color: 0xf4c85b,
      roughness: 0.24,
      metalness: 0.82,
      emissive: 0x4a2f06,
      emissiveIntensity: 0.3,
    });
    const goldTrimMat = new THREE.MeshStandardMaterial({
      color: 0xffd978,
      roughness: 0.2,
      metalness: 0.88,
      emissive: 0x5c3c08,
      emissiveIntensity: 0.35,
    });
    this.materials.push(velvetMat, innerVelvetMat, goldRibbonMat, goldTrimMat);

    // 1. Pulsing golden halo ring hovering cleanly above StageEnvironment's brass-rimmed pedestal
    const haloRingGeo = this.trackGeo(new THREE.RingGeometry(0.86, 1.18, 48));
    this.haloRingMat = new THREE.MeshBasicMaterial({
      color: 0xffd875,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.materials.push(this.haloRingMat);
    const haloRing = new THREE.Mesh(haloRingGeo, this.haloRingMat);
    haloRing.rotation.x = -Math.PI * 0.5;
    haloRing.position.y = 0.025;
    this.group.add(haloRing);

    // Main animated rig sitting atop the cushion plinth
    this.boxRig.position.y = this.baseRestY;
    this.group.add(this.boxRig);

    // 2. Hollow Sculpted Crimson Velvet Box Body (1.22 x 0.94 x 1.22)
    const boxW = 1.22;
    const boxH = 0.94;
    const wallT = 0.08;

    const fbWallGeo = this.trackGeo(new THREE.BoxGeometry(boxW, boxH, wallT));
    const lrWallGeo = this.trackGeo(new THREE.BoxGeometry(wallT, boxH, boxW - wallT * 2));
    const floorGeo = this.trackGeo(new THREE.BoxGeometry(boxW - 0.02, 0.08, boxW - 0.02));

    const frontWall = new THREE.Mesh(fbWallGeo, velvetMat);
    frontWall.position.set(0, boxH * 0.5, boxW * 0.5 - wallT * 0.5);
    frontWall.castShadow = true;
    frontWall.receiveShadow = true;

    const backWall = new THREE.Mesh(fbWallGeo, velvetMat);
    backWall.position.set(0, boxH * 0.5, -boxW * 0.5 + wallT * 0.5);
    backWall.castShadow = true;

    const leftWall = new THREE.Mesh(lrWallGeo, velvetMat);
    leftWall.position.set(-boxW * 0.5 + wallT * 0.5, boxH * 0.5, 0);
    leftWall.castShadow = true;

    const rightWall = new THREE.Mesh(lrWallGeo, velvetMat);
    rightWall.position.set(boxW * 0.5 - wallT * 0.5, boxH * 0.5, 0);
    rightWall.castShadow = true;

    const floorMesh = new THREE.Mesh(floorGeo, innerVelvetMat);
    floorMesh.position.set(0, 0.04, 0);

    // Glowing inner magic floor inside the hollow cavity
    const innerGlowGeo = this.trackGeo(new THREE.PlaneGeometry(boxW - wallT * 2.1, boxW - wallT * 2.1));
    this.innerFloorMat = new THREE.MeshBasicMaterial({
      color: 0xffcf6e,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
    });
    this.materials.push(this.innerFloorMat);
    const innerGlowFloor = new THREE.Mesh(innerGlowGeo, this.innerFloorMat);
    innerGlowFloor.rotation.x = -Math.PI * 0.5;
    innerGlowFloor.position.y = 0.1;

    this.bodyGroup.add(frontWall, backWall, leftWall, rightWall, floorMesh, innerGlowFloor);

    // Crossed metallic gold satin ribbons wrapping around box body
    const ribbonW = 0.22;
    const ribbonBandXGeo = this.trackGeo(new THREE.BoxGeometry(ribbonW, boxH + 0.01, boxW + 0.026));
    const ribbonBandZGeo = this.trackGeo(new THREE.BoxGeometry(boxW + 0.026, boxH + 0.01, ribbonW));
    const ribbonBandX = new THREE.Mesh(ribbonBandXGeo, goldRibbonMat);
    ribbonBandX.position.y = boxH * 0.5;
    const ribbonBandZ = new THREE.Mesh(ribbonBandZGeo, goldRibbonMat);
    ribbonBandZ.position.y = boxH * 0.5;
    this.bodyGroup.add(ribbonBandX, ribbonBandZ);

    // Fine gold corner edge trim bars
    const cornerGeo = this.trackGeo(new THREE.BoxGeometry(0.032, boxH, 0.032));
    const halfBox = boxW * 0.5 - 0.004;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const corner = new THREE.Mesh(cornerGeo, goldTrimMat);
        corner.position.set(sx * halfBox, boxH * 0.5, sz * halfBox);
        this.bodyGroup.add(corner);
      }
    }

    // Golden light leak seam strips around top lip (illuminates intensely during Phase A shake!)
    const seamGeoA = this.trackGeo(new THREE.BoxGeometry(boxW + 0.05, 0.045, 0.03));
    const seamGeoB = this.trackGeo(new THREE.BoxGeometry(0.03, 0.045, boxW + 0.05));
    this.seamGlowMat = new THREE.MeshBasicMaterial({
      color: 0xffd268,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.materials.push(this.seamGlowMat);

    const seamF = new THREE.Mesh(seamGeoA, this.seamGlowMat);
    seamF.position.set(0, boxH - 0.02, boxW * 0.5 + 0.015);
    const seamB = new THREE.Mesh(seamGeoA, this.seamGlowMat);
    seamB.position.set(0, boxH - 0.02, -boxW * 0.5 - 0.015);
    const seamL = new THREE.Mesh(seamGeoB, this.seamGlowMat);
    seamL.position.set(-boxW * 0.5 - 0.015, boxH - 0.02, 0);
    const seamR = new THREE.Mesh(seamGeoB, this.seamGlowMat);
    seamR.position.set(boxW * 0.5 + 0.015, boxH - 0.02, 0);
    this.bodyGroup.add(seamF, seamB, seamL, seamR);

    this.boxRig.add(this.bodyGroup);

    // 3. Separate Overhanging Beveled Lid (1.34 x 0.24 x 1.34)
    const lidW = 1.34;
    const lidH = 0.24;
    const lidMainGeo = this.trackGeo(new THREE.BoxGeometry(lidW, lidH, lidW));
    const lidMesh = new THREE.Mesh(lidMainGeo, velvetMat);
    lidMesh.position.y = lidH * 0.5 - 0.04;
    lidMesh.castShadow = true;
    lidMesh.receiveShadow = true;
    this.lidGroup.add(lidMesh);

    // Subtle gold bevel lip along lower overhang edge of lid
    const lidLipGeo = this.trackGeo(new THREE.BoxGeometry(lidW + 0.024, 0.03, lidW + 0.024));
    const lidLip = new THREE.Mesh(lidLipGeo, goldTrimMat);
    lidLip.position.y = -0.025;
    this.lidGroup.add(lidLip);

    // Crossed ribbons wrapping over lid
    const lidRibXGeo = this.trackGeo(new THREE.BoxGeometry(ribbonW + 0.01, lidH + 0.024, lidW + 0.028));
    const lidRibZGeo = this.trackGeo(new THREE.BoxGeometry(lidW + 0.028, lidH + 0.024, ribbonW + 0.01));
    const lidRibX = new THREE.Mesh(lidRibXGeo, goldRibbonMat);
    lidRibX.position.y = lidH * 0.5 - 0.04;
    const lidRibZ = new THREE.Mesh(lidRibZGeo, goldRibbonMat);
    lidRibZ.position.y = lidH * 0.5 - 0.04;
    this.lidGroup.add(lidRibX, lidRibZ);

    this.lidGroup.position.set(0, this.lidRestY, 0);
    this.boxRig.add(this.lidGroup);

    // 4. Sculpted Multi-Loop 3D Golden Bow sitting on top of the lid
    this.bowGroup.position.set(0, lidH - 0.02, 0);
    this.buildSculptedBow(goldTrimMat, goldRibbonMat);
    this.lidGroup.add(this.bowGroup);

    // 5. Tall Volumetric Golden Light Beam erupting from inside the open box
    const innerBeamGeo = this.trackGeo(new THREE.CylinderGeometry(1.15, 0.42, 6.2, 48, 1, true));
    const outerBeamGeo = this.trackGeo(new THREE.CylinderGeometry(1.85, 0.52, 6.8, 48, 1, true));

    this.lightBeamMat = new THREE.ShaderMaterial({
      uniforms: {
        uIntensity: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0xffb838) },
      },
      vertexShader: LIGHT_BEAM_VERT,
      fragmentShader: LIGHT_BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.AdditiveBlending,
    });
    this.lightBeamOuterMat = new THREE.ShaderMaterial({
      uniforms: {
        uIntensity: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0xe08218) },
      },
      vertexShader: LIGHT_BEAM_VERT,
      fragmentShader: LIGHT_BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.AdditiveBlending,
    });
    this.materials.push(this.lightBeamMat, this.lightBeamOuterMat);

    const innerBeam = new THREE.Mesh(innerBeamGeo, this.lightBeamMat);
    innerBeam.position.y = 3.2;
    const outerBeam = new THREE.Mesh(outerBeamGeo, this.lightBeamOuterMat);
    outerBeam.position.y = 3.5;
    this.lightBeamGroup.position.y = 0.5;
    this.lightBeamGroup.visible = false;
    this.lightBeamGroup.add(innerBeam, outerBeam);
    this.boxRig.add(this.lightBeamGroup);

    // 6. Radiant 3D Golden Christmas Star floating out of the open box
    const starGeo = this.trackGeo(createEightPointStarGeometry());
    const starMat = new THREE.MeshStandardMaterial({
      color: 0xf7c948,
      emissive: 0xd98a18,
      emissiveIntensity: 0.52,
      metalness: 0.78,
      roughness: 0.22,
    });
    this.materials.push(starMat);
    const starMesh = new THREE.Mesh(starGeo, starMat);
    this.starGroup.add(starMesh);

    // Filigree golden halo ring orbiting the rising star
    const starHaloGeo = this.trackGeo(new THREE.TorusGeometry(0.56, 0.018, 12, 48));
    const starHaloMat = new THREE.MeshStandardMaterial({
      color: 0xffdc78,
      emissive: 0xc97f14,
      emissiveIntensity: 0.42,
      metalness: 0.84,
      roughness: 0.2,
    });
    this.materials.push(starHaloMat);
    this.starHaloMesh = new THREE.Mesh(starHaloGeo, starHaloMat);
    this.starGroup.add(this.starHaloMesh);

    this.starGroup.position.set(0, 0.45, 0);
    this.starGroup.scale.setScalar(0.001);
    this.starGroup.visible = false;
    this.boxRig.add(this.starGroup);

    // Warm internal magic PointLight radiating upward from box cavity
    this.innerLight = new THREE.PointLight(0xffcf66, 0.8, 12, 1.5);
    this.innerLight.position.set(0, 1.05, 0);
    this.boxRig.add(this.innerLight);

    // 7. Orbiting Golden Starlight Particle Halo
    this.sparkleGeo = this.trackGeo(new THREE.BufferGeometry());
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      this.sparkleAngles[i] = Math.random() * Math.PI * 2;
      this.sparkleRadii[i] = 0.85 + Math.random() * 0.65;
      this.sparkleHeights[i] = Math.random() * 1.4;
      this.sparkleSpeeds[i] = (0.35 + Math.random() * 0.75) * (i % 2 === 0 ? 1 : -1);
      this.sparkleSizes[i] = 0.14 + Math.random() * 0.2;
      this.sparkleAlphas[i] = 0.6;
    }
    const spPos = new THREE.BufferAttribute(this.sparklePositions, 3);
    spPos.setUsage(THREE.DynamicDrawUsage);
    const spSize = new THREE.BufferAttribute(this.sparkleSizes, 1);
    spSize.setUsage(THREE.DynamicDrawUsage);
    const spAlpha = new THREE.BufferAttribute(this.sparkleAlphas, 1);
    spAlpha.setUsage(THREE.DynamicDrawUsage);
    this.sparkleGeo.setAttribute('position', spPos);
    this.sparkleGeo.setAttribute('aSize', spSize);
    this.sparkleGeo.setAttribute('aAlpha', spAlpha);

    this.sparkleMat = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: sparkleTex },
        uColor: { value: new THREE.Color(0xffd26b) },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: SPARKLE_VERT,
      fragmentShader: SPARKLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.materials.push(this.sparkleMat);

    const sparklePoints = new THREE.Points(this.sparkleGeo, this.sparkleMat);
    sparklePoints.frustumCulled = false;
    this.boxRig.add(sparklePoints);

    this.reset();
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private buildSculptedBow(goldBrightMat: THREE.Material, goldRibbonMat: THREE.Material): void {
    // Central silk ribbon knot
    const knotGeo = this.trackGeo(new THREE.SphereGeometry(0.115, 20, 16));
    knotGeo.scale(1.1, 0.85, 1.1);
    const knot = new THREE.Mesh(knotGeo, goldBrightMat);
    knot.position.y = 0.08;
    this.bowGroup.add(knot);

    // 4 sculpted multi-layered figure-8 bow loops arranged radially
    const loopAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
    for (const angle of loopAngles) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.07, 0),
        new THREE.Vector3(0.22, 0.34, 0.06),
        new THREE.Vector3(0.44, 0.25, 0.0),
        new THREE.Vector3(0.28, 0.05, -0.06),
        new THREE.Vector3(0, 0.07, 0),
      ]);
      const loopGeo = this.trackGeo(new THREE.TubeGeometry(curve, 24, 0.048, 10, false));
      loopGeo.scale(1.0, 1.0, 1.55);
      const loopMesh = new THREE.Mesh(loopGeo, goldRibbonMat);
      loopMesh.rotation.y = angle;
      loopMesh.castShadow = true;
      this.bowGroup.add(loopMesh);
    }

    // 2 secondary inner accent loops for extra luxury volume
    for (const angle of [0, Math.PI]) {
      const innerCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.08, 0),
        new THREE.Vector3(0.14, 0.28, 0.04),
        new THREE.Vector3(0.27, 0.21, 0),
        new THREE.Vector3(0.17, 0.06, -0.04),
        new THREE.Vector3(0, 0.08, 0),
      ]);
      const innerGeo = this.trackGeo(new THREE.TubeGeometry(innerCurve, 18, 0.036, 8, false));
      innerGeo.scale(1.0, 1.0, 1.35);
      const innerMesh = new THREE.Mesh(innerGeo, goldBrightMat);
      innerMesh.rotation.y = angle;
      this.bowGroup.add(innerMesh);
    }

    // 2 flowing curled ribbon tails draping gracefully across the lid
    for (const dir of [-1, 1]) {
      const tailCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.06, 0),
        new THREE.Vector3(dir * 0.2, 0.09, 0.16),
        new THREE.Vector3(dir * 0.38, 0.03, 0.36),
        new THREE.Vector3(dir * 0.5, 0.015, 0.52),
      ]);
      const tailGeo = this.trackGeo(new THREE.TubeGeometry(tailCurve, 16, 0.032, 8, false));
      tailGeo.scale(1.0, 0.45, 1.0);
      const tailMesh = new THREE.Mesh(tailGeo, goldRibbonMat);
      this.bowGroup.add(tailMesh);
    }
  }

  getState(): GiftBoxState {
    return this.state;
  }

  /**
   * Returns the world-space mouth of the gift box (ideal origin for celebratory confetti bursts).
   */
  getWorldOrigin(): THREE.Vector3 {
    return new THREE.Vector3(GIFT_POS.x, GIFT_POS.y + 1.18 * this.currentScale, GIFT_POS.z);
  }

  /**
   * Resets the present cleanly to its closed idle state on the pedestal.
   */
  reset(): void {
    this.state = 'idle';
    this.openElapsed = 0;
    this.lidPopFired = false;
    this.onLidPopCallback = null;

    this.boxRig.position.set(0, this.baseRestY, 0);
    this.boxRig.rotation.set(0, 0, 0);
    this.boxRig.scale.set(1, 1, 1);

    this.lidGroup.visible = true;
    this.lidGroup.position.set(0, this.lidRestY, 0);
    this.lidGroup.rotation.set(0, 0, 0);
    this.lidGroup.scale.set(1, 1, 1);

    this.bowGroup.visible = true;
    this.bowGroup.position.set(0, 0.22, 0);
    this.bowGroup.rotation.set(0, 0, 0);
    this.bowGroup.scale.set(1, 1, 1);

    this.seamGlowMat.opacity = 0;
    this.innerFloorMat.opacity = 0;
    this.haloRingMat.opacity = 0.2;

    this.lightBeamGroup.visible = false;
    this.lightBeamMat.uniforms.uIntensity.value = 0;
    this.lightBeamOuterMat.uniforms.uIntensity.value = 0;

    this.starGroup.visible = false;
    this.starGroup.position.set(0, 0.45, 0);
    this.starGroup.scale.setScalar(0.001);

    this.innerLight.intensity = 0.6;
  }

  /**
   * Enters the heroic ready state: scales up dramatically, breathes with anticipation,
   * and pulses its golden pedestal ring.
   */
  setReady(): void {
    if (this.state === 'opening' || this.state === 'opened') {
      this.reset();
    }
    this.state = 'ready';
  }

  /**
   * Triggers the multi-phase unwrapping choreography:
   * - 0.0s..1.1s: Intense suspenseful trembling + golden light leaking out of the lid seam
   * - 1.1s: Bow unties & vanishes, lid pops high and flips behind the box, onLidPop() fires,
   *         tall volumetric golden light beam erupts skyward
   * - 1.1s..2.55s+: Radiant spinning 3D Golden Christmas Star floats majestically out of the box
   */
  open(onLidPop?: () => void): void {
    if (this.state === 'opening' || this.state === 'opened') {
      return;
    }
    this.state = 'opening';
    this.openElapsed = 0;
    this.lidPopFired = false;
    this.onLidPopCallback = onLidPop ?? null;
  }

  update(dt: number, elapsed: number): void {
    const clampedDt = Math.min(0.08, Math.max(0.0001, dt));

    // Smooth scale adaptation: compact (0.68) in idle/spin so wheel sightline is crystal clear,
    // heroic (1.14) when ready/opening/opened
    const targetScale = this.state === 'idle' ? 0.68 : 1.14;
    this.currentScale += (targetScale - this.currentScale) * (1 - Math.exp(-4.2 * clampedDt));
    this.group.scale.setScalar(this.currentScale);

    // Gentle idle showcase rotation only in idle/ready
    if (this.state === 'idle') {
      this.boxRig.position.set(0, this.baseRestY, 0);
      this.boxRig.rotation.set(0, Math.sin(elapsed * 0.45) * 0.14, 0);
      this.boxRig.scale.set(1, 1, 1);
      this.haloRingMat.opacity = 0.18 + 0.08 * Math.sin(elapsed * 2.2);
      this.innerLight.intensity = 0.55 + 0.2 * Math.sin(elapsed * 2.2);
    } else if (this.state === 'ready') {
      // Heroic anticipation breathing + periodic excited wobble every ~2.4s
      const breath = 1 + 0.024 * Math.sin(elapsed * 3.1);
      const cycle = elapsed % 2.5;
      let wobbleZ = 0;
      let hopY = 0;
      if (cycle < 0.48) {
        const w = cycle / 0.48;
        const env = Math.sin(Math.PI * w);
        wobbleZ = Math.sin(w * Math.PI * 5) * 0.065 * env;
        hopY = Math.sin(Math.PI * w) * 0.07;
      }

      this.boxRig.position.set(0, this.baseRestY + hopY, 0);
      this.boxRig.rotation.set(0, Math.sin(elapsed * 0.7) * 0.12, wobbleZ);
      this.boxRig.scale.set(breath, 1 / Math.sqrt(breath), breath);

      // Subtle warm golden light peeking under lid
      this.seamGlowMat.opacity = 0.2 + 0.18 * (0.5 + 0.5 * Math.sin(elapsed * 4.5));
      this.haloRingMat.opacity = 0.42 + 0.22 * Math.sin(elapsed * 3.6);
      this.innerLight.intensity = 1.6 + 0.6 * Math.sin(elapsed * 3.6);
    } else if (this.state === 'opening' || this.state === 'opened') {
      this.openElapsed += clampedDt;

      if (this.openElapsed < PHASE_A_DURATION) {
        // Phase A (0.0s - 1.1s): Accelerating suspenseful trembling + bright golden seam leak
        const t = this.openElapsed / PHASE_A_DURATION;
        const intensity = t * t;
        const freq = 24 + 34 * t;

        const shakeX = Math.sin(this.openElapsed * freq * 1.13) * 0.045 * intensity;
        const shakeZ = Math.cos(this.openElapsed * freq * 1.37) * 0.045 * intensity;
        const rotZ = Math.sin(this.openElapsed * freq * 0.95) * 0.095 * intensity;
        const rotX = Math.cos(this.openElapsed * freq * 1.21) * 0.06 * intensity;

        // Anticipation squash right before pop
        const squash = 1 - 0.09 * Math.pow(t, 3);
        const widen = 1 / Math.sqrt(squash);

        this.boxRig.position.set(shakeX, this.baseRestY, shakeZ);
        this.boxRig.rotation.set(rotX, 0, rotZ);
        this.boxRig.scale.set(widen, squash, widen);

        // Lid rattles upward as magic pressure builds inside
        const lidHop = Math.abs(Math.sin(this.openElapsed * freq * 0.7)) * 0.08 * intensity;
        this.lidGroup.position.set(0, this.lidRestY + lidHop + 0.03 * intensity, 0);
        this.lidGroup.rotation.set(
          Math.sin(this.openElapsed * freq * 0.6) * 0.05 * intensity,
          0,
          Math.cos(this.openElapsed * freq * 0.8) * 0.06 * intensity
        );

        this.seamGlowMat.opacity = 0.18 + 0.45 * intensity;
        this.innerFloorMat.opacity = 0.35 * intensity;
        this.haloRingMat.opacity = 0.35 + 0.28 * intensity;
        this.innerLight.intensity = 1.4 + 4.0 * intensity;
      } else {
        // Phase B & C (1.1s+): Lid pop, bow untie, volumetric light beam & rising golden star!
        if (!this.lidPopFired) {
          this.lidPopFired = true;
          this.lightBeamGroup.visible = true;
          this.starGroup.visible = true;
          this.onLidPopCallback?.();
        }

        const postT = this.openElapsed - PHASE_A_DURATION;
        if (this.state === 'opening' && this.openElapsed >= PHASE_OPEN_COMPLETE) {
          this.state = 'opened';
        }

        // Elastic box recoil settle after pop
        const recoil = Math.exp(-5.5 * postT) * Math.sin(postT * 14);
        const scaleY = 1 + 0.14 * recoil;
        const scaleXZ = 1 / Math.sqrt(Math.max(0.75, scaleY));
        this.boxRig.position.set(0, this.baseRestY, 0);
        this.boxRig.rotation.set(0, 0, 0);
        this.boxRig.scale.set(scaleXZ, scaleY, scaleXZ);

        // Bow unties, spins upward rapidly and dissolves in sparkles (0..0.55s post-pop)
        if (postT < 0.55) {
          const bt = postT / 0.55;
          this.bowGroup.visible = true;
          this.bowGroup.position.y = 0.22 + bt * 1.45;
          this.bowGroup.rotation.y = bt * Math.PI * 4.5;
          const bScale = Math.max(0.001, 1 - bt * bt);
          this.bowGroup.scale.setScalar(bScale);
        } else {
          this.bowGroup.visible = false;
        }

        // Lid pops high into the air and flips cleanly backward behind the box
        const lidFlyT = Math.min(1, postT / 0.92);
        if (lidFlyT < 1) {
          const arcY = 1.75 * Math.sin(Math.PI * lidFlyT) - 0.55 * lidFlyT * lidFlyT;
          this.lidGroup.position.set(
            0,
            this.lidRestY + arcY,
            -1.45 * lidFlyT
          );
          this.lidGroup.rotation.set(-Math.PI * 0.85 * lidFlyT, 0, 0.16 * lidFlyT);
          const lidFadeScale = lidFlyT > 0.72 ? Math.max(0.01, 1 - (lidFlyT - 0.72) / 0.28) : 1;
          this.lidGroup.scale.setScalar(lidFadeScale);
        } else {
          this.lidGroup.visible = false;
        }

        // Volumetric golden light beam erupts skyward (translucent warm gold without blowing out star)
        const beamRise = Math.min(1, postT / 0.45);
        const beamPulse = 0.88 + 0.12 * Math.sin(elapsed * 3.4);
        this.lightBeamMat.uniforms.uIntensity.value = 0.22 * beamRise * beamPulse;
        this.lightBeamMat.uniforms.uTime.value = elapsed;
        this.lightBeamOuterMat.uniforms.uIntensity.value = 0.11 * beamRise * beamPulse;
        this.lightBeamOuterMat.uniforms.uTime.value = elapsed * 0.85;

        // Glowing cavity & warm controlled inner light
        this.seamGlowMat.opacity = 0;
        this.innerFloorMat.opacity = 0.55;
        this.haloRingMat.opacity = 0.42 + 0.12 * Math.sin(elapsed * 3.0);
        this.innerLight.intensity = 3.5 + 0.75 * Math.sin(elapsed * 4.2) + 1.5 * Math.exp(-4.0 * postT);

        // Radiant 3D Golden Christmas Star floats majestically out of the box
        const starRiseT = Math.min(1, postT / 1.15);
        // Smooth ease-out-back rise
        const c1 = 1.2;
        const c3 = c1 + 1;
        const easeOutBack = 1 + c3 * Math.pow(starRiseT - 1, 3) + c1 * Math.pow(starRiseT - 1, 2);
        const hover = starRiseT >= 1 ? Math.sin(elapsed * 2.4) * 0.085 : 0;

        this.starGroup.position.set(0, 0.45 + 1.48 * easeOutBack + hover, 0);
        this.starGroup.rotation.y = elapsed * 1.15;
        this.starGroup.rotation.z = Math.sin(elapsed * 1.6) * 0.08;
        const starScale = Math.max(0.01, Math.min(1.08, starRiseT * 1.25));
        this.starGroup.scale.setScalar(starScale);

        this.starHaloMesh.rotation.x = Math.PI * 0.35 + elapsed * 0.9;
        this.starHaloMesh.rotation.y = elapsed * 1.4;
      }
    }

    // Update orbiting golden starlight particles
    this.updateSparkles(clampedDt, elapsed);
  }

  private updateSparkles(dt: number, elapsed: number): void {
    const isBursting = this.state === 'opening' && this.openElapsed >= PHASE_A_DURATION;
    const isOpen = this.state === 'opened' || isBursting;
    const isReady = this.state === 'ready';

    const speedMult = isOpen ? 1.85 : isReady ? 1.25 : 0.7;
    const heightSpan = isOpen ? 3.2 : 1.5;

    for (let i = 0; i < SPARKLE_COUNT; i++) {
      this.sparkleAngles[i] += this.sparkleSpeeds[i] * speedMult * dt;
      this.sparkleHeights[i] += (isOpen ? 0.85 : 0.24) * dt;
      if (this.sparkleHeights[i] > heightSpan) {
        this.sparkleHeights[i] -= heightSpan;
      }

      const hNorm = this.sparkleHeights[i] / heightSpan;
      const baseR = this.sparkleRadii[i];
      const radius = isOpen
        ? 0.42 + hNorm * 0.85 + Math.sin(elapsed * 2.0 + i) * 0.12
        : baseR * (0.85 + 0.15 * Math.sin(elapsed * 1.5 + i));

      const angle = this.sparkleAngles[i];
      const i3 = i * 3;
      this.sparklePositions[i3] = Math.cos(angle) * radius;
      this.sparklePositions[i3 + 1] = 0.25 + this.sparkleHeights[i];
      this.sparklePositions[i3 + 2] = Math.sin(angle) * radius;

      const twinkle = 0.45 + 0.55 * Math.sin(elapsed * (3.2 + (i % 5)) + i * 1.7);
      const edgeFade = Math.sin(Math.PI * hNorm);
      const stateBrightness = isOpen ? 0.76 : isReady ? 0.64 : 0.38;
      this.sparkleAlphas[i] = edgeFade * twinkle * stateBrightness;
    }

    (this.sparkleGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.sparkleGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    for (const geo of this.geometries) {
      geo.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    for (const tex of this.textures) {
      tex.dispose();
    }
  }
}
