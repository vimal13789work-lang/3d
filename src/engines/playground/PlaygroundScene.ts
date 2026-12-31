import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { AnimationName, ShaderStyle } from '../../types/model';
import { soundSynth } from '../audio/soundSynth';
import {
  collectCoinsInRange,
  computeBoxNormalization,
  createArenaCoins,
  createInitialPhysicsState,
  DEFAULT_ARENA_PLATFORMS,
  stepCharacterPhysics,
  type CharacterPhysicsState,
  type CoinPickup,
} from './characterPhysics';

export type CameraPreset = 'orbit' | 'follow' | 'side25d' | 'topIso';
export type LightingPreset = 'dark' | 'daylight' | 'neon';
export type ArenaWorld = 'cyber' | 'dunes' | 'moon';
export type SocketGearId = 'none' | 'crown' | 'jetpack' | 'wizard' | 'shield';

export interface PlaygroundTelemetry {
  fps: number;
  drawCalls: number;
  triangles: number;
  stamina: number;
}

function detectSoftwareWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export interface PlaygroundCallbacks {
  onActionChange?: (action: AnimationName) => void;
  onModelMeta?: (meta: { animations: string[]; hasRig: boolean }) => void;
  onContextLost?: (lost: boolean) => void;
  onScoreChange?: (collected: number, total: number) => void;
  onTelemetry?: (t: PlaygroundTelemetry) => void;
}

const _camDir = new THREE.Vector3();
const _targetCenter = new THREE.Vector3();

interface DustParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
}

interface CompanionActor {
  group: THREE.Group;
  mixer: THREE.AnimationMixer | null;
}

export class PlaygroundScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private envTex: THREE.Texture;
  private isSoftwareGl: boolean;

  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private floorMesh!: THREE.Mesh;
  private gridHelper!: THREE.GridHelper;
  private rulerGroup = new THREE.Group();
  private arenaGroup = new THREE.Group();
  private coinMeshes: THREE.Mesh[] = [];
  private coins: CoinPickup[] = createArenaCoins();
  private obstaclesEnabled = true;

  private actorRoot = new THREE.Group();
  private visualPivot = new THREE.Group();
  private currentModel: THREE.Object3D | null = null;
  private originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private activeClipName: string | null = null;
  private hasRig = false;
  private headBone: THREE.Object3D | null = null;

  private companions: CompanionActor[] = [];
  private trailHistory: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  private particles: DustParticle[] = [];

  private skeletonHelper: THREE.SkeletonHelper | null = null;
  private boundsHelper: THREE.BoxHelper | null = null;
  private skeletonVisible = false;
  private boundsVisible = false;

  private bouncePads = [
    { x: -4.8, z: -4.4, radius: 0.72 },
    { x: 4.8, z: 4.4, radius: 0.72 },
  ];
  private bouncePadRings: THREE.Mesh[] = [];
  private rivalGroup: THREE.Group | null = null;
  private rivalEnabled = false;

  private headSocket: THREE.Object3D | null = null;
  private backSocket: THREE.Object3D | null = null;
  private handSocket: THREE.Object3D | null = null;
  private gearMeshes: THREE.Object3D[] = [];
  private activeGear: SocketGearId = 'none';

  private physics: CharacterPhysicsState = createInitialPhysicsState();
  private keys = new Set<string>();
  private joystick = { x: 0, y: 0 };
  private jumpQueued = false;
  private dashQueued = false;
  private prevGamepadButtons = [false, false, false];
  private pointerNorm = { x: 0, y: 0 };
  private speed = 4.2;
  private userScale = 1.0;
  private wireframe = false;
  private shaderStyle: ShaderStyle = 'pbr';
  private cameraPreset: CameraPreset = 'orbit';
  private lightingPreset: LightingPreset = 'dark';
  private arenaWorld: ArenaWorld = 'cyber';
  private greenScreen = false;
  private timeScale = 1.0;
  private paused = false;
  private gravityScale = 1.0;
  private dashStamina = 100;
  private manualActionOverride: AnimationName | null = null;
  private turntableActive = false;
  private audioPulse = 0;
  private footstepTimer = 0;
  private blinkTimer = 2.8;

  private fpsAccum = 0;
  private fpsFrames = 0;
  private frameId = 0;
  private disposed = false;
  private lastTime = performance.now();
  private elapsed = 0;
  private callbacks: PlaygroundCallbacks;

  constructor(container: HTMLElement, callbacks: PlaygroundCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0d12);
    this.scene.fog = new THREE.FogExp2(0x0b0d12, 0.03);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTex;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 120);
    this.camera.position.set(0, 3.2, 6.2);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 18;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.target.set(0, 0.9, 0);

    this.setupEnvironment();
    this.buildObstaclesAndCoins();
    this.buildScaleRuler();

    this.actorRoot.add(this.visualPivot);
    this.scene.add(this.actorRoot);

    this.bindEvents();
    this.startLoop();
  }

  private setupEnvironment() {
    this.hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.78);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff1d6, 1.55);
    this.keyLight.position.set(5, 9, 6);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(512, 512);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 28;
    this.keyLight.shadow.camera.left = -10;
    this.keyLight.shadow.camera.right = 10;
    this.keyLight.shadow.camera.top = 10;
    this.keyLight.shadow.camera.bottom = -10;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65);
    this.rimLight.position.set(-5, 4, -6);
    this.scene.add(this.rimLight);

    const floorGeo = new THREE.CircleGeometry(28, 48);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x111622,
      roughness: 0.88,
      metalness: 0.08,
    });
    this.floorMesh = new THREE.Mesh(floorGeo, floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.y = -0.01;
    this.floorMesh.receiveShadow = true;
    this.scene.add(this.floorMesh);

    this.gridHelper = new THREE.GridHelper(24, 24, 0xf59e0b, 0x263042);
    this.gridHelper.position.y = 0.005;
    if (!Array.isArray(this.gridHelper.material)) {
      this.gridHelper.material.transparent = true;
      this.gridHelper.material.opacity = 0.42;
    }
    this.scene.add(this.gridHelper);
  }

  private buildObstaclesAndCoins() {
    this.arenaGroup.clear();
    this.coinMeshes = [];
    this.bouncePadRings = [];

    const platColor =
      this.arenaWorld === 'dunes' ? 0x78350f : this.arenaWorld === 'moon' ? 0x334155 : 0x1e293b;
    const trimColor =
      this.arenaWorld === 'dunes' ? 0xfbbf24 : this.arenaWorld === 'moon' ? 0x38bdf8 : 0xf59e0b;

    const platMat = new THREE.MeshStandardMaterial({
      color: platColor,
      roughness: 0.55,
      metalness: 0.2,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: trimColor,
      roughness: 0.35,
      metalness: 0.4,
    });

    for (const p of DEFAULT_ARENA_PLATFORMS) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(p.halfW * 2, p.topY, p.halfD * 2),
        platMat
      );
      box.position.set(p.x, p.topY * 0.5, p.z);
      box.castShadow = true;
      box.receiveShadow = true;

      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(p.halfW * 2 + 0.06, 0.07, p.halfD * 2 + 0.06),
        trimMat
      );
      cap.position.set(p.x, p.topY - 0.02, p.z);
      this.arenaGroup.add(box, cap);
    }

    // Kinetic Jump Pads
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x0891b2,
      emissiveIntensity: 0.85,
      roughness: 0.25,
    });
    for (const pad of this.bouncePads) {
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(pad.radius, pad.radius * 1.1, 0.14, 24), padMat);
      disc.position.set(pad.x, 0.07, pad.z);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(pad.radius * 0.9, 0.045, 8, 24),
        new THREE.MeshBasicMaterial({ color: 0x67e8f9 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(pad.x, 0.2, pad.z);
      this.bouncePadRings.push(ring);
      this.arenaGroup.add(disc, ring);
    }

    const coinGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.08, 16);
    coinGeo.rotateX(Math.PI / 2);
    const coinMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0x92400e,
      emissiveIntensity: 0.45,
      roughness: 0.25,
      metalness: 0.78,
    });

    this.coins = createArenaCoins();
    for (const c of this.coins) {
      const mesh = new THREE.Mesh(coinGeo, coinMat);
      mesh.position.set(c.x, c.y, c.z);
      mesh.castShadow = true;
      this.coinMeshes.push(mesh);
      this.arenaGroup.add(mesh);
    }

    this.arenaGroup.visible = this.obstaclesEnabled;
    this.scene.add(this.arenaGroup);
    this.callbacks.onScoreChange?.(0, this.coins.length);
  }

  private buildScaleRuler() {
    this.rulerGroup.clear();
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.022, 1.8, 8),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    post.position.set(1.25, 0.9, 0);
    this.rulerGroup.add(post);

    // Tick marks every 0.4m up to 1.6m
    for (const y of [0.4, 0.8, 1.2, 1.6]) {
      const tick = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.018, 0.02),
        new THREE.MeshBasicMaterial({ color: y === 1.6 ? 0xf59e0b : 0x38bdf8 })
      );
      tick.position.set(1.16, y, 0);
      this.rulerGroup.add(tick);
    }
    this.rulerGroup.visible = false;
    this.scene.add(this.rulerGroup);
  }

  private spawnDustBurst(x: number, y: number, z: number, count = 5) {
    if (this.isSoftwareGl) return;
    const geo = new THREE.SphereGeometry(0.075, 6, 6);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0.65,
    });
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(geo, mat.clone());
      mesh.position.set(
        x + (Math.random() - 0.5) * 0.35,
        y + 0.06,
        z + (Math.random() - 0.5) * 0.35
      );
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        vx: (Math.random() - 0.5) * 1.4,
        vy: 0.7 + Math.random() * 1.2,
        vz: (Math.random() - 0.5) * 1.4,
        life: 0.45,
      });
    }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (
      document.activeElement &&
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
    ) {
      return;
    }
    this.keys.add(e.code);
    if (e.code === 'Space') {
      e.preventDefault();
      this.jumpQueued = true;
      this.manualActionOverride = null;
    }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      this.dashQueued = true;
      this.manualActionOverride = null;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      this.manualActionOverride = null;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onPointerMove = (e: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.pointerNorm.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNorm.y = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    }
  };

  private onResize = () => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.callbacks.onContextLost?.(true);
  };

  private onContextRestored = () => {
    this.callbacks.onContextLost?.(false);
  };

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  async loadGlbBytes(glbBytes: Uint8Array): Promise<void> {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const buffer = glbBytes.buffer.slice(
      glbBytes.byteOffset,
      glbBytes.byteOffset + glbBytes.byteLength
    ) as ArrayBuffer;

    const gltf = await loader.parseAsync(buffer, '');
    if (this.disposed) return;

    this.clearCurrentModel();

    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const norm = computeBoxNormalization(
      [box.min.x, box.min.y, box.min.z],
      [box.max.x, box.max.y, box.max.z],
      1.8
    );

    model.scale.setScalar(norm.scale);
    model.position.set(norm.offset[0], norm.offset[1], norm.offset[2]);

    this.headBone = null;
    this.headSocket = null;
    this.backSocket = null;
    this.handSocket = null;
    this.originalMaterials.clear();
    model.traverse((child) => {
      if (child.name === 'Head') this.headBone = child;
      if (child.name === 'HeadSocket') this.headSocket = child;
      if (child.name === 'BackSocket') this.backSocket = child;
      if (child.name === 'HandRSocket') this.handSocket = child;
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.originalMaterials.set(mesh, mesh.material);
      }
    });

    this.currentModel = model;
    this.visualPivot.add(model);
    this.visualPivot.scale.setScalar(this.userScale);
    this.applyShaderAndWireframe();
    this.rebuildDebugHelpers();
    this.attachSocketGear(this.activeGear);

    this.actions.clear();
    this.activeClipName = null;
    this.hasRig = gltf.animations.length > 0;

    if (gltf.animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) {
        const action = this.mixer.clipAction(clip);
        this.actions.set(clip.name.toLowerCase(), action);
      }
      this.playClipByName('Idle');
    } else {
      this.mixer = null;
    }

    this.resetPosition();
    this.callbacks.onModelMeta?.({
      animations: gltf.animations.map((a) => a.name),
      hasRig: this.hasRig,
    });
  }

  private rebuildDebugHelpers() {
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }
    if (this.boundsHelper) {
      this.scene.remove(this.boundsHelper);
      this.boundsHelper.dispose();
      this.boundsHelper = null;
    }
    if (!this.currentModel) return;

    this.boundsHelper = new THREE.BoxHelper(this.currentModel, 0x38bdf8);
    this.boundsHelper.visible = this.boundsVisible;
    this.scene.add(this.boundsHelper);

    let hasBones = false;
    this.currentModel.traverse((o) => {
      if ((o as THREE.Bone).isBone) hasBones = true;
    });
    if (hasBones) {
      this.skeletonHelper = new THREE.SkeletonHelper(this.currentModel);
      this.skeletonHelper.visible = this.skeletonVisible;
      this.scene.add(this.skeletonHelper);
    }
  }

  private clearGearMeshes() {
    for (const g of this.gearMeshes) {
      g.parent?.remove(g);
    }
    this.gearMeshes = [];
  }

  private attachSocketGear(gear: SocketGearId) {
    this.clearGearMeshes();
    this.activeGear = gear;
    if (!this.currentModel || gear === 'none') return;

    const headMount = this.headSocket ?? this.headBone ?? this.currentModel;
    const backMount = this.backSocket ?? this.currentModel;
    const handMount = this.handSocket ?? this.currentModel;

    if (gear === 'crown') {
      const grp = new THREE.Group();
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.2, 0.12, 8),
        new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.75, roughness: 0.25 })
      );
      grp.add(band);
      if (!this.headSocket) grp.position.set(0, 1.55, 0);
      headMount.add(grp);
      this.gearMeshes.push(grp);
    } else if (gear === 'wizard') {
      const grp = new THREE.Group();
      const brim = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 0.04, 16),
        new THREE.MeshStandardMaterial({ color: 0x4f46e5, roughness: 0.65 })
      );
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.26, 0.56, 16),
        new THREE.MeshStandardMaterial({ color: 0x6366f1, roughness: 0.6 })
      );
      cone.position.y = 0.28;
      grp.add(brim, cone);
      if (!this.headSocket) grp.position.set(0, 1.55, 0);
      headMount.add(grp);
      this.gearMeshes.push(grp);
    } else if (gear === 'jetpack') {
      const grp = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.3 });
      const glowMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 1.2 });
      const tankL = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.45, 10), bodyMat);
      tankL.position.set(-0.12, 0, -0.05);
      const tankR = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.45, 10), bodyMat);
      tankR.position.set(0.12, 0, -0.05);
      const flameL = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.2, 8), glowMat);
      flameL.rotation.x = Math.PI;
      flameL.position.set(-0.12, -0.32, -0.05);
      const flameR = flameL.clone();
      flameR.position.x = 0.12;
      grp.add(tankL, tankR, flameL, flameR);
      if (!this.backSocket) grp.position.set(0, 0.9, -0.28);
      backMount.add(grp);
      this.gearMeshes.push(grp);
    } else if (gear === 'shield') {
      const shield = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.36, 0.06, 6),
        new THREE.MeshStandardMaterial({
          color: 0x22d3ee,
          emissive: 0x0891b2,
          emissiveIntensity: 0.7,
          transparent: true,
          opacity: 0.82,
        })
      );
      shield.rotation.x = Math.PI / 2;
      if (!this.handSocket) shield.position.set(0.45, 0.85, 0.18);
      handMount.add(shield);
      this.gearMeshes.push(shield);
    }
  }

  /**
   * #48 Multi-Character Follower Squad: loads up to 2 trailing companion .glb actors.
   */
  async setCompanionGlbList(glbList: Uint8Array[]): Promise<void> {
    this.clearCompanions();
    if (glbList.length === 0) return;

    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    for (const bytes of glbList.slice(0, 2)) {
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const gltf = await loader.parseAsync(buf, '');
      if (this.disposed) return;
      const m = gltf.scene;
      m.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(m);
      const norm = computeBoxNormalization(
        [box.min.x, box.min.y, box.min.z],
        [box.max.x, box.max.y, box.max.z],
        1.15
      );
      m.scale.setScalar(norm.scale);
      m.position.set(norm.offset[0], norm.offset[1], norm.offset[2]);

      const group = new THREE.Group();
      group.add(m);
      this.scene.add(group);

      let mixer: THREE.AnimationMixer | null = null;
      if (gltf.animations.length > 0) {
        mixer = new THREE.AnimationMixer(m);
        const clip =
          gltf.animations.find((c) => c.name.toLowerCase() === 'walk') ?? gltf.animations[0];
        mixer.clipAction(clip).play();
      }
      this.companions.push({ group, mixer });
    }
  }

  private clearCompanions() {
    for (const comp of this.companions) {
      comp.mixer?.stopAllAction();
      this.scene.remove(comp.group);
    }
    this.companions = [];
  }

  private applyShaderAndWireframe() {
    if (!this.currentModel) return;
    this.currentModel.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh) return;
      const mesh = child as THREE.Mesh;
      const orig = this.originalMaterials.get(mesh);
      if (!orig) return;

      if (this.shaderStyle === 'toon') {
        const srcList = Array.isArray(orig) ? orig : [orig];
        const toonMats = srcList.map((m) => {
          const std = m as THREE.MeshStandardMaterial;
          const toon = new THREE.MeshToonMaterial({
            color: std.color ? std.color.clone() : new THREE.Color(0xffffff),
            map: std.map ?? null,
            wireframe: this.wireframe,
          });
          return toon;
        });
        mesh.material = Array.isArray(orig) ? toonMats : toonMats[0];
      } else {
        mesh.material = orig;
        const list = Array.isArray(orig) ? orig : [orig];
        for (const m of list) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = this.wireframe;
          }
        }
      }
    });
  }

  private clearCurrentModel() {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    if (this.currentModel) {
      this.currentModel.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          mesh.geometry.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) m?.dispose();
        }
      });
      this.visualPivot.remove(this.currentModel);
      this.currentModel = null;
    }
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }
    if (this.boundsHelper) {
      this.scene.remove(this.boundsHelper);
      this.boundsHelper.dispose();
      this.boundsHelper = null;
    }
    this.clearGearMeshes();
    this.originalMaterials.clear();
    this.headBone = null;
    this.headSocket = null;
    this.backSocket = null;
    this.handSocket = null;
  }

  private playClipByName(name: AnimationName) {
    if (!this.mixer || this.actions.size === 0) return;
    const key = name.toLowerCase();
    const targetAction =
      this.actions.get(key) ??
      Array.from(this.actions.entries()).find(([k]) => k.includes(key))?.[1] ??
      this.actions.values().next().value;

    if (!targetAction) return;
    const resolvedName = targetAction.getClip().name;
    if (this.activeClipName === resolvedName && targetAction.isRunning()) return;

    for (const action of this.actions.values()) {
      if (action !== targetAction) action.fadeOut(0.16);
    }
    targetAction.reset().fadeIn(0.16).play();
    this.activeClipName = resolvedName;
  }

  triggerAction(action: AnimationName) {
    if (action === 'Jump') {
      this.jumpQueued = true;
      this.manualActionOverride = null;
    } else if (action === 'Quirky') {
      this.physics.quirkyTimer = 1.1;
      this.manualActionOverride = 'Quirky';
      soundSynth.playQuirkySpin();
    } else if (action === 'Attack') {
      this.manualActionOverride = 'Attack';
      this.physics.quirkyTimer = 0;
      soundSynth.playAttack();
    } else {
      this.manualActionOverride = action;
      this.physics.quirkyTimer = 0;
    }
    this.playClipByName(action);
    this.callbacks.onActionChange?.(action);
  }

  setJoystick(x: number, y: number) {
    this.joystick.x = x;
    this.joystick.y = y;
    if (Math.hypot(x, y) > 0.1) {
      this.manualActionOverride = null;
    }
  }

  triggerJump() {
    this.jumpQueued = true;
    this.manualActionOverride = null;
  }

  triggerDash() {
    this.dashQueued = true;
    this.manualActionOverride = null;
  }

  setSpeed(speed: number) {
    this.speed = speed;
  }

  setScale(scale: number) {
    this.userScale = scale;
    this.visualPivot.scale.setScalar(scale);
  }

  setWireframe(enabled: boolean) {
    this.wireframe = enabled;
    this.applyShaderAndWireframe();
  }

  setShaderStyle(style: ShaderStyle) {
    this.shaderStyle = style;
    this.applyShaderAndWireframe();
  }

  setCameraPreset(preset: CameraPreset) {
    this.cameraPreset = preset;
    const px = this.physics.x;
    const py = this.physics.y;
    const pz = this.physics.z;
    if (preset === 'side25d') {
      this.camera.position.set(px + 6.8, py + 1.8, pz);
    } else if (preset === 'topIso') {
      this.camera.position.set(px + 5.2, py + 7.2, pz + 5.2);
    } else if (preset === 'follow') {
      const behindX = px - Math.sin(this.physics.yaw) * 4.5;
      const behindZ = pz - Math.cos(this.physics.yaw) * 4.5;
      this.camera.position.set(behindX, py + 2.4, behindZ);
    }
  }

  setLightingPreset(preset: LightingPreset) {
    this.lightingPreset = preset;
    const floorMat = this.floorMesh.material as THREE.MeshStandardMaterial;
    if (preset === 'daylight') {
      this.scene.background = new THREE.Color(0xdbeafe);
      this.scene.fog = new THREE.FogExp2(0xdbeafe, 0.018);
      this.hemiLight.color.setHex(0xffffff);
      this.hemiLight.groundColor.setHex(0x64748b);
      this.hemiLight.intensity = 1.15;
      this.keyLight.color.setHex(0xfffbeb);
      this.keyLight.intensity = 1.7;
      this.rimLight.color.setHex(0x60a5fa);
      floorMat.color.setHex(0xcbd5e1);
    } else if (preset === 'neon') {
      this.scene.background = new THREE.Color(0x070412);
      this.scene.fog = new THREE.FogExp2(0x070412, 0.036);
      this.hemiLight.color.setHex(0xa855f7);
      this.hemiLight.groundColor.setHex(0x0f172a);
      this.hemiLight.intensity = 0.9;
      this.keyLight.color.setHex(0x22d3ee);
      this.keyLight.intensity = 1.75;
      this.rimLight.color.setHex(0xf43f5e);
      floorMat.color.setHex(0x130b24);
    } else {
      this.scene.background = new THREE.Color(0x0b0d12);
      this.scene.fog = new THREE.FogExp2(0x0b0d12, 0.03);
      this.hemiLight.color.setHex(0x93c5fd);
      this.hemiLight.groundColor.setHex(0x1e293b);
      this.hemiLight.intensity = 0.78;
      this.keyLight.color.setHex(0xfff1d6);
      this.keyLight.intensity = 1.55;
      this.rimLight.color.setHex(0x38bdf8);
      floorMat.color.setHex(0x111622);
    }
  }

  setObstaclesEnabled(enabled: boolean) {
    this.obstaclesEnabled = enabled;
    this.arenaGroup.visible = enabled;
    if (enabled) {
      this.resetCoins();
    }
  }

  resetCoins() {
    this.coins = createArenaCoins();
    this.coinMeshes.forEach((m) => {
      m.visible = true;
    });
    this.callbacks.onScoreChange?.(0, this.coins.length);
  }

  setRulerVisible(visible: boolean) {
    this.rulerGroup.visible = visible;
  }

  setSkeletonVisible(visible: boolean) {
    this.skeletonVisible = visible;
    if (this.skeletonHelper) this.skeletonHelper.visible = visible;
  }

  setBoundsVisible(visible: boolean) {
    this.boundsVisible = visible;
    if (this.boundsHelper) this.boundsHelper.visible = visible;
  }

  setArenaWorld(world: ArenaWorld) {
    this.arenaWorld = world;
    if (world === 'dunes') {
      this.lightingPreset = 'daylight';
      this.setLightingPreset('daylight');
      (this.floorMesh.material as THREE.MeshStandardMaterial).color.setHex(0xd97706);
      this.scene.background = new THREE.Color(0xfef3c7);
      this.scene.fog = new THREE.FogExp2(0xfef3c7, 0.02);
    } else if (world === 'moon') {
      this.lightingPreset = 'dark';
      this.setLightingPreset('dark');
      (this.floorMesh.material as THREE.MeshStandardMaterial).color.setHex(0x334155);
      this.scene.background = new THREE.Color(0x020617);
      this.scene.fog = new THREE.FogExp2(0x020617, 0.022);
    } else {
      this.setLightingPreset(this.lightingPreset);
    }
    if (this.greenScreen) {
      this.scene.background = new THREE.Color(0x00ff66);
      this.scene.fog = null;
    }
    this.buildObstaclesAndCoins();
  }

  setGreenScreen(enabled: boolean) {
    this.greenScreen = enabled;
    if (enabled) {
      this.scene.background = new THREE.Color(0x00ff66);
      this.scene.fog = null;
    } else {
      this.setArenaWorld(this.arenaWorld);
    }
  }

  setSocketGear(gear: SocketGearId) {
    this.attachSocketGear(gear);
  }

  setRivalEnabled(enabled: boolean) {
    this.rivalEnabled = enabled;
    if (enabled && !this.rivalGroup) {
      const rival = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.28, 0.55, 6, 12),
        new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.45 })
      );
      body.position.y = 0.65;
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.12, 0.2),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0xf43f5e, emissiveIntensity: 0.9 })
      );
      visor.position.set(0, 0.92, 0.22);
      rival.add(body, visor);
      this.rivalGroup = rival;
      this.scene.add(rival);
    }
    if (this.rivalGroup) {
      this.rivalGroup.visible = enabled;
    }
  }

  setTimeScale(scale: number) {
    this.timeScale = Math.max(0.15, Math.min(2.5, scale));
  }

  setPaused(paused: boolean) {
    this.paused = paused;
  }

  scrubAnimation(normalized01: number) {
    if (!this.mixer || !this.activeClipName) return;
    const action = this.actions.get(this.activeClipName.toLowerCase());
    if (!action) return;
    const dur = action.getClip().duration || 1;
    action.time = Math.max(0, Math.min(dur - 0.001, normalized01 * dur));
    this.mixer.update(0);
  }

  setGravityScale(scale: number) {
    this.gravityScale = Math.max(0.35, Math.min(2.4, scale));
  }

  setTurntableSpin(enabled: boolean) {
    this.turntableActive = enabled;
  }

  setAudioPulse(level: number) {
    this.audioPulse = Math.max(0, Math.min(1, level));
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  async captureStudioSnapshotPng(size = 1024): Promise<Uint8Array> {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(size, Math.round(size * (h / Math.max(1, w))), false);
    this.renderer.render(this.scene, this.camera);
    const blob = await new Promise<Blob | null>((res) =>
      this.renderer.domElement.toBlob(res, 'image/png')
    );
    this.renderer.setSize(w, h, false);
    this.renderer.render(this.scene, this.camera);
    if (!blob) throw new Error('Snapshot failed');
    return new Uint8Array(await blob.arrayBuffer());
  }

  /**
   * #49 High-Res Transparent PNG Sticker Snapshot:
   * Temporarily hides floor/grid/background and renders cleanly with alpha channel.
   */
  async captureTransparentStickerPng(): Promise<Uint8Array> {
    const prevBg = this.scene.background;
    const prevFog = this.scene.fog;
    const prevFloorVis = this.floorMesh.visible;
    const prevGridVis = this.gridHelper.visible;
    const prevArenaVis = this.arenaGroup.visible;
    const prevRulerVis = this.rulerGroup.visible;

    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w * 2, h * 2, false);
    this.scene.background = null;
    this.scene.fog = null;
    this.floorMesh.visible = false;
    this.gridHelper.visible = false;
    this.arenaGroup.visible = false;
    this.rulerGroup.visible = false;

    this.renderer.render(this.scene, this.camera);
    const blob = await new Promise<Blob | null>((res) =>
      this.renderer.domElement.toBlob(res, 'image/png')
    );

    this.renderer.setSize(w, h, false);
    this.scene.background = prevBg;
    this.scene.fog = prevFog;
    this.floorMesh.visible = prevFloorVis;
    this.gridHelper.visible = prevGridVis;
    this.arenaGroup.visible = prevArenaVis;
    this.rulerGroup.visible = prevRulerVis;
    this.renderer.render(this.scene, this.camera);

    if (!blob) throw new Error('Sticker PNG capture failed');
    return new Uint8Array(await blob.arrayBuffer());
  }

  resetPosition() {
    this.physics = createInitialPhysicsState();
    this.trailHistory = [];
    this.actorRoot.position.set(0, 0, 0);
    this.actorRoot.rotation.set(0, 0, 0);
    this.visualPivot.position.set(0, 0, 0);
    this.visualPivot.rotation.set(0, 0, 0);
    this.controls.target.set(0, 0.9, 0);
    this.camera.position.set(0, 3.2, 6.2);
    this.resetCoins();
  }

  private pollGamepad(): { forward: number; strafe: number } {
    const pads = navigator.getGamepads?.();
    if (!pads) return { forward: 0, strafe: 0 };
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      const lx = Math.abs(pad.axes[0] ?? 0) > 0.16 ? pad.axes[0] : 0;
      const ly = Math.abs(pad.axes[1] ?? 0) > 0.16 ? -pad.axes[1] : 0;
      const bJump = Boolean(pad.buttons[0]?.pressed);
      const bDash = Boolean(pad.buttons[1]?.pressed);
      const bQuirk = Boolean(pad.buttons[2]?.pressed);

      if (bJump && !this.prevGamepadButtons[0]) this.jumpQueued = true;
      if (bDash && !this.prevGamepadButtons[1]) this.dashQueued = true;
      if (bQuirk && !this.prevGamepadButtons[2]) this.triggerAction('Quirky');

      this.prevGamepadButtons = [bJump, bDash, bQuirk];
      if (lx !== 0 || ly !== 0) this.manualActionOverride = null;
      return { strafe: lx, forward: ly };
    }
    return { forward: 0, strafe: 0 };
  }

  private stepSimulation(dt: number) {
    this.elapsed += dt;

    let forward = 0;
    let strafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) strafe += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) strafe -= 1;

    if (Math.abs(this.joystick.x) > 0.05 || Math.abs(this.joystick.y) > 0.05) {
      strafe += this.joystick.x;
      forward += this.joystick.y;
    }

    const gp = this.pollGamepad();
    forward += gp.forward;
    strafe += gp.strafe;

    this.camera.getWorldDirection(_camDir);
    const camYaw = Math.atan2(-_camDir.x, -_camDir.z);

    const prevAction = this.physics.activeAction;
    const prevGrounded = this.physics.grounded;
    const jumpingNow = this.jumpQueued;
    const dashingNow = this.dashQueued;

    const canDash = this.dashQueued && this.dashStamina >= 32;
    this.physics = stepCharacterPhysics(
      this.physics,
      {
        forward,
        strafe,
        jumpPressed: jumpingNow,
        dashPressed: canDash,
        speed: this.speed,
        arenaBound: 10,
        platforms: this.obstaclesEnabled ? DEFAULT_ARENA_PLATFORMS : undefined,
        gravityScale: this.gravityScale,
      },
      dt,
      camYaw
    );
    this.jumpQueued = false;
    this.dashQueued = false;

    if (this.physics.didDash) {
      this.dashStamina = Math.max(0, this.dashStamina - 38);
    } else {
      this.dashStamina = Math.min(100, this.dashStamina + dt * 26);
    }

    // Bounce Pads (#80)
    if (this.obstaclesEnabled) {
      for (let i = 0; i < this.bouncePads.length; i++) {
        const pad = this.bouncePads[i];
        if (this.bouncePadRings[i]) {
          this.bouncePadRings[i].position.y = 0.2 + Math.sin(this.elapsed * 5 + i) * 0.05;
        }
        if (
          this.physics.y <= 0.25 &&
          this.physics.vy <= 0.2 &&
          Math.hypot(this.physics.x - pad.x, this.physics.z - pad.z) <= pad.radius
        ) {
          this.physics.vy = 11.4;
          this.physics.grounded = false;
          this.physics.jumpsRemaining = 1;
          soundSynth.playBouncePad();
          this.spawnDustBurst(pad.x, 0.25, pad.z, 10);
        }
      }
    }

    // Sound & Dust FX triggers (#44, #47, #83 Dash trail)
    if (jumpingNow && !this.physics.grounded) {
      soundSynth.playJump(Boolean(this.physics.didDoubleJump));
      this.spawnDustBurst(this.physics.x, this.physics.y, this.physics.z, 6);
    }
    if (this.physics.didDash) {
      soundSynth.playDash();
      this.spawnDustBurst(this.physics.x, this.physics.y, this.physics.z, 10);
    } else if (this.physics.dashTimer > 0) {
      this.spawnDustBurst(this.physics.x, this.physics.y + 0.35, this.physics.z, 2);
    }
    if (!prevGrounded && this.physics.grounded) {
      soundSynth.playFootstep();
      this.spawnDustBurst(this.physics.x, this.physics.y, this.physics.z, 5);
    }
    if (this.physics.isMoving && this.physics.grounded) {
      this.footstepTimer += dt * (this.physics.activeAction === 'Run' ? 1.6 : 1.0);
      if (this.footstepTimer >= 0.34) {
        this.footstepTimer = 0;
        soundSynth.playFootstep();
      }
    }

    // Coin collection (#43)
    if (this.obstaclesEnabled) {
      for (let i = 0; i < this.coins.length; i++) {
        const mesh = this.coinMeshes[i];
        if (mesh && !this.coins[i].collected) {
          mesh.rotation.y = this.elapsed * 2.6 + i;
          mesh.position.y = this.coins[i].y + Math.sin(this.elapsed * 3.2 + i) * 0.08;
        }
      }
      const res = collectCoinsInRange(this.physics.x, this.physics.y, this.physics.z, this.coins);
      if (res.newlyPicked > 0) {
        soundSynth.playCoinPickup();
        this.coins.forEach((c, idx) => {
          if (c.collected && this.coinMeshes[idx]) this.coinMeshes[idx].visible = false;
        });
        this.callbacks.onScoreChange?.(res.collectedCount, this.coins.length);
      }
    }

    // AI Companion Rival orbit
    if (this.rivalEnabled && this.rivalGroup) {
      const ang = this.elapsed * 0.85;
      this.rivalGroup.position.set(
        Math.cos(ang) * 4.4,
        Math.abs(Math.sin(this.elapsed * 4.2)) * 0.35,
        Math.sin(ang) * 4.4
      );
      this.rivalGroup.rotation.y = -ang;
    }

    if (this.boundsHelper && this.boundsVisible) {
      this.boundsHelper.update();
    }

    // Dust particle update
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
      } else {
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = p.life * 1.4;
      }
    }

    const effectiveAction: AnimationName =
      this.physics.isMoving || !this.physics.grounded
        ? this.physics.activeAction
        : this.manualActionOverride ?? this.physics.activeAction;

    if (effectiveAction !== prevAction) {
      this.callbacks.onActionChange?.(effectiveAction);
    }

    this.actorRoot.position.set(this.physics.x, this.physics.y, this.physics.z);
    if (this.turntableActive) {
      this.actorRoot.rotation.y += dt * 2.1;
    } else {
      this.actorRoot.rotation.y = this.physics.yaw;
    }

    // Keep calibrated ruler alongside hero
    this.rulerGroup.position.set(this.physics.x, this.physics.y, this.physics.z);

    if (this.mixer) {
      this.playClipByName(effectiveAction);
      this.mixer.update(dt);
      const pulseScale = 1 + this.audioPulse * 0.12;
      this.visualPivot.position.set(0, this.audioPulse * 0.08, 0);
      this.visualPivot.rotation.set(0, 0, 0);
      this.visualPivot.scale.set(
        this.userScale * pulseScale,
        this.userScale * (1 + this.audioPulse * 0.18),
        this.userScale * pulseScale
      );

      // #26 Periodic automatic micro-blink + #27 subtle cursor look-at
      this.blinkTimer -= dt;
      if (this.blinkTimer <= -0.11) this.blinkTimer = 3.2;
      if (this.headBone) {
        this.headBone.scale.y = this.blinkTimer < 0 ? 0.92 : 1.0;
        if (!this.physics.isMoving) {
          this.headBone.rotation.y += this.pointerNorm.x * 0.25;
          this.headBone.rotation.x += this.pointerNorm.y * 0.14;
        }
      }
    } else {
      this.applyProceduralFallback(effectiveAction);
    }

    // #48 Update follower squad companions along breadcrumb history
    if (this.companions.length > 0) {
      const last = this.trailHistory[0];
      if (!last || Math.hypot(last.x - this.physics.x, last.z - this.physics.z) > 0.18) {
        this.trailHistory.unshift({
          x: this.physics.x,
          y: this.physics.y,
          z: this.physics.z,
          yaw: this.physics.yaw,
        });
        if (this.trailHistory.length > 40) this.trailHistory.pop();
      }
      this.companions.forEach((comp, idx) => {
        const sampleIdx = Math.min(this.trailHistory.length - 1, (idx + 1) * 7);
        const target = this.trailHistory[sampleIdx] ?? {
          x: -1.4 * (idx + 1),
          y: 0,
          z: -1.2,
          yaw: 0,
        };
        comp.group.position.lerp(new THREE.Vector3(target.x, target.y, target.z), Math.min(1, dt * 6));
        comp.group.rotation.y = target.yaw;
        comp.mixer?.update(dt);
      });
    }

    // #45 Camera Preset tracking
    _targetCenter.set(this.physics.x, this.physics.y + 0.9 * this.userScale, this.physics.z);
    if (this.cameraPreset === 'follow') {
      const desired = new THREE.Vector3(
        this.physics.x - Math.sin(this.physics.yaw) * 4.8,
        this.physics.y + 2.45,
        this.physics.z - Math.cos(this.physics.yaw) * 4.8
      );
      this.camera.position.lerp(desired, Math.min(1, dt * 5));
    } else if (this.cameraPreset === 'side25d') {
      const desired = new THREE.Vector3(this.physics.x + 7.2, this.physics.y + 1.85, this.physics.z);
      this.camera.position.lerp(desired, Math.min(1, dt * 7));
    } else if (this.cameraPreset === 'topIso') {
      const desired = new THREE.Vector3(this.physics.x + 5.2, this.physics.y + 7.2, this.physics.z + 5.2);
      this.camera.position.lerp(desired, Math.min(1, dt * 6));
    }
    this.controls.target.lerp(_targetCenter, Math.min(1, dt * 8));
    this.controls.update();
  }

  private applyProceduralFallback(action: AnimationName) {
    const t = this.elapsed;
    const p = this.audioPulse * 0.14;
    if (action === 'Walk' || action === 'Run') {
      const freq = action === 'Run' ? 14 : 10;
      this.visualPivot.position.y = Math.abs(Math.sin(t * freq)) * 0.14 + p;
      this.visualPivot.rotation.z = Math.sin(t * freq) * 0.08;
      this.visualPivot.rotation.x = action === 'Run' ? 0.18 : 0.08;
      this.visualPivot.rotation.y = 0;
      this.visualPivot.scale.setScalar(this.userScale);
    } else if (action === 'Jump') {
      this.visualPivot.position.y = 0;
      this.visualPivot.rotation.set(-0.14, 0, 0);
      this.visualPivot.scale.set(
        this.userScale * 0.92,
        this.userScale * 1.12,
        this.userScale * 0.92
      );
    } else if (action === 'Quirky' || action === 'Dance') {
      this.visualPivot.position.y = Math.abs(Math.sin(t * 12)) * 0.22;
      this.visualPivot.rotation.y = t * 8;
      this.visualPivot.rotation.z = Math.sin(t * 14) * 0.22;
      this.visualPivot.scale.setScalar(this.userScale);
    } else {
      this.visualPivot.position.y = Math.sin(t * 2.5) * 0.03 + p;
      this.visualPivot.rotation.set(0, 0, 0);
      this.visualPivot.scale.setScalar(this.userScale);
    }
  }

  private startLoop() {
    const afterDraw = (cb: () => void) => {
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (this.disposed) return;
      const now = performance.now();
      const rawDt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;

      const simDt = this.paused ? 0 : rawDt * this.timeScale;
      if (simDt > 0) {
        this.stepSimulation(simDt);
      }
      this.renderer.render(this.scene, this.camera);

      this.fpsAccum += rawDt;
      this.fpsFrames++;
      if (this.fpsAccum >= 0.45) {
        const fps = Math.round(this.fpsFrames / Math.max(0.001, this.fpsAccum));
        this.callbacks.onTelemetry?.({
          fps,
          drawCalls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          stamina: Math.round(this.dashStamina),
        });
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }

      if (this.isSoftwareGl) {
        afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    this.frameId = requestAnimationFrame(tick);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.clearCurrentModel();
    this.clearCompanions();
    this.envTex.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
