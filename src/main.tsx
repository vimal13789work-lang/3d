import { BodyShape, VIEW_CONFIGS, ViewId, PreparedView, ReconstructionMode, ResolutionGrid, WorkerRequest, WorkerResponse } from './types';
import { preprocessImage } from './preprocess';
import { DetectedView, detectViews } from './detect';
import { ModelViewer } from './viewer';
import { saveModelToOPFS, loadModelFromOPFS, deleteModelFromOPFS, getStoredModelStatus, getStorageEstimate } from './storage';

const uploadedViews: Partial<Record<ViewId, PreparedView>> = {};
const sources: Partial<Record<ViewId, File | HTMLCanvasElement>> = {};
let detected: DetectedView[] = [];
let autoFiles: File[] = [];
let isDetecting = false;
let reconstructionMode: ReconstructionMode = 'visual_hull';
let resolution: ResolutionGrid = 128;
let alphaThreshold = 0.35;
let minHits = 0; // 0 = automatic
let bodyShape: BodyShape = 'auto';
let hasModel = false;
let smoothPasses = 1;
let bgTolerance = 0.12;

let isGenerating = false;
let worker: Worker | null = null;
let viewer: ModelViewer | null = null;
let buildTimeMs = 0;

async function initApp() {
  const app = document.getElementById('app');
  if (!app) return;

  const viewSlotsOrder: { id: ViewId; label: string; desc: string }[] = [
    { id: 'front', label: 'Front', desc: 'Primary face angle' },
    { id: 'right', label: 'Right side', desc: 'Character looks to the right in the photo' },
    { id: 'back', label: 'Back', desc: 'Rear angle' },
    { id: 'left', label: 'Left side', desc: 'Character looks to the left in the photo' },
    { id: 'three_quarter', label: 'Front-left 3/4', desc: 'Optional, fills hidden colours' },
  ];

  app.innerHTML = `
    <!-- Top Header -->
    <header class="bg-slate-900 border-b border-slate-800 px-6 py-3.5 flex items-center justify-between shrink-0">
      <div class="flex items-center space-x-3">
        <div class="w-9 h-9 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center shadow-lg shadow-blue-500/20">
          <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 10l-2 1m0 0l-2-1m2 1v2.5M20 7l-2 1m2-1l-2-1m2-1v2.5M14 4l-2-1-2 1M4 7l2-1M4 7l2 1M4 7v2.5M12 21l-2-1m2 1l2-1m-2 1v-2.5M6 18l-2-1v-2.5M18 18l2-1v-2.5" />
          </svg>
        </div>
        <div>
          <h1 class="text-base font-bold text-white tracking-wide">Cartoon 3D Offline</h1>
          <p class="text-[11px] text-slate-400">100% Client-Side 3D Character Generator</p>
        </div>
      </div>
      <div class="flex items-center space-x-3">
        <div id="offline-status-badge" class="flex items-center space-x-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
          <span id="offline-dot" class="w-2 h-2 rounded-full bg-amber-500"></span>
          <span id="offline-text">Checking Offline...</span>
        </div>
        <div id="storage-quota" class="text-xs text-slate-400 hidden md:block font-mono">Storage: ...</div>
      </div>
    </header>

    <!-- Main Layout -->
    <div class="flex-1 flex flex-col lg:flex-row lg:min-h-0 lg:overflow-hidden">
      <!-- Left Sidebar -->
      <aside class="w-full lg:w-[400px] bg-slate-900/95 border-r border-slate-800 flex flex-col lg:overflow-y-auto p-4 space-y-5 shrink-0">
        <!-- Photos: automatic or manual -->
        <div class="space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-semibold text-slate-200">Character photos</h3>
            <div class="flex rounded-lg bg-slate-800 p-0.5 text-xs font-medium" role="group" aria-label="How photos are sorted">
              <button id="tab-auto" aria-pressed="true" class="px-3 py-1.5 rounded-md cursor-pointer text-slate-300 aria-pressed:bg-blue-600 aria-pressed:text-white">Automatic</button>
              <button id="tab-manual" aria-pressed="false" class="px-3 py-1.5 rounded-md cursor-pointer text-slate-300 aria-pressed:bg-blue-600 aria-pressed:text-white">Manual</button>
            </div>
          </div>

          <div id="panel-auto" class="space-y-3">
            <label id="auto-drop" class="flex flex-col items-center justify-center gap-1 px-4 py-6 rounded-xl border-2 border-dashed border-slate-600 hover:border-blue-500 focus-within:border-blue-500 bg-slate-800/50 text-center cursor-pointer transition-colors">
              <span id="auto-title" class="text-sm font-semibold text-white">Upload photos</span>
              <span id="auto-hint" class="text-xs text-slate-400">One character sheet, or several separate photos. Each view is recognised for you.</span>
              <input id="auto-input" type="file" accept="image/*" multiple class="sr-only" />
            </label>
            <p id="auto-status" role="status" class="text-xs text-slate-300 hidden"></p>
            <div id="auto-results" class="space-y-2">
              <div id="auto-used" class="grid grid-cols-3 gap-2"></div>
              <details id="auto-unused-box" class="hidden">
                <summary id="auto-unused-title" class="text-xs text-slate-400 py-1 cursor-pointer"></summary>
                <div id="auto-unused" class="grid grid-cols-3 gap-2 pt-2"></div>
              </details>
            </div>
            <button id="auto-clear" class="hidden text-xs text-slate-400 hover:text-white underline cursor-pointer">Remove all photos</button>
          </div>

          <div id="panel-manual" class="hidden">
            <div class="space-y-2" id="upload-slots-container"></div>
          </div>
        </div>

        <!-- Body shape -->
        <fieldset id="shape-choice" class="space-y-2">
          <legend class="text-sm font-semibold text-slate-200 mb-2">Body shape</legend>
          <div class="grid grid-cols-3 gap-2">
            ${([
              ['auto', 'Automatic', '<path d="M12 3v3m0 12v3m9-9h-3M6 12H3m14.5-5.5-2 2m-7 7-2 2m11 0-2-2m-7-7-2-2"/>'],
              ['round', 'Rounded', '<rect x="4" y="4" width="16" height="16" rx="6"/>'],
              ['box', 'Box-shaped', '<rect x="4" y="4" width="16" height="16"/>'],
            ] as const)
              .map(
                ([value, label, icon]) => `
            <label class="flex flex-col items-center gap-1.5 py-3 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-300 cursor-pointer has-checked:border-blue-500 has-checked:bg-blue-600 has-checked:text-white has-focus-visible:ring-2 has-focus-visible:ring-blue-300">
              <input type="radio" name="shape" value="${value}" class="sr-only" ${value === bodyShape ? 'checked' : ''} />
              <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${icon}</svg>
              ${label}
            </label>`
              )
              .join('')}
          </div>
        </fieldset>

        <!-- Action Buttons -->
        <div class="space-y-2.5 pt-2">
          <button id="btn-generate" disabled class="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-600 text-white font-semibold text-sm shadow-lg shadow-blue-600/20 transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:cursor-not-allowed">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
            </svg>
            <span>Generate 3D Model</span>
          </button>

          <button id="btn-export" disabled class="w-full py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-750 disabled:bg-slate-900 disabled:text-slate-700 text-slate-200 font-medium text-xs border border-slate-700 transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:cursor-not-allowed">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            <span>Export .GLB Model</span>
          </button>
        </div>
        <details class="border-t border-slate-800 pt-3">
          <summary class="text-sm font-semibold text-slate-200 cursor-pointer">Advanced settings</summary>
          <div class="space-y-5 pt-4">
        <!-- Reconstruction Mode -->
        <div class="space-y-2">
          <label class="text-xs font-semibold text-slate-300 uppercase tracking-wider">Reconstruction Mode</label>
          <div class="grid grid-cols-2 gap-2">
            <button id="mode-vh" class="px-3 py-2 text-xs font-medium rounded-lg border transition-all ${reconstructionMode === 'visual_hull' ? 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30' : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750'}">
              Photo Shape (Fast)
            </button>
            <button id="mode-hybrid" class="px-3 py-2 text-xs font-medium rounded-lg border transition-all ${reconstructionMode === 'hybrid_triposr' ? 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30' : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750'}">
              Hybrid TripoSR (AI)
            </button>
          </div>
        </div>

        <!-- Collapsible Offline Models Panel (Shown in Hybrid Mode) -->
        <div id="offline-models-panel" class="space-y-3 p-3.5 rounded-xl bg-slate-850 border border-slate-800 ${reconstructionMode === 'hybrid_triposr' ? '' : 'hidden'}">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold text-indigo-400">Offline ONNX Weights (OPFS)</span>
            <span id="weights-status" class="text-[10px] px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20">Not Loaded</span>
          </div>
          <p class="text-[11px] text-slate-400">Import <code class="text-slate-300">triplane.onnx</code> & <code class="text-slate-300">decoder.onnx</code> for offline AI generation.</p>
          <div class="space-y-2">
            <div>
              <label class="text-[11px] text-slate-300 block mb-1">triplane.onnx</label>
              <input type="file" id="file-triplane" accept=".onnx" class="block w-full text-xs text-slate-400 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-indigo-600 file:text-white hover:file:bg-indigo-500 cursor-pointer" />
            </div>
            <div>
              <label class="text-[11px] text-slate-300 block mb-1">decoder.onnx</label>
              <input type="file" id="file-decoder" accept=".onnx" class="block w-full text-xs text-slate-400 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-indigo-600 file:text-white hover:file:bg-indigo-500 cursor-pointer" />
            </div>
          </div>
          <div class="pt-1 flex justify-end">
            <button id="btn-clear-models" class="px-2.5 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 text-[11px] font-medium transition-all cursor-pointer">
              Clear Cached Models
            </button>
          </div>
        </div>

        <!-- Parameters Sliders -->
        <div class="space-y-3.5 pt-1">
          <h3 class="text-xs font-semibold text-slate-300 uppercase tracking-wider">Reconstruction Parameters</h3>
          
          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Grid Resolution</span>
              <span id="val-res" class="text-slate-200 font-mono">${resolution}³</span>
            </div>
            <select id="select-res" class="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-blue-500">
              <option value="64" ${resolution === 64 ? 'selected' : ''}>64³ (Fast)</option>
              <option value="96" ${resolution === 96 ? 'selected' : ''}>96³ (Balanced)</option>
              <option value="128" ${resolution === 128 ? 'selected' : ''}>128³ (Standard)</option>
              <option value="160" ${resolution === 160 ? 'selected' : ''}>160³ (High Detail)</option>
            </select>
          </div>

          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Alpha Threshold</span>
              <span id="val-alpha" class="text-slate-200 font-mono">${alphaThreshold}</span>
            </div>
            <input type="range" id="range-alpha" min="0.1" max="0.8" step="0.05" value="${alphaThreshold}" class="w-full accent-blue-500 cursor-pointer" />
          </div>

          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Min Matching Views</span>
              <span id="val-hits" class="text-slate-200 font-mono">Auto</span>
            </div>
            <input type="range" id="range-hits" min="0" max="5" step="1" value="${minHits}" class="w-full accent-blue-500 cursor-pointer" />
          </div>

          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Smooth Passes</span>
              <span id="val-smooth" class="text-slate-200 font-mono">${smoothPasses}</span>
            </div>
            <input type="range" id="range-smooth" min="0" max="2" step="1" value="${smoothPasses}" class="w-full accent-blue-500 cursor-pointer" />
          </div>

          <div class="space-y-1">
            <div class="flex justify-between text-xs">
              <span class="text-slate-400">Background Tolerance</span>
              <span id="val-bgtol" class="text-slate-200 font-mono">${bgTolerance}</span>
            </div>
            <input type="range" id="range-bgtol" min="0.03" max="0.35" step="0.01" value="${bgTolerance}" class="w-full accent-blue-500 cursor-pointer" />
          </div>
        </div>

          </div>
        </details>
      </aside>

      <!-- Right Area: 3D Viewport & Viewer Toolbar -->
      <main class="flex-1 min-h-[75vh] lg:min-h-0 relative flex flex-col bg-slate-950 overflow-hidden">
        <!-- Viewer Toolbar -->
        <div class="absolute top-4 left-4 z-10 flex items-center space-x-2 bg-slate-900/90 backdrop-blur border border-slate-800 p-1.5 rounded-xl shadow-lg">
          <button id="btn-reset-cam" title="Reset Camera" class="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/></svg>
            <span class="hidden sm:inline">Reset Cam</span>
          </button>
          <button id="btn-wireframe" title="Toggle Wireframe" class="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM14 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-5zM14 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-5z"/></svg>
            <span class="hidden sm:inline">Wireframe</span>
          </button>
          <button id="btn-autorotate" title="Toggle Auto-Rotate" class="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
            <span class="hidden sm:inline">Auto-Rotate</span>
          </button>
        </div>

        <!-- Stats Readout & Backend Info -->
        <div class="absolute top-4 right-4 z-10 flex flex-col items-end space-y-2 pointer-events-none">
          <div class="bg-slate-900/90 backdrop-blur border border-slate-800 px-3 py-1.5 rounded-xl text-xs text-slate-300 flex items-center space-x-2 shadow-lg">
            <span id="device-dot" class="w-2 h-2 rounded-full bg-blue-500"></span>
            <span id="device-text">Backend: CPU</span>
          </div>
          <div id="stats-panel" class="bg-slate-900/90 backdrop-blur border border-slate-800 px-3 py-2 rounded-xl text-[11px] font-mono text-slate-400 space-y-0.5 shadow-lg hidden">
            <div>Vertices: <span id="stat-verts" class="text-slate-200">0</span></div>
            <div>Triangles: <span id="stat-tris" class="text-slate-200">0</span></div>
            <div>Build Time: <span id="stat-time" class="text-emerald-400">0ms</span></div>
          </div>
        </div>

        <!-- Three.js Canvas Container -->
        <div id="viewer-container" class="absolute inset-0"></div>

        <!-- Progress Overlay -->
        <div id="progress-overlay" class="absolute inset-0 bg-slate-950/80 backdrop-blur-md flex flex-col items-center justify-center p-6 z-30 hidden">
          <div class="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl space-y-4">
            <div class="flex items-center justify-between">
              <div class="flex items-center space-x-3">
                <div class="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                <h4 id="progress-stage" class="text-sm font-semibold text-white">Initializing reconstruction...</h4>
              </div>
              <span id="progress-percent" class="text-xs font-mono text-blue-400">0%</span>
            </div>
            <div class="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
              <div id="progress-bar" class="bg-blue-600 h-full rounded-full transition-all duration-300" style="width: 0%"></div>
            </div>
            <p class="text-xs text-slate-400 text-center">Running fully client-side on WebGPU/WASM. Please keep this tab open.</p>
          </div>
        </div>
      </main>
    </div>
  `;

  // Initialize Viewer
  const viewerContainer = document.getElementById('viewer-container');
  if (viewerContainer) {
    viewer = new ModelViewer(viewerContainer);
  }

  renderUploadSlots(viewSlotsOrder);
  setupAutoUpload(viewSlotsOrder);
  setupEventListeners(viewSlotsOrder);
  checkStoredWeights();
  updateStorageInfo();
  checkOfflineReadiness();
}

function renderUploadSlots(viewSlotsOrder: { id: ViewId; label: string; desc: string }[]) {
  const container = document.getElementById('upload-slots-container');
  if (!container) return;

  container.innerHTML = '';

  viewSlotsOrder.forEach(({ id, label, desc }) => {
    const uploaded = uploadedViews[id];

    const slotDiv = document.createElement('div');
    slotDiv.className = `p-3 rounded-xl border transition-all flex items-center justify-between group ${uploaded ? 'bg-slate-850 border-emerald-500/30' : 'bg-slate-850 border-slate-800 hover:border-slate-700'}`;
    slotDiv.setAttribute('data-drop-view', id);

    slotDiv.innerHTML = `
      <div class="flex items-center space-x-3 min-w-0 flex-1">
        <div class="w-12 h-12 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center overflow-hidden shrink-0 relative group-hover:border-blue-500/50 transition-colors">
          ${
            uploaded
              ? `<img src="${uploaded.previewUrl}" class="w-full h-full object-cover" />`
              : `<svg class="w-5 h-5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>`
          }
        </div>
        <div class="min-w-0 flex-1">
          <h4 class="text-xs font-semibold text-white truncate">${label}</h4>
          <p class="text-[10px] text-slate-400 truncate">${uploaded ? 'Cutout Ready' : desc}</p>
        </div>
      </div>
      <div class="flex items-center space-x-1.5 shrink-0 ml-2">
        ${
          uploaded
            ? `<button data-clear-id="${id}" class="p-1.5 rounded-lg bg-slate-800 hover:bg-red-500/20 text-slate-400 hover:text-red-400 border border-slate-700 text-xs transition-all cursor-pointer" title="Clear photo">
                 <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
               </button>`
            : ''
        }
        <label class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-750 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer transition-all">
          <span>${uploaded ? 'Replace' : 'Upload'}</span>
          <input type="file" data-view-id="${id}" accept="image/*" class="hidden file-input-view" />
        </label>
      </div>
    `;

    slotDiv.addEventListener('dragover', (e) => {
      e.preventDefault();
      slotDiv.classList.add('border-blue-500', 'bg-slate-800');
    });
    slotDiv.addEventListener('dragleave', () => {
      slotDiv.classList.remove('border-blue-500', 'bg-slate-800');
    });
    slotDiv.addEventListener('drop', async (e) => {
      e.preventDefault();
      slotDiv.classList.remove('border-blue-500', 'bg-slate-800');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        releaseDetected(id);
        await processAndStoreView(file, id, viewSlotsOrder);
      }
    });

    container.appendChild(slotDiv);
  });

  document.querySelectorAll('.file-input-view').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const target = e.target as HTMLInputElement;
      const viewId = target.getAttribute('data-view-id') as ViewId;
      const file = target.files?.[0];
      if (file && viewId) {
        releaseDetected(viewId);
        await processAndStoreView(file, viewId, viewSlotsOrder);
      }
    });
  });

  document.querySelectorAll('[data-clear-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const target = e.currentTarget as HTMLElement;
      const viewId = target.getAttribute('data-clear-id') as ViewId;
      if (viewId && uploadedViews[viewId]) {
        delete uploadedViews[viewId];
        delete sources[viewId];
        releaseDetected(viewId);
        renderUploadSlots(viewSlotsOrder);
        updateGenerateButtonState();
      }
    });
  });
}

async function processAndStoreView(source: File | HTMLCanvasElement, viewId: ViewId, viewSlotsOrder: any[]) {
  try {
    const prepared = await preprocessImage(source, viewId, bgTolerance);
    uploadedViews[viewId] = prepared;
    sources[viewId] = source;
    renderUploadSlots(viewSlotsOrder);
    updateGenerateButtonState();
  } catch (err: any) {
    alert('Failed to preprocess image: ' + err.message);
  }
}

function updateGenerateButtonState() {
  const count = Object.keys(uploadedViews).length;
  const btn = document.getElementById('btn-generate') as HTMLButtonElement;
  if (btn) {
    btn.disabled = count < 1 || isGenerating || isDetecting;
  }
}

/** A photo chosen by hand replaces the automatic choice for that view. */
function releaseDetected(id: ViewId) {
  for (const d of detected) if (d.view === id) d.view = null;
  renderDetected();
}

function setupAutoUpload(viewSlotsOrder: any[]) {
  const $ = (id: string) => document.getElementById(id)!;
  const input = $('auto-input') as HTMLInputElement;
  const drop = $('auto-drop');

  const showTab = (auto: boolean) => {
    $('tab-auto').setAttribute('aria-pressed', String(auto));
    $('tab-manual').setAttribute('aria-pressed', String(!auto));
    $('panel-auto').classList.toggle('hidden', !auto);
    $('panel-manual').classList.toggle('hidden', auto);
  };
  $('tab-auto').addEventListener('click', () => showTab(true));
  $('tab-manual').addEventListener('click', () => showTab(false));

  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = ''; // lets the same picture be chosen again
    addAutoFiles(files, viewSlotsOrder);
  });
  drop.addEventListener('dragover', (e) => e.preventDefault());
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    addAutoFiles([...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/')), viewSlotsOrder);
  });
  $('auto-clear').addEventListener('click', () => {
    autoFiles = [];
    detected = [];
    clearViews();
    setAutoStatus('');
    renderDetected();
    renderUploadSlots(viewSlotsOrder);
    updateGenerateButtonState();
  });
  $('auto-results').addEventListener('change', async (e) => {
    const select = e.target as HTMLSelectElement;
    const item = detected[Number(select.dataset.index)];
    const view = (select.value || null) as ViewId | null;
    // Choosing a view that is already used swaps the two pictures.
    const other = detected.find((d) => d !== item && view && d.view === view);
    if (other) other.view = item.view;
    item.view = view;
    await applyDetected(viewSlotsOrder);
  });
}

function setAutoStatus(text: string) {
  const el = document.getElementById('auto-status');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

async function addAutoFiles(files: File[], viewSlotsOrder: any[]) {
  if (files.length === 0 || isDetecting) return;
  const all = [...autoFiles, ...files];
  isDetecting = true;
  updateGenerateButtonState();
  try {
    // All photos are judged together, because "widest" and "narrowest" only mean something in a group.
    detected = await detectViews(all, bgTolerance, setAutoStatus);
    autoFiles = all;
    setAutoStatus('Preparing photos...');
    await applyDetected(viewSlotsOrder);
  } catch (err: any) {
    setAutoStatus(err.message);
  } finally {
    isDetecting = false;
    updateGenerateButtonState();
  }
}

function clearViews() {
  for (const id of Object.keys(uploadedViews) as ViewId[]) delete uploadedViews[id];
  for (const id of Object.keys(sources) as ViewId[]) delete sources[id];
}

async function applyDetected(viewSlotsOrder: any[]) {
  clearViews();
  for (const d of detected) {
    if (d.view) await processAndStoreView(d.image, d.view, viewSlotsOrder);
  }
  const used = detected.filter((d) => d.view).length;
  const missing = (['front', 'back', 'right', 'left'] as ViewId[]).filter((id) => !uploadedViews[id]);
  let text = `Found ${detected.length} ${detected.length === 1 ? 'view' : 'views'}, using ${used}.`;
  if (missing.length > 0 && missing.length < 4) {
    text += ` Missing: ${missing.map((id) => VIEW_CONFIGS[id].label.toLowerCase()).join(', ')}. You can still generate.`;
  }
  text += ' Wrong label? Change it under the picture.';
  setAutoStatus(text);
  renderDetected();
  renderUploadSlots(viewSlotsOrder);
  updateGenerateButtonState();
}

function renderDetected() {
  const used = document.getElementById('auto-used');
  const unused = document.getElementById('auto-unused');
  if (!used || !unused) return;
  const options: [string, string][] = [
    ...Object.values(VIEW_CONFIGS).map((v): [string, string] => [v.id, v.label]),
    ['', 'Not used'],
  ];
  const cards = detected.map((d, index) => {
    const card = document.createElement('div');
    card.className = `rounded-lg border overflow-hidden bg-slate-800 ${d.view ? 'border-emerald-500/60' : 'border-slate-700 opacity-70'}`;
    const img = document.createElement('img');
    img.src = d.thumbnail;
    img.alt = d.caption || `Picture ${index + 1}`;
    img.className = 'w-full h-24 object-contain bg-white';
    const select = document.createElement('select');
    select.dataset.index = String(index);
    select.setAttribute('aria-label', `View shown in ${img.alt}`);
    select.className = 'w-full bg-slate-800 text-slate-200 text-xs px-1 py-2 cursor-pointer';
    for (const [value, label] of options) select.add(new Option(label, value, false, value === (d.view ?? '')));
    card.append(img, select);
    return card;
  });
  used.replaceChildren(...cards.filter((_, i) => detected[i].view));
  const spare = cards.filter((_, i) => !detected[i].view);
  unused.replaceChildren(...spare);
  document.getElementById('auto-unused-box')?.classList.toggle('hidden', spare.length === 0);
  const unusedTitle = document.getElementById('auto-unused-title');
  if (unusedTitle) unusedTitle.textContent = `${spare.length} more, not used`;
  document.getElementById('auto-clear')?.classList.toggle('hidden', detected.length === 0);
  const title = document.getElementById('auto-title');
  if (title) title.textContent = detected.length ? 'Add more photos' : 'Upload photos';
}

function checkOfflineReadiness() {
  const badge = document.getElementById('offline-status-badge');
  const dot = document.getElementById('offline-dot');
  const text = document.getElementById('offline-text');
  if (!badge || !dot || !text) return;

  const isOfflineReady = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
  if (isOfflineReady || !navigator.onLine) {
    badge.className = 'flex items-center space-x-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-medium';
    dot.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
    text.textContent = 'Offline Ready';
  } else {
    badge.className = 'flex items-center space-x-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium';
    dot.className = 'w-2 h-2 rounded-full bg-blue-500';
    text.textContent = 'Online / PWA Active';
  }
}

function setupEventListeners(viewSlotsOrder: any[]) {
  const btnVh = document.getElementById('mode-vh');
  const btnHybrid = document.getElementById('mode-hybrid');
  const offlinePanel = document.getElementById('offline-models-panel');

  btnVh?.addEventListener('click', () => {
    reconstructionMode = 'visual_hull';
    if (btnVh) btnVh.className = 'px-3 py-2 text-xs font-medium rounded-lg border bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30';
    if (btnHybrid) btnHybrid.className = 'px-3 py-2 text-xs font-medium rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750';
    offlinePanel?.classList.add('hidden');
  });

  btnHybrid?.addEventListener('click', () => {
    reconstructionMode = 'hybrid_triposr';
    if (btnHybrid) btnHybrid.className = 'px-3 py-2 text-xs font-medium rounded-lg border bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30';
    if (btnVh) btnVh.className = 'px-3 py-2 text-xs font-medium rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750';
    offlinePanel?.classList.remove('hidden');
  });

  document.getElementById('select-res')?.addEventListener('change', (e) => {
    resolution = Number((e.target as HTMLSelectElement).value) as ResolutionGrid;
    const el = document.getElementById('val-res');
    if (el) el.textContent = `${resolution}³`;
  });

  const wireSlider = (id: string, valId: string, formatter: (v: number) => string, setter: (v: number) => void) => {
    const slider = document.getElementById(id) as HTMLInputElement;
    slider?.addEventListener('input', () => {
      const val = Number(slider.value);
      setter(val);
      const valEl = document.getElementById(valId);
      if (valEl) valEl.textContent = formatter(val);
    });
  };

  wireSlider('range-alpha', 'val-alpha', (v) => v.toFixed(2), (v) => { alphaThreshold = v; });
  wireSlider('range-hits', 'val-hits', (v) => (v === 0 ? 'Auto' : String(v)), (v) => { minHits = v; });
  wireSlider('range-smooth', 'val-smooth', (v) => String(v), (v) => { smoothPasses = v; });
  wireSlider('range-bgtol', 'val-bgtol', (v) => v.toFixed(2), (v) => { bgTolerance = v; });
  // Redo the cutouts of photos that are already uploaded.
  document.getElementById('range-bgtol')?.addEventListener('change', async () => {
    for (const id of Object.keys(sources) as ViewId[]) {
      await processAndStoreView(sources[id]!, id, viewSlotsOrder);
    }
  });

  document.getElementById('file-triplane')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) {
      const buf = await file.arrayBuffer();
      await saveModelToOPFS('triplane.onnx', buf);
      checkStoredWeights();
    }
  });

  document.getElementById('file-decoder')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) {
      const buf = await file.arrayBuffer();
      await saveModelToOPFS('decoder.onnx', buf);
      checkStoredWeights();
    }
  });

  document.getElementById('btn-clear-models')?.addEventListener('click', async () => {
    await deleteModelFromOPFS('triplane.onnx');
    await deleteModelFromOPFS('decoder.onnx');
    checkStoredWeights();
    updateStorageInfo();
  });

  let wireframeActive = false;
  let autoRotateActive = false;

  document.getElementById('btn-reset-cam')?.addEventListener('click', () => {
    viewer?.resetCamera();
  });

  document.getElementById('btn-wireframe')?.addEventListener('click', () => {
    wireframeActive = !wireframeActive;
    viewer?.toggleWireframe(wireframeActive);
    const btn = document.getElementById('btn-wireframe');
    if (btn) {
      btn.className = wireframeActive
        ? 'p-2 rounded-lg bg-blue-600 text-white text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer'
        : 'p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer';
    }
  });

  document.getElementById('btn-autorotate')?.addEventListener('click', () => {
    autoRotateActive = !autoRotateActive;
    viewer?.toggleAutoRotate(autoRotateActive);
    const btn = document.getElementById('btn-autorotate');
    if (btn) {
      btn.className = autoRotateActive
        ? 'p-2 rounded-lg bg-blue-600 text-white text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer'
        : 'p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition-all flex items-center space-x-1.5 cursor-pointer';
    }
  });

  document.getElementById('shape-choice')?.addEventListener('change', (e) => {
    bodyShape = (e.target as HTMLInputElement).value as BodyShape;
    // Show the difference at once when a model is already on screen.
    if (hasModel && !isGenerating && Object.keys(uploadedViews).length > 0) startReconstruction();
  });

  document.getElementById('btn-generate')?.addEventListener('click', () => {
    startReconstruction();
  });

  document.getElementById('btn-export')?.addEventListener('click', async () => {
    if (!viewer) return;
    try {
      await viewer.exportGLB();
    } catch (err: any) {
      alert('Failed to export GLB model: ' + err.message);
    }
  });
}

async function checkStoredWeights() {
  const status = await getStoredModelStatus();
  const statusEl = document.getElementById('weights-status');
  if (!statusEl) return;

  if (status.triplaneBytes && status.decoderBytes) {
    statusEl.textContent = 'Weights Cached in OPFS';
    statusEl.className = 'text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20';
  } else {
    statusEl.textContent = 'Weights Missing';
    statusEl.className = 'text-[10px] px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20';
  }
}

async function updateStorageInfo() {
  const est = await getStorageEstimate();
  const quotaEl = document.getElementById('storage-quota');
  if (quotaEl && est.quota > 0) {
    const usedMB = (est.usage / (1024 * 1024)).toFixed(1);
    const quotaMB = (est.quota / (1024 * 1024)).toFixed(0);
    quotaEl.textContent = `Storage: ${usedMB} MB / ${quotaMB} MB`;
  }
}

async function startReconstruction() {
  isGenerating = true;
  updateGenerateButtonState();

  const overlay = document.getElementById('progress-overlay');
  const stageEl = document.getElementById('progress-stage');
  const percentEl = document.getElementById('progress-percent');
  const progressBar = document.getElementById('progress-bar');
  overlay?.classList.remove('hidden');
  // On a phone the viewer is below the settings.
  overlay?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  const updateProgress = (stage: string, percent: number) => {
    if (stageEl) stageEl.textContent = stage;
    if (percentEl) percentEl.textContent = `${percent}%`;
    if (progressBar) progressBar.style.width = `${percent}%`;
  };

  updateProgress('Spawning reconstruction worker...', 10);

  const viewsArray = Object.values(uploadedViews).filter(Boolean) as PreparedView[];
  const workerViews = viewsArray.map((v) => ({
    id: v.id,
    yaw: v.yaw,
    tensorCHW: v.tensorCHW,
    alpha: v.alpha,
    rgb: v.rgb,
  }));

  let triplaneBuffer: ArrayBuffer | undefined;
  let decoderBuffer: ArrayBuffer | undefined;

  if (reconstructionMode === 'hybrid_triposr') {
    updateProgress('Loading ONNX model buffers from OPFS...', 20);
    triplaneBuffer = (await loadModelFromOPFS('triplane.onnx')) || undefined;
    decoderBuffer = (await loadModelFromOPFS('decoder.onnx')) || undefined;
    if (!triplaneBuffer || !decoderBuffer) {
      alert('Hybrid TripoSR mode requires triplane.onnx and decoder.onnx weights in OPFS.');
      overlay?.classList.add('hidden');
      isGenerating = false;
      updateGenerateButtonState();
      return;
    }
  }

  if (worker) worker.terminate();
  worker = new Worker(new URL('./worker/reconstruct.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
    const msg = e.data;
    if (msg.type === 'progress') {
      updateProgress(msg.stage, msg.percent);
    } else if (msg.type === 'device') {
      const dot = document.getElementById('device-dot');
      const text = document.getElementById('device-text');
      if (dot && text) {
        text.textContent = `Backend: ${msg.provider.toUpperCase()} ${msg.hasF16 ? '(F16)' : ''}`;
        dot.className = `w-2 h-2 rounded-full ${msg.provider === 'webgpu' ? 'bg-emerald-500' : 'bg-amber-500'}`;
      }
    } else if (msg.type === 'result') {
      buildTimeMs = Math.round(msg.elapsedMs);
      viewer?.setMesh(msg.mesh);
      hasModel = true;

      const stats = viewer ? viewer.getStats() : { vertexCount: 0, triangleCount: 0 };
      const setText = (id: string, text: string) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
      };
      setText('stat-verts', stats.vertexCount.toLocaleString());
      setText('stat-tris', stats.triangleCount.toLocaleString());
      setText('stat-time', `${buildTimeMs}ms`);
      document.getElementById('stats-panel')?.classList.remove('hidden');

      overlay?.classList.add('hidden');
      isGenerating = false;
      updateGenerateButtonState();
      const exportBtn = document.getElementById('btn-export') as HTMLButtonElement;
      if (exportBtn) exportBtn.disabled = false;
    } else if (msg.type === 'error') {
      alert('Reconstruction error: ' + msg.message);
      overlay?.classList.add('hidden');
      isGenerating = false;
      updateGenerateButtonState();
    }
  };

  worker.onerror = (err) => {
    alert('Worker error: ' + err.message);
    overlay?.classList.add('hidden');
    isGenerating = false;
    updateGenerateButtonState();
  };

  const transferables: Transferable[] = [];
  if (triplaneBuffer) transferables.push(triplaneBuffer);
  if (decoderBuffer) transferables.push(decoderBuffer);

  const request: WorkerRequest = {
    type: 'reconstruct',
    params: {
      mode: reconstructionMode,
      views: workerViews,
      resolution,
      alphaThreshold,
      minHits,
      shape: bodyShape,
      smoothPasses,
    },
    triplaneBuffer,
    decoderBuffer,
  };
  worker.postMessage(request, transferables);
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
