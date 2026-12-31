import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { AnimationName } from '../../types/model';
import { computeBoxNormalization } from '../playground/characterPhysics';

export type MascotState =
  | 'header-patrol'
  | 'jumping-to-footer'
  | 'footer-idle'
  | 'quirky-react'
  | 'anchor-perched'
  | 'tossed'
  | 'sleeping';

export type MascotBehavior = 'wander' | 'edge' | 'hover' | 'orbit';

export interface MascotOverlayOptions {
  headerSelector: string;
  footerSelector: string;
  anchorSelector?: string;
  respectReducedMotion?: boolean;
  onStateChange?: (state: MascotState) => void;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class MascotOverlay {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private envTex: THREE.Texture;

  private actorRoot = new THREE.Group();
  private visualPivot = new THREE.Group();
  private currentModel: THREE.Object3D | null = null;
  private headBone: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private activeClip: string | null = null;

  // #53 Speech bubble DOM node + #57 invisible pointer hit target for drag-and-toss
  private bubbleEl: HTMLDivElement;
  private hitHandleEl: HTMLDivElement;
  private bubbleTimer = 0;

  private options: MascotOverlayOptions;
  private state: MascotState = 'header-patrol';
  private patrolDir = 1;
  private px = 140;
  private py = 120;
  private vx = 0;
  private vy = 0;
  private dragging = false;
  private dragSamples: Array<{ x: number; y: number; t: number }> = [];
  private jumpProgress = 0;
  private jumpStart = { x: 140, y: 120 };
  private jumpEnd = { x: 140, y: 400 };
  private activeAnchorEl: Element | null = null;
  private quirkyTimer = 0;
  private pointerX = 0;
  private pointerY = 0;
  private reducedMotion: boolean;
  private behavior: MascotBehavior = 'wander';
  private scaleFactor = 1.0;
  private edgeMargin = 56;
  private gazeEnabled = true;
  private idleSeconds = 0;
  private burstParticles: Array<{ mesh: THREE.Mesh; vx: number; vy: number; life: number }> = [];
  private elapsed = 0;
  private lastTime = performance.now();
  private frameId = 0;
  private disposed = false;

  constructor(options: MascotOverlayOptions) {
    this.options = options;
    this.reducedMotion =
      options.respectReducedMotion !== false && prefersReducedMotion();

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

    // #53 Floating speech bubble
    this.bubbleEl = document.createElement('div');
    this.bubbleEl.style.position = 'fixed';
    this.bubbleEl.style.zIndex = '52';
    this.bubbleEl.style.pointerEvents = 'none';
    this.bubbleEl.style.display = 'none';
    this.bubbleEl.style.maxWidth = '210px';
    this.bubbleEl.style.padding = '6px 10px';
    this.bubbleEl.style.borderRadius = '8px';
    this.bubbleEl.style.border = '1px solid rgba(245,158,11,0.55)';
    this.bubbleEl.style.background = '#121620';
    this.bubbleEl.style.color = '#f8fafc';
    this.bubbleEl.style.fontSize = '12px';
    this.bubbleEl.style.fontWeight = '500';
    this.bubbleEl.style.boxShadow = '0 8px 24px rgba(0,0,0,0.45)';
    this.bubbleEl.style.transform = 'translate(-50%, -100%)';
    document.body.appendChild(this.bubbleEl);

    // #57 Drag-and-toss hit area tracking mascot position
    this.hitHandleEl = document.createElement('div');
    this.hitHandleEl.setAttribute('title', 'Drag and toss mascot');
    this.hitHandleEl.style.position = 'fixed';
    this.hitHandleEl.style.width = '64px';
    this.hitHandleEl.style.height = '64px';
    this.hitHandleEl.style.zIndex = '51';
    this.hitHandleEl.style.cursor = 'grab';
    this.hitHandleEl.style.touchAction = 'none';
    this.hitHandleEl.style.transform = 'translate(-50%, -100%)';
    document.body.appendChild(this.hitHandleEl);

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
    window.addEventListener('pointermove', this.onWindowPointerMove, { passive: true });
    this.hitHandleEl.addEventListener('pointerdown', this.onHitPointerDown);
    window.addEventListener('pointermove', this.onHitPointerMove);
    window.addEventListener('pointerup', this.onHitPointerUp);
  }

  private onWindowPointerMove = (e: PointerEvent) => {
    this.pointerX = e.clientX;
    this.pointerY = e.clientY;
  };

  private onHitPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    this.dragging = true;
    this.hitHandleEl.style.cursor = 'grabbing';
    this.dragSamples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
    this.playClip('Jump');
  };

  private onHitPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.px = Math.max(40, Math.min(window.innerWidth - 40, e.clientX));
    this.py = Math.max(60, Math.min(window.innerHeight - 16, e.clientY + 26));
    const now = performance.now();
    this.dragSamples.push({ x: this.px, y: this.py, t: now });
    if (this.dragSamples.length > 6) this.dragSamples.shift();
  };

  private onHitPointerUp = () => {
    if (!this.dragging) return;
    this.dragging = false;
    this.hitHandleEl.style.cursor = 'grab';
    const first = this.dragSamples[0];
    const last = this.dragSamples[this.dragSamples.length - 1];
    const dtSec = first && last ? Math.max(0.02, (last.t - first.t) / 1000) : 0.1;
    if (first && last) {
      this.vx = Math.max(-700, Math.min(700, (last.x - first.x) / dtSec));
      this.vy = Math.max(-850, Math.min(400, (last.y - first.y) / dtSec));
    } else {
      this.vx = 0;
      this.vy = -220;
    }
    this.setState('tossed');
    this.showSpeech('Wheee!', 1400);
  };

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
    if (footerEl) {
      const rect = footerEl.getBoundingClientRect();
      const inFooterZone = rect.top < window.innerHeight * 0.85;
      if (inFooterZone && (this.state === 'header-patrol' || this.state === 'anchor-perched')) {
        this.jumpToElement(footerEl, 'footer-idle');
        return;
      }
      if (!inFooterZone && this.state === 'footer-idle') {
        const headerEl = document.querySelector(this.options.headerSelector);
        if (headerEl) {
          this.jumpToElement(headerEl, 'header-patrol');
          return;
        }
      }
    }

    // #54 Section anchor targets ([data-mascot-anchor])
    const anchorSel = this.options.anchorSelector ?? '[data-mascot-anchor]';
    const anchors = Array.from(document.querySelectorAll(anchorSel));
    for (const el of anchors) {
      const r = el.getBoundingClientRect();
      if (r.top >= 110 && r.top <= window.innerHeight * 0.55) {
        if (this.activeAnchorEl !== el && this.state === 'header-patrol') {
          this.activeAnchorEl = el;
          this.jumpToElement(el, 'anchor-perched');
          const msg = el.getAttribute('data-mascot-say');
          if (msg) this.showSpeech(msg, 2200);
        }
        return;
      }
    }
    if (this.state === 'anchor-perched') {
      const headerEl = document.querySelector(this.options.headerSelector);
      if (headerEl) {
        this.activeAnchorEl = null;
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

  /**
   * #53 Speech Bubble Tooltip Trigger: displays a compact caption above the mascot.
   */
  showSpeech(message: string, durationMs = 2400) {
    if (this.disposed) return;
    this.bubbleEl.textContent = message;
    this.bubbleEl.style.display = 'block';
    this.bubbleTimer = durationMs / 1000;
  }

  setReducedMotion(enabled: boolean) {
    this.reducedMotion = enabled;
  }

  setBehavior(behavior: MascotBehavior) {
    this.behavior = behavior;
    this.idleSeconds = 0;
    if (this.state === 'sleeping') this.setState('header-patrol');
  }

  setMascotScale(scale: number) {
    this.scaleFactor = Math.max(0.6, Math.min(1.8, scale));
    this.visualPivot.scale.setScalar(this.scaleFactor);
  }

  setEdgeMargin(px: number) {
    this.edgeMargin = Math.max(24, Math.min(160, px));
  }

  setGazeTracking(enabled: boolean) {
    this.gazeEnabled = enabled;
  }

  spawnConfettiBurst(x = this.px, y = this.py) {
    const colors = [0xf59e0b, 0x38bdf8, 0x10b981, 0xf43f5e, 0xa855f7];
    const geo = new THREE.SphereGeometry(3.5, 6, 6);
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: colors[i % colors.length],
        transparent: true,
        opacity: 0.95,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, -y + 20, 40);
      this.scene.add(mesh);
      const ang = (i / 12) * Math.PI * 2;
      const spd = 70 + Math.random() * 80;
      this.burstParticles.push({
        mesh,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 40,
        life: 0.7,
      });
    }
  }

  jumpToAnchor(selector: string, speech?: string) {
    this.idleSeconds = 0;
    const el = document.querySelector(selector);
    if (el) {
      this.activeAnchorEl = el;
      el.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth', block: 'center' });
      this.jumpToElement(el, 'anchor-perched');
      if (speech) this.showSpeech(speech, 2600);
    }
  }

  private jumpToElement(targetEl: Element, landingState: MascotState) {
    const r = targetEl.getBoundingClientRect();
    this.jumpStart = { x: this.px, y: this.py };
    const clampedX = Math.max(64, Math.min(window.innerWidth - 64, r.left + r.width * 0.25));
    const clampedY =
      landingState === 'footer-idle'
        ? Math.min(window.innerHeight - 24, Math.max(80, r.top + 8))
        : landingState === 'anchor-perched'
        ? Math.min(window.innerHeight - 40, Math.max(80, r.top + 4))
        : Math.max(72, r.bottom);

    this.jumpEnd = { x: clampedX, y: clampedY };
    if (this.reducedMotion) {
      this.px = clampedX;
      this.py = clampedY;
      this.setState(landingState);
      this.playClip('Idle');
      return;
    }

    this.jumpProgress = 0;
    this.setState(landingState === 'footer-idle' ? 'jumping-to-footer' : landingState);
    this.playClip('Jump');
  }

  triggerButtonReaction(targetEl?: HTMLElement, speech?: string) {
    this.idleSeconds = 0;
    if (targetEl) {
      const r = targetEl.getBoundingClientRect();
      this.px = Math.max(56, Math.min(window.innerWidth - 56, r.left + r.width / 2));
      this.py = Math.max(70, Math.min(window.innerHeight - 20, r.top));
    }
    this.quirkyTimer = this.reducedMotion ? 0.4 : 1.25;
    this.setState('quirky-react');
    this.playClip(this.reducedMotion ? 'Wave' : 'Quirky');
    this.spawnConfettiBurst(this.px, this.py - 18);
    if (speech) this.showSpeech(speech, 2200);
  }

  triggerJumpToFooter() {
    const footer = document.querySelector(this.options.footerSelector);
    if (footer) {
      footer.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth', block: 'center' });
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

    this.headBone = null;
    model.traverse((child) => {
      if (child.name === 'Head') this.headBone = child;
    });

    this.currentModel = model;
    this.visualPivot.add(model);

    this.actions.clear();
    this.activeClip = null;
    if (gltf.animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) {
        this.actions.set(clip.name.toLowerCase(), this.mixer.clipAction(clip));
      }
      this.playClip(this.reducedMotion ? 'Idle' : 'Walk');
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

    if (this.bubbleTimer > 0) {
      this.bubbleTimer = Math.max(0, this.bubbleTimer - dt);
      if (this.bubbleTimer === 0) {
        this.bubbleEl.style.display = 'none';
      }
    }

    if (this.quirkyTimer > 0) {
      this.quirkyTimer = Math.max(0, this.quirkyTimer - dt);
      if (this.quirkyTimer === 0) {
        this.setState('header-patrol');
      }
    }

    const header = document.querySelector(this.options.headerSelector);
    const footer = document.querySelector(this.options.footerSelector);

    if (this.dragging) {
      this.idleSeconds = 0;
      this.actorRoot.rotation.y = Math.sin(this.elapsed * 8) * 0.25;
    } else if (this.state === 'tossed') {
      this.idleSeconds = 0;
      // #57 Projectile toss + gravity bounce
      this.vy += 1250 * dt;
      this.px += this.vx * dt;
      this.py += this.vy * dt;
      this.actorRoot.rotation.y += dt * 7;

      if (this.px < this.edgeMargin || this.px > window.innerWidth - this.edgeMargin) {
        this.vx *= -0.7;
        this.px = Math.max(this.edgeMargin, Math.min(window.innerWidth - this.edgeMargin, this.px));
      }
      const floorY = header ? Math.max(64, header.getBoundingClientRect().bottom) : window.innerHeight - 36;
      if (this.py >= window.innerHeight - 24 || (this.vy > 0 && header && Math.abs(this.py - floorY) < 18)) {
        this.py = Math.min(window.innerHeight - 24, floorY);
        this.vx = 0;
        this.vy = 0;
        this.setState('header-patrol');
      }
    } else if (this.state === 'jumping-to-footer') {
      this.idleSeconds = 0;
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
    } else if (this.state === 'anchor-perched' && this.activeAnchorEl) {
      const r = this.activeAnchorEl.getBoundingClientRect();
      this.px = Math.max(this.edgeMargin, Math.min(window.innerWidth - this.edgeMargin, r.left + r.width * 0.25));
      this.py = Math.min(window.innerHeight - 40, Math.max(80, r.top + 4));
      this.playClip('Idle');
    } else if (this.state === 'footer-idle' && footer) {
      const r = footer.getBoundingClientRect();
      this.py = Math.min(window.innerHeight - 16, Math.max(70, r.top + 8));
      if (!this.reducedMotion) {
        this.px += this.patrolDir * 55 * dt;
        const minX = Math.max(this.edgeMargin, r.left + 40);
        const maxX = Math.min(window.innerWidth - this.edgeMargin, r.right - 40);
        if (this.px >= maxX) {
          this.px = maxX;
          this.patrolDir = -1;
        } else if (this.px <= minX) {
          this.px = minX;
          this.patrolDir = 1;
        }
        this.actorRoot.rotation.y = this.patrolDir > 0 ? Math.PI * 0.42 : -Math.PI * 0.42;
        this.playClip('Walk');
      } else {
        this.playClip('Idle');
      }
    } else if (this.state === 'quirky-react') {
      this.idleSeconds = 0;
      if (!this.reducedMotion) {
        this.actorRoot.rotation.y = this.elapsed * 8;
        this.visualPivot.position.y = Math.abs(Math.sin(this.elapsed * 12)) * 16;
      }
      this.playClip(this.reducedMotion ? 'Wave' : 'Quirky');
    } else if (this.state === 'sleeping') {
      this.actorRoot.rotation.y = 0;
      this.visualPivot.position.y = Math.sin(this.elapsed * 1.4) * 2;
      this.playClip('Sleep');
      this.idleSeconds += dt;
    } else if (header) {
      const r = header.getBoundingClientRect();
      const baseTop = Math.max(60, r.bottom);
      if (this.behavior === 'hover') {
        this.px = Math.max(this.edgeMargin, Math.min(window.innerWidth - this.edgeMargin, r.right - this.edgeMargin));
        this.py = baseTop + Math.sin(this.elapsed * 2.6) * 10;
        this.actorRoot.rotation.y = Math.sin(this.elapsed * 1.4) * 0.3;
        this.playClip('Idle');
        this.idleSeconds += dt;
      } else if (this.behavior === 'orbit') {
        const cx = r.left + r.width * 0.5;
        const rx = Math.max(60, r.width * 0.32);
        this.px = Math.max(this.edgeMargin, Math.min(window.innerWidth - this.edgeMargin, cx + Math.cos(this.elapsed * 1.3) * rx));
        this.py = baseTop + Math.sin(this.elapsed * 2.6) * 14;
        this.actorRoot.rotation.y = Math.sin(this.elapsed * 1.3) > 0 ? Math.PI * 0.4 : -Math.PI * 0.4;
        this.playClip('Run');
        this.idleSeconds = 0;
      } else if (!this.reducedMotion) {
        const speed = this.behavior === 'edge' ? 92 : 68;
        this.py = baseTop;
        this.px += this.patrolDir * speed * dt;
        const minX = Math.max(this.edgeMargin, r.left + 40);
        const maxX = Math.min(window.innerWidth - this.edgeMargin, r.right - 40);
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
        this.idleSeconds += dt * 0.25;
      } else {
        this.py = baseTop;
        this.actorRoot.rotation.y = 0;
        this.playClip('Idle');
        this.idleSeconds += dt;
      }
      if (this.idleSeconds > 18 && this.behavior !== 'orbit') {
        this.setState('sleeping');
        this.showSpeech('Zzz...', 1800);
      }
    }

    // Update confetti burst particles
    for (let i = this.burstParticles.length - 1; i >= 0; i--) {
      const p = this.burstParticles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.burstParticles.splice(i, 1);
      } else {
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y -= p.vy * dt;
        p.vy += 260 * dt;
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, p.life * 1.4);
      }
    }

    // #52 Cursor Head Tracking & Edge Peek tilt toward pointer
    if (this.gazeEnabled && this.headBone && !this.dragging && this.state !== 'quirky-react' && this.state !== 'sleeping') {
      const dx = (this.pointerX - this.px) / Math.max(120, window.innerWidth * 0.5);
      const dy = (this.pointerY - this.py) / Math.max(120, window.innerHeight * 0.5);
      this.headBone.rotation.y = Math.max(-0.45, Math.min(0.45, dx * 0.4));
      this.headBone.rotation.x = Math.max(-0.25, Math.min(0.25, dy * 0.2));
    }

    this.visualPivot.scale.setScalar(this.scaleFactor);
    this.actorRoot.position.set(this.px, -this.py, 0);
    this.hitHandleEl.style.left = `${this.px}px`;
    this.hitHandleEl.style.top = `${this.py}px`;
    if (this.bubbleTimer > 0) {
      this.bubbleEl.style.left = `${Math.max(115, Math.min(window.innerWidth - 115, this.px))}px`;
      this.bubbleEl.style.top = `${Math.max(44, this.py - 60)}px`;
    }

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
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    this.hitHandleEl.removeEventListener('pointerdown', this.onHitPointerDown);
    window.removeEventListener('pointermove', this.onHitPointerMove);
    window.removeEventListener('pointerup', this.onHitPointerUp);
    this.bubbleEl.remove();
    this.hitHandleEl.remove();
    this.envTex.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
