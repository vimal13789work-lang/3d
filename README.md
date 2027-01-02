# Cartoon 3D Offline

Turns 2-5 photos of a cartoon character into a coloured `.glb` model, entirely in the browser.

## Engine (`src/engine`)

| File | Job |
| --- | --- |
| `cutout.ts` | Removes the background |
| `views.ts` | Matches the size of all photos by character height |
| `silhouette.ts` | Outlines, limbs and small bumps such as noses |
| `field.ts` | Combines the outlines into a rounded 3D shape |
| `mesh.ts` | Closed, smooth surface (Surface Nets + Taubin smoothing) |
| `paint.ts` | Colours each point from the photos that can see it |
| `triplane.ts` | TripoSR axes, sampling and density for hybrid mode |
| `reconstruct.ts` | Runs the steps in order, inside a web worker |

## Commands

```
bun install
bun run dev
bun run test
bun run build
```

Hybrid mode needs your own `triplane.onnx` and `decoder.onnx`. Its runtime is downloaded
once from jsDelivr, then cached for offline use.
