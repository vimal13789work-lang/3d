import { Download, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstalled, canInstall, hasNativePrompt, isIos, installApp, dismissPrompt } =
    usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled || !canInstall) return null;

  const handleClick = async () => {
    if (hasNativePrompt) {
      await installApp();
    } else if (isIos) {
      setShowIosGuide((prev) => !prev);
    }
  };

  return (
    <div className="relative flex items-center">
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Install 3D-Labs for offline desktop & mobile use"
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/60 hover:text-amber-300 whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5 text-amber-400" />
        <span>Install App</span>
      </button>

      {showIosGuide && isIos && (
        <div className="absolute right-0 top-10 z-50 w-64 rounded-lg border border-slate-700 bg-[#121620] p-3 text-xs text-slate-200 shadow-xl">
          <div className="mb-1 flex items-center justify-between font-semibold text-white">
            <span>Install on iOS</span>
            <button
              type="button"
              onClick={() => {
                setShowIosGuide(false);
                dismissPrompt();
              }}
              aria-label="Dismiss install guide"
              className="text-slate-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-slate-400">
            Tap Share in Safari, then choose <span className="text-slate-200">Add to Home Screen</span> to launch 3D-Labs offline.
          </p>
        </div>
      )}
    </div>
  );
}
