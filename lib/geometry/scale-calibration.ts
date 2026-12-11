import type { Unit } from "@/types/vector";

export type ScalePoint = { x: number; y: number };

export type ScaleCalibrationInput = {
  pointA: ScalePoint;
  pointB: ScalePoint;
  /** Real-world length between the two points, in the document unit. */
  realDistance: number;
  /** Size of the image/document the points are expressed in (same pixel space). */
  sourceWidth: number;
  sourceHeight: number;
};

export type ScaleCalibration = {
  pixelDistance: number;
  unitsPerPixel: number;
  pixelsPerUnit: number;
  realWidth: number;
  realHeight: number;
};

export type ScaleCalibrationResult =
  | { ok: true; value: ScaleCalibration }
  | { ok: false; error: "INVALID_SIZE" | "INVALID_DISTANCE" | "POINTS_TOO_CLOSE" };

/** Smallest usable reference segment, in pixels. Shorter segments amplify click error. */
export const MIN_CALIBRATION_PIXELS = 8;

const round = (value: number, digits = 3) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export function pixelDistance(a: ScalePoint, b: ScalePoint) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Derives the full real-world size of the drawing from one known measurement.
 * Scaling is uniform, so the document aspect ratio is preserved.
 */
export function calibrateScale(input: ScaleCalibrationInput): ScaleCalibrationResult {
  const { pointA, pointB, realDistance, sourceWidth, sourceHeight } = input;
  if (!(sourceWidth > 0) || !(sourceHeight > 0) || !Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight)) return { ok: false, error: "INVALID_SIZE" };
  if (!(realDistance > 0) || !Number.isFinite(realDistance)) return { ok: false, error: "INVALID_DISTANCE" };
  const pixels = pixelDistance(pointA, pointB);
  if (!Number.isFinite(pixels) || pixels < MIN_CALIBRATION_PIXELS) return { ok: false, error: "POINTS_TOO_CLOSE" };

  const unitsPerPixel = realDistance / pixels;
  return {
    ok: true,
    value: {
      pixelDistance: pixels,
      unitsPerPixel,
      pixelsPerUnit: 1 / unitsPerPixel,
      realWidth: round(sourceWidth * unitsPerPixel),
      realHeight: round(sourceHeight * unitsPerPixel),
    },
  };
}

/** Length of a segment in real units for a drawing whose width is `realWidth` over `sourceWidth` px. */
export function measureReal(a: ScalePoint, b: ScalePoint, realWidth: number, sourceWidth: number) {
  if (!(sourceWidth > 0)) return 0;
  return pixelDistance(a, b) * (realWidth / sourceWidth);
}

/** Snaps the second point to the nearest axis so horizontal/vertical references stay exact. */
export function constrainToAxis(anchor: ScalePoint, point: ScalePoint): ScalePoint {
  return Math.abs(point.x - anchor.x) >= Math.abs(point.y - anchor.y)
    ? { x: point.x, y: anchor.y }
    : { x: anchor.x, y: point.y };
}

export function formatScale(unitsPerPixel: number, unit: Unit) {
  if (!(unitsPerPixel > 0) || !Number.isFinite(unitsPerPixel)) return "—";
  const digits = unitsPerPixel >= 10 ? 1 : unitsPerPixel >= 1 ? 2 : unitsPerPixel >= 0.1 ? 3 : 4;
  return `1 px = ${unitsPerPixel.toFixed(digits)} ${unit}`;
}

export function calibrationErrorMessage(error: Extract<ScaleCalibrationResult, { ok: false }>["error"]) {
  switch (error) {
    case "INVALID_DISTANCE": return "Informe uma distância real maior que zero.";
    case "POINTS_TOO_CLOSE": return "Os pontos estão muito próximos. Marque uma medida maior para ter mais precisão.";
    case "INVALID_SIZE": return "Carregue uma imagem antes de calibrar a escala.";
  }
}
