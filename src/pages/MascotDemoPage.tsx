import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  MessageSquare,
  SlidersHorizontal,
} from 'lucide-react';
import { MascotOverlay, type MascotState } from '../engines/mascot/MascotOverlay';
import {
  buildOfflineEmbedSnippet,
  buildReactMascotSnippet,
  buildStandaloneMascotHtml,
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
};

type SnippetKind = 'js' | 'webcomponent' | 'react';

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

  const modelFile = `${activeModel?.name ?? 'mascot'}.glb`;
  const snippet =
    snippetKind === 'webcomponent'
      ? buildWebComponentSnippet(modelFile)
      : snippetKind === 'react'
      ? buildReactMascotSnippet(modelFile)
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
      <div className="mt-8 overflow-hidden rounded-xl border border-slate-800 bg-[#121620]">
        <div
          id="demo-site-header"
          className="flex items-center justify-between border-b border-slate-800 bg-[#161b28] px-6 py-5"
        >
          <span className="text-base font-semibold text-white">Sample Storefront Header</span>
          <div className="flex items-center gap-6 text-xs text-slate-400">
            <span>Catalog</span>
            <span>About</span>
            <span>Support</span>
          </div>
        </div>

        <div className="space-y-12 px-6 py-12">
          <div className="max-w-xl">
            <h2 className="text-2xl font-semibold text-white">
              Interactive 3D Site Companion
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Tracks your cursor subtly with its head, speaks contextual tooltips, jumps onto annotated page sections, supports drag-and-toss physics, and respects prefers-reduced-motion automatically.
            </p>

            {manualMode && (
              <div className="mt-6 space-y-4 rounded-xl border border-slate-800 bg-[#0b0d12] p-4">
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
                  <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={reducedMotion}
                      onChange={(e) => setReducedMotion(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <span>Reduced Motion</span>
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={speechText}
                    onChange={(e) => setSpeechText(e.target.value)}
                    placeholder="Speech bubble message..."
                    className="flex-1 rounded-lg border border-slate-700 bg-[#121620] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => overlayRef.current?.showSpeech(speechText || 'Hello!')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    <span>Show Bubble</span>
                  </button>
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
            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-6">
              <h3 className="text-base font-semibold text-white">Interactive Card A</h3>
              <p className="mt-1.5 text-sm text-slate-400">
                Click below to make the mascot dash over, flip, and display a greeting bubble.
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

            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-6">
              <h3 className="text-base font-semibold text-white">Interactive Card B</h3>
              <p className="mt-1.5 text-sm text-slate-400">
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
            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-400">Embed Code Generator</div>
                <div className="flex items-center gap-1.5 text-xs">
                  {(
                    [
                      ['js', 'Vanilla JS'],
                      ['webcomponent', '<three-labs-mascot>'],
                      ['react', 'React Component'],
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

          <div className="py-16 text-center text-sm text-slate-500">
            Scroll down further to reach the demo footer zone.
          </div>
        </div>

        <footer
          id="demo-site-footer"
          className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 bg-[#161b28] px-6 py-8"
        >
          <span className="text-sm font-semibold text-white">Sample Storefront Footer</span>
          <span className="text-xs text-slate-400">
            Mascot automatically leaps here when scrolled into view.
          </span>
        </footer>
      </div>
    </div>
  );
}
