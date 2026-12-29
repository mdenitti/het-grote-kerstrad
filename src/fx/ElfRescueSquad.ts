import * as THREE from 'three';
import type { DerailStage, DerailTransform } from '../types';
import { WHEEL_CENTER } from '../types';

type BubbleKind = 'none' | 'question' | 'chatter' | 'lightbulb' | 'repair' | 'check';

type ElfRole = 'chef' | 'inspector' | 'helper';

interface ElfRig {
  role: ElfRole;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headPivot: THREE.Group;
  hatTipPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  propRight: THREE.Group | null;
  propLeft: THREE.Group | null;
  bubbleSprite: THREE.Sprite;
  bubbleMat: THREE.SpriteMaterial;
  bubbleKind: BubbleKind;
  bubbleScale: number;
  currentPos: THREE.Vector3;
  currentRotY: number;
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

/**
 * Matches StageEnvironment's circular tiered stage height smoothly so elf boots
 * always rest cleanly on the deck, steps, or snow without floating or sinking.
 */
function getStageFloorY(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const step1 = smoothstep(5.25, 5.65, r);
  const step2 = smoothstep(6.15, 6.55, r);
  const step3 = smoothstep(7.3, 7.85, r);
  return -(step1 * 0.26 + step2 * 0.24 + step3 * 0.21);
}

export class ElfRescueSquad {
  public readonly group: THREE.Group;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly elves: ElfRig[] = [];
  private readonly bubbleTextures: Record<Exclude<BubbleKind, 'none'>, THREE.CanvasTexture>;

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

    this.bubbleTextures = {
      question: this.createBubbleTexture('question'),
      chatter: this.createBubbleTexture('chatter'),
      lightbulb: this.createBubbleTexture('lightbulb'),
      repair: this.createBubbleTexture('repair'),
      check: this.createBubbleTexture('check'),
    };

    const stripedTightsTex = this.createCandyStripeTexture('#c61e36', '#f7f3eb');
    const scarfTex = this.createCandyStripeTexture('#b8192e', '#f5f0e6');

    this.elves.push(this.buildElf('chef', stripedTightsTex, scarfTex));
    this.elves.push(this.buildElf('inspector', stripedTightsTex, scarfTex));
    this.elves.push(this.buildElf('helper', stripedTightsTex, scarfTex));

    for (const elf of this.elves) {
      this.group.add(elf.root);
    }
  }

  private track<T extends { dispose: () => void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }

  private createCandyStripeTexture(colorA: string, colorB: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const stripes = 8;
    const stripeH = canvas.height / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? colorA : colorB;
      ctx.fillRect(0, i * stripeH, canvas.width, stripeH + 1);
    }
    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  /**
   * Draws crisp illustrated comic thought/speech bubbles on a 256x256 Canvas2D texture.
   */
  private createBubbleTexture(kind: Exclude<BubbleKind, 'none'>): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, size, size);

    // Warm cream comic speech bubble card with gold-espresso outline and little bottom tail
    const bx = 30;
    const by = 22;
    const bw = 196;
    const bh = 166;
    const rad = 36;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx + rad, by);
    ctx.lineTo(bx + bw - rad, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + rad);
    ctx.lineTo(bx + bw, by + bh - rad);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - rad, by + bh);
    // Tail pointing down-center
    ctx.lineTo(size * 0.5 + 20, by + bh);
    ctx.lineTo(size * 0.5, by + bh + 38);
    ctx.lineTo(size * 0.5 - 20, by + bh);
    ctx.lineTo(bx + rad, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - rad);
    ctx.lineTo(bx, by + rad);
    ctx.quadraticCurveTo(bx, by, bx + rad, by);
    ctx.closePath();

    // Soft drop shadow
    ctx.shadowColor = 'rgba(8, 12, 24, 0.45)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = kind === 'lightbulb' ? '#fff7d4' : '#fffaf0';
    ctx.fill();
    ctx.shadowColor = 'transparent';

    ctx.lineWidth = 9;
    ctx.strokeStyle = kind === 'lightbulb' ? '#e5a319' : kind === 'check' ? '#1c8c54' : '#c99732';
    ctx.stroke();
    ctx.restore();

    const cx = size * 0.5;
    const cy = by + bh * 0.5;

    if (kind === 'question') {
      ctx.font = '900 112px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#b91d32';
      ctx.fillText('?', cx, cy + 6);
    } else if (kind === 'chatter') {
      // Three animated discussion dots + tiny comic talk lines
      const dotColors = ['#186d46', '#c68a1e', '#b91d32'];
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = dotColors[i];
        ctx.beginPath();
        ctx.arc(cx - 46 + i * 46, cy + 4, 15, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = '#9c7838';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 52, cy - 34);
      ctx.lineTo(cx + 52, cy - 34);
      ctx.stroke();
    } else if (kind === 'lightbulb') {
      // Golden radiating sun rays + glowing bulb + bright exclamation spark
      ctx.strokeStyle = '#f2a81d';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * 44, cy - 8 + Math.sin(a) * 44);
        ctx.lineTo(cx + Math.cos(a) * 62, cy - 8 + Math.sin(a) * 62);
        ctx.stroke();
      }
      // Bulb glass
      const bulbGrad = ctx.createRadialGradient(cx - 6, cy - 16, 4, cx, cy - 8, 36);
      bulbGrad.addColorStop(0, '#fffce0');
      bulbGrad.addColorStop(0.55, '#ffd43b');
      bulbGrad.addColorStop(1, '#f09410');
      ctx.fillStyle = bulbGrad;
      ctx.beginPath();
      ctx.arc(cx, cy - 10, 32, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#b56e0a';
      ctx.lineWidth = 5;
      ctx.stroke();
      // Screw base
      ctx.fillStyle = '#5a667c';
      ctx.fillRect(cx - 15, cy + 20, 30, 18);
      ctx.fillStyle = '#384152';
      ctx.fillRect(cx - 11, cy + 38, 22, 9);
      // Tiny exclamation mark inside bulb
      ctx.fillStyle = '#8c3c00';
      ctx.font = '900 40px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', cx, cy - 8);
    } else if (kind === 'repair') {
      // Drawn golden wrench + cheerful sparkle stars
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.68);
      ctx.fillStyle = '#d49a24';
      ctx.strokeStyle = '#734a08';
      ctx.lineWidth = 5;
      // Handle
      ctx.fillRect(-52, -11, 90, 22);
      ctx.strokeRect(-52, -11, 90, 22);
      // Wrench head C-jaw
      ctx.beginPath();
      ctx.arc(42, 0, 27, 0.52, Math.PI * 2 - 0.52);
      ctx.lineTo(30, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      // Sparkle accents
      const drawStar = (sx: number, sy: number, r: number): void => {
        ctx.fillStyle = '#f5b82e';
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
      };
      drawStar(cx - 50, cy - 36, 17);
      drawStar(cx + 52, cy + 36, 14);
    } else {
      // 'check': Crisp emerald checkmark + festive golden star
      ctx.strokeStyle = '#15824b';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 46, cy + 6);
      ctx.lineTo(cx - 12, cy + 40);
      ctx.lineTo(cx + 50, cy - 30);
      ctx.stroke();

      // Golden accent star top-left
      ctx.fillStyle = '#f0b62e';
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
    }

    const tex = this.track(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Sculpted stylized 3D Christmas Elf (~1.12m body + tall pointed elf hat to ~1.54m).
   */
  private buildElf(
    role: ElfRole,
    tightsTex: THREE.CanvasTexture,
    scarfTex: THREE.CanvasTexture
  ): ElfRig {
    const root = new THREE.Group();
    const bodyPivot = new THREE.Group();
    root.add(bodyPivot);

    // Role-specific festive luxury palette
    const tunicColor =
      role === 'chef' ? 0x167846 : role === 'inspector' ? 0x0f543e : 0xb31b30;
    const sleeveColor = role === 'helper' ? 0x157343 : tunicColor;
    const hatColor = role === 'inspector' ? 0xb51d32 : 0x177c48;
    const bootColor = role === 'helper' ? 0x14452c : 0x7d1424;

    const tunicMat = this.track(
      new THREE.MeshStandardMaterial({
        color: tunicColor,
        roughness: 0.68,
        metalness: 0.06,
      })
    );
    const sleeveMat = this.track(
      new THREE.MeshStandardMaterial({
        color: sleeveColor,
        roughness: 0.68,
        metalness: 0.06,
      })
    );
    const hatMat = this.track(
      new THREE.MeshStandardMaterial({
        color: hatColor,
        roughness: 0.65,
        metalness: 0.06,
      })
    );
    const furMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf7f5ef,
        roughness: 0.92,
        metalness: 0.02,
      })
    );
    const beltMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x261610,
        roughness: 0.52,
        metalness: 0.14,
      })
    );
    const goldMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf0c254,
        metalness: 0.88,
        roughness: 0.22,
      })
    );
    const bootMat = this.track(
      new THREE.MeshStandardMaterial({
        color: bootColor,
        roughness: 0.45,
        metalness: 0.14,
      })
    );
    const tightsMat = this.track(
      new THREE.MeshStandardMaterial({
        map: tightsTex,
        roughness: 0.78,
        metalness: 0.02,
      })
    );
    const skinMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xffd5b5,
        roughness: 0.58,
        metalness: 0.02,
      })
    );
    const blushMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf28282,
        roughness: 0.65,
        metalness: 0.0,
      })
    );
    const eyeMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0x161214,
        roughness: 0.08,
        metalness: 0.1,
        clearcoat: 1.0,
      })
    );
    const whiteGlossMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
      })
    );
    const mittenMat = this.track(
      new THREE.MeshStandardMaterial({
        color: role === 'helper' ? 0xf0c254 : 0xc01d32,
        roughness: 0.64,
        metalness: 0.08,
      })
    );

    // 1. Articulated Left & Right Legs + Curled Pointed Elf Boots with Golden Bells
    const legGeo = this.track(new THREE.CylinderGeometry(0.056, 0.05, 0.30, 12));
    const bootAnkleGeo = this.track(new THREE.CylinderGeometry(0.068, 0.064, 0.13, 12));
    const bootFootGeo = this.track(new THREE.SphereGeometry(0.072, 12, 10));
    const bootToeGeo = this.track(new THREE.ConeGeometry(0.055, 0.16, 10));
    const bellGeo = this.track(new THREE.SphereGeometry(0.026, 8, 8));

    const buildLeg = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.105, 0.44, 0);

      const leg = new THREE.Mesh(legGeo, tightsMat);
      leg.position.y = -0.15;
      leg.castShadow = true;
      pivot.add(leg);

      const ankle = new THREE.Mesh(bootAnkleGeo, bootMat);
      ankle.position.y = -0.33;
      ankle.castShadow = true;
      pivot.add(ankle);

      const foot = new THREE.Mesh(bootFootGeo, bootMat);
      foot.scale.set(0.92, 0.72, 1.35);
      foot.position.set(0, -0.39, 0.035);
      foot.castShadow = true;
      pivot.add(foot);

      // Curled pointy elf toe + golden jingle bell
      const toe = new THREE.Mesh(bootToeGeo, bootMat);
      toe.rotation.x = Math.PI * 0.34;
      toe.position.set(0, -0.37, 0.15);
      pivot.add(toe);

      const bell = new THREE.Mesh(bellGeo, goldMat);
      bell.position.set(0, -0.33, 0.22);
      pivot.add(bell);

      return pivot;
    };

    const leftLegPivot = buildLeg(-1);
    const rightLegPivot = buildLeg(1);
    bodyPivot.add(leftLegPivot, rightLegPivot);

    // 2. Flared Festive Velvet Tunic, White Fur Trims & Gold-Buckled Belt
    const skirtGeo = this.track(new THREE.CylinderGeometry(0.16, 0.29, 0.46, 18));
    const skirt = new THREE.Mesh(skirtGeo, tunicMat);
    skirt.position.y = 0.63;
    skirt.castShadow = true;
    skirt.receiveShadow = true;
    bodyPivot.add(skirt);

    // White fluffy hem trim ring
    const hemFurGeo = this.track(new THREE.TorusGeometry(0.285, 0.042, 10, 24));
    hemFurGeo.rotateX(Math.PI / 2);
    const hemFur = new THREE.Mesh(hemFurGeo, furMat);
    hemFur.position.y = 0.41;
    bodyPivot.add(hemFur);

    // Leather belt + gleaming golden buckle
    const beltGeo = this.track(new THREE.CylinderGeometry(0.225, 0.24, 0.075, 18));
    const belt = new THREE.Mesh(beltGeo, beltMat);
    belt.position.y = 0.57;
    bodyPivot.add(belt);

    const buckleFrameGeo = this.track(new THREE.BoxGeometry(0.115, 0.095, 0.04));
    const buckle = new THREE.Mesh(buckleFrameGeo, goldMat);
    buckle.position.set(0, 0.57, 0.225);
    bodyPivot.add(buckle);

    const buckleCenterGeo = this.track(new THREE.BoxGeometry(0.06, 0.05, 0.046));
    const buckleInner = new THREE.Mesh(buckleCenterGeo, beltMat);
    buckleInner.position.set(0, 0.57, 0.228);
    bodyPivot.add(buckleInner);

    // Two gold tunic buttons above belt
    const btnGeo = this.track(new THREE.SphereGeometry(0.025, 10, 8));
    for (let b = 0; b < 2; b++) {
      const btn = new THREE.Mesh(btnGeo, goldMat);
      btn.position.set(0, 0.68 + b * 0.095, 0.19 - b * 0.015);
      bodyPivot.add(btn);
    }

    // Fluffy fur neck collar (plus striped scarf for Inspector-Elf!)
    const collarGeo = this.track(new THREE.TorusGeometry(0.165, 0.048, 10, 20));
    collarGeo.rotateX(Math.PI / 2);
    const collar = new THREE.Mesh(collarGeo, furMat);
    collar.position.y = 0.855;
    bodyPivot.add(collar);

    if (role === 'inspector') {
      const scarfMat = this.track(
        new THREE.MeshStandardMaterial({
          map: scarfTex,
          roughness: 0.85,
        })
      );
      const scarfRingGeo = this.track(new THREE.TorusGeometry(0.18, 0.046, 10, 20));
      scarfRingGeo.rotateX(Math.PI / 2);
      const scarfRing = new THREE.Mesh(scarfRingGeo, scarfMat);
      scarfRing.position.y = 0.875;
      bodyPivot.add(scarfRing);

      const scarfTailGeo = this.track(new THREE.BoxGeometry(0.085, 0.24, 0.032));
      const scarfTail = new THREE.Mesh(scarfTailGeo, scarfMat);
      scarfTail.position.set(0.12, 0.74, 0.175);
      scarfTail.rotation.z = -0.18;
      scarfTail.rotation.x = -0.15;
      bodyPivot.add(scarfTail);
    }

    // 3. Articulated Left & Right Arms + Mittens + Signature Props
    const armGeo = this.track(new THREE.CylinderGeometry(0.058, 0.048, 0.28, 10));
    const cuffGeo = this.track(new THREE.TorusGeometry(0.054, 0.024, 8, 14));
    cuffGeo.rotateX(Math.PI / 2);
    const mittenGeo = this.track(new THREE.SphereGeometry(0.068, 12, 10));
    const thumbGeo = this.track(new THREE.SphereGeometry(0.03, 8, 8));

    const buildArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.22, 0.79, 0.02);

      const sleeve = new THREE.Mesh(armGeo, sleeveMat);
      sleeve.position.y = -0.13;
      sleeve.castShadow = true;
      pivot.add(sleeve);

      const cuff = new THREE.Mesh(cuffGeo, furMat);
      cuff.position.y = -0.26;
      pivot.add(cuff);

      const mitten = new THREE.Mesh(mittenGeo, mittenMat);
      mitten.scale.set(0.95, 1.15, 0.95);
      mitten.position.y = -0.325;
      pivot.add(mitten);

      const thumb = new THREE.Mesh(thumbGeo, mittenMat);
      thumb.position.set(-side * 0.045, -0.31, 0.04);
      pivot.add(thumb);

      return pivot;
    };

    const leftArmPivot = buildArm(-1);
    const rightArmPivot = buildArm(1);
    bodyPivot.add(leftArmPivot, rightArmPivot);

    // Attach role-specific signature 3D tools
    let propRight: THREE.Group | null = null;
    let propLeft: THREE.Group | null = null;

    if (role === 'chef') {
      propRight = this.buildGoldenWrench(goldMat);
      propRight.position.set(0, -0.33, 0.05);
      rightArmPivot.add(propRight);
    } else if (role === 'inspector') {
      propRight = this.buildMagnifyingGlass(goldMat);
      propRight.position.set(0, -0.33, 0.05);
      rightArmPivot.add(propRight);

      propLeft = this.buildClipboard();
      propLeft.position.set(0.03, -0.33, 0.06);
      leftArmPivot.add(propLeft);
    } else {
      propRight = this.buildRepairMallet(goldMat);
      propRight.position.set(0, -0.33, 0.05);
      rightArmPivot.add(propRight);
    }

    // 4. Expressive Head, Rosy Cheeks, Glossy Catchlight Eyes, Pointy Elf Ears & Tall Hat
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 1.03, 0.01);
    bodyPivot.add(headPivot);

    const headGeo = this.track(new THREE.SphereGeometry(0.195, 20, 16));
    const headMesh = new THREE.Mesh(headGeo, skinMat);
    headMesh.scale.set(1.02, 0.98, 1.0);
    headMesh.castShadow = true;
    headPivot.add(headMesh);

    // Rosy pink Pixar blush cheeks
    const cheekGeo = this.track(new THREE.SphereGeometry(0.044, 10, 8));
    for (const side of [-1, 1] as const) {
      const cheek = new THREE.Mesh(cheekGeo, blushMat);
      cheek.scale.set(1.15, 0.72, 0.55);
      cheek.position.set(side * 0.115, -0.025, 0.155);
      headPivot.add(cheek);
    }

    // Cute button nose
    const noseGeo = this.track(new THREE.SphereGeometry(0.034, 10, 8));
    const nose = new THREE.Mesh(noseGeo, blushMat);
    nose.position.set(0, -0.01, 0.198);
    headPivot.add(nose);

    // Bright glossy dark eyes with crisp white catchlights + cheerful eyebrows
    const eyeGeo = this.track(new THREE.SphereGeometry(0.031, 12, 10));
    const catchlightGeo = this.track(new THREE.SphereGeometry(0.011, 8, 6));
    const browGeo = this.track(new THREE.BoxGeometry(0.056, 0.016, 0.018));
    const browMat = this.track(
      new THREE.MeshStandardMaterial({
        color: role === 'inspector' ? 0x5c361e : 0x3b2112,
        roughness: 0.8,
      })
    );
    for (const side of [-1, 1] as const) {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(side * 0.072, 0.036, 0.168);
      headPivot.add(eye);

      const catchlight = new THREE.Mesh(catchlightGeo, whiteGlossMat);
      catchlight.position.set(side * 0.072 + 0.01, 0.048, 0.194);
      headPivot.add(catchlight);

      const brow = new THREE.Mesh(browGeo, browMat);
      brow.position.set(side * 0.074, 0.088, 0.172);
      brow.rotation.z = side * -0.14;
      headPivot.add(brow);
    }

    // Cheerful little curved smile
    const smileGeo = this.track(new THREE.TorusGeometry(0.045, 0.01, 8, 12, Math.PI));
    const smileMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x7d2930,
        roughness: 0.6,
      })
    );
    const smile = new THREE.Mesh(smileGeo, smileMat);
    smile.position.set(0, -0.055, 0.172);
    smile.rotation.z = Math.PI;
    headPivot.add(smile);

    // Pointy elf ears angled jauntily outward
    const earGeo = this.track(new THREE.ConeGeometry(0.042, 0.16, 10));
    for (const side of [-1, 1] as const) {
      const ear = new THREE.Mesh(earGeo, skinMat);
      ear.position.set(side * 0.215, 0.015, 0.0);
      ear.rotation.z = side * -1.22;
      ear.rotation.y = side * -0.25;
      headPivot.add(ear);
    }

    // Tall Pointed Christmas Elf Hat with fluffy fur cuff & bouncy white pom-pom
    const hatGroup = new THREE.Group();
    hatGroup.position.set(0, 0.13, -0.01);
    hatGroup.rotation.x = -0.14;
    headPivot.add(hatGroup);

    const hatCuffGeo = this.track(new THREE.TorusGeometry(0.185, 0.052, 10, 22));
    hatCuffGeo.rotateX(Math.PI / 2);
    const hatCuff = new THREE.Mesh(hatCuffGeo, furMat);
    hatGroup.add(hatCuff);

    const hatBaseGeo = this.track(new THREE.ConeGeometry(0.185, 0.30, 16));
    const hatBase = new THREE.Mesh(hatBaseGeo, hatMat);
    hatBase.position.y = 0.15;
    hatBase.castShadow = true;
    hatGroup.add(hatBase);

    // Chef-Elf signature golden brass mechanic headlamp/goggles right on the hat cuff!
    if (role === 'chef') {
      const strapGeo = this.track(new THREE.TorusGeometry(0.195, 0.018, 8, 22));
      strapGeo.rotateX(Math.PI / 2);
      const strap = new THREE.Mesh(strapGeo, beltMat);
      strap.position.y = 0.045;
      hatGroup.add(strap);

      const goggleRimGeo = this.track(new THREE.TorusGeometry(0.052, 0.014, 10, 18));
      const goggleLensGeo = this.track(new THREE.CircleGeometry(0.048, 16));
      const goggleLensMat = this.track(
        new THREE.MeshStandardMaterial({
          color: 0x9cecff,
          emissive: 0xffd56e,
          emissiveIntensity: 0.75,
          roughness: 0.12,
          metalness: 0.3,
        })
      );
      for (const side of [-1, 1] as const) {
        const rim = new THREE.Mesh(goggleRimGeo, goldMat);
        rim.position.set(side * 0.068, 0.052, 0.185);
        rim.rotation.y = side * 0.25;
        hatGroup.add(rim);

        const lens = new THREE.Mesh(goggleLensGeo, goggleLensMat);
        lens.position.set(side * 0.068, 0.052, 0.192);
        lens.rotation.y = side * 0.25;
        hatGroup.add(lens);
      }
    }

    // Bent drooping upper elf hat tip + bouncy pom-pom
    const hatTipPivot = new THREE.Group();
    hatTipPivot.position.set(0, 0.24, 0);
    hatTipPivot.rotation.z = role === 'chef' ? -0.45 : role === 'inspector' ? 0.42 : -0.35;
    hatTipPivot.rotation.x = -0.25;
    hatGroup.add(hatTipPivot);

    const hatUpperGeo = this.track(new THREE.ConeGeometry(0.095, 0.28, 12));
    const hatUpper = new THREE.Mesh(hatUpperGeo, hatMat);
    hatUpper.position.y = 0.12;
    hatTipPivot.add(hatUpper);

    const pomGeo = this.track(new THREE.SphereGeometry(0.062, 12, 10));
    const pom = new THREE.Mesh(pomGeo, furMat);
    pom.position.y = 0.27;
    hatTipPivot.add(pom);

    // 5. Floating 3D Comic Speech / Thought Bubble Sprite
    const bubbleMat = this.track(
      new THREE.SpriteMaterial({
        map: this.bubbleTextures.question,
        transparent: true,
        depthWrite: false,
        depthTest: false,
      })
    );
    const bubbleSprite = new THREE.Sprite(bubbleMat);
    bubbleSprite.position.set(0, 1.92, 0.06);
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
      leftLegPivot,
      rightLegPivot,
      leftArmPivot,
      rightArmPivot,
      propRight,
      propLeft,
      bubbleSprite,
      bubbleMat,
      bubbleKind: 'none',
      bubbleScale: 0,
      currentPos: new THREE.Vector3(),
      currentRotY: 0,
    };
  }

  private buildGoldenWrench(goldMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    // Extends along local +Z from mitten so it stands cleanly forward/upright when arm reaches forward
    const shaftGeo = this.track(new THREE.BoxGeometry(0.05, 0.026, 0.40));
    const shaft = new THREE.Mesh(shaftGeo, goldMat);
    shaft.position.set(0, -0.04, 0.18);
    g.add(shaft);

    const jawGeo = this.track(new THREE.TorusGeometry(0.092, 0.026, 8, 16, Math.PI * 1.48));
    const jaw = new THREE.Mesh(jawGeo, goldMat);
    jaw.position.set(0, -0.04, 0.41);
    jaw.rotation.set(Math.PI / 2, 0, Math.PI * 0.76);
    g.add(jaw);

    return g;
  }

  private buildMagnifyingGlass(goldMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const handleMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x522d18, roughness: 0.62, metalness: 0.08 })
    );
    const lensMat = this.track(
      new THREE.MeshPhysicalMaterial({
        color: 0xd9f6ff,
        roughness: 0.05,
        metalness: 0.12,
        transparent: true,
        opacity: 0.68,
        clearcoat: 1.0,
      })
    );

    const handleGeo = this.track(new THREE.CylinderGeometry(0.024, 0.028, 0.22, 10));
    handleGeo.rotateX(Math.PI / 2);
    const handle = new THREE.Mesh(handleGeo, handleMat);
    handle.position.set(0, -0.03, 0.11);
    g.add(handle);

    // Lens frame perpendicular to forearm (-Y) so it faces cleanly forward when arm extends
    const rimGeo = this.track(new THREE.TorusGeometry(0.115, 0.022, 10, 22));
    rimGeo.rotateX(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, goldMat);
    rim.position.set(0, -0.03, 0.31);
    g.add(rim);

    const lensGeo = this.track(new THREE.CircleGeometry(0.108, 18));
    lensGeo.rotateX(Math.PI / 2);
    const lens = new THREE.Mesh(lensGeo, lensMat);
    lens.position.set(0, -0.03, 0.31);
    g.add(lens);

    return g;
  }

  private buildClipboard(): THREE.Group {
    const g = new THREE.Group();
    const boardMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x784826, roughness: 0.72 })
    );
    const paperMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xfbf7ee, roughness: 0.88 })
    );
    const clipMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xd8ad4e, metalness: 0.85, roughness: 0.25 })
    );

    const boardGeo = this.track(new THREE.BoxGeometry(0.20, 0.022, 0.26));
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(0, -0.03, 0.14);
    board.rotation.x = 0.28;
    g.add(board);

    const paperGeo = this.track(new THREE.BoxGeometry(0.16, 0.008, 0.21));
    const paper = new THREE.Mesh(paperGeo, paperMat);
    paper.position.set(0, -0.016, 0.14);
    paper.rotation.x = 0.28;
    g.add(paper);

    const clipGeo = this.track(new THREE.BoxGeometry(0.08, 0.024, 0.032));
    const clip = new THREE.Mesh(clipGeo, clipMat);
    clip.position.set(0, -0.005, 0.25);
    clip.rotation.x = 0.28;
    g.add(clip);

    return g;
  }

  private buildRepairMallet(goldMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const woodHandleMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x8a5429, roughness: 0.72 })
    );
    const woodHeadMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x5c3114, roughness: 0.62, metalness: 0.08 })
    );

    // Handle along local +Z, head axis along local Y so the flat face strikes downward on swing!
    const handleGeo = this.track(new THREE.CylinderGeometry(0.025, 0.028, 0.42, 10));
    handleGeo.rotateX(Math.PI / 2);
    const handle = new THREE.Mesh(handleGeo, woodHandleMat);
    handle.position.set(0, -0.03, 0.19);
    g.add(handle);

    const headGeo = this.track(new THREE.CylinderGeometry(0.088, 0.088, 0.24, 14));
    const head = new THREE.Mesh(headGeo, woodHeadMat);
    head.position.set(0, -0.03, 0.39);
    g.add(head);

    const bandGeo = this.track(new THREE.TorusGeometry(0.089, 0.016, 8, 16));
    bandGeo.rotateX(Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const band = new THREE.Mesh(bandGeo, goldMat);
      band.position.set(0, -0.03 + side * 0.088, 0.39);
      g.add(band);
    }

    return g;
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

    const targetScale = kind === 'none' ? 0 : kind === 'lightbulb' ? 0.84 : 0.66;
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
      elf.bubbleSprite.position.y = 1.94 + Math.sin(elapsed * 4.5 + idx * 1.6) * 0.06;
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

  private setPropsVisibility(elf: ElfRig, visible: boolean): void {
    if (elf.propRight) elf.propRight.visible = visible;
    if (elf.propLeft) elf.propLeft.visible = visible;
  }

  public update(
    dt: number,
    elapsed: number,
    derail: DerailTransform | null,
    wheelHubWorldPos: THREE.Vector3
  ): void {
    if (this.disposed) return;

    const safeDt = Math.min(Math.max(dt, 0.0001), 0.1);
    const stage: DerailStage = derail ? derail.stage : 'none';

    // Handle smooth transition into respin_ready exit (either via derail.stage === 'respin_ready'
    // or when derail becomes null immediately after elf_mount finishes!)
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
        // Keep running exit animation cleanly until elves vanish behind trees
      } else {
        this.group.visible = false;
        this.isExiting = false;
        this.respinExitTimer = 0;
        this.lastStage = stage;
        if (derail) this.lastDir = derail.rollDir;
        return;
      }
    } else {
      // Active elf rescue stage: elf_peek | elf_inspect | elf_repair | elf_mount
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
    } else if (stage === 'elf_repair') {
      this.updateElfRepair(safeDt, elapsed, p, dir, crashX, crashZ, instantSnap);
    } else if (stage === 'elf_mount') {
      this.updateElfMount(safeDt, elapsed, p, dir, wheelHubWorldPos, instantSnap);
    }
  }

  /**
   * Stage 1: Elves shyly pop out from behind the flanking Christmas trees & empty stand,
   * peek curiously with `?` bubbles, do a tiny cartoon double-take, and step onto the stage!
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
    // Three distinct hiding -> peeking -> stepping-out arcs
    const spots: Array<{
      hide: [number, number];
      peek: [number, number];
      step: [number, number];
      leanSign: number;
    }> = [
      // Chef-Elf peeks around the flanking Christmas tree on the crash side
      {
        hide: [dir * 5.35, -3.95],
        peek: [dir * 4.55, -2.95],
        step: [dir * 4.15, -1.65],
        leanSign: -dir,
      },
      // Inspecteur-Elf peeks right around the empty central wheel stand!
      {
        hide: [-dir * 0.95, -1.25],
        peek: [-dir * 1.55, -0.35],
        step: [dir * 0.45, 0.35],
        leanSign: dir,
      },
      // Hulp-Elf peeks around the rear-side presents & balustrade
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

      // Stagger each elf's pop-out slightly for lively comedy timing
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
        // Cute shy double-take duck back slightly
        const duck = Math.sin(((localP - 0.34) / 0.2) * Math.PI);
        x = THREE.MathUtils.lerp(sp.peek[0], sp.hide[0], duck * 0.36);
        z = THREE.MathUtils.lerp(sp.peek[1], sp.hide[1], duck * 0.36);
        leanZ = sp.leanSign * (0.28 - duck * 0.14);
      } else {
        // Step eagerly out onto the stage toward the crashed wheel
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
      elf.leftArmPivot.rotation.set(-0.2 - stride * 0.45, 0, 0.25);
      elf.rightArmPivot.rotation.set(-0.35 + stride * 0.45, 0, -0.25);
      elf.headPivot.rotation.set(0.08, Math.sin(elapsed * 3.8 + i) * 0.22, -leanZ * 0.5);
      elf.hatTipPivot.rotation.z =
        (elf.role === 'inspector' ? 0.42 : -0.42) + Math.sin(elapsed * 7 + i) * 0.14;

      const showQuestion = localP > 0.18;
      this.setElfBubble(elf, showQuestion ? 'question' : 'none', dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 2:
   * - 0.00..0.35: Bouncy elf scurry straight to the crashed wheel
   * - 0.35..0.62: Inspecting hub/rim with wrench & magnifying glass (`?` bubbles)
   * - 0.62..1.00: Animated huddle discussion facing each other (`...` bubbles) ->
   *               Chef-Elf eureka lightbulb pop at 0.84!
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

    const inspectSpots: Array<[number, number]> = [
      // Chef-Elf in front-inner side clear of tilted wheel overhang
      [crashX - dir * 1.15, crashZ + 1.52],
      // Inspecteur-Elf in front peering through magnifying glass
      [crashX + dir * 0.08, crashZ + 1.52],
      // Hulp-Elf on inner front flank clear of overhanging inner rim
      [crashX - dir * 2.15, crashZ + 1.18],
    ];

    // Huddle triangle center cleanly on the camera-facing side, clear of tilted rim overhang
    const huddleCx = crashX - dir * 1.55;
    const huddleCz = crashZ + 1.56;
    const huddleRadius = 0.62;
    const huddleAngles = [-Math.PI * 0.25, Math.PI * 0.42, Math.PI * 1.08];
    const huddleSpots: Array<[number, number]> = huddleAngles.map((a) => [
      huddleCx + Math.cos(a) * huddleRadius,
      huddleCz + Math.sin(a) * huddleRadius,
    ]);

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true);

      let x = inspectSpots[i][0];
      let z = inspectSpots[i][1];
      let rotY = this.angleToward(x, z, crashX, crashZ);
      let hop = 0;
      let bubble: BubbleKind = 'none';

      if (p < 0.35) {
        // Energetic bouncy elf-scurry up to the crashed wheel
        const t = easeInOutQuad(p / 0.35);
        x = THREE.MathUtils.lerp(startSpots[i][0], inspectSpots[i][0], t);
        z = THREE.MathUtils.lerp(startSpots[i][1], inspectSpots[i][1], t);
        rotY = this.angleToward(startSpots[i][0], startSpots[i][1], inspectSpots[i][0], inspectSpots[i][1]);

        const stride = Math.sin(elapsed * 18 + i * 2.1);
        hop = Math.abs(stride) * 0.14;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.22, 0, Math.sin(elapsed * 9 + i) * 0.09);
        elf.leftLegPivot.rotation.x = stride * 0.85;
        elf.rightLegPivot.rotation.x = -stride * 0.85;
        elf.leftArmPivot.rotation.set(-stride * 0.75, 0, 0.24);
        elf.rightArmPivot.rotation.set(stride * 0.75 - 0.35, 0, -0.24);
        elf.headPivot.rotation.set(-0.08, 0, 0);
        bubble = 'question';
      } else if (p < 0.62) {
        // Inspecting the crashed wheel closely
        const sub = (p - 0.35) / 0.27;
        if (elf.role === 'inspector') {
          // Inspector arcs gently along the front rim holding magnifying glass forward
          const arcShift = Math.sin(sub * Math.PI) * 0.45 * dir;
          x = inspectSpots[i][0] + arcShift;
          z = inspectSpots[i][1] + Math.cos(sub * Math.PI * 2) * 0.12;
          rotY = this.angleToward(x, z, crashX, crashZ);
          elf.bodyPivot.rotation.set(0.32, 0, 0);
          elf.rightArmPivot.rotation.set(-1.35 + Math.sin(elapsed * 5) * 0.14, -0.2, -0.15);
          elf.leftArmPivot.rotation.set(-0.75, 0.2, 0.2);
          elf.headPivot.rotation.set(-0.14, Math.sin(elapsed * 4.5) * 0.24, 0.15);
        } else if (elf.role === 'chef') {
          // Chef leans over hub tilting head puzzled
          rotY = this.angleToward(x, z, crashX, crashZ);
          elf.bodyPivot.rotation.set(0.28, 0, Math.sin(elapsed * 3.2) * 0.08);
          elf.rightArmPivot.rotation.set(-0.95 + Math.sin(elapsed * 4.2) * 0.18, 0, -0.22);
          elf.leftArmPivot.rotation.set(-0.45, 0, 0.42);
          elf.headPivot.rotation.set(-0.12, Math.sin(elapsed * 3.6) * 0.25, Math.sin(elapsed * 3.2) * 0.24);
        } else {
          // Helper looks back and forth between empty stand and crashed wheel scratching head
          const lookAtStand = Math.sin(sub * Math.PI * 3.0) > 0;
          rotY = lookAtStand
            ? this.angleToward(x, z, WHEEL_CENTER.x, WHEEL_CENTER.z)
            : this.angleToward(x, z, crashX, crashZ);
          elf.bodyPivot.rotation.set(0.08, 0, 0);
          elf.leftArmPivot.rotation.set(-2.25 + Math.sin(elapsed * 10) * 0.16, 0, 0.35);
          elf.rightArmPivot.rotation.set(-0.35, 0, -0.22);
          elf.headPivot.rotation.set(-0.08, Math.sin(elapsed * 5.2) * 0.35, 0.12);
        }
        elf.leftLegPivot.rotation.x = 0;
        elf.rightLegPivot.rotation.x = 0;
        elf.bodyPivot.position.y = 0;
        bubble = 'question';
      } else {
        // 0.62..1.00: Overleggen / Huddle discussion -> Eureka Lightbulb at 0.84!
        const gatherT = easeInOutQuad(clamp01((p - 0.62) / 0.12));
        x = THREE.MathUtils.lerp(inspectSpots[i][0], huddleSpots[i][0], gatherT);
        z = THREE.MathUtils.lerp(inspectSpots[i][1], huddleSpots[i][1], gatherT);

        const isEureka = p >= 0.84;
        if (!isEureka) {
          // Facing each other in the huddle, animated gesturing & chatting
          rotY = this.angleToward(x, z, huddleCx, huddleCz);
          const talkPhase = elapsed * 12 + i * 2.2;
          const nod = Math.sin(talkPhase) * 0.18;
          const gesture = Math.sin(elapsed * 9.5 + i * 1.8);
          hop = gatherT < 0.99 ? Math.abs(Math.sin(elapsed * 16 + i)) * 0.08 : Math.abs(Math.sin(talkPhase * 0.5)) * 0.04;

          elf.bodyPivot.position.y = 0;
          elf.bodyPivot.rotation.set(0.16, 0, Math.sin(elapsed * 6 + i) * 0.06);
          elf.leftLegPivot.rotation.x = gatherT < 0.99 ? gesture * 0.5 : 0;
          elf.rightLegPivot.rotation.x = gatherT < 0.99 ? -gesture * 0.5 : 0;
          elf.leftArmPivot.rotation.set(-1.1 + gesture * 0.42, 0.25, 0.35);
          elf.rightArmPivot.rotation.set(-1.15 - gesture * 0.42, -0.25, -0.35);
          elf.headPivot.rotation.set(nod, Math.sin(elapsed * 5 + i) * 0.22, Math.cos(elapsed * 4.5 + i) * 0.1);
          bubble = i === 0 || i === 1 ? 'chatter' : 'none';
        } else {
          // EUREKA! Chef-Elf gets bright glowing lightbulb & points at wheel while others cheer-nod!
          const eurekaT = clamp01((p - 0.84) / 0.16);
          if (elf.role === 'chef') {
            rotY = this.angleToward(x, z, crashX, crashZ);
            hop = Math.sin(clamp01(eurekaT * 2.2) * Math.PI) * 0.28;
            elf.bodyPivot.position.y = 0;
            elf.bodyPivot.rotation.set(-0.08, 0, 0);
            elf.rightArmPivot.rotation.set(-2.65, 0, -0.28);
            elf.leftArmPivot.rotation.set(-1.45, 0, 0.45);
            elf.headPivot.rotation.set(-0.12, 0, 0);
            bubble = 'lightbulb';
          } else {
            // Inspector & Helper look enthusiastically at Chef-Elf then nod toward wheel
            rotY =
              eurekaT < 0.55
                ? this.angleToward(x, z, huddleSpots[0][0], huddleSpots[0][1])
                : this.angleToward(x, z, crashX, crashZ);
            hop = Math.abs(Math.sin(elapsed * 11 + i)) * 0.12;
            elf.bodyPivot.position.y = 0;
            elf.bodyPivot.rotation.set(0.04, 0, 0);
            elf.leftArmPivot.rotation.set(-2.15 + Math.sin(elapsed * 12) * 0.25, 0, 0.42);
            elf.rightArmPivot.rotation.set(-2.15 - Math.sin(elapsed * 12) * 0.25, 0, -0.42);
            elf.headPivot.rotation.set(Math.sin(elapsed * 14) * 0.2, 0, 0);
            bubble = 'none';
          }
          elf.leftLegPivot.rotation.x = 0;
          elf.rightLegPivot.rotation.x = 0;
        }
      }

      const floorY = getStageFloorY(x, z);
      this.applyPose(elf, x, floorY + hop, z, rotY, instant, dt);
      elf.hatTipPivot.rotation.z =
        (elf.role === 'inspector' ? 0.42 : -0.42) + Math.sin(elapsed * 9 + i) * 0.16;
      this.setElfBubble(elf, bubble, dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 3: Elves actively repair the crashed wheel!
   * - Hulp-Elf swings the wooden-and-brass mallet in 4 crisp whacks synced to 0.16, 0.40, 0.64, 0.88!
   * - Chef-Elf cranks the giant golden wrench energetically on the hub!
   * - Inspecteur-Elf inspects clipboard and nods/cheers!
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
    const repairSpots: Array<[number, number]> = [
      // Chef-Elf cranking wrench clearly in front of hub
      [crashX - dir * 1.05, crashZ + 1.48],
      // Inspecteur-Elf supervising with clipboard clear of overhanging inner rim
      [crashX - dir * 2.15, crashZ + 1.25],
      // Hulp-Elf swinging mallet clearly in front of outer rim
      [crashX + dir * 0.22, crashZ + 1.42],
    ];

    // Compute exact mallet swing curve synchronized to choreographer hits at 0.16, 0.40, 0.64, 0.88
    const hitTimes = [0.16, 0.4, 0.64, 0.88];
    let hammerArmX = -1.2;
    let hammerBodyPitch = 0.1;
    let hammerHop = 0;
    for (const ht of hitTimes) {
      const dist = p - ht;
      if (dist >= -0.14 && dist <= 0.1) {
        if (dist < 0) {
          // Wind-up high overhead before strike
          const w = 1 + dist / 0.14; // 0 -> 1 right before impact
          const wind = Math.sin(w * Math.PI * 0.85);
          hammerArmX = -1.2 - wind * 1.65;
          hammerBodyPitch = -0.12 * wind;
          hammerHop = wind * 0.08;
        } else {
          // Snappy downward WHACK impact + crisp bounce
          const strike = clamp01(dist / 0.045);
          const rebound = clamp01((dist - 0.045) / 0.055);
          hammerArmX = THREE.MathUtils.lerp(-2.55, -0.35, strike) - rebound * 0.65;
          hammerBodyPitch = THREE.MathUtils.lerp(0.0, 0.34, strike) - rebound * 0.18;
        }
        break;
      }
    }

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true);

      const x = repairSpots[i][0];
      const z = repairSpots[i][1];
      const rotY = this.angleToward(x, z, crashX, crashZ);
      const floorY = getStageFloorY(x, z);
      let hop = 0;
      let bubble: BubbleKind = 'none';

      if (elf.role === 'chef') {
        // Energetic wrench ratcheting motion back and forth
        const crank = Math.sin(elapsed * 15);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.24 + crank * 0.08, 0, crank * 0.12);
        elf.rightArmPivot.rotation.set(-1.35 + crank * 0.62, -0.25, -0.25);
        elf.leftArmPivot.rotation.set(-1.15 - crank * 0.35, 0.25, 0.35);
        elf.headPivot.rotation.set(-0.06, crank * 0.1, crank * 0.08);
        bubble = 'repair';
      } else if (elf.role === 'helper') {
        hop = hammerHop;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(hammerBodyPitch, 0, 0);
        elf.rightArmPivot.rotation.set(hammerArmX, 0, -0.15);
        elf.leftArmPivot.rotation.set(-0.65, 0, 0.45);
        elf.headPivot.rotation.set(hammerBodyPitch * 0.4, 0, 0);
        bubble = 'none';
      } else {
        // Inspector nodding enthusiastically and ticking off the clipboard
        const checkOsc = Math.sin(elapsed * 9);
        hop = Math.max(0, Math.sin(elapsed * 7.5)) * 0.05;
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.1, 0, 0);
        elf.leftArmPivot.rotation.set(-1.1, 0.35, 0.22);
        elf.rightArmPivot.rotation.set(-1.05 + checkOsc * 0.28, -0.2, -0.15);
        elf.headPivot.rotation.set(Math.sin(elapsed * 10) * 0.18, 0.12, 0);
        bubble = p > 0.55 ? 'repair' : 'none';
      }

      elf.leftLegPivot.rotation.x = 0;
      elf.rightLegPivot.rotation.x = 0;
      this.applyPose(elf, x, floorY + hop, z, rotY, instant, dt);
      elf.hatTipPivot.rotation.z =
        (elf.role === 'inspector' ? 0.42 : -0.42) + Math.sin(elapsed * 12 + i) * 0.18;
      this.setElfBubble(elf, bubble, dt, elapsed, i, instant);
    }
  }

  /**
   * Stage 4: Elves brace beneath the fallen wheel, heave it upright, march in tight
   * formation carrying it back to the empty stand, push it onto the axle (`KLIK!`),
   * and leap in a joyous victory cheer!
   */
  private updateElfMount(
    dt: number,
    elapsed: number,
    p: number,
    dir: 1 | -1,
    wheelHubWorldPos: THREE.Vector3,
    instant: boolean
  ): void {
    const formationOffsetsX = [0.0, -1.04, 1.04]; // Chef center, Inspector left, Helper right
    const formationOffsetsZ = [0.54, 0.38, 0.38];

    const cheerSpots: Array<[number, number]> = [
      [0.0, 1.72],
      [-1.78, 1.32],
      [1.78, 1.32],
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];

      if (p < 0.22) {
        // 0.00..0.22: Brace knees deep & HEAVE wheel upright!
        this.setPropsVisibility(elf, false);
        const t = p / 0.22;
        const crouch = Math.sin(clamp01(t / 0.55) * Math.PI);
        const lift = smoothstep(0.35, 1.0, t);

        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + formationOffsetsZ[i];
        const floorY = getStageFloorY(x, z);
        const rotY = Math.PI; // Facing wheel (-Z) while gripping & heaving

        this.applyPose(elf, x, floorY, z, rotY, instant, dt);
        elf.bodyPivot.position.y = -crouch * 0.16;
        elf.bodyPivot.rotation.set(0.28 * (1 - lift) - 0.12 * lift, 0, 0);
        elf.leftLegPivot.rotation.x = -crouch * 0.45;
        elf.rightLegPivot.rotation.x = -crouch * 0.45;
        // Arms sweep from grabbing low rim up to supporting overhead
        const armLift = THREE.MathUtils.lerp(-1.1, -2.75, lift);
        elf.leftArmPivot.rotation.set(armLift, 0, 0.22);
        elf.rightArmPivot.rotation.set(armLift, 0, -0.22);
        elf.headPivot.rotation.set(-0.32 * lift, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
      } else if (p < 0.84) {
        // 0.22..0.84: Synchronized waddle-march carrying the upright wheel back to stand!
        this.setPropsVisibility(elf, false);
        const marchP = (p - 0.22) / 0.62;
        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + formationOffsetsZ[i];
        const floorY = getStageFloorY(x, z);

        // Face slightly toward travel direction (-dir) while keeping front-visible
        const travelAngle = Math.atan2(-dir * 0.85, -0.35);
        const stepWave = Math.sin(marchP * Math.PI * 12 + i * 0.55);
        const waddleHop = Math.abs(stepWave) * 0.10;

        this.applyPose(elf, x, floorY + waddleHop, z, travelAngle, instant, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(-0.08, 0, stepWave * 0.11);
        elf.leftLegPivot.rotation.x = stepWave * 0.72;
        elf.rightLegPivot.rotation.x = -stepWave * 0.72;
        // Both arms stretched straight overhead supporting the rim!
        elf.leftArmPivot.rotation.set(-2.85, 0, 0.25);
        elf.rightArmPivot.rotation.set(-2.85, 0, -0.25);
        elf.headPivot.rotation.set(-0.22, 0, -stepWave * 0.08);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
      } else if (p < 0.94) {
        // 0.84..0.94: Final push straight onto the axle!
        this.setPropsVisibility(elf, false);
        const pushT = (p - 0.84) / 0.1;
        const x = wheelHubWorldPos.x + formationOffsetsX[i];
        const z = wheelHubWorldPos.z + formationOffsetsZ[i] + 0.12;
        const floorY = getStageFloorY(x, z);

        this.applyPose(elf, x, floorY, z, Math.PI, instant, dt);
        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.24 * pushT, 0, 0);
        elf.leftLegPivot.rotation.x = -0.25;
        elf.rightLegPivot.rotation.x = 0.25;
        elf.leftArmPivot.rotation.set(-2.45 + pushT * 0.4, 0, 0.22);
        elf.rightArmPivot.rotation.set(-2.45 + pushT * 0.4, 0, -0.22);
        elf.headPivot.rotation.set(-0.28, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
      } else {
        // 0.94..1.00: KLIK! Wheel locked -> joyful cheer-leap waving at camera!
        this.setPropsVisibility(elf, true);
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
        elf.leftLegPivot.rotation.x = -jump * 1.2;
        elf.rightLegPivot.rotation.x = -jump * 1.2;
        elf.leftArmPivot.rotation.set(-2.65, 0, 0.45 + Math.sin(elapsed * 16 + i) * 0.25);
        elf.rightArmPivot.rotation.set(-2.65, 0, -0.45 - Math.sin(elapsed * 16 + i) * 0.25);
        elf.headPivot.rotation.set(-0.1, 0, 0);
        this.setElfBubble(elf, 'check', dt, elapsed, i, instant);
      }

      elf.hatTipPivot.rotation.z =
        (elf.role === 'inspector' ? 0.42 : -0.42) + Math.sin(elapsed * 11 + i) * 0.16;
    }
  }

  /**
   * During `'respin_ready'`: Elves do one final proud cheerful wave flanking the
   * repaired wheel for ~1.15s, then happily hop-scurry away behind the Christmas trees!
   */
  private updateRespinReadyExit(dt: number, elapsed: number): void {
    const wasHidden = !this.group.visible;
    const firstFrame = this.respinExitTimer === 0;
    this.respinExitTimer += dt;
    this.group.visible = true;

    const waveDuration = 1.15;
    const totalDuration = 2.35;

    if (this.respinExitTimer >= totalDuration) {
      this.group.visible = false;
      this.isExiting = false;
      return;
    }

    // Proud wave stations flanking the stand without blocking the wheel face
    const waveSpots: Array<[number, number]> = [
      [-1.72, 1.38],
      [-2.48, 1.05],
      [2.12, 1.28],
    ];
    const exitSpots: Array<[number, number]> = [
      [-5.45, -3.95],
      [-5.95, -4.25],
      [5.55, -4.05],
    ];

    for (let i = 0; i < this.elves.length; i++) {
      const elf = this.elves[i];
      this.setPropsVisibility(elf, true);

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
        elf.leftArmPivot.rotation.set(-2.55, 0, 0.42 + Math.sin(elapsed * 15 + i) * 0.34);
        elf.rightArmPivot.rotation.set(-2.55, 0, -0.42 - Math.sin(elapsed * 15 + i) * 0.34);
        elf.headPivot.rotation.set(-0.08, Math.sin(elapsed * 4 + i) * 0.15, 0);
        this.setElfBubble(elf, 'check', dt, elapsed, i, firstFrame && wasHidden);
      } else {
        const exitT = clamp01(
          (this.respinExitTimer - waveDuration) / (totalDuration - waveDuration)
        );
        const ease = easeInOutQuad(exitT);
        const x = THREE.MathUtils.lerp(waveSpots[i][0], exitSpots[i][0], ease);
        const z = THREE.MathUtils.lerp(waveSpots[i][1], exitSpots[i][1], ease);
        const floorY = getStageFloorY(x, z);
        const rotY = this.angleToward(waveSpots[i][0], waveSpots[i][1], exitSpots[i][0], exitSpots[i][1]);

        const stride = Math.sin(elapsed * 18 + i * 2.0);
        const hop = Math.abs(stride) * 0.15;

        this.applyPose(elf, x, floorY + hop, z, rotY, false, dt);
        // Smooth tuck-away scale as they disappear behind the Christmas trees
        const fadeScale = 1 - smoothstep(0.76, 1.0, exitT);
        elf.root.scale.setScalar(Math.max(0.001, fadeScale));

        elf.bodyPivot.position.y = 0;
        elf.bodyPivot.rotation.set(0.2, 0, 0);
        elf.leftLegPivot.rotation.x = stride * 0.85;
        elf.rightLegPivot.rotation.x = -stride * 0.85;
        elf.leftArmPivot.rotation.set(-stride * 0.7, 0, 0.25);
        elf.rightArmPivot.rotation.set(stride * 0.7, 0, -0.25);
        elf.headPivot.rotation.set(0, 0, 0);
        this.setElfBubble(elf, 'none', dt, elapsed, i);
      }

      elf.hatTipPivot.rotation.z =
        (elf.role === 'inspector' ? 0.42 : -0.42) + Math.sin(elapsed * 10 + i) * 0.16;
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
