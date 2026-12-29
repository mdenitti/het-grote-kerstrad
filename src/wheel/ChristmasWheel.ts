import * as THREE from 'three';
import {
  AppPhase,
  DerailStage,
  DerailTransform,
  Participant,
  STAGE_PALETTE,
  WHEEL_CENTER,
  WHEEL_RADIUS,
  getSliceIndexAtAngle as computeSliceIndexAtAngle,
} from '../types';

const TWO_PI = Math.PI * 2;
const WHEEL_FACE_Z = 0.16;
const WHEEL_BACK_Z = -0.17;
const PEG_RADIUS = WHEEL_RADIUS - 0.08; // 2.52m
const BULB_COUNT = 40;
const BULB_RING_RADIUS = 2.755;
const BULB_RING_Z = 0.232;

// 12 o'clock pointer geometry constants (wheel-center local space)
const FLAPPER_PIVOT_Y = WHEEL_RADIUS + 0.34; // 2.94m above center (world y = 6.34m)
const FLAPPER_PIVOT_Z = 0.24;
const FLAPPER_TIP_Y = WHEEL_RADIUS - 0.16; // 2.44m above center (world y = 5.84m)
const FLAPPER_LENGTH = FLAPPER_PIVOT_Y - FLAPPER_TIP_Y; // 0.50m

const FACE_CANVAS_SIZE = 2048;
const BACK_CANVAS_SIZE = 1024;

interface MarqueeBulb {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  localAngle: number;
  index: number;
}

interface WinnerHighlightVisual {
  group: THREE.Group;
  fillMesh: THREE.Mesh;
  fillMaterial: THREE.MeshBasicMaterial;
  borderMesh: THREE.Mesh;
  borderMaterial: THREE.MeshStandardMaterial;
  sliceIndex: number;
}

/**
 * Museum-grade 3D Christmas Wheel of Fortune ("Het Grote Kerstrad").
 *
 * Root hierarchy:
 * - `this.group` sits at world origin `(0, 0, 0)`.
 * - `this.standGroup` anchors the mahogany-and-brass A-frame pedestal from `y = 0`
 *   up to `WHEEL_CENTER (0, 3.4, 0)` and arches over the wheel to support the top
 *   crown housing and spring-loaded 12 o'clock pointer.
 * - `this.wheelAssemblyGroup` sits firmly at `WHEEL_CENTER (0, 3.4, 0)` on the stand
 *   and holds the stationary 12 o'clock flapper pivot.
 * - `this.wheelDetachGroup` sits at `WHEEL_CENTER (0, 3.4, 0)` as a detachable gimbal
 *   wrapper holding `this.wheelRotorGroup`, allowing the entire spinning wheel drum to
 *   wobble, detach, roll across the stage, and magically levitate back onto the axle.
 * - `this.wheelRotorGroup` rotates around Z by `rotation.z = -spinAngle` so
 *   increasing `spinAngle` spins the wheel CLOCKWISE when viewed from `+Z`.
 *
 * Angle & texture alignment guarantee:
 * - For `N` participants (`delta = 2*PI / N`), slice `i` spans 3D wheel-local angles
 *   `[i * delta, (i + 1) * delta]` in XY (`x = r * cos(theta), y = r * sin(theta)`).
 * - Brass rim pegs and raised radial divider bars sit at `theta = i * delta`.
 * - On `THREE.CircleGeometry` with standard `CanvasTexture` (`flipY = true`), a 3D
 *   angle `theta` maps to Canvas2D coordinates `(cx + r*cos(theta), cy - r*sin(theta))`,
 *   which is Canvas2D angle `-theta`. Thus slice `i` is painted across Canvas2D arc
 *   `[-theta1, -theta0]` (clockwise in Canvas2D), placing slice `i` covering `+PI/2`
 *   at the top of the canvas (`-PI/2`, `y = cy - r`), aligned to the exact millimeter
 *   with the 3D dividers and brass pegs.
 */
export class ChristmasWheel {
  public readonly group: THREE.Group;

  private readonly standGroup: THREE.Group;
  private readonly wheelAssemblyGroup: THREE.Group;
  private readonly wheelDetachGroup: THREE.Group;
  private readonly wheelRotorGroup: THREE.Group;
  private readonly dynamicSliceGroup: THREE.Group;
  private readonly hubGroup: THREE.Group;
  private readonly flapperPivotGroup: THREE.Group;
  private readonly flapperTipMarker: THREE.Object3D;

  // Shared PBR materials
  private readonly mahoganyMaterial: THREE.MeshPhysicalMaterial;
  private readonly brushedGoldMaterial: THREE.MeshPhysicalMaterial;
  private readonly polishedBrassMaterial: THREE.MeshPhysicalMaterial;
  private readonly crimsonEnamelMaterial: THREE.MeshPhysicalMaterial;
  private readonly darkIronMaterial: THREE.MeshStandardMaterial;
  private readonly hollyGreenMaterial: THREE.MeshPhysicalMaterial;
  private readonly berryRedMaterial: THREE.MeshPhysicalMaterial;
  private readonly hubHaloMaterial: THREE.MeshStandardMaterial;
  private readonly crownJewelMaterial: THREE.MeshStandardMaterial;
  private readonly flapperGlowMaterial: THREE.MeshStandardMaterial;
  private readonly wheelFaceMaterial: THREE.MeshStandardMaterial;
  private readonly wheelBackMaterial: THREE.MeshStandardMaterial;

  // Shared reusable geometries for dynamic pegs & dividers
  private readonly pegGeometry: THREE.LatheGeometry;
  private readonly dividerBaseGeometry: THREE.BoxGeometry;

  // Dynamic textures & canvases
  private readonly faceCanvas: HTMLCanvasElement;
  private readonly faceCtx: CanvasRenderingContext2D;
  private readonly faceTexture: THREE.CanvasTexture;
  private readonly backCanvas: HTMLCanvasElement;
  private readonly backCtx: CanvasRenderingContext2D;
  private readonly backTexture: THREE.CanvasTexture;
  private readonly woodGrainTexture: THREE.CanvasTexture;

  // Marquee bulbs
  private readonly marqueeBulbs: MarqueeBulb[] = [];
  private readonly tempColorA = new THREE.Color();
  private readonly tempColorB = new THREE.Color();

  // Winner highlight overlay
  private winnerHighlight: WinnerHighlightVisual | null = null;
  private highlightedSliceIndex: number | null = null;

  // Participants & simulation state
  private participants: Participant[] = [];
  private currentPhase: AppPhase = 'lobby';
  private currentTension = 0;
  private spinAngle = 0;
  private angularVelocity = 0;
  private lastSpinAngle = 0;
  private hasInitialSpinSample = false;

  // Physical damped-spring flapper state
  private flapperAngle = 0;
  private flapperVelocity = 0;
  private flapperTremorPhase = 0;
  private lastPegIndex: number | null = null;
  private flapperImpactGlow = 0;
  private flapperSteppedThisFrame = false;

  // Derailment gimbal state
  private derailStage: DerailStage = 'none';
  private derailStageProgress = 0;
  private isDetached = false;
  private wobbleIntensity = 0;
  private repairJoltFlash = 0;

  // Tracked disposables
  private readonly trackedGeometries: THREE.BufferGeometry[] = [];
  private readonly trackedMaterials: THREE.Material[] = [];
  private readonly trackedTextures: THREE.Texture[] = [];
  private readonly trackedInstancedMeshes: THREE.InstancedMesh[] = [];
  private wasFlapperInContact = false;
  private disposed = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ChristmasWheelRoot';

    this.standGroup = new THREE.Group();
    this.standGroup.name = 'WheelStandGroup';
    this.group.add(this.standGroup);

    this.wheelAssemblyGroup = new THREE.Group();
    this.wheelAssemblyGroup.name = 'WheelAssemblyGroup';
    this.wheelAssemblyGroup.position.set(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);
    this.group.add(this.wheelAssemblyGroup);

    // Detachable gimbal wrapper positioned at WHEEL_CENTER so stand + crown + flapper
    // stay planted while the spinning wheel rotor can wobble, detach, roll, and recover.
    this.wheelDetachGroup = new THREE.Group();
    this.wheelDetachGroup.name = 'WheelDetachGimbal';
    this.wheelDetachGroup.position.set(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);
    this.wheelDetachGroup.rotation.order = 'YXZ';
    this.group.add(this.wheelDetachGroup);

    this.wheelRotorGroup = new THREE.Group();
    this.wheelRotorGroup.name = 'WheelRotorGroup';
    this.wheelDetachGroup.add(this.wheelRotorGroup);

    this.dynamicSliceGroup = new THREE.Group();
    this.dynamicSliceGroup.name = 'DynamicSliceHardware';
    this.wheelRotorGroup.add(this.dynamicSliceGroup);

    this.hubGroup = new THREE.Group();
    this.hubGroup.name = 'CentralHubMedallion';
    this.wheelRotorGroup.add(this.hubGroup);

    this.flapperPivotGroup = new THREE.Group();
    this.flapperPivotGroup.name = 'TopFlapperPivot';
    this.flapperPivotGroup.position.set(0, FLAPPER_PIVOT_Y, FLAPPER_PIVOT_Z);
    this.wheelAssemblyGroup.add(this.flapperPivotGroup);

    this.flapperTipMarker = new THREE.Object3D();
    this.flapperTipMarker.name = 'FlapperTipMarker';
    this.flapperTipMarker.position.set(0, -FLAPPER_LENGTH, 0);
    this.flapperPivotGroup.add(this.flapperTipMarker);

    // Create procedural mahogany wood grain texture
    this.woodGrainTexture = this.createMahoganyWoodTexture();
    this.trackedTextures.push(this.woodGrainTexture);

    // Initialize shared PBR materials
    this.mahoganyMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#5a201d'),
        map: this.woodGrainTexture,
        roughness: 0.3,
        metalness: 0.08,
        clearcoat: 0.62,
        clearcoatRoughness: 0.2,
      })
    );

    this.brushedGoldMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#dfb55a'),
        metalness: 0.88,
        roughness: 0.24,
        clearcoat: 0.28,
        clearcoatRoughness: 0.2,
      })
    );

    this.polishedBrassMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#f4cf72'),
        metalness: 0.94,
        roughness: 0.15,
        clearcoat: 0.35,
        clearcoatRoughness: 0.14,
      })
    );

    this.crimsonEnamelMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#961729'),
        metalness: 0.22,
        roughness: 0.22,
        clearcoat: 0.85,
        clearcoatRoughness: 0.1,
      })
    );

    this.darkIronMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#1d1924'),
        metalness: 0.72,
        roughness: 0.38,
      })
    );

    this.hollyGreenMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#155432'),
        metalness: 0.08,
        roughness: 0.34,
        clearcoat: 0.45,
        clearcoatRoughness: 0.26,
      })
    );

    this.berryRedMaterial = this.trackMaterial(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#c41529'),
        metalness: 0.1,
        roughness: 0.18,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12,
      })
    );

    this.hubHaloMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ffe094'),
        emissive: new THREE.Color('#ffbe4f'),
        emissiveIntensity: 1.15,
        metalness: 0.3,
        roughness: 0.25,
      })
    );

    this.crownJewelMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#fff2c6'),
        emissive: new THREE.Color('#ffca5c'),
        emissiveIntensity: 1.6,
        metalness: 0.1,
        roughness: 0.15,
      })
    );

    this.flapperGlowMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ffe6a0'),
        emissive: new THREE.Color('#ffb840'),
        emissiveIntensity: 0.75,
        metalness: 0.5,
        roughness: 0.2,
      })
    );

    // Offscreen 2048x2048 front face texture canvas
    this.faceCanvas = document.createElement('canvas');
    this.faceCanvas.width = FACE_CANVAS_SIZE;
    this.faceCanvas.height = FACE_CANVAS_SIZE;
    const faceContext = this.faceCanvas.getContext('2d');
    if (!faceContext) {
      throw new Error('Failed to initialize 2D canvas context for wheel face texture.');
    }
    this.faceCtx = faceContext;

    this.faceTexture = new THREE.CanvasTexture(this.faceCanvas);
    this.faceTexture.colorSpace = THREE.SRGBColorSpace;
    this.faceTexture.anisotropy = 8;
    this.faceTexture.generateMipmaps = true;
    this.faceTexture.minFilter = THREE.LinearMipmapLinearFilter;
    this.faceTexture.magFilter = THREE.LinearFilter;
    this.trackedTextures.push(this.faceTexture);

    // Satin finish so spotlights never glare out white participant names under bloom
    this.wheelFaceMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: this.faceTexture,
        roughness: 0.48,
        metalness: 0.06,
      })
    );

    // Offscreen 1024x1024 back plate canvas
    this.backCanvas = document.createElement('canvas');
    this.backCanvas.width = BACK_CANVAS_SIZE;
    this.backCanvas.height = BACK_CANVAS_SIZE;
    const backContext = this.backCanvas.getContext('2d');
    if (!backContext) {
      throw new Error('Failed to initialize 2D canvas context for wheel back plate.');
    }
    this.backCtx = backContext;

    this.backTexture = new THREE.CanvasTexture(this.backCanvas);
    this.backTexture.colorSpace = THREE.SRGBColorSpace;
    this.backTexture.anisotropy = 4;
    this.trackedTextures.push(this.backTexture);

    this.wheelBackMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: this.backTexture,
        roughness: 0.42,
        metalness: 0.22,
      })
    );

    // Shared geometries for dynamic pegs & dividers
    this.pegGeometry = this.trackGeometry(this.createTurnedPegGeometry());
    this.dividerBaseGeometry = this.trackGeometry(new THREE.BoxGeometry(1, 1, 1));

    // Build all 3D sub-assemblies
    this.buildWheelDrum();
    this.buildMarqueeBulbs();
    this.buildCentralHub();
    this.buildStandAndCrown();
    this.buildTopFlapper();

    // Paint initial decorative back medallion & placeholder face
    this.renderWheelBackTexture();
    this.renderWheelFaceTexture();
    this.rebuildSliceHardware();

    // Refresh typography automatically once Google Fonts finish loading
    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
      document.fonts.ready
        .then(() => {
          if (!this.disposed) {
            this.renderWheelFaceTexture();
            this.renderWheelBackTexture();
          }
        })
        .catch(() => {
          // Safe fallback to system fonts if font loading promise rejects
        });
    }
  }

  // =========================================================================
  // PUBLIC API
  // =========================================================================

  /**
   * Updates the list of participants, redraws the crisp 2048x2048 front face texture,
   * and rebuilds the physical 3D golden radial dividers and turned brass rim pegs.
   */
  public setParticipants(participants: Participant[]): void {
    this.participants = participants.map((p) => ({ ...p }));
    this.lastPegIndex = null;
    this.renderWheelFaceTexture();
    this.rebuildSliceHardware();

    // Keep winner highlight synchronized if one is active
    if (this.highlightedSliceIndex !== null) {
      if (this.highlightedSliceIndex < this.participants.length) {
        this.highlightWinner(this.highlightedSliceIndex);
      } else {
        this.highlightWinner(null);
      }
    }
  }

  /**
   * Applies the wheel's clockwise rotation (`rotation.z = -spinAngle`) and steps
   * the physical spring-loaded top flapper against the passing brass rim pegs.
   */
  public setSpinAngle(spinAngle: number, angularVelocity: number, dt: number): void {
    this.spinAngle = spinAngle;
    this.angularVelocity = angularVelocity;
    this.wheelRotorGroup.rotation.z = -spinAngle;

    this.flapperSteppedThisFrame = true;
    if (this.isDetached) {
      // Wheel has popped off the stand: flapper swings freely as a stunned pendulum
      this.stepDetachedFlapperPendulum(dt);
      this.lastSpinAngle = spinAngle;
      this.hasInitialSpinSample = true;
      return;
    }

    const effectiveCount = this.getEffectiveSliceCount();
    this.updateFlapper(dt, spinAngle, angularVelocity, effectiveCount);
  }

  /**
   * Positions and tilts the detachable wheel gimbal during comedic derailment,
   * runaway floor rolling, crash, and magical recovery back onto the stand axle.
   * Pass `null` or `stage === 'none'` to lock the wheel cleanly back onto WHEEL_CENTER.
   */
  public setDerailTransform(transform: DerailTransform | null): void {
    if (!transform || transform.stage === 'none' || transform.stage === 'respin_ready') {
      this.wheelDetachGroup.position.set(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);
      this.wheelDetachGroup.rotation.set(0, 0, 0);
      if (this.isDetached) {
        this.lastPegIndex = null;
      }
      this.isDetached = false;
      this.wobbleIntensity = 0;
      this.derailStage = transform ? transform.stage : 'none';
      this.derailStageProgress = transform ? THREE.MathUtils.clamp(transform.stageProgress ?? 0, 0, 1) : 0;
      return;
    }

    const wasDetached = this.isDetached;
    this.wheelDetachGroup.position.set(
      WHEEL_CENTER.x + transform.offsetX,
      WHEEL_CENTER.y + transform.offsetY,
      WHEEL_CENTER.z + transform.offsetZ
    );
    this.wheelDetachGroup.rotation.set(transform.tiltX, transform.tiltY, 0);

    this.derailStage = transform.stage;
    this.derailStageProgress = THREE.MathUtils.clamp(transform.stageProgress ?? 0, 0, 1);
    this.wobbleIntensity = THREE.MathUtils.clamp(transform.wobbleIntensity, 0, 1);
    this.isDetached = transform.isDetached;

    // Trigger a startled pendulum recoil kick on the exact frame the wheel detaches
    if (!wasDetached && transform.isDetached) {
      const kickDir = this.flapperAngle >= 0 ? -1 : 1;
      this.flapperVelocity = kickDir * 8.4;
      this.flapperImpactGlow = 1.45;
      this.wasFlapperInContact = false;
      this.lastPegIndex = null;
    }
  }

  /**
   * Triggers a crisp golden flash across the central hub and marquee bulbs
   * whenever an elf hammers the fallen wheel during `'elf_repair'`.
   */
  public triggerRepairJolt(): void {
    this.repairJoltFlash = 1.0;
  }

  /**
   * Sets the active app phase and suspense tension factor (0..1) to drive
   * marquee light-show patterns, hub halo energy, and pointer emphasis.
   */
  public setPhase(phase: AppPhase, tension = 0): void {
    this.currentPhase = phase;
    this.currentTension = THREE.MathUtils.clamp(tension, 0, 1);
    if (phase === 'lobby' || phase === 'respin_ready') {
      this.wasFlapperInContact = false;
    }
    if (phase === 'lobby') {
      this.repairJoltFlash = 0;
    }
  }

  /**
   * Highlights a winning slice with a pulsing golden 3D glowing wedge frame
   * directly aligned over the winning participant's segment. Pass `null` to clear.
   */
  public highlightWinner(sliceIndex: number | null): void {
    this.highlightedSliceIndex = sliceIndex;
    this.clearWinnerHighlight();

    const count = this.participants.length;
    if (sliceIndex === null || count < 2 || sliceIndex < 0 || sliceIndex >= count) {
      return;
    }

    const delta = TWO_PI / count;
    const theta0 = sliceIndex * delta;
    const theta1 = (sliceIndex + 1) * delta;
    const innerR = 0.57;
    const outerR = WHEEL_RADIUS - 0.02;

    const highlightGroup = new THREE.Group();
    highlightGroup.name = 'WinningSliceHighlight';
    highlightGroup.position.z = WHEEL_FACE_Z + 0.014;

    // Translucent warm golden glow veil over the winning wedge (kept gentle so text stays ultra-crisp)
    const fillShape = this.createWedgeShape(innerR + 0.03, outerR - 0.03, theta0 + 0.008, theta1 - 0.008);
    const fillGeo = new THREE.ShapeGeometry(fillShape, 24);
    const fillMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffd86b'),
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    highlightGroup.add(fillMesh);

    // Sculpted glowing golden border frame tracing the exact winning wedge perimeter
    const borderGeo = this.createWedgeBorderGeometry(innerR, outerR, theta0, theta1, 0.048);
    const borderMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffe58c'),
      emissive: new THREE.Color('#ffbe3b'),
      emissiveIntensity: 1.9,
      metalness: 0.65,
      roughness: 0.18,
      transparent: true,
      opacity: 0.95,
    });
    const borderMesh = new THREE.Mesh(borderGeo, borderMat);
    borderMesh.position.z = 0.006;
    highlightGroup.add(borderMesh);

    this.wheelRotorGroup.add(highlightGroup);
    this.winnerHighlight = {
      group: highlightGroup,
      fillMesh,
      fillMaterial: fillMat,
      borderMesh,
      borderMaterial: borderMat,
      sliceIndex,
    };
  }

  /**
   * Returns the 0-based slice index currently directly under the 12 o'clock pointer.
   */
  public getSliceIndexAtAngle(spinAngle: number): number {
    return computeSliceIndexAtAngle(spinAngle, this.participants.length);
  }

  /**
   * Returns the exact world-space position of the 12 o'clock flapper tip
   * (including its current dynamic deflection angle) for accurate spark emission.
   */
  public getFlapperTipWorldPosition(): THREE.Vector3 {
    this.group.updateWorldMatrix(true, true);
    return this.flapperTipMarker.getWorldPosition(new THREE.Vector3());
  }

  /**
   * Returns the world-space center of the spinning wheel drum.
   */
  public getWheelCenter(): THREE.Vector3 {
    return new THREE.Vector3(WHEEL_CENTER.x, WHEEL_CENTER.y, WHEEL_CENTER.z);
  }

  /**
   * Returns the live world-space position of the wheel hub (`wheelDetachGroup`),
   * tracking the runaway wheel across the stage during derailment and recovery.
   */
  public getHubWorldPosition(): THREE.Vector3 {
    this.group.updateWorldMatrix(true, true);
    return this.wheelDetachGroup.getWorldPosition(new THREE.Vector3());
  }

  /**
   * Advances time-based visual effects: 40 marquee bulb light-show programs,
   * hub halo pulse, winning slice radiance, and pointer rim glow.
   */
  public update(dt: number, elapsed: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    this.updateMarqueeBulbs(elapsed);
    this.updateHubAndCrownGlow(elapsed, safeDt);
    this.updateWinnerHighlight(elapsed);

    if (!this.flapperSteppedThisFrame) {
      if (this.isDetached) {
        this.stepDetachedFlapperPendulum(safeDt);
      } else if (
        Math.abs(this.angularVelocity) < 0.0005 &&
        (Math.abs(this.flapperAngle) > 0.0005 || Math.abs(this.flapperVelocity) > 0.0005)
      ) {
        this.stepFreeFlapperSpring(safeDt);
      }
    }
    this.flapperSteppedThisFrame = false;
  }

  /**
   * Releases all GPU geometries, materials, and canvas textures owned by this wheel.
   */
  public dispose(): void {
    this.disposed = true;
    this.clearWinnerHighlight();

    this.disposeDynamicSliceMeshes();

    for (const inst of this.trackedInstancedMeshes) {
      inst.dispose();
    }
    this.trackedInstancedMeshes.length = 0;

    for (const bulb of this.marqueeBulbs) {
      bulb.material.dispose();
    }
    this.marqueeBulbs.length = 0;

    for (const geo of this.trackedGeometries) {
      geo.dispose();
    }
    this.trackedGeometries.length = 0;

    for (const mat of this.trackedMaterials) {
      mat.dispose();
    }
    this.trackedMaterials.length = 0;

    for (const tex of this.trackedTextures) {
      tex.dispose();
    }
    this.trackedTextures.length = 0;
  }

  // =========================================================================
  // 1. HEAVY 3D BEVELED WHEEL DRUM & BACK MEDALLION
  // =========================================================================

  private buildWheelDrum(): void {
    // Counter-clockwise closed cross-section in (radius, z) space.
    // LatheGeometry rotates around Y; rotating X by +PI/2 maps profile Y to +Z
    // with 100% outward-facing normals around the barrel, front bevel, and back rim.
    const rimProfile: THREE.Vector2[] = [
      new THREE.Vector2(WHEEL_RADIUS - 0.02, WHEEL_BACK_Z), // Rear inner recess
      new THREE.Vector2(2.84, -0.22), // Rear chamfer
      new THREE.Vector2(2.92, -0.17), // Rear outer corner
      new THREE.Vector2(2.935, -0.02), // Outer mahogany barrel mid-back
      new THREE.Vector2(2.935, 0.02), // Outer mahogany barrel mid-front
      new THREE.Vector2(2.92, 0.175), // Front outer corner
      new THREE.Vector2(2.86, 0.232), // Outer front bevel terrace
      new THREE.Vector2(2.65, 0.232), // Inner front bevel terrace (holds marquee bulbs)
      new THREE.Vector2(WHEEL_RADIUS - 0.015, WHEEL_FACE_Z), // Stepped recess down to face
      new THREE.Vector2(WHEEL_RADIUS - 0.02, WHEEL_BACK_Z), // Close loop cleanly
    ];

    const rimGeo = this.trackGeometry(new THREE.LatheGeometry(rimProfile, 96));
    rimGeo.rotateX(Math.PI / 2);
    rimGeo.computeVertexNormals();

    const rimMesh = new THREE.Mesh(rimGeo, this.mahoganyMaterial);
    rimMesh.name = 'WheelMahoganyDrum';
    rimMesh.castShadow = true;
    rimMesh.receiveShadow = true;
    this.wheelRotorGroup.add(rimMesh);

    // Sculpted brushed-gold trim rings catching spotlight glints during fly-bys
    const innerFrontGoldGeo = this.trackGeometry(new THREE.TorusGeometry(2.63, 0.032, 18, 96));
    const innerFrontGold = new THREE.Mesh(innerFrontGoldGeo, this.brushedGoldMaterial);
    innerFrontGold.position.z = 0.21;
    innerFrontGold.castShadow = true;
    this.wheelRotorGroup.add(innerFrontGold);

    const outerFrontGoldGeo = this.trackGeometry(new THREE.TorusGeometry(2.875, 0.036, 18, 96));
    const outerFrontGold = new THREE.Mesh(outerFrontGoldGeo, this.polishedBrassMaterial);
    outerFrontGold.position.z = 0.215;
    outerFrontGold.castShadow = true;
    this.wheelRotorGroup.add(outerFrontGold);

    // Mid-barrel metallic gold belt around the outside cylindrical drum edge
    const sideBeltGeo = this.trackGeometry(new THREE.CylinderGeometry(2.942, 2.942, 0.062, 96, 1, true));
    sideBeltGeo.rotateX(Math.PI / 2);
    const sideBelt = new THREE.Mesh(sideBeltGeo, this.brushedGoldMaterial);
    sideBelt.castShadow = true;
    this.wheelRotorGroup.add(sideBelt);

    // Decorative brass studs along the outer drum perimeter (20 studs)
    const studGeo = this.trackGeometry(new THREE.SphereGeometry(0.036, 10, 8));
    const studInstanced = new THREE.InstancedMesh(studGeo, this.polishedBrassMaterial, 20);
    this.trackedInstancedMeshes.push(studInstanced);
    const studDummy = new THREE.Object3D();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TWO_PI;
      studDummy.position.set(Math.cos(a) * 2.94, Math.sin(a) * 2.94, 0);
      studDummy.scale.set(1, 1, 0.7);
      studDummy.updateMatrix();
      studInstanced.setMatrixAt(i, studDummy.matrix);
    }
    studInstanced.instanceMatrix.needsUpdate = true;
    this.wheelRotorGroup.add(studInstanced);

    // Rear brushed-gold trim ring
    const rearGoldGeo = this.trackGeometry(new THREE.TorusGeometry(2.85, 0.036, 16, 96));
    const rearGold = new THREE.Mesh(rearGoldGeo, this.brushedGoldMaterial);
    rearGold.position.z = -0.2;
    this.wheelRotorGroup.add(rearGold);

    // Front face textured disc (CircleGeometry UVs map theta -> canvas angle -theta)
    const faceGeo = this.trackGeometry(new THREE.CircleGeometry(WHEEL_RADIUS + 0.015, 96));
    const faceMesh = new THREE.Mesh(faceGeo, this.wheelFaceMaterial);
    faceMesh.name = 'WheelFrontFace';
    faceMesh.position.z = WHEEL_FACE_Z;
    faceMesh.receiveShadow = true;
    this.wheelRotorGroup.add(faceMesh);

    // Decorative back-plate medallion facing -Z
    const backGeo = this.trackGeometry(new THREE.CircleGeometry(WHEEL_RADIUS + 0.015, 96));
    const backMesh = new THREE.Mesh(backGeo, this.wheelBackMaterial);
    backMesh.name = 'WheelBackPlate';
    backMesh.position.z = WHEEL_BACK_Z;
    backMesh.rotation.y = Math.PI;
    backMesh.receiveShadow = true;
    this.wheelRotorGroup.add(backMesh);

    // Rear recessed gold collar ring around central axle mount
    const rearHubCollarGeo = this.trackGeometry(new THREE.CylinderGeometry(0.56, 0.62, 0.08, 36));
    rearHubCollarGeo.rotateX(Math.PI / 2);
    const rearHubCollar = new THREE.Mesh(rearHubCollarGeo, this.brushedGoldMaterial);
    rearHubCollar.position.z = WHEEL_BACK_Z - 0.03;
    this.wheelRotorGroup.add(rearHubCollar);
  }

  // =========================================================================
  // 2. HIGH-DPI 2048x2048 WHEEL FRONT FACE & BACK PLATE CANVAS TEXTURES
  // =========================================================================

  private renderWheelFaceTexture(): void {
    const ctx = this.faceCtx;
    const size = FACE_CANVAS_SIZE;
    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.496;

    ctx.clearRect(0, 0, size, size);

    // Deep mahogany undercoat
    ctx.fillStyle = '#1b0c10';
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 4, 0, TWO_PI);
    ctx.fill();

    // Build slice descriptors cleanly for 0, 1, or 2+ participants:
    // - 0 participants: 8 lush alternating festive jewel-tone ornamental slices
    //   decorated with gilded Christmas stars & snowflakes (no fake person names).
    // - 1 participant: 2 contrasting festive slices with the participant's name
    //   prominently on slice 0 (upper half at spinAngle = 0) and a golden star emblem on slice 1.
    // - 2+ participants: exact N slices matching participants 1:1.
    interface SliceRenderSpec {
      color: string;
      accentColor: string;
      label: string | null;
      ornamentKind: 'star' | 'snowflake';
    }

    const sliceSpecs: SliceRenderSpec[] = [];
    if (this.participants.length === 0) {
      for (let i = 0; i < 8; i++) {
        const entry = STAGE_PALETTE[i % STAGE_PALETTE.length];
        sliceSpecs.push({
          color: entry.color,
          accentColor: entry.accentColor,
          label: null,
          ornamentKind: i % 2 === 0 ? 'star' : 'snowflake',
        });
      }
    } else if (this.participants.length === 1) {
      const solo = this.participants[0];
      const primaryColor = solo.color || STAGE_PALETTE[0].color;
      const primaryAccent = solo.accentColor || STAGE_PALETTE[0].accentColor;
      const contrastEntry =
        STAGE_PALETTE.find((entry) => entry.color.toLowerCase() !== primaryColor.toLowerCase()) ||
        STAGE_PALETTE[1];
      sliceSpecs.push(
        {
          color: primaryColor,
          accentColor: primaryAccent,
          label: solo.name,
          ornamentKind: 'star',
        },
        {
          color: contrastEntry.color,
          accentColor: contrastEntry.accentColor,
          label: null,
          ornamentKind: 'star',
        }
      );
    } else {
      for (let i = 0; i < this.participants.length; i++) {
        const p = this.participants[i];
        const fallback = STAGE_PALETTE[i % STAGE_PALETTE.length];
        sliceSpecs.push({
          color: p.color || fallback.color,
          accentColor: p.accentColor || fallback.accentColor,
          label: p.name,
          ornamentKind: i % 2 === 0 ? 'star' : 'snowflake',
        });
      }
    }

    const count = sliceSpecs.length;
    const delta = TWO_PI / count;

    // Self-verification math invariant:
    // At spinAngle = 0, world 12 o'clock (+PI/2) corresponds to Canvas2D angle -PI/2
    // (canvasX = cx, canvasY = cy - radius, top of canvas).
    // Slice i spanning 3D [i*delta, (i+1)*delta] is drawn across Canvas2D [-theta1, -theta0].
    const topSliceAtZero = computeSliceIndexAtAngle(0, count);
    const topSliceStart = topSliceAtZero * delta;
    const topSliceEnd = (topSliceAtZero + 1) * delta;
    if (!(Math.PI / 2 >= topSliceStart - 1e-6 && Math.PI / 2 <= topSliceEnd + 1e-6)) {
      console.warn('[ChristmasWheel] Slice angle invariant check flagged mismatch:', {
        topSliceAtZero,
        topSliceStart,
        topSliceEnd,
      });
    }

    for (let i = 0; i < count; i++) {
      const spec = sliceSpecs[i];
      const theta0 = i * delta;
      const theta1 = (i + 1) * delta;
      const thetaMid = (i + 0.5) * delta;

      // Map 3D XY angle [theta0, theta1] -> Canvas2D clockwise arc [-theta1, -theta0]
      const cStart = -theta1;
      const cEnd = -theta0;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, cStart, cEnd, false);
      ctx.closePath();

      // Rich sculpted jewel-tone radial gradient for depth & luminosity
      const baseColor = new THREE.Color(spec.color);
      const accentColorStr = spec.accentColor;

      const darkInner = baseColor.clone().multiplyScalar(0.55);
      const brightMid = baseColor.clone().offsetHSL(0, 0.04, 0.05);
      const richOuter = baseColor.clone().multiplyScalar(0.84);

      const grad = ctx.createRadialGradient(cx, cy, radius * 0.16, cx, cy, radius);
      grad.addColorStop(0.0, `#${darkInner.getHexString()}`);
      grad.addColorStop(0.32, `#${baseColor.getHexString()}`);
      grad.addColorStop(0.68, `#${brightMid.getHexString()}`);
      grad.addColorStop(0.94, `#${richOuter.getHexString()}`);
      grad.addColorStop(1.0, `#${darkInner.getHexString()}`);

      ctx.fillStyle = grad;
      ctx.fill();

      // Clip interior decorations to this exact wedge
      ctx.clip();

      // Subtle warm champagne sheen stripe down the center of each wedge
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-thetaMid);

      const stripeGrad = ctx.createLinearGradient(radius * 0.22, 0, radius * 0.94, 0);
      stripeGrad.addColorStop(0, 'rgba(255, 232, 175, 0.0)');
      stripeGrad.addColorStop(0.55, 'rgba(255, 232, 175, 0.08)');
      stripeGrad.addColorStop(1, 'rgba(255, 232, 175, 0.02)');
      ctx.fillStyle = stripeGrad;
      ctx.beginPath();
      ctx.moveTo(radius * 0.2, 0);
      const halfSpread = Math.tan(Math.min(delta * 0.34, 0.45));
      ctx.lineTo(radius * 0.96, -radius * 0.45 * halfSpread);
      ctx.lineTo(radius * 0.96, radius * 0.45 * halfSpread);
      ctx.closePath();
      ctx.fill();

      // Delicate festive snowflake watermark near inner-mid radius on labeled wedges
      if (spec.label !== null && count <= 26) {
        this.drawSnowflakeWatermark(
          ctx,
          radius * 0.31,
          0,
          Math.min(44, radius * 0.12 * Math.sin(delta / 2) * 2.2),
          accentColorStr
        );
      }

      ctx.restore();

      // Outer double champagne-gold pinstripe arcs inside the wedge
      ctx.strokeStyle = 'rgba(245, 214, 132, 0.65)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.946, cStart + 0.004, cEnd - 0.004, false);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(245, 214, 132, 0.32)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.916, cStart + 0.006, cEnd - 0.006, false);
      ctx.stroke();

      // Subtle inner gold divider pinstripe along the wedge borders
      ctx.strokeStyle = 'rgba(245, 214, 132, 0.48)';
      ctx.lineWidth = count > 24 ? 3 : 4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(cStart) * radius, cy + Math.sin(cStart) * radius);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(cEnd) * radius, cy + Math.sin(cEnd) * radius);
      ctx.stroke();

      // Draw participant name OR museum-grade gilded holiday ornament for empty/solo slices
      if (spec.label !== null) {
        this.drawSliceLabel(ctx, cx, cy, radius, thetaMid, delta, spec.label, accentColorStr, count);
      } else {
        this.drawOrnamentalSliceEmblem(
          ctx,
          cx,
          cy,
          radius,
          thetaMid,
          delta,
          accentColorStr,
          spec.ornamentKind
        );
      }

      ctx.restore();
    }

    // Inner dark-gold ornamental halo ring framing the 3D central hub
    const hubRingR = radius * 0.235;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, hubRingR, 0, TWO_PI);
    ctx.fillStyle = '#240b11';
    ctx.fill();

    ctx.strokeStyle = '#e5bd62';
    ctx.lineWidth = 10;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, hubRingR + 18, 0, TWO_PI);
    ctx.strokeStyle = 'rgba(245, 214, 132, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    // Subtle outer rim vignette ring
    const outerVignette = ctx.createRadialGradient(cx, cy, radius * 0.93, cx, cy, radius);
    outerVignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    outerVignette.addColorStop(1, 'rgba(8, 4, 10, 0.55)');
    ctx.fillStyle = outerVignette;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TWO_PI);
    ctx.fill();

    this.faceTexture.needsUpdate = true;
  }

  private drawSliceLabel(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    thetaMid: number,
    delta: number,
    rawName: string,
    accentColor: string,
    count: number
  ): void {
    const label = rawName.trim() || 'Deelnemer';

    ctx.save();
    ctx.translate(cx, cy);
    // Rotate canvas +X to point radially outward along 3D slice center angle thetaMid
    ctx.rotate(-thetaMid);

    // Outer text anchor sits flush near the outer rim (right beneath the 12 o'clock pointer
    // during tight photo-finish close-up!), leaving room for the brass rim pegs & hub.
    const textOuterX = radius * 0.865;
    const textInnerX = radius * 0.345;
    const maxRadialWidth = textOuterX - textInnerX;

    // Maximum font height limited by chord height near the inner text region
    const chordSampleR = radius * 0.46;
    const chordHeight = 2 * chordSampleR * Math.sin(delta / 2);
    const maxFontByCount = count <= 4 ? 86 : count <= 8 ? 78 : count <= 14 ? 66 : count <= 22 ? 50 : 38;
    let fontSize = Math.min(maxFontByCount, Math.max(19, Math.floor(chordHeight * 0.62)));

    const fontStack = '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, sans-serif';
    ctx.font = `800 ${fontSize}px ${fontStack}`;

    // Shrink smoothly if name is wider than the available radial span
    let displayText = label;
    let measured = ctx.measureText(displayText).width;
    if (measured > maxRadialWidth) {
      const ratio = maxRadialWidth / measured;
      fontSize = Math.max(18, Math.floor(fontSize * ratio));
      ctx.font = `800 ${fontSize}px ${fontStack}`;
      measured = ctx.measureText(displayText).width;
    }

    // Graceful ellipsis truncation only for exceptionally long strings
    if (measured > maxRadialWidth) {
      while (displayText.length > 3 && ctx.measureText(`${displayText}...`).width > maxRadialWidth) {
        displayText = displayText.slice(0, -1);
      }
      displayText = `${displayText.trimEnd()}...`;
    }

    // Tiny ornamental gold diamond pip between outer rim pinstripe and name
    const pipX = radius * 0.892;
    const pipSize = Math.max(4, Math.min(9, fontSize * 0.13));
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.moveTo(pipX + pipSize, 0);
    ctx.lineTo(pipX, pipSize * 0.72);
    ctx.lineTo(pipX - pipSize, 0);
    ctx.lineTo(pipX, -pipSize * 0.72);
    ctx.closePath();
    ctx.fill();

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    // Crisp drop shadow + dark outline for razor-sharp contrast even under bloom
    ctx.save();
    ctx.shadowColor = 'rgba(6, 4, 12, 0.88)';
    ctx.shadowBlur = Math.max(6, fontSize * 0.16);
    ctx.shadowOffsetX = 3;
    ctx.shadowOffsetY = 3;

    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.strokeStyle = 'rgba(10, 7, 16, 0.92)';
    ctx.lineWidth = Math.max(5, fontSize * 0.145);
    ctx.strokeText(displayText, textOuterX, 0);
    ctx.restore();

    // Warm ivory fill (slightly toned below pure #ffffff to resist bloom halation)
    ctx.fillStyle = '#f5eee0';
    ctx.fillText(displayText, textOuterX, 0);

    ctx.restore();
  }

  /**
   * Renders a museum-grade gilded Christmas ornament (8-point star or sculpted crystal
   * snowflake with vintage filigree flourishes) inside empty or solo-contrast wedges.
   */
  private drawOrnamentalSliceEmblem(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    thetaMid: number,
    delta: number,
    accentColor: string,
    kind: 'star' | 'snowflake'
  ): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-thetaMid);

    const centerX = radius * 0.62;
    const isWideHalf = delta > Math.PI * 0.75;
    const emblemR = isWideHalf ? radius * 0.165 : Math.min(radius * 0.115, radius * 0.34 * Math.sin(delta / 2));

    // Delicate radial golden filigree stem from hub ring to outer border
    ctx.save();
    ctx.strokeStyle = 'rgba(236, 198, 108, 0.42)';
    ctx.lineWidth = isWideHalf ? 4 : 3;
    ctx.beginPath();
    ctx.moveTo(radius * 0.3, 0);
    ctx.lineTo(centerX - emblemR * 1.28, 0);
    ctx.moveTo(centerX + emblemR * 1.28, 0);
    ctx.lineTo(radius * 0.86, 0);
    ctx.stroke();

    // Subtle filigree laurel arcs bracketing the central ornament
    ctx.strokeStyle = 'rgba(240, 206, 122, 0.36)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(centerX, 0, emblemR * 1.24, -0.82, 0.82);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(centerX, 0, emblemR * 1.24, Math.PI - 0.82, Math.PI + 0.82);
    ctx.stroke();

    // Small flanking diamond pips along the radial spoke
    const diamondXs = [radius * 0.37, radius * 0.845];
    for (const dx of diamondXs) {
      const ds = isWideHalf ? 11 : 8;
      ctx.fillStyle = accentColor;
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      ctx.moveTo(dx + ds * 1.35, 0);
      ctx.lineTo(dx, ds * 0.75);
      ctx.lineTo(dx - ds * 1.35, 0);
      ctx.lineTo(dx, -ds * 0.75);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Crisp gilded centerpiece emblem with dark shadow depth so it gleams without blooming out
    ctx.save();
    ctx.translate(centerX, 0);
    ctx.shadowColor = 'rgba(8, 5, 14, 0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 3;
    ctx.shadowOffsetY = 3;

    if (kind === 'star') {
      // Sculpted 8-point gilded Bethlehem star with inner faceted shading
      const majorR = emblemR;
      const minorR = emblemR * 0.66;
      const innerR = emblemR * 0.25;

      const starGrad = ctx.createRadialGradient(0, 0, innerR * 0.2, 0, 0, majorR);
      starGrad.addColorStop(0, '#f8e6b4');
      starGrad.addColorStop(0.55, '#e2b85c');
      starGrad.addColorStop(1, '#b5842e');

      ctx.beginPath();
      for (let k = 0; k < 16; k++) {
        const a = (k * TWO_PI) / 16;
        const r = k % 4 === 0 ? majorR : k % 2 === 0 ? minorR : innerR;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (k === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.closePath();
      ctx.fillStyle = starGrad;
      ctx.fill();

      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(54, 30, 10, 0.72)';
      ctx.stroke();

      // Center gilded jewel pip
      ctx.beginPath();
      ctx.arc(0, 0, innerR * 0.56, 0, TWO_PI);
      ctx.fillStyle = '#f5e4b8';
      ctx.fill();
    } else {
      // Intricate crisp 6-point golden crystal snowflake medallion
      ctx.strokeStyle = '#e7c36a';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Delicate inner hexagon ring
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      for (let arm = 0; arm < 6; arm++) {
        const a = (arm * Math.PI) / 3;
        const hx = Math.cos(a) * emblemR * 0.34;
        const hy = Math.sin(a) * emblemR * 0.34;
        if (arm === 0) {
          ctx.moveTo(hx, hy);
        } else {
          ctx.lineTo(hx, hy);
        }
      }
      ctx.closePath();
      ctx.stroke();

      for (let arm = 0; arm < 6; arm++) {
        ctx.save();
        ctx.rotate((arm * Math.PI) / 3);

        // Primary crystal ray
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(emblemR, 0);
        ctx.stroke();

        // Outer & inner crystal chevrons
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(emblemR * 0.46, 0);
        ctx.lineTo(emblemR * 0.67, -emblemR * 0.2);
        ctx.moveTo(emblemR * 0.46, 0);
        ctx.lineTo(emblemR * 0.67, emblemR * 0.2);

        ctx.moveTo(emblemR * 0.7, 0);
        ctx.lineTo(emblemR * 0.87, -emblemR * 0.14);
        ctx.moveTo(emblemR * 0.7, 0);
        ctx.lineTo(emblemR * 0.87, emblemR * 0.14);
        ctx.stroke();

        // Tiny diamond crystal tip
        ctx.fillStyle = '#f3dca0';
        ctx.beginPath();
        ctx.arc(emblemR, 0, 5.2, 0, TWO_PI);
        ctx.fill();

        ctx.restore();
      }

      // Warm central pearl
      ctx.fillStyle = '#f5e4b8';
      ctx.beginPath();
      ctx.arc(0, 0, emblemR * 0.12, 0, TWO_PI);
      ctx.fill();
    }

    ctx.restore();
    ctx.restore();
  }

  private drawSnowflakeWatermark(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    color: string
  ): void {
    if (size < 8) {
      return;
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = Math.max(1.5, size * 0.065);
    ctx.lineCap = 'round';

    for (let arm = 0; arm < 6; arm++) {
      ctx.save();
      ctx.rotate((arm * Math.PI) / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(size, 0);
      // Tiny crystal barbs
      ctx.moveTo(size * 0.56, 0);
      ctx.lineTo(size * 0.78, -size * 0.22);
      ctx.moveTo(size * 0.56, 0);
      ctx.lineTo(size * 0.78, size * 0.22);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private renderWheelBackTexture(): void {
    const ctx = this.backCtx;
    const size = BACK_CANVAS_SIZE;
    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.495;

    ctx.clearRect(0, 0, size, size);

    // Rich festive crimson radial base
    const baseGrad = ctx.createRadialGradient(cx, cy, radius * 0.12, cx, cy, radius);
    baseGrad.addColorStop(0, '#8a1728');
    baseGrad.addColorStop(0.55, '#590d1b');
    baseGrad.addColorStop(1, '#26060d');
    ctx.fillStyle = baseGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TWO_PI);
    ctx.fill();

    // 16-ray gold sunburst pattern
    const rays = 16;
    for (let i = 0; i < rays; i++) {
      const a0 = (i / rays) * TWO_PI;
      const a1 = ((i + 0.48) / rays) * TWO_PI;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius * 0.94, a0, a1);
      ctx.closePath();
      ctx.fillStyle = i % 2 === 0 ? 'rgba(235, 190, 95, 0.13)' : 'rgba(255, 215, 130, 0.05)';
      ctx.fill();
    }

    // Concentric gilded trim rings
    const ringSpecs = [
      { r: radius * 0.94, w: 7, color: '#dfba63' },
      { r: radius * 0.89, w: 3, color: 'rgba(245, 216, 138, 0.65)' },
      { r: radius * 0.66, w: 4, color: 'rgba(245, 216, 138, 0.55)' },
      { r: radius * 0.32, w: 6, color: '#dfba63' },
    ];
    for (const ring of ringSpecs) {
      ctx.beginPath();
      ctx.arc(cx, cy, ring.r, 0, TWO_PI);
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = ring.w;
      ctx.stroke();
    }

    // Decorative 8-point back emblem star
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const angle = (i * Math.PI) / 8;
      const r = i % 2 === 0 ? radius * 0.62 : radius * 0.34;
      const px = Math.cos(angle) * r;
      const py = Math.sin(angle) * r;
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(242, 206, 118, 0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    // Subtle vintage gala typography curved around upper back arc
    ctx.save();
    ctx.font = '700 42px "Cinzel", Georgia, serif';
    ctx.fillStyle = '#f1d084';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const title = 'HET GROTE KERSTRAD';
    const arcR = radius * 0.77;
    const totalSpread = 1.65;
    for (let i = 0; i < title.length; i++) {
      const t = title.length > 1 ? i / (title.length - 1) - 0.5 : 0;
      const angle = -Math.PI / 2 + t * totalSpread;
      ctx.save();
      ctx.translate(cx + Math.cos(angle) * arcR, cy + Math.sin(angle) * arcR);
      ctx.rotate(angle + Math.PI / 2);
      ctx.fillText(title[i], 0, 0);
      ctx.restore();
    }
    ctx.restore();

    this.backTexture.needsUpdate = true;
  }

  // =========================================================================
  // 3. PHYSICAL 3D GOLDEN RADIAL DIVIDERS & TURNED BRASS RIM PEGS
  // =========================================================================

  private createTurnedPegGeometry(): THREE.LatheGeometry {
    // Turned brass pin profile along +Y (rotated to +Z so peg protrudes straight forward)
    const pts: THREE.Vector2[] = [
      new THREE.Vector2(0.001, 0.0),
      new THREE.Vector2(0.048, 0.0), // Base flange resting on wheel face
      new THREE.Vector2(0.048, 0.016),
      new THREE.Vector2(0.036, 0.024), // Stepped collar
      new THREE.Vector2(0.025, 0.03), // Shaft base
      new THREE.Vector2(0.021, 0.118), // Tapered brass shaft
      new THREE.Vector2(0.027, 0.128), // Neck flare into spherical tip
      new THREE.Vector2(0.034, 0.142), // Sphere equator (at z = 0.16 + 0.142 = 0.302)
      new THREE.Vector2(0.029, 0.156),
      new THREE.Vector2(0.017, 0.166),
      new THREE.Vector2(0.001, 0.171), // Smooth tip apex
    ];
    const geo = new THREE.LatheGeometry(pts, 16);
    geo.rotateX(Math.PI / 2);
    geo.computeVertexNormals();
    return geo;
  }

  private disposeDynamicSliceMeshes(): void {
    while (this.dynamicSliceGroup.children.length > 0) {
      const child = this.dynamicSliceGroup.children[0];
      this.dynamicSliceGroup.remove(child);
      if (child instanceof THREE.InstancedMesh) {
        child.dispose();
      }
    }
  }

  private rebuildSliceHardware(): void {
    // Clear previous slice instanced meshes and free their GPU instance buffers cleanly
    this.disposeDynamicSliceMeshes();

    const count = this.getEffectiveSliceCount();
    const delta = TWO_PI / count;

    // InstancedMesh for turned brass rim pegs (1 draw call for all N pegs!)
    const pegInstanced = new THREE.InstancedMesh(this.pegGeometry, this.polishedBrassMaterial, count);
    pegInstanced.name = 'BrassRimPegs';
    pegInstanced.castShadow = true;
    pegInstanced.receiveShadow = true;

    // InstancedMesh for raised 3D golden radial divider bars (1 draw call!)
    const dividerInstanced = new THREE.InstancedMesh(
      this.dividerBaseGeometry,
      this.brushedGoldMaterial,
      count
    );
    dividerInstanced.name = 'GoldenRadialDividers';
    dividerInstanced.castShadow = true;
    dividerInstanced.receiveShadow = true;

    const innerR = 0.56;
    const outerR = WHEEL_RADIUS - 0.03;
    const barLength = outerR - innerR;
    const midR = (innerR + outerR) * 0.5;
    const barThickness = count > 28 ? 0.014 : count > 16 ? 0.018 : 0.024;
    const barDepth = 0.024;

    const dummy = new THREE.Object3D();

    for (let i = 0; i < count; i++) {
      // Exact boundary angle theta = i * delta matching slice [i*delta, (i+1)*delta]
      const theta = i * delta;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Position turned brass rim peg at radius WHEEL_RADIUS - 0.08
      dummy.position.set(cosT * PEG_RADIUS, sinT * PEG_RADIUS, WHEEL_FACE_Z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pegInstanced.setMatrixAt(i, dummy.matrix);

      // Position raised golden divider bar radially along theta
      dummy.position.set(cosT * midR, sinT * midR, WHEEL_FACE_Z + barDepth * 0.45);
      dummy.rotation.set(0, 0, theta);
      dummy.scale.set(barLength, barThickness, barDepth);
      dummy.updateMatrix();
      dividerInstanced.setMatrixAt(i, dummy.matrix);
    }

    pegInstanced.instanceMatrix.needsUpdate = true;
    dividerInstanced.instanceMatrix.needsUpdate = true;

    this.dynamicSliceGroup.add(dividerInstanced);
    this.dynamicSliceGroup.add(pegInstanced);
  }

  // =========================================================================
  // 4. ANIMATED MARQUEE BULBS RING (40 EMISSIVE FESTIVE BULBS)
  // =========================================================================

  private buildMarqueeBulbs(): void {
    const socketGeo = this.trackGeometry(new THREE.CylinderGeometry(0.052, 0.064, 0.034, 14));
    socketGeo.rotateX(Math.PI / 2);
    const socketInstanced = new THREE.InstancedMesh(socketGeo, this.brushedGoldMaterial, BULB_COUNT);
    socketInstanced.name = 'MarqueeBulbSockets';
    this.trackedInstancedMeshes.push(socketInstanced);

    const bulbGeo = this.trackGeometry(new THREE.SphereGeometry(0.048, 12, 10));
    const dummy = new THREE.Object3D();

    for (let i = 0; i < BULB_COUNT; i++) {
      const localAngle = (i / BULB_COUNT) * TWO_PI;
      const bx = Math.cos(localAngle) * BULB_RING_RADIUS;
      const by = Math.sin(localAngle) * BULB_RING_RADIUS;

      dummy.position.set(bx, by, BULB_RING_Z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      socketInstanced.setMatrixAt(i, dummy.matrix);

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#fff5d8'),
        emissive: new THREE.Color('#ffca62'),
        emissiveIntensity: 1.5,
        roughness: 0.22,
        metalness: 0.05,
      });

      const bulbMesh = new THREE.Mesh(bulbGeo, mat);
      bulbMesh.position.set(bx, by, BULB_RING_Z + 0.028);
      bulbMesh.scale.set(1, 1, 1.15);
      this.wheelRotorGroup.add(bulbMesh);

      this.marqueeBulbs.push({
        mesh: bulbMesh,
        material: mat,
        localAngle,
        index: i,
      });
    }

    socketInstanced.instanceMatrix.needsUpdate = true;
    this.wheelRotorGroup.add(socketInstanced);
  }

  private updateMarqueeBulbs(elapsed: number): void {
    const warmGold = 0xffc857;
    const warmIvory = 0xfff0c8;
    const festiveCrimson = 0xff2b45;
    const festiveEmerald = 0x26df80;
    const amberHot = 0xff9a28;

    const absVel = Math.abs(this.angularVelocity);

    for (let i = 0; i < this.marqueeBulbs.length; i++) {
      const bulb = this.marqueeBulbs[i];
      const mat = bulb.material;

      // Current world angle of this bulb around wheel center
      const worldAngle = bulb.localAngle - this.spinAngle;
      // Proximity to 12 o'clock (+PI/2): 1.0 at exact top, 0.0 at bottom
      const topAlignment = Math.max(0, Math.cos(worldAngle - Math.PI / 2));

      switch (this.currentPhase) {
        case 'lobby': {
          // Cozy golden alternate twinkle + gentle chase wave
          const alt = i % 2 === 0 ? 1 : -1;
          const twinkle = 0.5 + 0.5 * Math.sin(elapsed * 2.6 + i * 0.55 * alt);
          const chase = 0.5 + 0.5 * Math.sin(elapsed * 1.9 - i * 0.35);
          const intensity = 0.75 + twinkle * 0.85 + chase * 0.45;
          this.tempColorA.setHex(warmGold).lerp(this.tempColorB.setHex(warmIvory), twinkle * 0.55);
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = intensity;
          break;
        }

        case 'countdown': {
          // Dramatic pulsing red & gold launch warning flash
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * 10.5);
          const isEven = i % 2 === 0;
          const hex = isEven ? festiveCrimson : warmGold;
          const phasePulse = isEven ? pulse : 1 - pulse;
          mat.emissive.setHex(hex);
          mat.color.setHex(hex);
          mat.emissiveIntensity = 0.65 + phasePulse * 2.05;
          break;
        }

        case 'spinning': {
          // High-speed racing chase synced to wheel angular speed
          const chaseSpeed = 8.0 + absVel * 3.8;
          const wave = Math.sin(elapsed * chaseSpeed - i * (TWO_PI / 8));
          const lit = Math.pow(Math.max(0, wave * 0.5 + 0.5), 2.1);
          this.tempColorA.setHex(amberHot).lerp(this.tempColorB.setHex(warmIvory), lit);
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = 0.35 + lit * 2.35;
          break;
        }

        case 'tension':
        case 'photofinish': {
          // Rhythmic suspense heartbeat + intense spotlight emphasis near 12 o'clock!
          const bpmRate = 1.65 + this.currentTension * 1.65;
          const beatPhase = (elapsed * bpmRate) % 1;
          const lub = Math.exp(-Math.pow((beatPhase - 0.14) * 14, 2));
          const dub = Math.exp(-Math.pow((beatPhase - 0.31) * 15, 2)) * 0.72;
          const heartbeat = Math.min(1, lub + dub);

          const crownFocus = Math.pow(topAlignment, 3.2);
          const dimRing = 0.28 + heartbeat * 0.55;
          const topBoost = crownFocus * (1.7 + heartbeat * 1.2 + this.flapperImpactGlow * 0.9);

          this.tempColorA
            .setHex(festiveCrimson)
            .lerp(this.tempColorB.setHex(warmIvory), Math.min(1, crownFocus * 1.15 + 0.18));
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = dimRing + topBoost;
          break;
        }

        case 'derailing': {
          // Erratic amber & alarm-crimson electrical glitch flicker scaled by wobbleIntensity
          const glitchLevel = Math.max(0.35, this.wobbleIntensity);
          const fastNoise = Math.sin(elapsed * (19 + (i % 7) * 5.7) + i * 2.91);
          const sputter = Math.sin(elapsed * 33.0 + i * 7.13);
          const isShortedOut = fastNoise < -0.58 && (this.isDetached || glitchLevel > 0.5);
          const isAlarmRed = (i + Math.floor(elapsed * 11)) % 3 === 0 || sputter > 0.45;
          const hex = isAlarmRed ? festiveCrimson : amberHot;
          this.tempColorA
            .setHex(hex)
            .lerp(this.tempColorB.setHex(warmIvory), Math.max(0, sputter) * 0.35);
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = isShortedOut
            ? 0.08
            : (0.75 + Math.max(0, fastNoise) * 1.95) * (0.75 + glitchLevel * 0.55);
          break;
        }

        case 'recovering': {
          if (this.derailStage === 'elf_repair') {
            // Bulbs gradually recover from glitching amber/crimson back into steady warm gold
            // as stageProgress advances 0 -> 1, flaring brightly on each elf hammer jolt.
            const progress = this.derailStageProgress;
            const bulbOrder = ((i * 7) % BULB_COUNT) / BULB_COUNT;
            const bulbRestored = THREE.MathUtils.smoothstep(progress, bulbOrder * 0.72, bulbOrder * 0.72 + 0.28);

            const fastNoise = Math.sin(elapsed * (18 + (i % 7) * 5.1) + i * 2.71);
            const isShorted = fastNoise < -0.52 && bulbRestored < 0.75;
            const glitchIntensity = isShorted ? 0.1 : 0.65 + Math.max(0, fastNoise) * 1.45;
            const steadyGlow = 1.25 + 0.35 * Math.sin(elapsed * 4.2 + i * 0.4);

            this.tempColorA
              .setHex(fastNoise > 0.2 ? amberHot : festiveCrimson)
              .lerp(this.tempColorB.setHex(warmGold), bulbRestored);
            this.tempColorA.lerp(
              this.tempColorB.setHex(warmIvory),
              Math.min(1, this.repairJoltFlash * 0.75 + bulbRestored * 0.22)
            );

            mat.emissive.copy(this.tempColorA);
            mat.color.copy(this.tempColorA);
            mat.emissiveIntensity =
              THREE.MathUtils.lerp(glitchIntensity, steadyGlow, bulbRestored) +
              this.repairJoltFlash * 1.55;
            break;
          }

          // Shimmering champagne-gold & emerald magical wave racing smoothly around the rim
          const magicWave = 0.5 + 0.5 * Math.sin(elapsed * 9.6 - i * (TWO_PI / 10));
          const shimmer = 0.5 + 0.5 * Math.cos(elapsed * 14.5 + i * 1.15);
          this.tempColorA
            .setHex(festiveEmerald)
            .lerp(this.tempColorB.setHex(warmGold), magicWave);
          this.tempColorA.lerp(
            this.tempColorB.setHex(warmIvory),
            Math.min(1, Math.pow(magicWave, 3) * 0.5 + this.repairJoltFlash * 0.6)
          );
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = 0.85 + magicWave * 1.55 + shimmer * 0.45 + this.repairJoltFlash * 1.2;
          break;
        }

        case 'respin_ready': {
          // Bright, confident, sparkling champagne-gold festive wave celebrating the repaired wheel
          const galaWave = 0.5 + 0.5 * Math.sin(elapsed * 5.4 - i * (TWO_PI / 10));
          const sparkle = Math.pow(0.5 + 0.5 * Math.sin(elapsed * 9.2 + i * 1.85), 2.4);
          this.tempColorA
            .setHex(warmGold)
            .lerp(this.tempColorB.setHex(warmIvory), 0.28 + galaWave * 0.32 + sparkle * 0.4);
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = 1.15 + galaWave * 0.85 + sparkle * 0.8;
          break;
        }

        case 'celebration':
        case 'gift_ready':
        case 'gift_opening':
        case 'gift_opened': {
          // Euphoric festive gold / crimson / emerald rapid sparkle wave
          const waveIdx = Math.floor((elapsed * 12 + i) % 3);
          const paletteHex =
            waveIdx === 0 ? warmGold : waveIdx === 1 ? festiveCrimson : festiveEmerald;
          const sparkle = 0.5 + 0.5 * Math.sin(elapsed * 14.0 + i * 1.45);
          const cascade = 0.5 + 0.5 * Math.cos(elapsed * 6.5 - i * 0.45);
          this.tempColorA
            .setHex(paletteHex)
            .lerp(this.tempColorB.setHex(warmIvory), sparkle * 0.38);
          mat.emissive.copy(this.tempColorA);
          mat.color.copy(this.tempColorA);
          mat.emissiveIntensity = 0.95 + sparkle * 1.2 + cascade * 0.75;
          break;
        }
      }
    }
  }

  // =========================================================================
  // 5. ORNATE CENTRAL HUB WITH 3D SCULPTED 8-POINT CHRISTMAS STAR
  // =========================================================================

  private buildCentralHub(): void {
    this.hubGroup.position.z = WHEEL_FACE_Z;

    // Stepped outer brushed-gold collar bezel
    const outerCollarGeo = this.trackGeometry(new THREE.CylinderGeometry(0.54, 0.58, 0.08, 48));
    outerCollarGeo.rotateX(Math.PI / 2);
    const outerCollar = new THREE.Mesh(outerCollarGeo, this.brushedGoldMaterial);
    outerCollar.position.z = 0.04;
    outerCollar.castShadow = true;
    this.hubGroup.add(outerCollar);

    // 12 miniature decorative brass rivets around outer hub flange
    const rivetGeo = this.trackGeometry(new THREE.SphereGeometry(0.022, 10, 8));
    const rivetInstanced = new THREE.InstancedMesh(rivetGeo, this.polishedBrassMaterial, 12);
    this.trackedInstancedMeshes.push(rivetInstanced);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TWO_PI;
      dummy.position.set(Math.cos(a) * 0.525, Math.sin(a) * 0.525, 0.082);
      dummy.updateMatrix();
      rivetInstanced.setMatrixAt(i, dummy.matrix);
    }
    rivetInstanced.instanceMatrix.needsUpdate = true;
    this.hubGroup.add(rivetInstanced);

    // Deep glossy crimson enamel medallion dome
    const medallionGeo = this.trackGeometry(new THREE.CylinderGeometry(0.46, 0.49, 0.06, 48));
    medallionGeo.rotateX(Math.PI / 2);
    const medallion = new THREE.Mesh(medallionGeo, this.crimsonEnamelMaterial);
    medallion.position.z = 0.082;
    this.hubGroup.add(medallion);

    // Warm glowing champagne-gold halo ring recessed around the star
    const haloGeo = this.trackGeometry(new THREE.TorusGeometry(0.41, 0.022, 16, 64));
    const halo = new THREE.Mesh(haloGeo, this.hubHaloMaterial);
    halo.position.z = 0.115;
    this.hubGroup.add(halo);

    // 3D Sculpted faceted 8-point Christmas Star / Snowflake emblem
    const starGeo = this.trackGeometry(this.createSculptedChristmasStarGeometry(0.36, 0.24, 0.11, 0.095));
    const starMesh = new THREE.Mesh(starGeo, this.polishedBrassMaterial);
    starMesh.name = 'HubChristmasStar';
    starMesh.position.z = 0.112;
    starMesh.castShadow = true;
    this.hubGroup.add(starMesh);

    // Glowing central star gem cabochon
    const gemGeo = this.trackGeometry(new THREE.SphereGeometry(0.068, 20, 14));
    const gem = new THREE.Mesh(gemGeo, this.crownJewelMaterial);
    gem.position.z = 0.175;
    gem.scale.set(1, 1, 0.65);
    this.hubGroup.add(gem);
  }

  /**
   * Constructs a crisp faceted 3D 8-point Bethlehem star (4 long cardinal rays
   * + 4 intermediate diagonal rays) rising to a pyramidal central ridge.
   */
  private createSculptedChristmasStarGeometry(
    outerMajorR: number,
    outerMinorR: number,
    innerR: number,
    peakZ: number
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const totalPoints = 16; // 8 tips + 8 valleys

    const ringVerts: Array<[number, number, number]> = [];
    for (let i = 0; i < totalPoints; i++) {
      // Align major points straight up/down/left/right
      const angle = (i * TWO_PI) / totalPoints + Math.PI / 2;
      let r: number;
      if (i % 4 === 0) {
        r = outerMajorR;
      } else if (i % 2 === 0) {
        r = outerMinorR;
      } else {
        r = innerR;
      }
      const z = i % 2 === 0 ? 0.015 : 0.028;
      ringVerts.push([Math.cos(angle) * r, Math.sin(angle) * r, z]);
    }

    const apex: [number, number, number] = [0, 0, peakZ];
    const baseCenter: [number, number, number] = [0, 0, 0];

    for (let i = 0; i < totalPoints; i++) {
      const curr = ringVerts[i];
      const next = ringVerts[(i + 1) % totalPoints];

      // Front faceted triangle (CCW facing +Z)
      positions.push(
        apex[0], apex[1], apex[2],
        curr[0], curr[1], curr[2],
        next[0], next[1], next[2]
      );

      // Subtle beveled skirt down to z = 0
      positions.push(
        curr[0], curr[1], curr[2],
        curr[0], curr[1], 0,
        next[0], next[1], 0,

        curr[0], curr[1], curr[2],
        next[0], next[1], 0,
        next[0], next[1], next[2]
      );

      // Base closure
      positions.push(
        baseCenter[0], baseCenter[1], baseCenter[2],
        next[0], next[1], 0,
        curr[0], curr[1], 0
      );
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return geo;
  }

  // =========================================================================
  // 6. STURDY GRAND WHEEL STAND, REAR ARCH & DECORATIVE TOP CROWN
  // =========================================================================

  private buildStandAndCrown(): void {
    // --- A. Heavy Sculpted Tiered Base Plinth (y = 0.0 to 0.42, centered behind wheel at z = -0.36) ---
    const lowerBaseGeo = this.trackGeometry(new THREE.BoxGeometry(3.45, 0.16, 1.56));
    const lowerBase = new THREE.Mesh(lowerBaseGeo, this.darkIronMaterial);
    lowerBase.position.set(0, 0.08, -0.38);
    lowerBase.castShadow = true;
    lowerBase.receiveShadow = true;
    this.standGroup.add(lowerBase);

    const lowerTrimGeo = this.trackGeometry(new THREE.BoxGeometry(3.52, 0.045, 1.62));
    const lowerTrim = new THREE.Mesh(lowerTrimGeo, this.brushedGoldMaterial);
    lowerTrim.position.set(0, 0.175, -0.38);
    this.standGroup.add(lowerTrim);

    const upperBaseGeo = this.trackGeometry(new THREE.BoxGeometry(2.96, 0.22, 1.24));
    const upperBase = new THREE.Mesh(upperBaseGeo, this.mahoganyMaterial);
    upperBase.position.set(0, 0.295, -0.38);
    upperBase.castShadow = true;
    upperBase.receiveShadow = true;
    this.standGroup.add(upperBase);

    const upperTrimGeo = this.trackGeometry(new THREE.BoxGeometry(3.04, 0.04, 1.3));
    const upperTrim = new THREE.Mesh(upperTrimGeo, this.brushedGoldMaterial);
    upperTrim.position.set(0, 0.41, -0.38);
    this.standGroup.add(upperTrim);

    // 4 ornamental brass corner feet resting squarely at y = 0
    const footGeo = this.trackGeometry(new THREE.CylinderGeometry(0.11, 0.15, 0.12, 16));
    const footPositions: Array<[number, number]> = [
      [-1.56, 0.26],
      [1.56, 0.26],
      [-1.56, -1.02],
      [1.56, -1.02],
    ];
    for (const [fx, fz] of footPositions) {
      const foot = new THREE.Mesh(footGeo, this.brushedGoldMaterial);
      foot.position.set(fx, 0.06, fz);
      foot.castShadow = true;
      this.standGroup.add(foot);
    }

    // --- B. Twin Sweeping Architectural A-Frame Legs (left & right) ---
    for (const side of [-1, 1]) {
      const legCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 1.26, 0.36, -0.32),
        new THREE.Vector3(side * 1.12, 1.35, -0.42),
        new THREE.Vector3(side * 0.68, 2.48, -0.52),
        new THREE.Vector3(side * 0.24, WHEEL_CENTER.y, -0.56),
      ]);

      const legGeo = this.trackGeometry(new THREE.TubeGeometry(legCurve, 28, 0.135, 14, false));
      const legMesh = new THREE.Mesh(legGeo, this.mahoganyMaterial);
      legMesh.castShadow = true;
      legMesh.receiveShadow = true;
      this.standGroup.add(legMesh);

      // Parallel slender brushed-gold accent rib hugging the outer edge of each leg
      const trimCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 1.38, 0.39, -0.26),
        new THREE.Vector3(side * 1.24, 1.38, -0.36),
        new THREE.Vector3(side * 0.79, 2.5, -0.46),
        new THREE.Vector3(side * 0.33, WHEEL_CENTER.y, -0.52),
      ]);
      const trimGeo = this.trackGeometry(new THREE.TubeGeometry(trimCurve, 28, 0.032, 10, false));
      const trimMesh = new THREE.Mesh(trimGeo, this.brushedGoldMaterial);
      this.standGroup.add(trimMesh);

      // Rear stabilizing diagonal buttress legs for rock-solid side/rear silhouette
      const braceCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.96, 0.18, -0.96),
        new THREE.Vector3(side * 0.62, 1.65, -0.82),
        new THREE.Vector3(side * 0.2, WHEEL_CENTER.y - 0.1, -0.62),
      ]);
      const braceGeo = this.trackGeometry(new THREE.TubeGeometry(braceCurve, 18, 0.085, 12, false));
      const braceMesh = new THREE.Mesh(braceGeo, this.darkIronMaterial);
      braceMesh.castShadow = true;
      this.standGroup.add(braceMesh);
    }

    // Horizontal decorative mahogany & gold tie-beam joining the A-frame legs
    const tieBeamGeo = this.trackGeometry(new THREE.BoxGeometry(2.15, 0.18, 0.22));
    const tieBeam = new THREE.Mesh(tieBeamGeo, this.mahoganyMaterial);
    tieBeam.position.set(0, 1.28, -0.44);
    tieBeam.castShadow = true;
    this.standGroup.add(tieBeam);

    const tieTrimGeo = this.trackGeometry(new THREE.BoxGeometry(2.22, 0.04, 0.26));
    const tieTrimTop = new THREE.Mesh(tieTrimGeo, this.brushedGoldMaterial);
    tieTrimTop.position.set(0, 1.38, -0.44);
    this.standGroup.add(tieTrimTop);

    // Decorative gold medallion on front of the base plinth
    const plinthCrestGeo = this.trackGeometry(new THREE.CylinderGeometry(0.14, 0.14, 0.05, 24));
    plinthCrestGeo.rotateX(Math.PI / 2);
    const plinthCrest = new THREE.Mesh(plinthCrestGeo, this.polishedBrassMaterial);
    plinthCrest.position.set(0, 0.295, 0.245);
    this.standGroup.add(plinthCrest);

    // --- C. Heavy Rear Axle Bearing Housing connecting Stand to Wheel Center ---
    const axleHousingGeo = this.trackGeometry(new THREE.CylinderGeometry(0.38, 0.42, 0.44, 28));
    axleHousingGeo.rotateX(Math.PI / 2);
    const axleHousing = new THREE.Mesh(axleHousingGeo, this.darkIronMaterial);
    axleHousing.position.set(0, WHEEL_CENTER.y, -0.52);
    axleHousing.castShadow = true;
    this.standGroup.add(axleHousing);

    const axleShaftGeo = this.trackGeometry(new THREE.CylinderGeometry(0.18, 0.18, 0.44, 24));
    axleShaftGeo.rotateX(Math.PI / 2);
    const axleShaft = new THREE.Mesh(axleShaftGeo, this.brushedGoldMaterial);
    axleShaft.position.set(0, WHEEL_CENTER.y, -0.31);
    this.standGroup.add(axleShaft);

    // Machined brass axle spindle tip revealed cleanly when the wheel pops off the stand
    const axleTipGeo = this.trackGeometry(new THREE.CylinderGeometry(0.11, 0.145, 0.09, 20));
    axleTipGeo.rotateX(Math.PI / 2);
    const axleTip = new THREE.Mesh(axleTipGeo, this.polishedBrassMaterial);
    axleTip.position.set(0, WHEEL_CENTER.y, -0.055);
    this.standGroup.add(axleTip);

    const rearEndCapGeo = this.trackGeometry(new THREE.SphereGeometry(0.24, 18, 12));
    const rearEndCap = new THREE.Mesh(rearEndCapGeo, this.brushedGoldMaterial);
    rearEndCap.position.set(0, WHEEL_CENTER.y, -0.73);
    rearEndCap.scale.set(1, 1, 0.55);
    this.standGroup.add(rearEndCap);

    // --- D. Graceful Overhead Arch Spine Reaching Up to the 12 O'Clock Crown Housing ---
    const crownWorldY = WHEEL_CENTER.y + FLAPPER_PIVOT_Y; // 6.34m

    for (const side of [-1, 1]) {
      const spineCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.16, WHEEL_CENTER.y + 0.1, -0.56),
        new THREE.Vector3(side * 0.18, WHEEL_CENTER.y + 1.85, -0.52),
        new THREE.Vector3(side * 0.16, WHEEL_CENTER.y + 3.06, -0.44),
        new THREE.Vector3(side * 0.12, crownWorldY + 0.22, -0.05),
        new THREE.Vector3(side * 0.1, crownWorldY + 0.14, FLAPPER_PIVOT_Z - 0.04),
      ]);
      const spineGeo = this.trackGeometry(new THREE.TubeGeometry(spineCurve, 32, 0.058, 12, false));
      const spineMesh = new THREE.Mesh(spineGeo, this.mahoganyMaterial);
      spineMesh.castShadow = true;
      this.standGroup.add(spineMesh);

      const spineGoldGeo = this.trackGeometry(new THREE.TubeGeometry(spineCurve, 32, 0.022, 8, false));
      const spineGoldMesh = new THREE.Mesh(spineGoldGeo, this.brushedGoldMaterial);
      spineGoldMesh.position.set(side * 0.055, 0.03, 0);
      this.standGroup.add(spineGoldMesh);
    }

    // --- E. Grand 12 O'Clock Crown Housing & Festive Holly Accents ---
    const crownGroup = new THREE.Group();
    crownGroup.name = 'TopCrownHousing';
    crownGroup.position.set(0, crownWorldY, FLAPPER_PIVOT_Z);
    this.standGroup.add(crownGroup);

    // Sculpted heraldic crest shield behind & above the flapper pivot
    const crestShape = new THREE.Shape();
    crestShape.moveTo(0, 0.36);
    crestShape.bezierCurveTo(0.24, 0.34, 0.38, 0.2, 0.36, 0.02);
    crestShape.bezierCurveTo(0.32, -0.1, 0.16, -0.12, 0, -0.14);
    crestShape.bezierCurveTo(-0.16, -0.12, -0.32, -0.1, -0.36, 0.02);
    crestShape.bezierCurveTo(-0.38, 0.2, -0.24, 0.34, 0, 0.36);

    const crestGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(crestShape, {
        depth: 0.11,
        bevelEnabled: true,
        bevelThickness: 0.024,
        bevelSize: 0.02,
        bevelSegments: 4,
      })
    );
    crestGeo.translate(0, 0, -0.14);
    const crestMesh = new THREE.Mesh(crestGeo, this.mahoganyMaterial);
    crestMesh.castShadow = true;
    crownGroup.add(crestMesh);

    // Gilded outer halo crest frame
    const goldCrestGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(crestShape, {
        depth: 0.03,
        bevelEnabled: true,
        bevelThickness: 0.014,
        bevelSize: 0.015,
        bevelSegments: 3,
      })
    );
    goldCrestGeo.scale(1.07, 1.08, 1);
    goldCrestGeo.translate(0, 0.005, -0.165);
    const goldCrest = new THREE.Mesh(goldCrestGeo, this.brushedGoldMaterial);
    crownGroup.add(goldCrest);

    // Inset glossy crimson crown medallion
    const crownDiskGeo = this.trackGeometry(new THREE.CylinderGeometry(0.16, 0.17, 0.04, 28));
    crownDiskGeo.rotateX(Math.PI / 2);
    const crownDisk = new THREE.Mesh(crownDiskGeo, this.crimsonEnamelMaterial);
    crownDisk.position.set(0, 0.12, -0.015);
    crownGroup.add(crownDisk);

    // Glowing golden crown finial star jewel at the apex
    const jewelGeo = this.trackGeometry(new THREE.OctahedronGeometry(0.082, 0));
    const jewel = new THREE.Mesh(jewelGeo, this.crownJewelMaterial);
    jewel.position.set(0, 0.39, -0.05);
    jewel.scale.set(0.85, 1.25, 0.85);
    crownGroup.add(jewel);

    // Sculpted festive holly leaves & crimson berries flanking both sides of the crown
    this.buildCrownHollyCluster(crownGroup, -1);
    this.buildCrownHollyCluster(crownGroup, 1);

    // Heavy turned brass pivot axle supporting the swinging flapper at exact local (0, 0, 0)
    const pivotPinGeo = this.trackGeometry(new THREE.CylinderGeometry(0.052, 0.052, 0.16, 20));
    pivotPinGeo.rotateX(Math.PI / 2);
    const pivotPin = new THREE.Mesh(pivotPinGeo, this.polishedBrassMaterial);
    pivotPin.position.set(0, 0, -0.01);
    crownGroup.add(pivotPin);

    const pivotCapGeo = this.trackGeometry(new THREE.SphereGeometry(0.056, 16, 12));
    const pivotCap = new THREE.Mesh(pivotCapGeo, this.polishedBrassMaterial);
    pivotCap.position.set(0, 0, 0.068);
    pivotCap.scale.set(1, 1, 0.6);
    crownGroup.add(pivotCap);
  }

  private buildCrownHollyCluster(parent: THREE.Group, side: number): void {
    const leafShape = new THREE.Shape();
    leafShape.moveTo(0, 0);
    leafShape.quadraticCurveTo(0.06, 0.06, 0.14, 0.04);
    leafShape.quadraticCurveTo(0.18, 0.09, 0.25, 0.02);
    leafShape.quadraticCurveTo(0.19, -0.05, 0.13, -0.04);
    leafShape.quadraticCurveTo(0.06, -0.07, 0, 0);

    const leafGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(leafShape, {
        depth: 0.012,
        bevelEnabled: true,
        bevelThickness: 0.005,
        bevelSize: 0.005,
        bevelSegments: 2,
      })
    );

    const cluster = new THREE.Group();
    cluster.position.set(side * 0.24, 0.18, -0.02);
    cluster.scale.x = side;
    parent.add(cluster);

    const leafAngles = [0.42, -0.12, -0.62];
    for (const rotZ of leafAngles) {
      const leaf = new THREE.Mesh(leafGeo, this.hollyGreenMaterial);
      leaf.rotation.set(0.18, -0.25, rotZ);
      cluster.add(leaf);
    }

    const berryGeo = this.trackGeometry(new THREE.SphereGeometry(0.028, 12, 10));
    const berryOffsets: Array<[number, number, number]> = [
      [0.01, 0.015, 0.028],
      [0.048, -0.015, 0.022],
      [0.02, -0.036, 0.025],
    ];
    for (const [bx, by, bz] of berryOffsets) {
      const berry = new THREE.Mesh(berryGeo, this.berryRedMaterial);
      berry.position.set(bx, by, bz);
      cluster.add(berry);
    }
  }

  // =========================================================================
  // 7. PHYSICAL SPRING-LOADED 12 O'CLOCK FLAPPER ("WIJZER")
  // =========================================================================

  private buildTopFlapper(): void {
    // Pivot collar ring around (0, 0, 0) in flapperPivotGroup
    const knuckleGeo = this.trackGeometry(new THREE.CylinderGeometry(0.088, 0.088, 0.068, 24));
    knuckleGeo.rotateX(Math.PI / 2);
    const knuckle = new THREE.Mesh(knuckleGeo, this.brushedGoldMaterial);
    knuckle.castShadow = true;
    this.flapperPivotGroup.add(knuckle);

    // Ornate beveled gold pointer frame extending straight DOWN from y = 0 to y = -FLAPPER_LENGTH (-0.50m)
    const outerBladeShape = new THREE.Shape();
    outerBladeShape.moveTo(0, 0.075);
    outerBladeShape.bezierCurveTo(0.095, 0.065, 0.115, -0.06, 0.092, -0.15);
    outerBladeShape.lineTo(0.014, -FLAPPER_LENGTH + 0.015);
    outerBladeShape.quadraticCurveTo(0, -FLAPPER_LENGTH - 0.008, -0.014, -FLAPPER_LENGTH + 0.015);
    outerBladeShape.lineTo(-0.092, -0.15);
    outerBladeShape.bezierCurveTo(-0.115, -0.06, -0.095, 0.065, 0, 0.075);

    const outerBladeGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(outerBladeShape, {
        depth: 0.044,
        bevelEnabled: true,
        bevelThickness: 0.014,
        bevelSize: 0.012,
        bevelSegments: 4,
      })
    );
    outerBladeGeo.translate(0, 0, -0.022);
    const outerBlade = new THREE.Mesh(outerBladeGeo, this.polishedBrassMaterial);
    outerBlade.name = 'FlapperGoldFrame';
    outerBlade.castShadow = true;
    this.flapperPivotGroup.add(outerBlade);

    // Glossy inset crimson enamel dagger core on front face
    const innerCoreShape = new THREE.Shape();
    innerCoreShape.moveTo(0, -0.045);
    innerCoreShape.lineTo(0.064, -0.145);
    innerCoreShape.lineTo(0, -FLAPPER_LENGTH + 0.072);
    innerCoreShape.lineTo(-0.064, -0.145);
    innerCoreShape.closePath();

    const innerCoreGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(innerCoreShape, {
        depth: 0.024,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.006,
        bevelSegments: 3,
      })
    );
    innerCoreGeo.translate(0, 0, 0.018);
    const innerCore = new THREE.Mesh(innerCoreGeo, this.crimsonEnamelMaterial);
    innerCore.name = 'FlapperCrimsonCore';
    this.flapperPivotGroup.add(innerCore);

    // Glowing gilded center spine highlight on pointer so it pops unmistakably in close-up
    const spineShape = new THREE.Shape();
    spineShape.moveTo(0, -0.105);
    spineShape.lineTo(0.016, -0.155);
    spineShape.lineTo(0, -FLAPPER_LENGTH + 0.032);
    spineShape.lineTo(-0.016, -0.155);
    spineShape.closePath();

    const spineGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(spineShape, {
        depth: 0.01,
        bevelEnabled: false,
      })
    );
    spineGeo.translate(0, 0, 0.045);
    const spineMesh = new THREE.Mesh(spineGeo, this.flapperGlowMaterial);
    this.flapperPivotGroup.add(spineMesh);
  }

  /**
   * Simulates physical peg-to-flapper contact, tension trembling near peg crests,
   * and damped torsional spring recoil when a brass peg slips past the tip.
   *
   * Sign convention:
   * - Positive `flapperPivotGroup.rotation.z` deflects the hanging tip to `+X` (right),
   *   matching a peg moving clockwise across 12 o'clock (`angularVelocity > 0`).
   * - Negative `flapperPivotGroup.rotation.z` deflects the tip to `-X` (left)
   *   during counter-clockwise pullback (`angularVelocity < 0`).
   */
  private updateFlapper(
    dt: number,
    spinAngle: number,
    angularVelocity: number,
    participantCount: number
  ): void {
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const count = Math.max(2, participantCount);
    const delta = TWO_PI / count;

    // Continuous peg-index counter in wheel-local pointer coordinates
    const unwrappedLocal = Math.PI / 2 + spinAngle;
    const currentPegIndex = Math.floor(unwrappedLocal / delta);
    const deltaSpin = this.hasInitialSpinSample ? spinAngle - this.lastSpinAngle : 0;

    // Handle sudden non-continuous angle jumps (e.g. round reset or debug seek) cleanly
    if (this.hasInitialSpinSample && Math.abs(deltaSpin) > Math.PI * 0.5) {
      this.lastPegIndex = currentPegIndex;
      this.lastSpinAngle = spinAngle;
      this.flapperAngle = 0;
      this.flapperVelocity = 0;
      this.wasFlapperInContact = false;
      this.flapperPivotGroup.rotation.z = 0;
      return;
    }

    const pegChanged =
      this.hasInitialSpinSample &&
      this.lastPegIndex !== null &&
      currentPegIndex !== this.lastPegIndex;

    const motionDir =
      Math.abs(angularVelocity) > 0.01
        ? Math.sign(angularVelocity)
        : Math.abs(deltaSpin) > 1e-5
          ? Math.sign(deltaSpin)
          : 1;

    // Signed angular distance from the nearest brass peg to 12 o'clock along clockwise travel:
    //   signedDist < 0 => peg is still to the LEFT of 12 o'clock (approaching)
    //   signedDist = 0 => peg is dead-center at 12 o'clock
    //   signedDist > 0 => peg has just passed to the RIGHT of 12 o'clock
    const rem = ((unwrappedLocal % delta) + delta) % delta;
    const signedDist = rem > delta * 0.5 ? rem - delta : rem;

    const absVel = Math.abs(angularVelocity);
    const isSuspensePhase =
      this.currentPhase === 'tension' || this.currentPhase === 'photofinish';
    const isSlowSuspense = isSuspensePhase && absVel < 2.6;
    const isPhotoFinishCrawl = this.currentPhase === 'photofinish' && absVel < 1.35;
    // During 'photofinish' cliffhanger 'hold' mode, the wheel gently rolls backward off the
    // brass peg (~-0.08..-0.02 rad/s); relax smoothly under near-critical spring damping
    // instead of inverting negative or firing a sharp whip-back impulse.
    const isGentlePhotoFinishRollback =
      this.currentPhase === 'photofinish' && motionDir < 0 && absVel <= 0.6;

    // Physical peg contact envelope:
    // - During slow tension / photofinish fake-stop stall (peg hovering ~0.03..0.055 rad
    //   before crest), expand contactLead so the flapper visibly bends & strains hard
    //   against the brass pin before the last-second flip or hold.
    // - contactRelease stays strictly below 13% of slice width so the flapper ALWAYS clears
    //   cleanly before the winning landing zone (16%..24%+), even for 36+ participants.
    const contactLead = isSlowSuspense
      ? Math.min(0.088, delta * 0.26)
      : Math.min(0.026, delta * 0.085);
    const contactRelease = Math.min(0.056, delta * 0.125);

    // 1. Damped torsional spring acceleration pulling flapper back to vertical (0 rad).
    //    - Gentle photofinish rollback: smooth near-critical relaxation (zeta ~ 0.90) from +bend to 0.
    //    - Photofinish forward flip: crisp underdamped spring for a snappy whip-back on peg clear.
    const springK = isGentlePhotoFinishRollback ? 185 : isPhotoFinishCrawl ? 445 : 375;
    const dampingC = isGentlePhotoFinishRollback ? 25.0 : isPhotoFinishCrawl ? 14.2 : 17.2;
    const springAccel = -springK * this.flapperAngle - dampingC * this.flapperVelocity;
    this.flapperVelocity += springAccel * safeDt;
    this.flapperAngle += this.flapperVelocity * safeDt;

    // 2. Quasi-static physical peg contact push (especially dramatic during slow photo-finish!)
    let contactRatio = 0;
    let inContact = false;
    if (motionDir > 0) {
      // Clockwise spin: peg contacts flapper from signedDist in [-contactLead, +contactRelease]
      if (signedDist >= -contactLead && signedDist <= contactRelease) {
        inContact = true;
        contactRatio = (signedDist + contactLead) / Math.max(contactLead + contactRelease, 1e-5);
        const speedBoost = Math.min(0.12, absVel * 0.015);
        // Deep dramatic peg-press bend (up to ~0.50-0.65 rad) during photofinish stall & crest
        const maxBend = isSlowSuspense
          ? 0.44 + this.currentTension * 0.18 + (isPhotoFinishCrawl ? 0.04 : 0)
          : 0.36;
        const baseGrip = isSlowSuspense ? 0.14 : 0.06;
        const bendCurve = isPhotoFinishCrawl
          ? Math.pow(contactRatio, 0.52)
          : isSlowSuspense
            ? Math.pow(contactRatio, 0.72)
            : Math.pow(contactRatio, 0.85);
        const targetDeflection = baseGrip + bendCurve * (maxBend - baseGrip) + speedBoost;

        if (this.flapperAngle < targetDeflection) {
          const blend = Math.min(1, safeDt * 46);
          this.flapperAngle = THREE.MathUtils.lerp(this.flapperAngle, targetDeflection, blend);
          this.flapperVelocity = Math.max(0, angularVelocity * 0.45);
        }
      }
    } else if (motionDir < 0 && (this.currentPhase === 'countdown' || absVel > 0.6)) {
      // Counter-clockwise pullback (countdown wind-up or fast reverse): deflect left (-phi).
      // Guarded against photofinish gentle rollback so the flapper relaxes smoothly to 0 instead of inverting.
      if (signedDist <= contactLead && signedDist >= -contactRelease) {
        inContact = true;
        contactRatio = (contactLead - signedDist) / Math.max(contactLead + contactRelease, 1e-5);
        const targetDeflection = -(0.05 + Math.pow(contactRatio, 0.85) * 0.32);
        if (this.flapperAngle > targetDeflection) {
          const blend = Math.min(1, safeDt * 42);
          this.flapperAngle = THREE.MathUtils.lerp(this.flapperAngle, targetDeflection, blend);
          this.flapperVelocity = Math.min(0, angularVelocity * 0.4);
        }
      }
    }

    // Super snappy spring whip-back when a peg clears forward; suppress during photofinish
    // gentle rollback so the flapper smoothly relaxes back to 0.000 rad instead of snapping left.
    if (
      this.wasFlapperInContact &&
      !inContact &&
      absVel <= 3.2 &&
      !(this.currentPhase === 'photofinish' && motionDir < 0)
    ) {
      const tensionWhip = isSlowSuspense ? 4.8 + this.currentTension * 3.6 : 2.1 + absVel * 0.65;
      this.flapperVelocity = -motionDir * Math.min(9.2, Math.max(Math.abs(this.flapperVelocity), tensionWhip));
      this.flapperImpactGlow = Math.max(this.flapperImpactGlow, isSlowSuspense ? 1.35 : 0.9);
    }
    this.wasFlapperInContact = inContact;

    // 3. High-speed peg slap whenever a peg crosses 12 o'clock at speed
    if (pegChanged) {
      const impulseMag = Math.min(9.5, 2.2 + absVel * 0.85);
      if (absVel > 3.2) {
        this.flapperAngle = THREE.MathUtils.clamp(
          this.flapperAngle + motionDir * Math.min(0.24, 0.08 + absVel * 0.018),
          -0.6,
          0.6
        );
        this.flapperVelocity = motionDir * impulseMag * 0.42;
      }
      this.flapperImpactGlow = Math.max(this.flapperImpactGlow, 1.0);
    }

    // 4. Visible fine high-frequency tension trembling as flapper strains against the brass pin
    let tremorOffset = 0;
    if (inContact && contactRatio > 0.22 && isSlowSuspense) {
      this.flapperTremorPhase += safeDt * (44 + this.currentTension * 34);
      const strainFactor = THREE.MathUtils.clamp((contactRatio - 0.22) / 0.78, 0, 1);
      const stallBoost = absVel < 0.35 ? 1.28 : 1.0;
      const tremorAmp =
        (0.008 + strainFactor * 0.022) * (0.45 + this.currentTension * 0.55) * stallBoost;
      tremorOffset =
        (Math.sin(this.flapperTremorPhase) * 0.65 +
          Math.sin(this.flapperTremorPhase * 1.73 + 0.9) * 0.35) *
        tremorAmp;
    } else if (this.derailStage === 'wobble' && this.wobbleIntensity > 0.05) {
      // Frantic mechanical rattle right before the wheel pops off the axle
      this.flapperTremorPhase += safeDt * 64;
      tremorOffset = Math.sin(this.flapperTremorPhase) * 0.055 * this.wobbleIntensity;
    }

    // Clamp physical rotation safely clear of the crown shield behind it
    this.flapperAngle = THREE.MathUtils.clamp(this.flapperAngle, -0.66, 0.66);
    this.flapperPivotGroup.rotation.z = THREE.MathUtils.clamp(
      this.flapperAngle + tremorOffset,
      -0.68,
      0.68
    );

    this.lastPegIndex = currentPegIndex;
    this.lastSpinAngle = spinAngle;
    this.hasInitialSpinSample = true;
  }

  private stepFreeFlapperSpring(dt: number): void {
    const springK = 410;
    const dampingC = 16.0;
    const accel = -springK * this.flapperAngle - dampingC * this.flapperVelocity;
    this.flapperVelocity += accel * dt;
    this.flapperAngle += this.flapperVelocity * dt;
    this.flapperPivotGroup.rotation.z = THREE.MathUtils.clamp(this.flapperAngle, -0.68, 0.68);
  }

  /**
   * Simulates the orphaned 12 o'clock flapper swinging freely like a stunned
   * gravity pendulum on the empty stand after the wheel pops off its axle.
   */
  private stepDetachedFlapperPendulum(dt: number): void {
    const safeDt = Math.min(Math.max(dt, 0.0001), 0.05);
    const pendulumK = 58;
    const pendulumDamping = 2.45;
    const accel = -pendulumK * Math.sin(this.flapperAngle) - pendulumDamping * this.flapperVelocity;
    this.flapperVelocity += accel * safeDt;
    this.flapperAngle += this.flapperVelocity * safeDt;
    this.flapperAngle = THREE.MathUtils.clamp(this.flapperAngle, -0.78, 0.78);
    this.flapperPivotGroup.rotation.z = this.flapperAngle;
  }

  // =========================================================================
  // 8. WINNING SLICE HIGHLIGHT & DYNAMIC GLOW UPDATES
  // =========================================================================

  private createWedgeShape(
    innerR: number,
    outerR: number,
    startAngle: number,
    endAngle: number
  ): THREE.Shape {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, outerR, startAngle, endAngle, false);
    shape.absarc(0, 0, innerR, endAngle, startAngle, true);
    shape.closePath();
    return shape;
  }

  private createWedgeBorderGeometry(
    innerR: number,
    outerR: number,
    theta0: number,
    theta1: number,
    borderWidth: number
  ): THREE.ShapeGeometry {
    // Outer ring shape with inner cutout hole so the winning slice border frames the name cleanly
    const outerShape = this.createWedgeShape(innerR, outerR, theta0, theta1);
    const angularInset = Math.min((theta1 - theta0) * 0.16, borderWidth / Math.max(innerR, 0.5));
    const holeInner = innerR + borderWidth;
    const holeOuter = outerR - borderWidth;

    if (holeOuter > holeInner + 0.05 && theta1 - theta0 > angularInset * 2.2) {
      // Wind hole clockwise (opposite outer CCW shape) for clean triangulation
      const holePath = new THREE.Path();
      holePath.absarc(0, 0, holeOuter, theta1 - angularInset, theta0 + angularInset, true);
      holePath.absarc(0, 0, holeInner, theta0 + angularInset, theta1 - angularInset, false);
      holePath.closePath();
      outerShape.holes.push(holePath);
    }

    return new THREE.ShapeGeometry(outerShape, 28);
  }

  private clearWinnerHighlight(): void {
    if (!this.winnerHighlight) {
      return;
    }
    this.wheelRotorGroup.remove(this.winnerHighlight.group);
    this.winnerHighlight.fillMesh.geometry.dispose();
    this.winnerHighlight.fillMaterial.dispose();
    this.winnerHighlight.borderMesh.geometry.dispose();
    this.winnerHighlight.borderMaterial.dispose();
    this.winnerHighlight = null;
  }

  private updateWinnerHighlight(elapsed: number): void {
    if (!this.winnerHighlight) {
      return;
    }
    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.8);
    this.winnerHighlight.fillMaterial.opacity = 0.08 + pulse * 0.14;
    this.winnerHighlight.borderMaterial.emissiveIntensity = 1.45 + pulse * 1.45;
  }

  private updateHubAndCrownGlow(elapsed: number, dt: number): void {
    this.flapperImpactGlow = Math.max(0, this.flapperImpactGlow - dt * 5.2);
    this.repairJoltFlash = Math.max(0, this.repairJoltFlash - dt * 4.6);

    const breathe = 0.5 + 0.5 * Math.sin(elapsed * 3.1);
    const celebrationBoost =
      this.currentPhase === 'celebration' ||
      this.currentPhase === 'gift_ready' ||
      this.currentPhase === 'gift_opening' ||
      this.currentPhase === 'gift_opened'
        ? 0.9
        : 0;

    if (this.currentPhase === 'derailing') {
      const glitchFlicker = 0.5 + 0.5 * Math.sin(elapsed * 29.0);
      this.hubHaloMaterial.emissive.setHex(0xff5226);
      this.hubHaloMaterial.emissiveIntensity = 0.55 + glitchFlicker * 1.75 + this.repairJoltFlash * 1.6;
      this.crownJewelMaterial.emissive.setHex(0xff6b2b);
      this.crownJewelMaterial.emissiveIntensity = 0.9 + glitchFlicker * 1.4;
      this.flapperGlowMaterial.emissiveIntensity = 0.7 + this.flapperImpactGlow * 1.3;
      return;
    }

    if (this.currentPhase === 'recovering') {
      if (this.derailStage === 'elf_repair') {
        // Gradually restore hub halo from sputtering amber to steady golden warmth + hammer jolt flare
        const p = this.derailStageProgress;
        const flicker = (1 - p) * (0.5 + 0.5 * Math.sin(elapsed * 24.0));
        this.hubHaloMaterial.emissive
          .setHex(0xff7a2e)
          .lerp(this.tempColorA.setHex(0xffd26a), p)
          .lerp(this.tempColorB.setHex(0xfff4cf), this.repairJoltFlash * 0.75);
        this.hubHaloMaterial.emissiveIntensity =
          0.95 + p * 0.75 + flicker * 0.8 + this.repairJoltFlash * 1.85;
        this.crownJewelMaterial.emissive.setHex(0xffca5c);
        this.crownJewelMaterial.emissiveIntensity = 1.25 + p * 0.55 + this.repairJoltFlash * 1.2;
        this.flapperGlowMaterial.emissiveIntensity = 0.85 + p * 0.35 + this.repairJoltFlash * 0.6;
        return;
      }

      const magicPulse = 0.5 + 0.5 * Math.sin(elapsed * 7.5);
      this.hubHaloMaterial.emissive
        .setHex(0x63f0aa)
        .lerp(this.tempColorA.setHex(0xffd26a), magicPulse)
        .lerp(this.tempColorB.setHex(0xfff4cf), this.repairJoltFlash * 0.65);
      this.hubHaloMaterial.emissiveIntensity = 1.4 + magicPulse * 1.1 + this.repairJoltFlash * 1.4;
      this.crownJewelMaterial.emissive.setHex(0xffd26a);
      this.crownJewelMaterial.emissiveIntensity = 1.65 + magicPulse * 0.75;
      this.flapperGlowMaterial.emissiveIntensity = 1.0 + magicPulse * 0.55;
      return;
    }

    if (this.currentPhase === 'respin_ready') {
      const proudPulse = 0.5 + 0.5 * Math.sin(elapsed * 4.4);
      this.hubHaloMaterial.emissive
        .setHex(0xffc95c)
        .lerp(this.tempColorA.setHex(0xfff2c6), proudPulse * 0.45);
      this.hubHaloMaterial.emissiveIntensity = 1.45 + proudPulse * 0.75;
      this.crownJewelMaterial.emissive.setHex(0xffe18a);
      this.crownJewelMaterial.emissiveIntensity = 1.7 + proudPulse * 0.6;
      this.flapperGlowMaterial.emissiveIntensity = 1.05 + proudPulse * 0.45;
      return;
    }

    this.hubHaloMaterial.emissive.setHex(0xffbe4f);
    this.crownJewelMaterial.emissive.setHex(0xffca5c);

    this.hubHaloMaterial.emissiveIntensity =
      0.95 + breathe * 0.5 + this.currentTension * 0.45 + celebrationBoost + this.repairJoltFlash * 1.5;

    this.crownJewelMaterial.emissiveIntensity =
      1.35 + breathe * 0.45 + this.flapperImpactGlow * 1.1 + celebrationBoost + this.repairJoltFlash * 1.0;

    const pointerPhaseBoost =
      this.currentPhase === 'tension' || this.currentPhase === 'photofinish' ? 0.85 : 0;
    this.flapperGlowMaterial.emissiveIntensity =
      0.65 + pointerPhaseBoost + this.flapperImpactGlow * 1.6 + celebrationBoost * 0.5;
  }

  // =========================================================================
  // PROCEDURAL WOOD GRAIN & DISPOSABLE HELPERS
  // =========================================================================

  private createMahoganyWoodTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#471815';
      ctx.fillRect(0, 0, 512, 512);

      // Layered fine warm mahogany grain streaks
      for (let i = 0; i < 160; i++) {
        const y = (i / 160) * 512;
        const shade = i % 3 === 0 ? 'rgba(92, 34, 24, 0.28)' : 'rgba(26, 8, 9, 0.32)';
        ctx.strokeStyle = shade;
        ctx.lineWidth = 1.5 + (i % 4);
        ctx.beginPath();
        ctx.moveTo(0, y);
        for (let x = 0; x <= 512; x += 64) {
          const wave = Math.sin(x * 0.02 + i * 0.35) * 4.5;
          ctx.lineTo(x, y + wave);
        }
        ctx.stroke();
      }
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(3, 1);
    return texture;
  }

  private getEffectiveSliceCount(): number {
    if (this.participants.length === 0) {
      return 8;
    }
    if (this.participants.length === 1) {
      return 2;
    }
    return this.participants.length;
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.trackedGeometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.trackedMaterials.push(mat);
    return mat;
  }
}
