import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  MessageSquare,
  SlidersHorizontal,
  Sun,
  Moon,
} from 'lucide-react';
import {
  MascotOverlay,
  type MascotBehavior,
  type MascotState,
} from '../engines/mascot/MascotOverlay';
import {
  buildOfflineEmbedSnippet,
  buildReactMascotSnippet,
  buildStandaloneMascotHtml,
  buildVueMascotSnippet,
  buildWebComponentSnippet,
} from '../engines/mascot/embedGenerator';
import type { ModelRecord } from '../types/model';
import { formatBytes, triggerTextDownload } from '../utils/format';

interface MascotDemoPageProps {
  models: ModelRecord[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
}

const STATE_LABELS: Record<MascotState, string> = {
  'header-patrol': 'Patrolling demo header',
  'jumping-to-footer': 'Leaping to footer',
  'footer-idle': 'Resting on footer',
  'quirky-react': 'Performing quirky reaction',
  'anchor-perched': 'Perched on page section',
  tossed: 'Thrown across viewport',
  sleeping: 'Napping idle (Zzz)',
};

type SnippetKind = 'js' | 'webcomponent' | 'react' | 'vue';

export default function MascotDemoPage({
  models,
  selectedModelId,
  onSelectModel,
}: MascotDemoPageProps) {
  const overlayRef = useRef<MascotOverlay | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [mascotState, setMascotState] = useState<MascotState>('header-patrol');
  const [snippetKind, setSnippetKind] = useState<SnippetKind>('js');
  const [speechText, setSpeechText] = useState('Welcome to 3D-Labs!');
  const [speechQueue, setSpeechQueue] = useState<string[]>([
    'Try grabbing & tossing me!',
    '100% offline WebGL widget',
    'Works in React, Vue & HTML!',
  ]);
  const [behavior, setBehavior] = useState<MascotBehavior>('wander');
  const [mascotScale, setMascotScale] = useState(1.0);
  const [edgeMargin, setEdgeMargin] = useState(56);
  const [gazeEnabled, setGazeEnabled] = useState(true);
  const [hostTheme, setHostTheme] = useState<'dark' | 'light'>('dark');
  const [reducedMotion, setReducedMotion] = useState(false);
  const [copied, setCopied] = useState(false);
  const [clickCount, setClickCount] = useState(0);

  const activeModel =
    models.find((m) => m.id === selectedModelId) ?? models[0] ?? null;

  useEffect(() => {
    const overlay = new MascotOverlay({
      headerSelector: '#demo-site-header',
      footerSelector: '#demo-site-footer',
      anchorSelector: '[data-mascot-anchor]',
      onStateChange: setMascotState,
    });
    overlayRef.current = overlay;

    return () => {
      overlay.dispose();
      overlayRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!activeModel || !overlayRef.current) return;
    void overlayRef.current.loadGlbBytes(activeModel.glbBytes);
  }, [activeModel?.id, activeModel?.glbBytes]);

  useEffect(() => {
    overlayRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    overlayRef.current?.setBehavior(behavior);
  }, [behavior]);

  useEffect(() => {
    overlayRef.current?.setMascotScale(mascotScale);
  }, [mascotScale]);

  useEffect(() => {
    overlayRef.current?.setEdgeMargin(edgeMargin);
  }, [edgeMargin]);

  useEffect(() => {
    overlayRef.current?.setGazeTracking(gazeEnabled);
  }, [gazeEnabled]);

  const modelFile = `${activeModel?.name ?? 'mascot'}.glb`;
  const snippet =
    snippetKind === 'webcomponent'
      ? buildWebComponentSnippet(modelFile)
      : snippetKind === 'react'
      ? buildReactMascotSnippet(modelFile)
      : snippetKind === 'vue'
      ? buildVueMascotSnippet(modelFile)
      : buildOfflineEmbedSnippet(modelFile);

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const handleReactClick = (e: React.MouseEvent<HTMLButtonElement>, msg?: string) => {
    setClickCount((c) => c + 1);
    overlayRef.current?.triggerButtonReaction(e.currentTarget, msg);
  };

  const isLight = hostTheme === 'light';

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-[#121620] p-4">
        <div>
          <h1 className="text-lg font-semibold text-white">
            Website Mascot Overlay Sandbox
          </h1>
          <p className="text-xs text-slate-400">
            Status: <span className="text-amber-400">{STATE_LABELS[mascotState]}</span> · Grab &amp; toss the mascot or scroll down to trigger section &amp; footer jumps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeModel?.id ?? ''}
            onChange={(e) => onSelectModel(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({formatBytes(m.optimizedBytes)})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setHostTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70"
            title="Toggle host website dark/light theme"
          >
            {isLight ? <Moon className="h-3.5 w-3.5 text-sky-400" /> : <Sun className="h-3.5 w-3.5 text-amber-400" />}
            <span>{isLight ? 'Light Host' : 'Dark Host'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopySnippet()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0d12] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Snippet Copied' : 'Copy Embed Snippet'}</span>
          </button>

          {activeModel && (
            <button
              type="button"
              onClick={() =>
                triggerTextDownload(
                  buildStandaloneMascotHtml(activeModel.name, activeModel.glbBytes),
                  `${activeModel.name.replace(/\s+/g, '-').toLowerCase()}-mascot.html`
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Offline HTML</span>
            </button>
          )}

          <button
            type="button"
            aria-pressed={manualMode}
            onClick={() => setManualMode((m) => !m)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              manualMode
                ? 'border-amber-500 bg-amber-500 text-slate-950 hover:bg-amber-400'
                : 'border-slate-700 bg-[#0b0d12] text-slate-200 hover:border-amber-500/70'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{manualMode ? 'Manual Mode (On)' : 'Manual Mode'}</span>
          </button>
        </div>
      </div>

      {/* Sample Webpage Frame running Engine 4 on top */}
      <div
        className={`mt-8 overflow-hidden rounded-xl border transition-colors ${
          isLight
            ? 'border-slate-300 bg-slate-50 text-slate-900'
            : 'border-slate-800 bg-[#121620] text-slate-100'
        }`}
      >
        <div
          id="demo-site-header"
          className={`flex items-center justify-between border-b px-6 py-5 ${
            isLight
              ? 'border-slate-200 bg-white text-slate-900'
              : 'border-slate-800 bg-[#161b28] text-white'
          }`}
        >
          <span className="text-base font-semibold">Sample Storefront Header</span>
          <div className="flex items-center gap-6 text-xs opacity-70">
            <span>Catalog</span>
            <span>About</span>
            <span>Support</span>
          </div>
        </div>

        <div className="space-y-12 px-6 py-12">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold">
              Interactive 3D Site Companion
            </h2>
            <p className="mt-2 text-sm leading-relaxed opacity-75">
              Tracks your cursor subtly with its head, speaks queued tooltips, bursts confetti particles on interactions, naps when idle, and exports cleanly for HTML, Web Component, React, and Vue 3.
            </p>

            {manualMode && (
              <div className="mt-6 space-y-4 rounded-xl border border-slate-800 bg-[#0b0d12] p-4 text-slate-200">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-400">Behavior:</span>
                  {(['wander', 'edge', 'hover', 'orbit'] as MascotBehavior[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBehavior(b)}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium capitalize ${
                        behavior === b
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'border border-slate-700 bg-[#121620] text-slate-300'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                  <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={gazeEnabled}
                      onChange={(e) => setGazeEnabled(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Head Gaze</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={reducedMotion}
                      onChange={(e) => setReducedMotion(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Reduced Motion</span>
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 text-xs text-slate-300">
                  <label className="flex items-center justify-between gap-2">
                    <span>Scale ({mascotScale.toFixed(1)}x)</span>
                    <input
                      type="range"
                      min={0.7}
                      max={1.7}
                      step={0.1}
                      value={mascotScale}
                      onChange={(e) => setMascotScale(Number(e.target.value))}
                      className="w-32 accent-amber-500"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>Safe Margin ({edgeMargin}px)</span>
                    <input
                      type="range"
                      min={24}
                      max={140}
                      step={4}
                      value={edgeMargin}
                      onChange={(e) => setEdgeMargin(Number(e.target.value))}
                      className="w-32 accent-amber-500"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-mascot-react
                    onClick={(e) => handleReactClick(e, 'Woohoo!')}
                    className="rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    Trigger Quirky Flip ({clickCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => overlayRef.current?.spawnConfettiBurst()}
                    className="rounded-lg border border-sky-500/60 bg-sky-500/15 px-3 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
                  >
                    Pop Confetti
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      overlayRef.current?.jumpToAnchor('#promo-anchor', 'Check out this section!')
                    }
                    className="rounded-lg border border-slate-700 bg-[#121620] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
                  >
                    Leap to Anchor Section
                  </button>
                  <button
                    type="button"
                    onClick={() => overlayRef.current?.triggerJumpToFooter()}
                    className="rounded-lg border border-slate-700 bg-[#121620] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
                  >
                    Jump to Footer
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={speechText}
                    onChange={(e) => setSpeechText(e.target.value)}
                    placeholder="Speech bubble message..."
                    className="flex-1 rounded-lg border border-slate-700 bg-[#121620] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const msg = speechText.trim() || 'Hello!';
                      overlayRef.current?.showSpeech(msg);
                      if (!speechQueue.includes(msg)) setSpeechQueue((q) => [msg, ...q.slice(0, 4)]);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    <span>Show Bubble</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500">Quick Queue:</span>
                  {speechQueue.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => {
                        setSpeechText(q);
                        overlayRef.current?.showSpeech(q);
                      }}
                      className="rounded border border-slate-800 bg-[#121620] px-2 py-0.5 text-[11px] text-slate-300 hover:border-amber-500/60"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div
            id="promo-anchor"
            data-mascot-anchor
            data-mascot-say="Here are our interactive widgets!"
            className="grid gap-5 md:grid-cols-2"
          >
            <div
              className={`rounded-xl border p-6 ${
                isLight ? 'border-slate-200 bg-white' : 'border-slate-800 bg-[#0b0d12]'
              }`}
            >
              <h3 className="text-base font-semibold">Interactive Card A</h3>
              <p className="mt-1.5 text-sm opacity-75">
                Click below to make the mascot dash over, pop confetti, flip, and display a greeting bubble.
              </p>
              <button
                type="button"
                data-mascot-react
                onClick={(e) => handleReactClick(e, 'Nice click!')}
                className="mt-4 rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500"
              >
                Celebrate Action
              </button>
            </div>

            <div
              className={`rounded-xl border p-6 ${
                isLight ? 'border-slate-200 bg-white' : 'border-slate-800 bg-[#0b0d12]'
              }`}
            >
              <h3 className="text-base font-semibold">Interactive Card B</h3>
              <p className="mt-1.5 text-sm opacity-75">
                Try grabbing the mascot directly with your mouse and tossing it across the screen.
              </p>
              <button
                type="button"
                data-mascot-react
                onClick={(e) => handleReactClick(e, 'Ready to help offline!')}
                className="mt-4 rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500"
              >
                Greet Visitor
              </button>
            </div>
          </div>

          {manualMode && (
            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-5 text-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-400">Embed Code Generator</div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {(
                    [
                      ['js', 'Vanilla JS'],
                      ['webcomponent', '<three-labs-mascot>'],
                      ['react', 'React'],
                      ['vue', 'Vue 3 SFC'],
                    ] as Array<[SnippetKind, string]>
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setSnippetKind(k)}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                        snippetKind === k
                          ? 'bg-amber-500 text-slate-950'
                          : 'border border-slate-700 bg-[#121620] text-slate-300'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <pre className="mt-3 overflow-x-auto text-xs leading-relaxed text-sky-300">
                <code>{snippet}</code>
              </pre>
            </div>
          )}

          <div className="py-16 text-center text-sm opacity-50">
            Scroll down further to reach the demo footer zone.
          </div>
        </div>

        <footer
          id="demo-site-footer"
          className={`flex flex-wrap items-center justify-between gap-4 border-t px-6 py-8 ${
            isLight
              ? 'border-slate-200 bg-white text-slate-900'
              : 'border-slate-800 bg-[#161b28] text-white'
          }`}
        >
          <span className="text-sm font-semibold">Sample Storefront Footer</span>
          <span className="text-xs opacity-70">
            Mascot automatically leaps here when scrolled into view.
          </span>
        </footer>
      </div>
    </div>
  );
}
