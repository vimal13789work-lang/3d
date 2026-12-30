export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Generates a copyable self-hosted HTML/JS embed snippet referencing a local .glb file
 * (zero external CDN calls when paired with self-hosted three.js / mascot-widget.js).
 */
export function buildOfflineEmbedSnippet(modelFileName: string): string {
  const safeName = modelFileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `<!-- Offline Website Mascot Embed (Self-Hosted) -->
<script type="module">
  import { initMascotOverlay } from './mascot-widget.js';

  initMascotOverlay({
    modelUrl: './models/${safeName}',
    headerSelector: 'header',
    footerSelector: 'footer',
    reactionSelector: '[data-mascot-react]',
    maxHeightPx: 54
  });
</script>`;
}

/**
 * Builds a complete, standalone, zero-server HTML file embedding the <500 KB .glb
 * as a Base64 payload inside the script for offline previewing/sharing.
 */
export function buildStandaloneMascotHtml(
  modelName: string,
  glbBytes: Uint8Array
): string {
  const base64Glb = uint8ToBase64(glbBytes);
  const safeTitle = modelName.replace(/[<>]/g, '');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — Offline Mascot Bundle</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; background: #0b0d12; color: #f4f5f7; }
    header, footer { padding: 24px 32px; background: #121620; border-bottom: 1px solid #263042; }
    main { max-width: 780px; margin: 48px auto; padding: 0 24px; min-height: 110vh; }
    button { background: #f59e0b; color: #0b0d12; border: 0; padding: 10px 18px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <header><strong>${safeTitle}</strong> — Offline Mascot Demo</header>
  <main>
    <h1>Standalone Offline Bundle</h1>
    <p>Embedded .glb size: ${(glbBytes.byteLength / 1024).toFixed(1)} KB (Base64 payload ready for Three.js GLTFLoader).</p>
    <button data-mascot-react onclick="document.getElementById('mascot-msg').textContent = 'Mascot reaction triggered!'">Trigger Reaction</button>
    <p id="mascot-msg"></p>
  </main>
  <footer>Website Footer Zone</footer>
  <script>
    window.__EMBEDDED_GLB_BASE64__ = "${base64Glb}";
  </script>
</body>
</html>`;
}
