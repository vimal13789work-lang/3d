import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';
import viteConfigText from '../../vite.config.ts?raw';
import iconSvgText from '../../public/icon.svg?raw';
import {
  buildOfflineEmbedSnippet,
  buildReactMascotSnippet,
  buildStandaloneMascotHtml,
  buildWebComponentSnippet,
} from '../engines/mascot/embedGenerator';
import {
  createArenaCoins,
  createInitialPhysicsState,
  DEFAULT_ARENA_PLATFORMS,
  stepCharacterPhysics,
} from '../engines/playground/characterPhysics';

describe('Playground Arcade Physics, Mascot Snippets, 3D-Labs Branding & PWA Config', () => {
  it('supports double-jump, Shift dash with cooldown, obstacle platform landing, and coin collectibles', () => {
    let state = createInitialPhysicsState();
    expect(state.jumpsRemaining).toBe(2);

    // 1. Trigger dash and verify speed burst + cooldown
    state = stepCharacterPhysics(
      state,
      { forward: 1, strafe: 0, jumpPressed: false, dashPressed: true, speed: 5, arenaBound: 10 },
      0.04
    );
    expect(state.didDash).toBe(true);
    expect(state.dashCooldown).toBeGreaterThan(0);

    // 2. First jump into air, then second mid-air double-jump
    state = stepCharacterPhysics(
      state,
      { forward: 0, strafe: 0, jumpPressed: true, speed: 5, arenaBound: 10 },
      0.04
    );
    expect(state.grounded).toBe(false);
    expect(state.jumpsRemaining).toBe(1);

    state = stepCharacterPhysics(
      state,
      { forward: 0, strafe: 0, jumpPressed: true, speed: 5, arenaBound: 10 },
      0.04
    );
    expect(state.didDoubleJump).toBe(true);
    expect(state.jumpsRemaining).toBe(0);

    // 3. Land cleanly atop an obstacle platform (#43)
    const plat = DEFAULT_ARENA_PLATFORMS[0];
    let abovePlat = {
      ...createInitialPhysicsState(),
      x: plat.x,
      z: plat.z,
      y: plat.topY + 0.12,
      vy: -3.5,
      grounded: false,
    };
    for (let i = 0; i < 6; i++) {
      abovePlat = stepCharacterPhysics(
        abovePlat,
        {
          forward: 0,
          strafe: 0,
          jumpPressed: false,
          speed: 5,
          arenaBound: 10,
          platforms: DEFAULT_ARENA_PLATFORMS,
        },
        0.04
      );
    }
    expect(abovePlat.grounded).toBe(true);
    expect(abovePlat.y).toBeCloseTo(plat.topY, 3);

    const coins = createArenaCoins();
    expect(coins.length).toBeGreaterThanOrEqual(6);
    expect(coins.every((c) => !c.collected)).toBe(true);
  });

  it('generates 3D-Labs offline Web Component, React hook, JS snippet, and standalone HTML without CDN', () => {
    const js = buildOfflineEmbedSnippet('hero.glb');
    expect(js).toContain('3D-Labs');
    expect(js).not.toContain('https://');

    const wc = buildWebComponentSnippet('hero.glb');
    expect(wc).toContain('<three-labs-mascot');
    expect(wc).toContain('reduced-motion="auto"');

    const react = buildReactMascotSnippet('hero.glb');
    expect(react).toContain('MascotOverlay');
    expect(react).toContain('hero.glb');

    const html = buildStandaloneMascotHtml('Red Bot', new Uint8Array([1, 2, 3, 4]));
    expect(html).toContain('3D-Labs Offline Mascot');
    expect(html).not.toContain('KinetiGLB');
  });

  it('configures 3D-Labs branding and PWA manifest/precaching cleanly', () => {
    expect(indexHtml).toContain('3D-Labs');
    expect(indexHtml).not.toContain('KinetiGLB');
    expect(indexHtml).toContain('apple-touch-icon.png');

    expect(viteConfigText).toContain("name: '3D-Labs — Offline 3D Character Studio'");
    expect(viteConfigText).toContain("short_name: '3D-Labs'");
    expect(viteConfigText).toContain('pwa-192x192.png');
    expect(viteConfigText).toContain('pwa-512x512.png');
    expect(viteConfigText).toContain('pwa-maskable-512x512.png');
    expect(viteConfigText).toContain('VitePWA');

    expect(iconSvgText).toContain('<svg');
  });
});
