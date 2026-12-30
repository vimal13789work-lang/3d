import type { AnimationName } from '../../types/model';

export interface CharacterControlInput {
  forward: number; // -1..1 (W=+1, S=-1)
  strafe: number; // -1..1 (D=+1, A=-1)
  jumpPressed: boolean;
  speed: number;
  arenaBound: number;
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
  };
}

/**
 * Pure frame-rate independent character movement & jump physics step.
 */
export function stepCharacterPhysics(
  state: CharacterPhysicsState,
  input: CharacterControlInput,
  dt: number,
  cameraYaw = 0
): CharacterPhysicsState {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  const next = { ...state };

  let moveX = input.strafe;
  let moveZ = -input.forward;
  const mag = Math.hypot(moveX, moveZ);
  if (mag > 1) {
    moveX /= mag;
    moveZ /= mag;
  }

  // Rotate movement vector by camera azimuth so W always moves away from camera
  const cosC = Math.cos(cameraYaw);
  const sinC = Math.sin(cameraYaw);
  const worldX = moveX * cosC + moveZ * sinC;
  const worldZ = -moveX * sinC + moveZ * cosC;

  next.isMoving = mag > 0.05;
  if (next.isMoving) {
    next.x += worldX * input.speed * safeDt;
    next.z += worldZ * input.speed * safeDt;

    const bound = Math.max(2, input.arenaBound);
    next.x = Math.max(-bound, Math.min(bound, next.x));
    next.z = Math.max(-bound, Math.min(bound, next.z));

    const targetYaw = Math.atan2(worldX, worldZ);
    let diff = targetYaw - next.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    next.yaw += diff * Math.min(1, safeDt * 12);
  }

  if (input.jumpPressed && next.grounded) {
    next.vy = 6.8;
    next.grounded = false;
  }

  // Apply gravity
  next.vy -= 18.5 * safeDt;
  next.y += next.vy * safeDt;
  if (next.y <= 0) {
    next.y = 0;
    next.vy = 0;
    next.grounded = true;
  }

  if (next.quirkyTimer > 0) {
    next.quirkyTimer = Math.max(0, next.quirkyTimer - safeDt);
  }

  if (!next.grounded) {
    next.activeAction = 'Jump';
  } else if (next.quirkyTimer > 0) {
    next.activeAction = 'Quirky';
  } else if (next.isMoving) {
    next.activeAction = 'Walk';
  } else {
    next.activeAction = 'Idle';
  }

  return next;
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
