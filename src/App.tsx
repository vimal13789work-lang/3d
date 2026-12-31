import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { OfflineAtlasModal } from './components/OfflineAtlasModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import DashboardPage, { type AppRoute } from './pages/DashboardPage';
import GeneratePage from './pages/GeneratePage';
import MascotDemoPage from './pages/MascotDemoPage';
import PlaygroundPage from './pages/PlaygroundPage';
import {
  deleteModel,
  ensureSeedModels,
  listModels,
  restoreModelVersion,
  saveModel,
} from './storage/modelDb';
import type { ModelRecord } from './types/model';

function parseRoute(pathname: string): AppRoute {
  if (pathname === '/generate') return '/generate';
  if (pathname === '/playground') return '/playground';
  if (pathname === '/mascot-demo') return '/mascot-demo';
  return '/';
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseRoute(window.location.pathname)
  );
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [atlasOpen, setAtlasOpen] = useState(false);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    void ensureSeedModels()
      .then((list) => {
        if (!active) return;
        setModels(list);
        if (list.length > 0) {
          setSelectedModelId((prev) => prev ?? list[0].id);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const navigate = (nextRoute: AppRoute, modelId?: string) => {
    if (modelId) {
      setSelectedModelId(modelId);
    }
    if (window.location.pathname !== nextRoute) {
      window.history.pushState({}, '', nextRoute);
    }
    setRoute(nextRoute);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleSaveModel = async (record: ModelRecord) => {
    await saveModel(record);
    const refreshed = await listModels();
    setModels(refreshed);
    setSelectedModelId(record.id);
  };

  const handleImportModels = async (imported: ModelRecord[]) => {
    for (const m of imported) {
      await saveModel(m);
    }
    const refreshed = await listModels();
    setModels(refreshed);
    if (imported[0]) {
      setSelectedModelId(imported[0].id);
    }
  };

  const handleRestoreVersion = async (modelId: string, versionId: string) => {
    const restored = await restoreModelVersion(modelId, versionId);
    if (restored) {
      const refreshed = await listModels();
      setModels(refreshed);
    }
  };

  const handleDeleteModel = async (id: string) => {
    await deleteModel(id);
    setModels((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (selectedModelId === id) {
        setSelectedModelId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const navItems: Array<{ path: AppRoute; label: string }> = [
    { path: '/', label: 'Dashboard' },
    { path: '/generate', label: 'Generate' },
    { path: '/playground', label: 'Playground' },
    { path: '/mascot-demo', label: 'Mascot Demo' },
  ];

  return (
    <div className="min-h-screen bg-[#0b0d12] text-slate-100">
      <OfflineIndicator />
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0b0d12]/95 px-6 py-3.5">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className="text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            3D-Labs
          </a>

          <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
            {navItems.map((item) => (
              <a
                key={item.path}
                href={item.path}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(item.path);
                }}
                className={`transition-colors whitespace-nowrap shrink-0 ${
                  route === item.path
                    ? 'text-amber-400 underline underline-offset-8'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="hidden items-center gap-2.5 sm:flex shrink-0">
            <button
              type="button"
              onClick={() => setAtlasOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121620] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/70 whitespace-nowrap shrink-0"
            >
              <BookOpen className="h-3.5 w-3.5 text-amber-400" />
              <span>Feature Atlas (112)</span>
            </button>
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => navigate('/generate')}
              className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0"
            >
              New Character
            </button>
          </div>
        </div>
      </header>

      <main>
        {route === '/' && (
          <DashboardPage
            models={models}
            loading={loading}
            onNavigate={navigate}
            onDeleteModel={(id) => void handleDeleteModel(id)}
            onImportModels={handleImportModels}
            onRestoreVersion={handleRestoreVersion}
            onSaveModel={handleSaveModel}
          />
        )}
        {route === '/generate' && (
          <GeneratePage onSaveModel={handleSaveModel} onNavigate={navigate} />
        )}
        {route === '/playground' && (
          <PlaygroundPage
            models={models}
            selectedModelId={selectedModelId}
            onSelectModel={setSelectedModelId}
            onSaveModel={handleSaveModel}
          />
        )}
        {route === '/mascot-demo' && (
          <MascotDemoPage
            models={models}
            selectedModelId={selectedModelId}
            onSelectModel={setSelectedModelId}
          />
        )}
      </main>
      <OfflineAtlasModal open={atlasOpen} onClose={() => setAtlasOpen(false)} />
    </div>
  );
}
