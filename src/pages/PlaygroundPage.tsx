import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Film,
  Grid,
  Music,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  OfflineAudioReactivePlayer,
  soundSynth,
} from '../engines/audio/soundSynth';
import {
  recordCanvasTurntableWebm,
  renderEightAngleSpriteSheetPng,
} from '../engines/generator/meshExporters';
import { inspectGlbBytes, optimizeGlbBytes } from '../engines/optimizer/glbOptimizer';
import {
  PlaygroundScene,
  type CameraPreset,
  type LightingPreset,
} from '../engines/playground/PlaygroundScene';
import {
  ALL_ANIMATION_NAMES,
  MAX_MOBILE_GLB_BYTES,
  type AnimationName,
  type ModelRecord,
  type ShaderStyle,
} from '../types/model';
import { formatBytes, triggerBinaryDownload } from '../utils/format';

interface PlaygroundPageProps {
  models: ModelRecord[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
  onSaveModel: (model: ModelRecord) => Promise<void>;
}

type DockTab = 'motions' | 'arena' | 'capture';

export default function PlaygroundPage({
  models,
  selectedModelId,
  onSelectModel,
  onSaveModel,
}: PlaygroundPageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<PlaygroundScene | null>(null);
  const audioPlayerRef = useRef<OfflineAudioReactivePlayer | null>(null);

  const [manualMode, setManualMode] = useState(false);
  const [dockTab, setDockTab] = useState<DockTab>('motions');
  const [speed, setSpeed] = useState(4.2);
  const [scale, setScale] = useState(1.0);
  const [wireframe, setWireframe] = useState(false);
  const [shaderStyle, setShaderStyle] = useState<ShaderStyle>('pbr');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('orbit');
  const [lightingPreset, setLightingPreset] = useState<LightingPreset>('dark');
  const [obstaclesOn, setObstaclesOn] = useState(true);
  const [rulerOn, setRulerOn] = useState(false);
  const [squadOn, setSquadOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [recordingWebm, setRecordingWebm] = useState(false);
  const [coinScore, setCoinScore] = useState({ collected: 0, total: 6 });
  const [activeAction, setActiveAction] = useState<AnimationName>('Idle');
  const [modelMeta, setModelMeta] = useState<{ animations: string[]; hasRig: boolean }>({
    animations: [],
    hasRig: false,
  });
  const [contextLost, setContextLost] = useState(false);
  const [dragOver, setDragOver] = useState(false);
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
      onScoreChange: (collected, total) => setCoinScore({ collected, total }),
    });
    sceneRef.current = engine;

    const audioPlayer = new OfflineAudioReactivePlayer();
    audioPlayerRef.current = audioPlayer;
    let audioRaf = 0;
    const pollAudio = () => {
      engine.setAudioPulse(audioPlayer.sampleLevel());
      audioRaf = requestAnimationFrame(pollAudio);
    };
    audioRaf = requestAnimationFrame(pollAudio);

    return () => {
      cancelAnimationFrame(audioRaf);
      audioPlayer.stop();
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

  useEffect(() => {
    sceneRef.current?.setShaderStyle(shaderStyle);
  }, [shaderStyle]);

  useEffect(() => {
    sceneRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset]);

  useEffect(() => {
    sceneRef.current?.setLightingPreset(lightingPreset);
  }, [lightingPreset]);

  useEffect(() => {
    sceneRef.current?.setObstaclesEnabled(obstaclesOn);
  }, [obstaclesOn]);

  useEffect(() => {
    sceneRef.current?.setRulerVisible(rulerOn);
  }, [rulerOn]);

  useEffect(() => {
    if (!sceneRef.current) return;
    if (!squadOn) {
      void sceneRef.current.setCompanionGlbList([]);
      return;
    }
    const others = models
      .filter((m) => m.id !== activeModel?.id)
      .slice(0, 2)
      .map((m) => m.glbBytes);
    const list =
      others.length > 0 ? others : activeModel ? [activeModel.glbBytes] : [];
    void sceneRef.current.setCompanionGlbList(list);
  }, [squadOn, activeModel?.id, models]);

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

  const handleCaptureSticker = async () => {
    if (!sceneRef.current) return;
    const png = await sceneRef.current.captureTransparentStickerPng();
    const safe = (activeModel?.name ?? 'character').replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBinaryDownload(png, `${safe}-sticker-2x.png`, 'image/png');
  };

  const handleCaptureTurntable = async () => {
    if (!sceneRef.current || recordingWebm) return;
    setRecordingWebm(true);
    sceneRef.current.setTurntableSpin(true);
    try {
      const webm = await recordCanvasTurntableWebm(sceneRef.current.getCanvas(), 2600);
      const safe = (activeModel?.name ?? 'character').replace(/[^a-zA-Z0-9_-]/g, '_');
      triggerBinaryDownload(webm, `${safe}-turntable.webm`, 'video/webm');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Video capture unavailable');
    } finally {
      sceneRef.current?.setTurntableSpin(false);
      setRecordingWebm(false);
    }
  };

  const handleExportSprites = async () => {
    if (!activeModel) return;
    const png = await renderEightAngleSpriteSheetPng(activeModel.glbBytes, 128);
    const safe = activeModel.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBinaryDownload(png, `${safe}-8angle-sprites.png`, 'image/png');
  };

  const handleAudioDrop = async (file: File) => {
    if (!audioPlayerRef.current) return;
    try {
      await audioPlayerRef.current.startFile(file);
      setAudioPlaying(true);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not decode audio track');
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
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const f = e.dataTransfer.files?.[0];
        if (!f) return;
        if (f.name.toLowerCase().endsWith('.glb')) {
          void handleLocalGlbUpload(f);
        } else if (f.type.startsWith('audio/') || /\.(mp3|wav|ogg)$/i.test(f.name)) {
          void handleAudioDrop(f);
        } else {
          setUploadError('Drop a .glb model or audio track to preview.');
        }
      }}
      className="relative h-[calc(100dvh-65px)] w-full overflow-hidden bg-[#0b0d12]"
    >
      <div ref={mountRef} className="h-full w-full" />

      {dragOver && (
        <div className="pointer-events-none absolute inset-4 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-amber-400 bg-[#0b0d12]/75 text-sm font-medium text-amber-300">
          Drop .GLB to load &amp; compress, or drop Audio to dance
        </div>
      )}

      {/* Top minimal HUD */}
      <div className="pointer-events-none absolute left-4 right-4 top-4 z-10 flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto rounded-lg border border-slate-800 bg-[#121620]/90 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-semibold text-white">
              {activeModel ? activeModel.name : 'No model loaded'}
            </span>
            {activeModel && (
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {formatBytes(activeModel.optimizedBytes)} ·{' '}
                {modelMeta.hasRig ? `Rigged (${modelMeta.animations.length})` : 'Procedural'}
              </span>
            )}
            {obstaclesOn && (
              <span className="font-mono text-xs font-semibold text-amber-400 tabular-nums">
                Coins {coinScore.collected}/{coinScore.total}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            WASD move · Space jump/double-jump · Shift dash · Gamepad ready
          </p>
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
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

          <button
            type="button"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              soundSynth.setMuted(next);
            }}
            title={muted ? 'Unmute sound FX' : 'Mute sound FX'}
            className="rounded-lg border border-slate-700 bg-[#121620] p-2 text-slate-200 hover:border-amber-500/70"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5 text-slate-400" /> : <Volume2 className="h-3.5 w-3.5 text-amber-400" />}
          </button>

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

          <button
            type="button"
            aria-pressed={manualMode}
            onClick={() => setManualMode((m) => !m)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              manualMode
                ? 'border-amber-500 bg-amber-500 text-slate-950 hover:bg-amber-400'
                : 'border-slate-700 bg-[#121620] text-slate-200 hover:border-amber-500/70'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{manualMode ? 'Manual Mode (On)' : 'Manual Mode'}</span>
          </button>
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

      {/* Touch Joystick + Jump/Dash buttons */}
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
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => sceneRef.current?.triggerJump()}
            className="h-12 w-14 rounded-full border border-amber-500/60 bg-amber-500/20 text-xs font-semibold text-amber-300 active:bg-amber-500 active:text-slate-950"
          >
            Jump
          </button>
          <button
            type="button"
            onClick={() => sceneRef.current?.triggerDash()}
            className="h-10 w-14 rounded-full border border-sky-500/60 bg-sky-500/20 text-[11px] font-semibold text-sky-300 active:bg-sky-500 active:text-slate-950"
          >
            Dash
          </button>
        </div>
      </div>

      {/* Tabbed Manual Mode Studio Dock */}
      {manualMode && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-10 flex w-[min(960px,95vw)] -translate-x-1/2 flex-col items-center">
          <div className="pointer-events-auto w-full rounded-xl border border-slate-800 bg-[#121620]/95 px-4 py-3">
            <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2">
              <div className="flex items-center gap-2 text-xs font-medium">
                {(['motions', 'arena', 'capture'] as DockTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setDockTab(tab)}
                    className={`rounded-md px-3 py-1 capitalize transition-colors ${
                      dockTab === tab
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tab === 'motions'
                      ? 'Motions & Shader'
                      : tab === 'arena'
                      ? 'Camera, Arena & Squad'
                      : 'Capture & Audio'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSpeed(4.2);
                  setScale(1.0);
                  setWireframe(false);
                  setShaderStyle('pbr');
                  setCameraPreset('orbit');
                  setLightingPreset('dark');
                  sceneRef.current?.resetPosition();
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#0b0d12] px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            </div>

            {dockTab === 'motions' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1">
                  {ALL_ANIMATION_NAMES.map((act) => (
                    <button
                      key={act}
                      type="button"
                      onClick={() => {
                        setActiveAction(act);
                        sceneRef.current?.triggerAction(act);
                      }}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        activeAction === act
                          ? 'bg-amber-500 text-slate-950'
                          : 'border border-slate-700 bg-[#0b0d12] text-slate-300 hover:text-white'
                      }`}
                    >
                      {act}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
                  <label className="flex items-center gap-1.5">
                    <span>Speed</span>
                    <input
                      type="range"
                      min={1.5}
                      max={9}
                      step={0.5}
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                      className="w-16 accent-amber-500"
                    />
                    <span className="w-7 font-mono tabular-nums">{speed.toFixed(1)}</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span>Scale</span>
                    <input
                      type="range"
                      min={0.5}
                      max={2.0}
                      step={0.1}
                      value={scale}
                      onChange={(e) => setScale(Number(e.target.value))}
                      className="w-16 accent-amber-500"
                    />
                    <span className="w-7 font-mono tabular-nums">{scale.toFixed(1)}x</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShaderStyle((s) => (s === 'pbr' ? 'toon' : 'pbr'))}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      shaderStyle === 'toon'
                        ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    {shaderStyle === 'toon' ? 'Toon On' : 'Cel/Toon'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWireframe((w) => !w)}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      wireframe
                        ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    Wireframe
                  </button>
                </div>
              </div>
            )}

            {dockTab === 'arena' && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-400">Camera:</span>
                  {(
                    [
                      ['orbit', 'Orbit'],
                      ['follow', '3rd-Person'],
                      ['side25d', '2.5D Side'],
                      ['topIso', 'Top Iso'],
                    ] as Array<[CameraPreset, string]>
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setCameraPreset(val)}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                        cameraPreset === val
                          ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                          : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-400">Lighting:</span>
                  {(['dark', 'daylight', 'neon'] as LightingPreset[]).map((lit) => (
                    <button
                      key={lit}
                      type="button"
                      onClick={() => setLightingPreset(lit)}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium capitalize ${
                        lightingPreset === lit
                          ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                          : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                      }`}
                    >
                      {lit}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setObstaclesOn((v) => !v)}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      obstaclesOn
                        ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    Obstacles &amp; Coins
                  </button>
                  <button
                    type="button"
                    onClick={() => setRulerOn((v) => !v)}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      rulerOn
                        ? 'border-sky-500 bg-sky-500/20 text-sky-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    1.6m Ruler
                  </button>
                  <button
                    type="button"
                    onClick={() => setSquadOn((v) => !v)}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      squadOn
                        ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                        : 'border-slate-700 bg-[#0b0d12] text-slate-300'
                    }`}
                  >
                    Follower Squad
                  </button>
                </div>
              </div>
            )}

            {dockTab === 'capture' && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCaptureSticker()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1.5 font-medium text-slate-200 hover:border-amber-500/70"
                  >
                    <Camera className="h-3.5 w-3.5 text-amber-400" />
                    <span>2× Sticker PNG</span>
                  </button>
                  <button
                    type="button"
                    disabled={recordingWebm}
                    onClick={() => void handleCaptureTurntable()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1.5 font-medium text-slate-200 hover:border-amber-500/70 disabled:opacity-50"
                  >
                    <Film className="h-3.5 w-3.5 text-sky-400" />
                    <span>{recordingWebm ? 'Recording 360°...' : '360° WebM Video'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportSprites()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1.5 font-medium text-slate-200 hover:border-amber-500/70"
                  >
                    <Grid className="h-3.5 w-3.5 text-emerald-400" />
                    <span>8-Angle Sprite Sheet</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-[#0b0d12] px-3 py-1.5 font-medium text-slate-200 hover:border-amber-500/70">
                    <Music className="h-3.5 w-3.5 text-amber-400" />
                    <span>{audioPlaying ? 'Switch Audio Track' : 'Audio-Reactive Bounce'}</span>
                    <input
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleAudioDrop(f);
                      }}
                    />
                  </label>
                  {audioPlaying && (
                    <button
                      type="button"
                      onClick={() => {
                        audioPlayerRef.current?.stop();
                        setAudioPlaying(false);
                      }}
                      className="rounded-md border border-rose-500/50 px-2.5 py-1.5 text-rose-300"
                    >
                      Stop Audio
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
