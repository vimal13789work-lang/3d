import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { computeBoxNormalization } from '../engines/playground/characterPhysics';
import { formatBytes } from '../utils/format';

interface MiniModelViewerProps {
  glbBytes: Uint8Array;
  rawGlbBytes?: Uint8Array;
}

export default function MiniModelViewer({ glbBytes, rawGlbBytes }: MiniModelViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inspectRaw, setInspectRaw] = useState(false);

  const activeBytes = inspectRaw && rawGlbBytes ? rawGlbBytes : glbBytes;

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

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = false;
    controls.target.set(0, 0.9, 0);

    let mixer: THREE.AnimationMixer | null = null;
    let modelGroup: THREE.Object3D | null = null;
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
      scene.add(model);
      modelGroup = model;

      if (gltf.animations.length > 0) {
        mixer = new THREE.AnimationMixer(model);
        const idle =
          gltf.animations.find((c) => c.name.toLowerCase() === 'walk') ??
          gltf.animations[0];
        mixer.clipAction(idle).play();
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
      if (modelGroup) modelGroup.rotation.y += dt * 0.65;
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
    };
  }, [activeBytes]);

  return (
    <div className="space-y-1.5">
      <div
        ref={containerRef}
        className="h-44 w-full overflow-hidden rounded-lg border border-slate-800 bg-[#0b0d12]"
      />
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
