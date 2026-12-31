import type { AnimationName } from '../../types/model';

export interface ObstaclePlatform {
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  topY: number;
}

export interface CoinPickup {
  id: string;
  x: number;
  y: number;
  z: number;
  collected: boolean;
}

export interface CharacterControlInput {
  forward: number; // -1..1 (W=+1, S=-1)
  strafe: number; // -1..1 (D=+1, A=-1)
  jumpPressed: boolean;
  dashPressed?: boolean;
  speed: number;
  arenaBound: number;
  platforms?: ObstaclePlatform[];
  gravityScale?: number;
}

export interface CharacterPhysicsState {
  x: number;
  y: number;
  z: number;
  vy: number;
  yaw: number;
  grounded: boolean;
  isMoving: boolean;
  activeAction: AnimationName;
  quirkyTimer: number;
  jumpsRemaining: number; // #44 double-jump
  dashTimer: number;      // #44 Shift dash
  dashCooldown: number;
  didDoubleJump?: boolean;
  didDash?: boolean;
}

export const DEFAULT_ARENA_PLATFORMS: ObstaclePlatform[] = [
  { x: -3.2, z: -2.6, halfW: 1.4, halfD: 1.4, topY: 0.9 },
  { x: 0.0, z: -5.2, halfW: 1.6, halfD: 1.4, topY: 1.85 },
  { x: 3.4, z: -2.8, halfW: 1.4, halfD: 1.4, topY: 2.75 },
];

export function createArenaCoins(): CoinPickup[] {
  return [
    { id: 'c1', x: -3.2, y: 1.45, z: -2.6, collected: false },
    { id: 'c2', x: 0.0, y: 2.4, z: -5.2, collected: false },
    { id: 'c3', x: 3.4, y: 3.3, z: -2.8, collected: false },
    { id: 'c4', x: 0.0, y: 0.75, z: 3.5, collected: false },
    { id: 'c5', x: 4.5, y: 0.75, z: 2.2, collected: false },
    { id: 'c6', x: -4.5, y: 0.75, z: 2.2, collected: false },
  ];
}

export function createInitialPhysicsState(): CharacterPhysicsState {
  return {
    x: 0,
    y: 0,
    z: 0,
    vy: 0,
    yaw: 0,
    grounded: true,
    isMoving: false,
    activeAction: 'Idle',
    quirkyTimer: 0,
    jumpsRemaining: 2,
    dashTimer: 0,
    dashCooldown: 0,
    didDoubleJump: false,
    didDash: false,
  };
}

/**
 * Pure frame-rate independent character movement, double-jump (#44), dash,
 * and obstacle platform collision step (#43).
 */
export function stepCharacterPhysics(
  state: CharacterPhysicsState,
  input: CharacterControlInput,
  dt: number,
  cameraYaw = 0
): CharacterPhysicsState {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  const next: CharacterPhysicsState = {
    ...state,
    didDoubleJump: false,
    didDash: false,
  };

  if (next.dashCooldown > 0) next.dashCooldown = Math.max(0, next.dashCooldown - safeDt);
  if (next.dashTimer > 0) next.dashTimer = Math.max(0, next.dashTimer - safeDt);

  let moveX = input.strafe;
  let moveZ = -input.forward;
  const mag = Math.hypot(moveX, moveZ);
  if (mag > 1) {
    moveX /= mag;
    moveZ /= mag;
  }

  const cosC = Math.cos(cameraYaw);
  const sinC = Math.sin(cameraYaw);
  const worldX = moveX * cosC + moveZ * sinC;
  const worldZ = -moveX * sinC + moveZ * cosC;

  if (input.dashPressed && next.dashCooldown <= 0) {
    next.dashTimer = 0.22;
    next.dashCooldown = 0.75;
    next.didDash = true;
  }

  const dashMult = next.dashTimer > 0 ? 2.25 : 1.0;
  next.isMoving = mag > 0.05 || next.dashTimer > 0;
  if (next.isMoving) {
    const dirX = mag > 0.05 ? worldX : Math.sin(next.yaw);
    const dirZ = mag > 0.05 ? worldZ : Math.cos(next.yaw);
    next.x += dirX * input.speed * dashMult * safeDt;
    next.z += dirZ * input.speed * dashMult * safeDt;

    const bound = Math.max(2, input.arenaBound);
    next.x = Math.max(-bound, Math.min(bound, next.x));
    next.z = Math.max(-bound, Math.min(bound, next.z));

    if (mag > 0.05) {
      const targetYaw = Math.atan2(worldX, worldZ);
      let diff = targetYaw - next.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      next.yaw += diff * Math.min(1, safeDt * 12);
    }
  }

  if (input.jumpPressed && (next.grounded || next.jumpsRemaining > 0)) {
    const wasAirborne = !next.grounded;
    next.vy = wasAirborne ? 6.4 : 6.8;
    next.grounded = false;
    next.jumpsRemaining = wasAirborne ? 0 : 1;
    next.didDoubleJump = wasAirborne;
  }

  const prevY = next.y;
  const gMult = input.gravityScale ?? 1.0;
  next.vy -= 18.5 * gMult * safeDt;
  next.y += next.vy * safeDt;

  // Support standing/landing on obstacle platforms (#43)
  let supportY = 0;
  if (input.platforms) {
    for (const plat of input.platforms) {
      const inside =
        Math.abs(next.x - plat.x) <= plat.halfW &&
        Math.abs(next.z - plat.z) <= plat.halfD;
      if (inside && prevY >= plat.topY - 0.12 && next.y <= plat.topY && next.vy <= 0) {
        if (plat.topY > supportY) supportY = plat.topY;
      }
    }
  }

  if (next.y <= supportY) {
    next.y = supportY;
    next.vy = 0;
    next.grounded = true;
    next.jumpsRemaining = 2;
  } else if (next.y > supportY + 0.02) {
    next.grounded = false;
  }

  if (next.quirkyTimer > 0) {
    next.quirkyTimer = Math.max(0, next.quirkyTimer - safeDt);
  }

  if (!next.grounded) {
    next.activeAction = 'Jump';
  } else if (next.quirkyTimer > 0) {
    next.activeAction = 'Quirky';
  } else if (next.dashTimer > 0 || (next.isMoving && input.speed >= 6.4)) {
    next.activeAction = 'Run';
  } else if (next.isMoving) {
    next.activeAction = 'Walk';
  } else {
    next.activeAction = 'Idle';
  }

  return next;
}

export function collectCoinsInRange(
  x: number,
  y: number,
  z: number,
  coins: CoinPickup[],
  radius = 0.95
): { collectedCount: number; newlyPicked: number } {
  let newlyPicked = 0;
  let collectedCount = 0;
  for (const c of coins) {
    if (c.collected) {
      collectedCount++;
      continue;
    }
    const dist = Math.hypot(x - c.x, y + 0.7 - c.y, z - c.z);
    if (dist <= radius) {
      c.collected = true;
      newlyPicked++;
      collectedCount++;
    }
  }
  return { collectedCount, newlyPicked };
}

/**
 * Computes uniform scale and vertical/horizontal translation offsets
 * to normalize an arbitrary bounding box to targetHeight grounded at y=0.
 */
export function computeBoxNormalization(
  min: [number, number, number],
  max: [number, number, number],
  targetHeight = 1.8
): { scale: number; offset: [number, number, number] } {
  const dx = max[0] - min[0];
  const dy = max[1] - min[1];
  const dz = max[2] - min[2];
  const maxSpan = Math.max(dx, dy, dz, 0.001);
  const scale = targetHeight / (dy > 0.001 ? dy : maxSpan);
  const cx = (min[0] + max[0]) * 0.5;
  const cz = (min[2] + max[2]) * 0.5;
  return {
    scale,
    offset: [-cx * scale, -min[1] * scale, -cz * scale],
  };
}
