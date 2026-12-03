import type { SendInput } from './cdp-input.js';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClickPlan {
  /** Pointer positions before the press; the last one is the target. 3 to 6 points. */
  path: Point[];
  /** Pause after each move, in ms. */
  moveDelaysMs: number[];
  target: Point;
  /** Time between mouse down and mouse up, in ms. */
  holdMs: number;
}

const between = (random: () => number, min: number, max: number) => min + random() * (max - min);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * A human-like click: the pointer travels from where it was (or a random
 * point) to a random spot inside the button, away from its exact center, over
 * 3 to 6 points on a slightly curved path, then presses for a random time.
 */
export function planHumanClick(rect: Rect, viewport: { width: number; height: number }, from: Point | null, random: () => number = Math.random): ClickPlan {
  // Inside the inner 60% of the button, never the exact center.
  let tx = rect.x + rect.width * between(random, 0.2, 0.8);
  let ty = rect.y + rect.height * between(random, 0.25, 0.75);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  if (Math.abs(tx - cx) < 1 && Math.abs(ty - cy) < 1) {
    tx = cx + Math.max(1, rect.width * 0.15);
    ty = cy + Math.max(1, rect.height * 0.1);
  }
  const target = { x: Math.round(tx * 10) / 10, y: Math.round(ty * 10) / 10 };
  const start = from ?? { x: between(random, 0, viewport.width), y: between(random, 0, viewport.height) };

  const steps = 3 + Math.floor(random() * 4); // 3..6 points including the target
  const bend = between(random, -0.25, 0.25);
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  const path: Point[] = [];
  for (let i = 1; i <= steps; i += 1) {
    if (i === steps) {
      path.push(target);
      break;
    }
    const t = i / steps;
    const curve = Math.sin(Math.PI * t) * bend;
    const jitter = () => between(random, -3, 3);
    path.push({
      x: Math.round(clamp(start.x + dx * t - dy * curve + jitter(), 0, viewport.width) * 10) / 10,
      y: Math.round(clamp(start.y + dy * t + dx * curve + jitter(), 0, viewport.height) * 10) / 10,
    });
  }
  return {
    path,
    moveDelaysMs: path.map(() => Math.round(between(random, 12, 45))),
    target,
    holdMs: Math.round(between(random, 60, 160)),
  };
}

/** Play a click plan through Input.dispatchMouseEvent only. */
export async function runClickPlan(send: SendInput, plan: ClickPlan, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (const [i, point] of plan.path.entries()) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
    await sleep(plan.moveDelaysMs[i] ?? 20);
  }
  const { x, y } = plan.target;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(plan.holdMs);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
