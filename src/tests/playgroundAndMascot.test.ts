import { describe, expect, it } from 'vitest';
import {
  buildOfflineEmbedSnippet,
  buildStandaloneMascotHtml,
} from '../engines/mascot/embedGenerator';
import {
  computeBoxNormalization,
  createInitialPhysicsState,
  stepCharacterPhysics,
} from '../engines/playground/characterPhysics';

describe('Engine 3 & Engine 4: Playground Physics & Mascot Embed', () => {
  it('moves character forward, clamps arena bounds, and executes jump physics', () => {
    let state = createInitialPhysicsState();

    // Move forward (W) for 10 steps
    for (let i = 0; i < 10; i++) {
      state = stepCharacterPhysics(
        state,
        { forward: 1, strafe: 0, jumpPressed: false, speed: 5, arenaBound: 10 },
        0.04
      );
    }
    expect(state.z).toBeLessThan(0);
    expect(state.activeAction).toBe('Walk');

    // Trigger jump
    state = stepCharacterPhysics(
      state,
      { forward: 0, strafe: 0, jumpPressed: true, speed: 5, arenaBound: 10 },
      0.04
    );
    expect(state.grounded).toBe(false);
    expect(state.y).toBeGreaterThan(0);
    expect(state.activeAction).toBe('Jump');

    // Simulate gravity until landed
    for (let i = 0; i < 40; i++) {
      state = stepCharacterPhysics(
        state,
        { forward: 0, strafe: 0, jumpPressed: false, speed: 5, arenaBound: 10 },
        0.04
      );
    }
    expect(state.grounded).toBe(true);
    expect(state.y).toBe(0);
    expect(state.activeAction).toBe('Idle');
  });

  it('normalizes arbitrary Box3 bounds to height 1.8 grounded at y=0', () => {
    const norm = computeBoxNormalization([-2, 5, -4], [6, 14, 4], 1.8);
    expect(norm.scale).toBeCloseTo(1.8 / 9, 5);
    // Min y * scale + offset.y should equal 0
    expect(5 * norm.scale + norm.offset[1]).toBeCloseTo(0, 5);
  });

  it('generates offline mascot embed snippet and standalone HTML without alert()', () => {
    const snippet = buildOfflineEmbedSnippet('amber-mascot.glb');
    expect(snippet).toContain('./models/amber-mascot.glb');
    expect(snippet).not.toContain('https://');

    const fakeGlb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
    const html = buildStandaloneMascotHtml('Amber Mascot', fakeGlb);
    expect(html).toContain('window.__EMBEDDED_GLB_BASE64__');
    expect(html).not.toContain('alert(');
  });
});
