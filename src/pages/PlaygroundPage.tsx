import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw, Upload } from 'lucide-react';
import { inspectGlbBytes, optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import { PlaygroundScene } from '../engines/playground/PlaygroundScene';
import {
  MAX_MOBILE_GLB_BYTES,
  type AnimationName,
  type ModelRecord,
} from '../types/model';
import { formatBytes } from '../utils/format';

interface PlaygroundPageProps {
  models: ModelRecord[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
  onSaveModel: (model: ModelRecord) => Promise<void>;
}

const ANIM_ACTIONS: AnimationName[] = ['Idle', 'Walk', 'Jump', 'Quirky'];

export default function PlaygroundPage({
  models,
  selectedModelId,
  onSelectModel,
  onSaveModel,
}: PlaygroundPageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<PlaygroundScene | null>(null);

  const [dockOpen, setDockOpen] = useState(true);
  const [speed, setSpeed] = useState(4.2);
  const [scale, setScale] = useState(1.0);
  const [wireframe, setWireframe] = useState(false);
  const [activeAction, setActiveAction] = useState<AnimationName>('Idle');
  const [modelMeta, setModelMeta] = useState<{ animations: string[]; hasRig: boolean }>({
    animations: [],
    hasRig: false,
  });
  const [contextLost, setContextLost] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [joyOffset, setJoyOffset] = useState({ x: 0, y: 0 });
  const joyActiveRef = useRef<{ active: boolean; cx: number; cy: number }>({
    active: false,
    cx: 0,
    cy: 0,
  });

  const activeModel =
    models.find((m) => m.id === selectedModelId) ?? models[0] ?? null;

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const engine = new PlaygroundScene(el, {
      onActionChange: setActiveAction,
      onModelMeta: setModelMeta,
      onContextLost: setContextLost,
    });
    sceneRef.current = engine;

    return () => {
      engine.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!activeModel || !sceneRef.current) return;
    void sceneRef.current.loadGlbBytes(activeModel.glbBytes);
  }, [activeModel?.id, activeModel?.glbBytes]);

  useEffect(() => {
    sceneRef.current?.setSpeed(speed);
  }, [speed]);

  useEffect(() => {
    sceneRef.current?.setScale(scale);
  }, [scale]);

  useEffect(() => {
    sceneRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  const handleLocalGlbUpload = async (file: File) => {
    setUploadError(null);
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      const info = await inspectGlbBytes(raw);
      const { glbBytes, stats } = await optimizeGlbBytes(raw, {
        targetMaxBytes: MAX_MOBILE_GLB_BYTES,
      });

      const rec: ModelRecord = {
        id: `local-${Date.now()}`,
        name: file.name.replace(/\.glb$/i, ''),
        mode: 'uploaded',
        createdAt: Date.now(),
        rawBytes: stats.rawBytes,
        optimizedBytes: stats.optimizedBytes,
        rawTriangles: stats.rawTriangles,
        optimizedTriangles: stats.optimizedTriangles,
        hasSkeleton: info.hasSkeleton,
        animations: info.animations,
        glbBytes,
      };
      await onSaveModel(rec);
      onSelectModel(rec.id);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to load .glb file');
    }
  };

  const handleJoyDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    joyActiveRef.current = {
      active: true,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
    };
    updateJoy(e.clientX, e.clientY);
  };

  const updateJoy = (clientX: number, clientY: number) => {
    const maxR = 32;
    const dx = clientX - joyActiveRef.current.cx;
    const dy = clientY - joyActiveRef.current.cy;
    const dist = Math.hypot(dx, dy);
    const clamped = dist > maxR ? maxR / dist : 1;
    const nx = dx * clamped;
    const ny = dy * clamped;
    setJoyOffset({ x: nx, y: ny });
    sceneRef.current?.setJoystick(nx / maxR, -ny / maxR);
  };

  const handleJoyUp = () => {
    joyActiveRef.current.active = false;
    setJoyOffset({ x: 0, y: 0 });
    sceneRef.current?.setJoystick(0, 0);
  };

  return (
    <div className="relative h-[calc(100dvh-65px)] w-full overflow-hidden bg-[#0b0d12]">
      <div ref={mountRef} className="h-full w-full" />

      {/* Top minimal viewport title & controls hint */}
      <div className="pointer-events-none absolute left-4 right-4 top-4 z-10 flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto rounded-lg border border-slate-800 bg-[#121620]/90 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-white">
              {activeModel ? activeModel.name : 'No model loaded'}
            </span>
            {activeModel && (
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {formatBytes(activeModel.optimizedBytes)} ·{' '}
                {modelMeta.hasRig ? 'Rigged' : 'Procedural motion'}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            WASD or Arrows to move · Space to jump · Drag canvas to orbit
          </p>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          <select
            value={activeModel?.id ?? ''}
            onChange={(e) => onSelectModel(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({formatBytes(m.optimizedBytes)})
              </option>
            ))}
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0">
            <Upload className="h-3.5 w-3.5" />
            <span>Load .GLB</span>
            <input
              type="file"
              accept=".glb"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleLocalGlbUpload(f);
              }}
            />
          </label>
        </div>
      </div>

      {uploadError && (
        <div className="absolute left-1/2 top-20 z-20 -translate-x-1/2 rounded-lg border border-rose-500/40 bg-rose-950/90 px-4 py-2 text-xs text-rose-200">
          {uploadError}
        </div>
      )}

      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0b0d12]/90 text-sm text-slate-300">
          WebGL context lost. Waiting for GPU recovery...
        </div>
      )}

      {/* Touch Joystick + Jump button for mobile/touch screens */}
      <div className="absolute bottom-28 left-4 z-10 flex items-center gap-3 md:hidden">
        <div
          onPointerDown={handleJoyDown}
          onPointerMove={(e) => {
            if (joyActiveRef.current.active) updateJoy(e.clientX, e.clientY);
          }}
          onPointerUp={handleJoyUp}
          onPointerCancel={handleJoyUp}
          className="relative flex h-24 w-24 touch-none items-center justify-center rounded-full border border-slate-700 bg-[#121620]/85"
        >
          <div
            style={{ transform: `translate(${joyOffset.x}px, ${joyOffset.y}px)` }}
            className="h-10 w-10 rounded-full bg-amber-500/90"
          />
        </div>
        <button
          type="button"
          onClick={() => sceneRef.current?.triggerJump()}
          className="h-14 w-14 rounded-full border border-amber-500/60 bg-amber-500/20 text-xs font-semibold text-amber-300 active:bg-amber-500 active:text-slate-950"
        >
          Jump
        </button>
      </div>

      {/* Collapsible unified bottom control dock */}
      <div className="pointer-events-none absolute bottom-4 left-1/2 z-10 flex w-[min(900px,94vw)] -translate-x-1/2 flex-col items-center">
        <button
          type="button"
          onClick={() => setDockOpen((o) => !o)}
          className="pointer-events-auto mb-1.5 inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#121620]/95 px-3 py-1 text-xs font-medium text-slate-300 hover:text-white"
        >
          {dockOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          <span>{dockOpen ? 'Hide Controls' : 'Show Controls'}</span>
        </button>

        {dockOpen && (
          <div className="pointer-events-auto flex w-full flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-[#121620]/95 px-4 py-3">
            <div className="flex items-center gap-1.5">
              {ANIM_ACTIONS.map((act) => (
                <button
                  key={act}
                  type="button"
                  onClick={() => {
                    setActiveAction(act);
                    sceneRef.current?.triggerAction(act);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    activeAction === act
                      ? 'bg-amber-500 text-slate-950'
                      : 'border border-slate-700 bg-[#0b0d12] text-slate-300 hover:text-white'
                  }`}
                >
                  {act}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <span>Speed</span>
                <input
                  type="range"
                  min={1.5}
                  max={9}
                  step={0.5}
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="w-20 accent-amber-500"
                />
                <span className="w-7 font-mono tabular-nums">{speed.toFixed(1)}</span>
              </label>

              <label className="flex items-center gap-2">
                <span>Scale</span>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.1}
                  value={scale}
                  onChange={(e) => setScale(Number(e.target.value))}
                  className="w-20 accent-amber-500"
                />
                <span className="w-7 font-mono tabular-nums">{scale.toFixed(1)}x</span>
              </label>

              <button
                type="button"
                onClick={() => setWireframe((w) => !w)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  wireframe
                    ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                    : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                }`}
              >
                Wireframe
              </button>

              <button
                type="button"
                onClick={() => sceneRef.current?.resetPosition()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
