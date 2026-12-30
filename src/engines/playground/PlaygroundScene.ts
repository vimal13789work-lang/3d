import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { AnimationName } from '../../types/model';
import {
  computeBoxNormalization,
  createInitialPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsState,
} from './characterPhysics';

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
}

const _camDir = new THREE.Vector3();
const _targetCenter = new THREE.Vector3();

export class PlaygroundScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private envTex: THREE.Texture;
  private isSoftwareGl: boolean;

  private actorRoot = new THREE.Group();
  private visualPivot = new THREE.Group();
  private currentModel: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private activeClipName: string | null = null;
  private hasRig = false;

  private physics: CharacterPhysicsState = createInitialPhysicsState();
  private keys = new Set<string>();
  private joystick = { x: 0, y: 0 };
  private jumpQueued = false;
  private speed = 4.2;
  private userScale = 1.0;
  private wireframe = false;
  private manualActionOverride: AnimationName | null = null;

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
    this.scene.fog = new THREE.FogExp2(0x0b0d12, 0.032);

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
    this.actorRoot.add(this.visualPivot);
    this.scene.add(this.actorRoot);

    this.bindEvents();
    this.startLoop();
  }

  private setupEnvironment() {
    // 3-point studio lighting: warm key + cool hemisphere fill + rim light
    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.75);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.55);
    keyLight.position.set(5, 9, 6);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.set(512, 512);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 28;
    keyLight.shadow.camera.left = -8;
    keyLight.shadow.camera.right = 8;
    keyLight.shadow.camera.top = 8;
    keyLight.shadow.camera.bottom = -8;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65);
    rimLight.position.set(-5, 4, -6);
    this.scene.add(rimLight);

    // Ground arena floor + grid
    const floorGeo = new THREE.CircleGeometry(28, 48);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x111622,
      roughness: 0.88,
      metalness: 0.08,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.01;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(24, 24, 0xf59e0b, 0x263042);
    grid.position.y = 0.005;
    if (!Array.isArray(grid.material)) {
      grid.material.transparent = true;
      grid.material.opacity = 0.42;
    }
    this.scene.add(grid);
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
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      this.manualActionOverride = null;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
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

    model.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = this.wireframe;
          }
        }
      }
    });

    this.currentModel = model;
    this.visualPivot.add(model);
    this.visualPivot.scale.setScalar(this.userScale);

    // Setup skeletal AnimationMixer if clips exist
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
      if (action !== targetAction) {
        action.fadeOut(0.18);
      }
    }
    targetAction.reset().fadeIn(0.18).play();
    this.activeClipName = resolvedName;
  }

  triggerAction(action: AnimationName) {
    if (action === 'Jump') {
      this.jumpQueued = true;
      this.manualActionOverride = null;
    } else if (action === 'Quirky') {
      this.physics.quirkyTimer = 1.1;
      this.manualActionOverride = 'Quirky';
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

  setSpeed(speed: number) {
    this.speed = speed;
  }

  setScale(scale: number) {
    this.userScale = scale;
    this.visualPivot.scale.setScalar(scale);
  }

  setWireframe(enabled: boolean) {
    this.wireframe = enabled;
    if (!this.currentModel) return;
    this.currentModel.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mats = Array.isArray((child as THREE.Mesh).material)
          ? ((child as THREE.Mesh).material as THREE.Material[])
          : [(child as THREE.Mesh).material];
        for (const m of mats) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = enabled;
          }
        }
      }
    });
  }

  resetPosition() {
    this.physics = createInitialPhysicsState();
    this.actorRoot.position.set(0, 0, 0);
    this.actorRoot.rotation.set(0, 0, 0);
    this.visualPivot.position.set(0, 0, 0);
    this.visualPivot.rotation.set(0, 0, 0);
    this.controls.target.set(0, 0.9, 0);
    this.camera.position.set(0, 3.2, 6.2);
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

    // Camera horizontal yaw
    this.camera.getWorldDirection(_camDir);
    const camYaw = Math.atan2(-_camDir.x, -_camDir.z);

    const prevAction = this.physics.activeAction;
    this.physics = stepCharacterPhysics(
      this.physics,
      {
        forward,
        strafe,
        jumpPressed: this.jumpQueued,
        speed: this.speed,
        arenaBound: 10,
      },
      dt,
      camYaw
    );
    this.jumpQueued = false;

    const effectiveAction: AnimationName =
      this.physics.isMoving || !this.physics.grounded
        ? this.physics.activeAction
        : this.manualActionOverride ?? this.physics.activeAction;

    if (effectiveAction !== prevAction) {
      this.callbacks.onActionChange?.(effectiveAction);
    }

    this.actorRoot.position.set(this.physics.x, this.physics.y, this.physics.z);
    this.actorRoot.rotation.y = this.physics.yaw;

    if (this.mixer) {
      this.playClipByName(effectiveAction);
      this.mixer.update(dt);
      this.visualPivot.position.set(0, 0, 0);
      this.visualPivot.rotation.set(0, 0, 0);
      this.visualPivot.scale.setScalar(this.userScale);
    } else {
      // Procedural motion fallback for static/carved meshes
      this.applyProceduralFallback(effectiveAction);
    }

    // Smooth camera target follow
    _targetCenter.set(this.physics.x, this.physics.y + 0.9 * this.userScale, this.physics.z);
    this.controls.target.lerp(_targetCenter, Math.min(1, dt * 8));
    this.controls.update();
  }

  private applyProceduralFallback(action: AnimationName) {
    const t = this.elapsed;
    if (action === 'Walk') {
      this.visualPivot.position.y = Math.abs(Math.sin(t * 10)) * 0.14;
      this.visualPivot.rotation.z = Math.sin(t * 10) * 0.08;
      this.visualPivot.rotation.x = 0.08;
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
    } else if (action === 'Quirky') {
      this.visualPivot.position.y = Math.abs(Math.sin(t * 12)) * 0.22;
      this.visualPivot.rotation.y = t * 8;
      this.visualPivot.rotation.z = Math.sin(t * 14) * 0.22;
      this.visualPivot.scale.setScalar(this.userScale);
    } else {
      this.visualPivot.position.y = Math.sin(t * 2.5) * 0.03;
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
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;

      this.stepSimulation(dt);
      this.renderer.render(this.scene, this.camera);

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
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.clearCurrentModel();
    this.controls.dispose();
    this.envTex.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
