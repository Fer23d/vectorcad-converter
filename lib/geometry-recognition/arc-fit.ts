import type { CadPoint } from "@/types/cad-geometry";
import { fitCircle, type CircleFitOptions } from "@/lib/geometry-recognition/circle-fit";
import { boundsDiagonal, clamp, distance, normalizeAngle } from "@/lib/geometry-recognition/geometry-utils";

export type ArcFitOptions = CircleFitOptions & {
  /** Minimum number of vertices; a 3-point curve always fits a circle, so be strict. */
  minimumArcPoints?: number;
  /** Minimum swept angle in radians. */
  minimumSweep?: number;
  /** Maximum swept angle in radians; larger sweeps are treated as circles. */
  maximumSweep?: number;
  /** Minimum sagitta/chord ratio; below this the curve is practically a straight line. */
  minimumBulge?: number;
};

export type ArcFitResult = {
  center: CadPoint;
  radius: number;
  /** Counter-clockwise in document space (Y-down), start -> end. */
  startAngle: number;
  endAngle: number;
  sweep: number;
  residual: number;
  confidence: number;
};

const defaults = {
  minimumArcPoints: 5,
  minimumSweep: (20 * Math.PI) / 180,
  maximumSweep: (340 * Math.PI) / 180,
  minimumBulge: 0.04,
};

function wrapDelta(delta: number) {
  const fullTurn = Math.PI * 2;
  let value = delta % fullTurn;
  if (value > Math.PI) value -= fullTurn;
  if (value < -Math.PI) value += fullTurn;
  return value;
}

/**
 * Fits a circular arc to an open path. The path must advance monotonically
 * around the center (no S-curves or zig-zags). Direction is normalized so the
 * returned arc always runs counter-clockwise from startAngle to endAngle.
 */
export function fitArc(points: CadPoint[], options: ArcFitOptions = {}): ArcFitResult | null {
  const settings = { ...defaults, ...options };
  if (points.length < settings.minimumArcPoints) return null;

  const circle = fitCircle(points, {
    ...options,
    minimumPoints: Math.min(options.minimumPoints ?? 8, points.length),
    minimumCoverageRatio: 0,
  });
  if (!circle) return null;

  const angles = points.map((point) => Math.atan2(point.y - circle.center.y, point.x - circle.center.x));
  const deltas = angles.slice(1).map((angle, index) => wrapDelta(angle - angles[index]));
  const positive = deltas.filter((delta) => delta > 1e-6).length;
  const negative = deltas.filter((delta) => delta < -1e-6).length;
  // Every step must go the same way around the center.
  if (positive > 0 && negative > 0) return null;
  const direction = positive >= negative ? 1 : -1;
  const sweep = Math.abs(deltas.reduce((sum, delta) => sum + delta, 0));
  if (sweep < settings.minimumSweep || sweep > settings.maximumSweep) return null;

  const first = points[0];
  const last = points[points.length - 1];
  const chord = distance(first, last);
  const diagonal = boundsDiagonal(points);
  if (chord < Number.EPSILON || diagonal < Number.EPSILON) return null;
  const sagitta = circle.radius * (1 - Math.cos(Math.min(sweep, Math.PI) / 2));
  if (sagitta / chord < settings.minimumBulge) return null;

  const firstAngle = normalizeAngle(angles[0]);
  const lastAngle = normalizeAngle(angles[angles.length - 1]);
  const radialScore = clamp(1 - circle.residual / Math.max(circle.radius * (options.maxRelativeResidual ?? 0.025), Number.EPSILON));

  return {
    center: circle.center,
    radius: circle.radius,
    startAngle: direction === 1 ? firstAngle : lastAngle,
    endAngle: direction === 1 ? lastAngle : firstAngle,
    sweep,
    residual: circle.residual,
    confidence: radialScore,
  };
}
