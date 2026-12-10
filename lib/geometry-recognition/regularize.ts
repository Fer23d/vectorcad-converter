import type { CadPoint } from "@/types/cad-geometry";
import { distance } from "@/lib/geometry-recognition/geometry-utils";

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * Rotates a segment around its midpoint so it becomes exactly horizontal or
 * vertical when it is already within `toleranceDegrees` of an axis.
 */
export function snapSegmentToAxis(start: CadPoint, end: CadPoint, toleranceDegrees: number): { start: CadPoint; end: CadPoint; snapped: "horizontal" | "vertical" | null } {
  if (toleranceDegrees <= 0) return { start, end, snapped: null };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.hypot(dx, dy) < Number.EPSILON) return { start, end, snapped: null };
  const angle = Math.atan2(Math.abs(dy), Math.abs(dx));
  const tolerance = toRadians(toleranceDegrees);
  const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const half = Math.hypot(dx, dy) / 2;
  if (angle <= tolerance) {
    const direction = dx >= 0 ? 1 : -1;
    return { start: { x: midpoint.x - direction * half, y: midpoint.y }, end: { x: midpoint.x + direction * half, y: midpoint.y }, snapped: "horizontal" };
  }
  if (Math.PI / 2 - angle <= tolerance) {
    const direction = dy >= 0 ? 1 : -1;
    return { start: { x: midpoint.x, y: midpoint.y - direction * half }, end: { x: midpoint.x, y: midpoint.y + direction * half }, snapped: "vertical" };
  }
  return { start, end, snapped: null };
}

function interiorAngle(previous: CadPoint, current: CadPoint, next: CadPoint) {
  const ax = previous.x - current.x;
  const ay = previous.y - current.y;
  const bx = next.x - current.x;
  const by = next.y - current.y;
  const denominator = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (denominator < Number.EPSILON) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / denominator)));
}

/**
 * Detects a four-corner closed path whose corners are all right angles and
 * returns it as a perfect rectangle (axis-aligned when close to the axes).
 */
export function regularizeRectangle(points: CadPoint[], angleToleranceDegrees: number, axisToleranceDegrees: number): CadPoint[] | null {
  const open = points.length > 1 && distance(points[0], points[points.length - 1]) < 1e-9 ? points.slice(0, -1) : points;
  if (open.length !== 4) return null;
  const tolerance = toRadians(angleToleranceDegrees);
  for (let index = 0; index < 4; index += 1) {
    const angle = interiorAngle(open[(index + 3) % 4], open[index], open[(index + 1) % 4]);
    if (Math.abs(angle - Math.PI / 2) > tolerance) return null;
  }

  const center = { x: open.reduce((sum, point) => sum + point.x, 0) / 4, y: open.reduce((sum, point) => sum + point.y, 0) / 4 };
  // Average the two edge directions to get the rectangle orientation.
  const edgeA = { x: open[1].x - open[0].x + open[2].x - open[3].x, y: open[1].y - open[0].y + open[2].y - open[3].y };
  let rotation = Math.atan2(edgeA.y, edgeA.x);
  const axis = Math.PI / 2;
  const nearest = Math.round(rotation / axis) * axis;
  if (Math.abs(rotation - nearest) <= toRadians(axisToleranceDegrees)) rotation = nearest;

  const ux = Math.cos(rotation);
  const uy = Math.sin(rotation);
  const vx = -uy;
  const vy = ux;
  const project = (point: CadPoint) => ({ u: (point.x - center.x) * ux + (point.y - center.y) * uy, v: (point.x - center.x) * vx + (point.y - center.y) * vy });
  const projected = open.map(project);
  const halfWidth = projected.reduce((sum, point) => sum + Math.abs(point.u), 0) / 4;
  const halfHeight = projected.reduce((sum, point) => sum + Math.abs(point.v), 0) / 4;
  if (halfWidth < Number.EPSILON || halfHeight < Number.EPSILON) return null;

  const signs = projected.map((point) => ({ su: point.u >= 0 ? 1 : -1, sv: point.v >= 0 ? 1 : -1 }));
  return signs.map(({ su, sv }) => ({
    x: center.x + su * halfWidth * ux + sv * halfHeight * vx,
    y: center.y + su * halfWidth * uy + sv * halfHeight * vy,
  }));
}
