import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { AnimationName } from '../../types/model';
import { computeBoxNormalization } from '../playground/characterPhysics';

export type MascotState = 'header-patrol' | 'jumping-to-footer' | 'footer-idle' | 'quirky-react';

export interface MascotOverlayOptions {
  headerSelector: string;
  footerSelector: string;
  onStateChange?: (state: MascotState) => void;
}

export class MascotOverlay {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private envTex: THREE.Texture;

  private actorRoot = new THREE.Group();
  private visualPivot = new THREE.Group();
  private currentModel: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private activeClip: string | null = null;

  private options: MascotOverlayOptions;
  private state: MascotState = 'header-patrol';
  private patrolDir = 1;
  private px = 140;
  private py = 120;
  private jumpProgress = 0;
  private jumpStart = { x: 140, y: 120 };
  private jumpEnd = { x: 140, y: 400 };
  private quirkyTimer = 0;
  private elapsed = 0;
  private lastTime = performance.now();
  private frameId = 0;
  private disposed = false;

  constructor(options: MascotOverlayOptions) {
    this.options = options;

    this.renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);

    const canvas = this.renderer.domElement;
    canvas.style.position = 'fixed';
    canvas.style.inset = '0';
    canvas.style.width = '100vw';
    canvas.style.height = '100dvh';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '50';
    document.body.appendChild(canvas);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTex;
    pmrem.dispose();

    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera = new THREE.OrthographicCamera(0, w, 0, -h, -500, 500);
    this.camera.position.z = 200;
    this.renderer.setSize(w, h);

    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.9);
    const key = new THREE.DirectionalLight(0xfff1d6, 1.4);
    key.position.set(1, 2, 2);
    this.scene.add(hemi, key);

    this.actorRoot.add(this.visualPivot);
    this.scene.add(this.actorRoot);

    this.bindEvents();
    this.snapToHeader();
    this.startLoop();
  }

  private bindEvents() {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('scroll', this.onScroll, { passive: true });
  }

  private onResize = () => {
    if (this.disposed) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.right = w;
    this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private onScroll = () => {
    const footerEl = document.querySelector(this.options.footerSelector);
    if (!footerEl) return;
    const rect = footerEl.getBoundingClientRect();
    const inFooterZone = rect.top < window.innerHeight * 0.85;

    if (inFooterZone && this.state === 'header-patrol') {
      this.jumpToElement(footerEl, 'footer-idle');
    } else if (!inFooterZone && this.state === 'footer-idle') {
      const headerEl = document.querySelector(this.options.headerSelector);
      if (headerEl) {
        this.jumpToElement(headerEl, 'header-patrol');
      }
    }
  };

  private snapToHeader() {
    const header = document.querySelector(this.options.headerSelector);
    if (header) {
      const r = header.getBoundingClientRect();
      this.px = Math.max(64, Math.min(window.innerWidth - 64, r.left + 120));
      this.py = Math.max(64, r.bottom);
    }
  }

  private setState(next: MascotState) {
    if (this.state !== next) {
      this.state = next;
      this.options.onStateChange?.(next);
    }
  }

  private jumpToElement(targetEl: Element, landingState: MascotState) {
    const r = targetEl.getBoundingClientRect();
    this.jumpStart = { x: this.px, y: this.py };
    const clampedX = Math.max(64, Math.min(window.innerWidth - 64, r.left + r.width * 0.25));
    const clampedY =
      landingState === 'footer-idle'
        ? Math.min(window.innerHeight - 24, Math.max(80, r.top + 8))
        : Math.max(72, r.bottom);

    this.jumpEnd = { x: clampedX, y: clampedY };
    this.jumpProgress = 0;
    this.setState(landingState === 'footer-idle' ? 'jumping-to-footer' : 'header-patrol');
    this.playClip('Jump');
  }

  triggerButtonReaction(targetEl?: HTMLElement) {
    if (targetEl) {
      const r = targetEl.getBoundingClientRect();
      this.px = Math.max(56, Math.min(window.innerWidth - 56, r.left + r.width / 2));
      this.py = Math.max(70, Math.min(window.innerHeight - 20, r.top));
    }
    this.quirkyTimer = 1.25;
    this.setState('quirky-react');
    this.playClip('Quirky');
  }

  triggerJumpToFooter() {
    const footer = document.querySelector(this.options.footerSelector);
    if (footer) {
      footer.scrollIntoView({ behavior: 'smooth', block: 'center' });
      this.jumpToElement(footer, 'footer-idle');
    }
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

    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    if (this.currentModel) {
      this.visualPivot.remove(this.currentModel);
    }

    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const norm = computeBoxNormalization(
      [box.min.x, box.min.y, box.min.z],
      [box.max.x, box.max.y, box.max.z],
      52
    );
    model.scale.setScalar(norm.scale);
    model.position.set(norm.offset[0], norm.offset[1], norm.offset[2]);

    this.currentModel = model;
    this.visualPivot.add(model);

    this.actions.clear();
    this.activeClip = null;
    if (gltf.animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) {
        this.actions.set(clip.name.toLowerCase(), this.mixer.clipAction(clip));
      }
      this.playClip('Walk');
    }
  }

  private playClip(name: AnimationName) {
    if (!this.mixer || this.actions.size === 0) return;
    const key = name.toLowerCase();
    const action = this.actions.get(key) ?? this.actions.values().next().value;
    if (!action) return;
    const clipName = action.getClip().name;
    if (this.activeClip === clipName && action.isRunning()) return;
    for (const a of this.actions.values()) {
      if (a !== action) a.fadeOut(0.15);
    }
    action.reset().fadeIn(0.15).play();
    this.activeClip = clipName;
  }

  private step(dt: number) {
    this.elapsed += dt;

    if (this.quirkyTimer > 0) {
      this.quirkyTimer = Math.max(0, this.quirkyTimer - dt);
      if (this.quirkyTimer === 0) {
        this.setState('header-patrol');
      }
    }

    const header = document.querySelector(this.options.headerSelector);
    const footer = document.querySelector(this.options.footerSelector);

    if (this.state === 'jumping-to-footer') {
      this.jumpProgress = Math.min(1, this.jumpProgress + dt * 1.45);
      const t = this.jumpProgress;
      this.px = this.jumpStart.x + (this.jumpEnd.x - this.jumpStart.x) * t;
      const linearY = this.jumpStart.y + (this.jumpEnd.y - this.jumpStart.y) * t;
      const arc = Math.sin(t * Math.PI) * 140;
      this.py = linearY - arc;
      this.actorRoot.rotation.y = t * Math.PI * 2;
      if (t >= 1) {
        this.setState('footer-idle');
        this.playClip('Idle');
      }
    } else if (this.state === 'footer-idle' && footer) {
      const r = footer.getBoundingClientRect();
      this.py = Math.min(window.innerHeight - 16, Math.max(70, r.top + 8));
      this.px += this.patrolDir * 55 * dt;
      const minX = Math.max(56, r.left + 48);
      const maxX = Math.min(window.innerWidth - 56, r.right - 48);
      if (this.px >= maxX) {
        this.px = maxX;
        this.patrolDir = -1;
      } else if (this.px <= minX) {
        this.px = minX;
        this.patrolDir = 1;
      }
      this.actorRoot.rotation.y = this.patrolDir > 0 ? Math.PI * 0.42 : -Math.PI * 0.42;
      this.playClip('Walk');
    } else if (this.state === 'quirky-react') {
      this.actorRoot.rotation.y = this.elapsed * 8;
      this.visualPivot.position.y = Math.abs(Math.sin(this.elapsed * 12)) * 16;
      this.playClip('Quirky');
    } else if (header) {
      const r = header.getBoundingClientRect();
      this.py = Math.max(60, r.bottom);
      this.px += this.patrolDir * 72 * dt;
      const minX = Math.max(56, r.left + 48);
      const maxX = Math.min(window.innerWidth - 56, r.right - 48);
      if (this.px >= maxX) {
        this.px = maxX;
        this.patrolDir = -1;
      } else if (this.px <= minX) {
        this.px = minX;
        this.patrolDir = 1;
      }
      this.actorRoot.rotation.y = this.patrolDir > 0 ? Math.PI * 0.42 : -Math.PI * 0.42;
      this.visualPivot.position.y = this.mixer ? 0 : Math.abs(Math.sin(this.elapsed * 10)) * 5;
      this.playClip('Walk');
    }

    this.actorRoot.position.set(this.px, -this.py, 0);
    if (this.mixer) {
      this.mixer.update(dt);
    }
  }

  private startLoop() {
    const tick = () => {
      if (this.disposed) return;
      const now = performance.now();
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.step(dt);
      this.renderer.render(this.scene, this.camera);
      this.frameId = requestAnimationFrame(tick);
    };
    this.frameId = requestAnimationFrame(tick);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('scroll', this.onScroll);
    this.envTex.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
