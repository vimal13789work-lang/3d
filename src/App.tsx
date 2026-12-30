import { useEffect, useRef, useState } from 'react';

type Vec3 = [number, number, number];
type Face = number[];
type ShapeKind = 'cube' | 'octahedron' | 'icosahedron' | 'pyramid';

interface Mesh {
  vertices: Vec3[];
  faces: Face[];
}

function createCube(): Mesh {
  const vertices: Vec3[] = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ];
  const faces: Face[] = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 4, 7, 3],
    [1, 2, 6, 5],
  ];
  return { vertices, faces };
}

function createOctahedron(): Mesh {
  const s = 1.35;
  const vertices: Vec3[] = [
    [0, s, 0],
    [s, 0, 0],
    [0, 0, s],
    [-s, 0, 0],
    [0, 0, -s],
    [0, -s, 0],
  ];
  const faces: Face[] = [
    [0, 2, 1],
    [0, 3, 2],
    [0, 4, 3],
    [0, 1, 4],
    [5, 1, 2],
    [5, 2, 3],
    [5, 3, 4],
    [5, 4, 1],
  ];
  return { vertices, faces };
}

function createPyramid(): Mesh {
  const vertices: Vec3[] = [
    [0, 1.3, 0],
    [-1.15, -0.95, 1.15],
    [1.15, -0.95, 1.15],
    [1.15, -0.95, -1.15],
    [-1.15, -0.95, -1.15],
  ];
  const faces: Face[] = [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 4],
    [0, 4, 1],
    [4, 3, 2, 1],
  ];
  return { vertices, faces };
}

function createIcosahedron(): Mesh {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3[] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ];
  const scale = 0.85;
  const vertices: Vec3[] = raw.map(([x, y, z]) => [x * scale, y * scale, z * scale]);
  const faces: Face[] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  return { vertices, faces };
}

function getMesh(shape: ShapeKind): Mesh {
  switch (shape) {
    case 'cube':
      return createCube();
    case 'octahedron':
      return createOctahedron();
    case 'pyramid':
      return createPyramid();
    case 'icosahedron':
      return createIcosahedron();
  }
}

function rotatePoint([x, y, z]: Vec3, rx: number, ry: number): Vec3 {
  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;

  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  const y2 = y * cosX - z1 * sinX;
  const z2 = y * sinX + z1 * cosX;

  return [x1, y2, z2];
}

function computeNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shape, setShape] = useState<ShapeKind>('icosahedron');
  const [wireframeOnly, setWireframeOnly] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);

  const rotationRef = useRef({ rx: 0.45, ry: 0.65 });
  const zoomRef = useRef(1);
  const draggingRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let frameId = 0;
    const lightDir: Vec3 = [0.45, 0.7, 0.55];
    const lightLen = Math.hypot(...lightDir);
    const lx = lightDir[0] / lightLen;
    const ly = lightDir[1] / lightLen;
    const lz = lightDir[2] / lightLen;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const mesh = getMesh(shape);

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      if (autoRotate && !draggingRef.current.active) {
        rotationRef.current.ry += 0.008;
        rotationRef.current.rx += 0.003;
      }

      ctx.clearRect(0, 0, width, height);

      // Subtle radial backdrop
      const grad = ctx.createRadialGradient(
        width / 2,
        height / 2,
        20,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.6
      );
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.12)');
      grad.addColorStop(1, 'rgba(10, 10, 12, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      const { rx, ry } = rotationRef.current;
      const transformed = mesh.vertices.map((v) => rotatePoint(v, rx, ry));

      const cameraDist = 4.6;
      const fov = Math.min(width, height) * 0.68 * zoomRef.current;

      const projected = transformed.map(([x, y, z]) => {
        const depth = cameraDist - z;
        const scale = fov / Math.max(0.5, depth);
        return {
          x: width / 2 + x * scale,
          y: height / 2 - y * scale,
          z,
        };
      });

      const sortableFaces = mesh.faces.map((face) => {
        const avgZ =
          face.reduce((acc, idx) => acc + transformed[idx][2], 0) / face.length;
        const normal = computeNormal(
          transformed[face[0]],
          transformed[face[1]],
          transformed[face[2]]
        );
        return { face, avgZ, normal };
      });

      sortableFaces.sort((a, b) => a.avgZ - b.avgZ);

      for (const { face, normal } of sortableFaces) {
        if (!wireframeOnly && normal[2] < 0) {
          continue;
        }

        ctx.beginPath();
        face.forEach((idx, i) => {
          const p = projected[idx];
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();

        if (!wireframeOnly) {
          const intensity = Math.max(
            0.18,
            normal[0] * lx + normal[1] * ly + normal[2] * lz
          );
          const r = Math.round(24 + intensity * 46);
          const g = Math.round(85 + intensity * 125);
          const b = Math.round(145 + intensity * 105);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fill();
          ctx.strokeStyle = 'rgba(186, 230, 253, 0.35)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        } else {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }

      frameId = requestAnimationFrame(render);
    };

    frameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', resize);
    };
  }, [shape, wireframeOnly, autoRotate]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = { active: true, x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current.active) return;
    const dx = e.clientX - draggingRef.current.x;
    const dy = e.clientY - draggingRef.current.y;
    draggingRef.current.x = e.clientX;
    draggingRef.current.y = e.clientY;
    rotationRef.current.ry += dx * 0.01;
    rotationRef.current.rx += dy * 0.01;
  };

  const handlePointerUp = () => {
    draggingRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const next = zoomRef.current - e.deltaY * 0.001;
    zoomRef.current = Math.min(2.2, Math.max(0.5, next));
  };

  const resetView = () => {
    rotationRef.current = { rx: 0.45, ry: 0.65 };
    zoomRef.current = 1;
  };

  const shapes: { id: ShapeKind; label: string }[] = [
    { id: 'icosahedron', label: 'Icosahedron' },
    { id: 'cube', label: 'Cube' },
    { id: 'octahedron', label: 'Octahedron' },
    { id: 'pyramid', label: 'Pyramid' },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-neutral-950 text-neutral-100">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 px-6 py-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white">3D</h1>
          <p className="text-xs text-neutral-400">
            Scaffolded from empty repository <span className="text-neutral-300">vimal13789work-lang/3d</span> (contained only README.md). Drag to orbit, scroll to zoom.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {shapes.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setShape(item.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                shape === item.id
                  ? 'bg-sky-500 text-neutral-950'
                  : 'border border-neutral-800 bg-neutral-900 text-neutral-300 hover:bg-neutral-800'
              }`}
            >
              {item.label}
            </button>
          ))}

          <button
            type="button"
            onClick={() => setWireframeOnly((v) => !v)}
            className="rounded-md border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:bg-neutral-800"
          >
            {wireframeOnly ? 'Shaded' : 'Wireframe'}
          </button>

          <button
            type="button"
            onClick={() => setAutoRotate((v) => !v)}
            className="rounded-md border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:bg-neutral-800"
          >
            {autoRotate ? 'Pause' : 'Spin'}
          </button>

          <button
            type="button"
            onClick={resetView}
            className="rounded-md border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:bg-neutral-800"
          >
            Reset
          </button>
        </div>
      </header>

      <main className="relative flex-1">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          className="h-[calc(100vh-73px)] w-full cursor-grab touch-none active:cursor-grabbing"
        />
      </main>
    </div>
  );
}
