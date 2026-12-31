import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, SlidersHorizontal } from 'lucide-react';
import { MascotOverlay, type MascotState } from '../engines/mascot/MascotOverlay';
import {
  buildOfflineEmbedSnippet,
  buildStandaloneMascotHtml,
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
};

export default function MascotDemoPage({
  models,
  selectedModelId,
  onSelectModel,
}: MascotDemoPageProps) {
  const overlayRef = useRef<MascotOverlay | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [mascotState, setMascotState] = useState<MascotState>('header-patrol');
  const [copied, setCopied] = useState(false);
  const [clickCount, setClickCount] = useState(0);

  const activeModel =
    models.find((m) => m.id === selectedModelId) ?? models[0] ?? null;

  useEffect(() => {
    const overlay = new MascotOverlay({
      headerSelector: '#demo-site-header',
      footerSelector: '#demo-site-footer',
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

  const snippet = buildOfflineEmbedSnippet(activeModel?.name ?? 'mascot.glb');

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const handleReactClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    setClickCount((c) => c + 1);
    overlayRef.current?.triggerButtonReaction(e.currentTarget);
  };

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      {/* Control bar above sample webpage */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-[#121620] p-4">
        <div>
          <h1 className="text-lg font-semibold text-white">
            Website Mascot Overlay Sandbox
          </h1>
          <p className="text-xs text-slate-400">
            Status: <span className="text-amber-400">{STATE_LABELS[mascotState]}</span> · Scroll down to see the mascot leap automatically to the footer.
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
              Transparent Fixed Canvas Overlay
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Your mascot automatically patrols the header, reacts when interactive storefront buttons are clicked, and leaps down to the footer on scroll—no manual triggers needed.
            </p>

            {manualMode && (
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  data-mascot-react
                  onClick={handleReactClick}
                  className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Trigger Quirky Flip ({clickCount})
                </button>
                <button
                  type="button"
                  onClick={() => overlayRef.current?.triggerJumpToFooter()}
                  className="rounded-lg border border-slate-700 bg-[#0b0d12] px-4 py-2 text-sm font-medium text-slate-200 hover:border-slate-500"
                >
                  Jump to Footer
                </button>
              </div>
            )}
          </div>

          <div className="grid gap-5 md:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-6">
              <h3 className="text-base font-semibold text-white">Interactive Card A</h3>
              <p className="mt-1.5 text-sm text-slate-400">
                Click the button below to make the mascot dash over and perform a spin reaction.
              </p>
              <button
                type="button"
                data-mascot-react
                onClick={handleReactClick}
                className="mt-4 rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500"
              >
                Celebrate Action
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-6">
              <h3 className="text-base font-semibold text-white">Interactive Card B</h3>
              <p className="mt-1.5 text-sm text-slate-400">
                Export an offline HTML bundle or toggle Manual Mode above to inspect the embed snippet.
              </p>
              <button
                type="button"
                data-mascot-react
                onClick={handleReactClick}
                className="mt-4 rounded-lg border border-slate-700 bg-[#121620] px-4 py-2 text-xs font-medium text-slate-200 hover:border-amber-500"
              >
                Greet Visitor
              </button>
            </div>
          </div>

          {manualMode && (
            <div className="rounded-xl border border-slate-800 bg-[#0b0d12] p-5">
              <div className="text-xs font-medium text-slate-400">Self-Hosted Embed Snippet</div>
              <pre className="mt-2 overflow-x-auto text-xs leading-relaxed text-sky-300">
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
