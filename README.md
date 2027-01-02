# Cartoon 3D Offline

Turns 2-5 photos of a cartoon character into a coloured `.glb` model, entirely in the browser.

## Engine (`src/engine`)

| File | Job |
| --- | --- |
| `sheet.ts` | Splits character sheets and recognises each view |
| `cutout.ts` | Removes the background and floor shadow |
| `views.ts` | Matches the size of all photos by character height |
| `silhouette.ts` | Outlines, limbs and small bumps such as noses |
| `field.ts` | Combines the outlines into a rounded 3D shape |
| `mesh.ts` | Closed, smooth surface (Surface Nets + Taubin smoothing) |
| `paint.ts` | Builds a sharp texture from the photos that can see each point |
| `triplane.ts` | TripoSR axes, sampling and density for hybrid mode |
| `reconstruct.ts` | Runs the steps in order, inside a web worker |

## Photos

Upload one character sheet or several photos. Captions are read with Tesseract (bundled, offline).
Without captions, views are recognised by outline, symmetry, eyes and feet. Wrong labels can be
changed under each picture, or use the Manual tab. Left and right mean the character's own sides:
in the right-side photo the character looks to the right.

## Body shape

- Automatic: boxy only where the photos show a flat-topped block, otherwise round
- Rounded: the same block with soft, rounded corners
- Box-shaped: sharp corners; characters without a block get a squarer body

## Commands

```
bun install
bun run dev
bun run test
bun run build
```

Hybrid mode needs your own `triplane.onnx` and `decoder.onnx`. Its runtime is downloaded
once from jsDelivr, then cached for offline use.
