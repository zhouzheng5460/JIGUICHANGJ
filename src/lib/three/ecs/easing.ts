/**
 * 状态动画统一缓动：cubic-bezier(0.16, 1, 0.3, 1)。
 * 从 rack-scene.ts 抽出，供 ECS-lite motionSystem 与现有动画路径共用，
 * 避免两处 Newton-Raphson 实现漂移。
 */

const EASE_X1 = 0.16;
const EASE_Y1 = 1;
const EASE_X2 = 0.3;
const EASE_Y2 = 1;

function bezierAxis(t: number, a1: number, a2: number): number {
  const inv = 1 - t;
  return 3 * inv * inv * t * a1 + 3 * inv * t * t * a2 + t * t * t;
}

export function cubicBezierEase(x: number): number {
  const target = Math.min(1, Math.max(0, x));
  let t = target;
  for (let i = 0; i < 6; i += 1) {
    const error = bezierAxis(t, EASE_X1, EASE_X2) - target;
    if (Math.abs(error) < 1e-5) break;
    const inv = 1 - t;
    const derivative =
      3 * inv * inv * EASE_X1 +
      6 * inv * t * (EASE_X2 - EASE_X1) +
      3 * t * t * (1 - EASE_X2);
    if (Math.abs(derivative) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - error / derivative));
  }
  return bezierAxis(t, EASE_Y1, EASE_Y2);
}
