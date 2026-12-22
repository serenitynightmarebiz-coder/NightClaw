export type Point = { x: number; y: number };

export type PointerPathOptions = {
  mode?: "curved" | "teleport";
  steps?: number;
  curve?: number;
  overshoot?: boolean;
  jitter?: number;
  rng?: () => number;
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

export function buildPointerPath(from: Point, to: Point, options: PointerPathOptions = {}): Point[] {
  if (options.mode === "teleport") {
    return [{ ...to }];
  }
  const rng = options.rng ?? Math.random;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(4, Math.round(options.steps ?? Math.min(40, Math.max(8, distance / 18))));
  const curve = options.curve ?? 0.12;
  const normal = distance === 0 ? { x: 0, y: 0 } : { x: -(to.y - from.y) / distance, y: (to.x - from.x) / distance };
  const bend = distance * curve * (rng() < 0.5 ? 1 : -1);
  const c1 = { x: lerp(from.x, to.x, 0.33) + normal.x * bend, y: lerp(from.y, to.y, 0.33) + normal.y * bend };
  const c2 = { x: lerp(from.x, to.x, 0.66) + normal.x * bend * 0.6, y: lerp(from.y, to.y, 0.66) + normal.y * bend * 0.6 };
  const points: Point[] = [];
  const jitter = options.jitter ?? 0.8;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const point = cubicBezier(from, c1, c2, to, t);
    const j = jitter > 0 && i < steps ? (rng() - 0.5) * 2 * jitter : 0;
    points.push({ x: point.x + j, y: point.y - j });
  }
  if (options.overshoot !== false && distance > 24) {
    const dx = (to.x - from.x) / distance;
    const dy = (to.y - from.y) / distance;
    const overshoot = Math.min(8, Math.max(2, distance * 0.04));
    const past = { x: to.x + dx * overshoot, y: to.y + dy * overshoot };
    const settle = { x: to.x + dx * overshoot * 0.2, y: to.y + dy * overshoot * 0.2 };
    points.push(past, settle, { ...to });
  } else {
    points.push({ ...to });
  }
  return points;
}
