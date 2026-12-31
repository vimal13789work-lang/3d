import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { computeBoxNormalization } from '../engines/playground/characterPhysics';
import { formatBytes } from '../utils/format';

type CameraSnap = 'spin' | 'front' | 'back' | 'left' | 'right';

interface MiniModelViewerProps {
  glbBytes: Uint8Array;
  rawGlbBytes?: Uint8Array;
}

export default function MiniModelViewer({ glbBytes, rawGlbBytes }: MiniModelViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelGroupRef = useRef<THREE.Object3D | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionsRef = useRef<Map<string, THREE.AnimationAction>>(new Map());
  const activeSnapRef = useRef<CameraSnap>('spin');

  const [inspectRaw, setInspectRaw] = useState(false);
  const [activeSnap, setActiveSnap] = useState<CameraSnap>('spin');
  const [wireframe, setWireframe] = useState(false);
  const [clipNames, setClipNames] = useState<string[]>([]);
  const [activeClip, setActiveClip] = useState<string>('Walk');

  const activeBytes = inspectRaw && rawGlbBytes ? rawGlbBytes : glbBytes;

  const snapCameraTo = (snap: CameraSnap) => {
    setActiveSnap(snap);
    activeSnapRef.current = snap;
    const cam = cameraRef.current;
    const ctrls = controlsRef.current;
    const model = modelGroupRef.current;
    if (!cam || !ctrls) return;

    if (model) model.rotation.y = 0;
    ctrls.target.set(0, 0.9, 0);

    if (snap === 'front') cam.position.set(0, 0.95, 3.35);
    else if (snap === 'back') cam.position.set(0, 0.95, -3.35);
    else if (snap === 'left') cam.position.set(-3.35, 0.95, 0);
    else if (snap === 'right') cam.position.set(3.35, 0.95, 0);
    else cam.position.set(0, 1.3, 3.6);

    ctrls.update();
  };

  useEffect(() => {
    if (!modelGroupRef.current) return;
    modelGroupRef.current.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mats = Array.isArray((obj as THREE.Mesh).material)
          ? ((obj as THREE.Mesh).material as THREE.Material[])
          : [(obj as THREE.Mesh).material];
        for (const m of mats) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });
  }, [wireframe]);

  const handleSelectClip = (clipName: string) => {
    setActiveClip(clipName);
    const map = actionsRef.current;
    const nextAction = map.get(clipName);
    if (!nextAction) return;
    for (const act of map.values()) {
      if (act !== nextAction) act.fadeOut(0.15);
    }
    nextAction.reset().fadeIn(0.15).play();
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let frameId = 0;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(
      Math.max(1, container.clientWidth),
      Math.max(1, container.clientHeight)
    );
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 0.85);
    const key = new THREE.DirectionalLight(0xfff1d6, 1.4);
    key.position.set(3, 5, 4);
    scene.add(hemi, key);

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      50
    );
    camera.position.set(0, 1.3, 3.6);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = false;
    controls.target.set(0, 0.9, 0);
    controlsRef.current = controls;

    let mixer: THREE.AnimationMixer | null = null;
    const clock = new THREE.Clock();

    void (async () => {
      await MeshoptDecoder.ready;
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const copy = activeBytes.buffer.slice(
        activeBytes.byteOffset,
        activeBytes.byteOffset + activeBytes.byteLength
      ) as ArrayBuffer;
      const gltf = await loader.parseAsync(copy, '');
      if (disposed) return;

      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const norm = computeBoxNormalization(
        [box.min.x, box.min.y, box.min.z],
        [box.max.x, box.max.y, box.max.z],
        1.75
      );
      model.scale.setScalar(norm.scale);
      model.position.set(norm.offset[0], norm.offset[1], norm.offset[2]);
      if (wireframe) {
        model.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            const m = (o as THREE.Mesh).material;
            if (m && 'wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = true;
          }
        });
      }
      scene.add(model);
      modelGroupRef.current = model;

      actionsRef.current.clear();
      if (gltf.animations.length > 0) {
        mixer = new THREE.AnimationMixer(model);
        mixerRef.current = mixer;
        const names = gltf.animations.map((c) => c.name);
        setClipNames(names);
        for (const clip of gltf.animations) {
          actionsRef.current.set(clip.name, mixer.clipAction(clip));
        }
        const preferred =
          gltf.animations.find((c) => c.name.toLowerCase() === 'walk') ??
          gltf.animations[0];
        setActiveClip(preferred.name);
        actionsRef.current.get(preferred.name)?.play();
      } else {
        setClipNames([]);
        mixerRef.current = null;
      }
    })();

    const onResize = () => {
      if (disposed) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    const tick = () => {
      if (disposed) return;
      const dt = Math.min(0.05, clock.getDelta());
      if (mixer) mixer.update(dt);
      if (modelGroupRef.current && activeSnapRef.current === 'spin') {
        modelGroupRef.current.rotation.y += dt * 0.65;
      }
      controls.update();
      renderer.render(scene, camera);
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      envTex.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      cameraRef.current = null;
      controlsRef.current = null;
      modelGroupRef.current = null;
      mixerRef.current = null;
      actionsRef.current.clear();
    };
  }, [activeBytes]);

  return (
    <div className="space-y-1.5">
      <div
        ref={containerRef}
        className="h-44 w-full overflow-hidden rounded-lg border border-slate-800 bg-[#0b0d12]"
      />
      <div className="flex items-center justify-between gap-1">
        {(
          [
            { id: 'front', label: 'Front' },
            { id: 'back', label: 'Back' },
            { id: 'left', label: 'Left' },
            { id: 'right', label: 'Right' },
            { id: 'spin', label: 'Spin' },
          ] as Array<{ id: CameraSnap; label: string }>
        ).map((btn) => (
          <button
            key={btn.id}
            type="button"
            onClick={() => snapCameraTo(btn.id)}
            className={`flex-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              activeSnap === btn.id
                ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                : 'border-slate-800 bg-[#0b0d12] text-slate-400 hover:border-slate-600 hover:text-slate-200'
            }`}
          >
            {btn.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setWireframe((w) => !w)}
          className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
            wireframe
              ? 'border-sky-500 bg-sky-500/20 text-sky-300'
              : 'border-slate-800 bg-[#0b0d12] text-slate-400 hover:border-slate-600'
          }`}
        >
          Wire
        </button>
      </div>
      {clipNames.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>Pose Clip:</span>
          <select
            value={activeClip}
            onChange={(e) => handleSelectClip(e.target.value)}
            className="flex-1 rounded border border-slate-800 bg-[#0b0d12] px-2 py-0.5 text-[11px] text-slate-200 focus:border-amber-500 focus:outline-none"
          >
            {clipNames.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      )}
      {rawGlbBytes && rawGlbBytes.byteLength !== glbBytes.byteLength && (
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>
            Viewing:{' '}
            <strong className={inspectRaw ? 'text-amber-400' : 'text-emerald-400'}>
              {inspectRaw ? `Raw (${formatBytes(rawGlbBytes.byteLength)})` : `Optimized (${formatBytes(glbBytes.byteLength)})`}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => setInspectRaw((v) => !v)}
            className="rounded border border-slate-700 bg-[#0b0d12] px-2 py-0.5 text-[10px] font-medium text-slate-200 hover:border-amber-500/70"
          >
            {inspectRaw ? 'Show Optimized' : 'Compare Raw'}
          </button>
        </div>
      )}
    </div>
  );
}
