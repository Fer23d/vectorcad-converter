import { describe, expect, it } from "vitest";
import { calibrateScale, constrainToAxis, formatScale, measureReal, pixelDistance } from "@/lib/geometry/scale-calibration";

describe("scale calibration", () => {
  it("derives the real drawing size from one known measurement", () => {
    // A 500 px wide scan where a 200 px reference is 50 mm long.
    const result = calibrateScale({ pointA: { x: 100, y: 50 }, pointB: { x: 300, y: 50 }, realDistance: 50, sourceWidth: 500, sourceHeight: 300 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.unitsPerPixel).toBeCloseTo(0.25, 9);
    expect(result.value.pixelsPerUnit).toBeCloseTo(4, 9);
    expect(result.value.realWidth).toBeCloseTo(125, 3);
    expect(result.value.realHeight).toBeCloseTo(75, 3);
  });

  it("works for diagonal references", () => {
    const result = calibrateScale({ pointA: { x: 0, y: 0 }, pointB: { x: 30, y: 40 }, realDistance: 100, sourceWidth: 100, sourceHeight: 100 });
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.pixelDistance).toBe(50);
    expect(result.value.realWidth).toBeCloseTo(200, 3);
  });

  it("round-trips: measuring the reference returns the typed distance", () => {
    const a = { x: 40, y: 80 };
    const b = { x: 340, y: 120 };
    const result = calibrateScale({ pointA: a, pointB: b, realDistance: 123.45, sourceWidth: 800, sourceHeight: 600 });
    if (!result.ok) throw new Error("expected ok");
    expect(measureReal(a, b, result.value.realWidth, 800)).toBeCloseTo(123.45, 1);
  });

  it("rejects invalid distances, tiny references and empty images", () => {
    const points = { pointA: { x: 0, y: 0 }, pointB: { x: 100, y: 0 }, sourceWidth: 100, sourceHeight: 100 };
    expect(calibrateScale({ ...points, realDistance: 0 })).toEqual({ ok: false, error: "INVALID_DISTANCE" });
    expect(calibrateScale({ ...points, realDistance: -5 })).toEqual({ ok: false, error: "INVALID_DISTANCE" });
    expect(calibrateScale({ ...points, realDistance: Number.NaN })).toEqual({ ok: false, error: "INVALID_DISTANCE" });
    expect(calibrateScale({ ...points, pointB: { x: 3, y: 0 }, realDistance: 10 })).toEqual({ ok: false, error: "POINTS_TOO_CLOSE" });
    expect(calibrateScale({ ...points, sourceWidth: 0, realDistance: 10 })).toEqual({ ok: false, error: "INVALID_SIZE" });
  });

  it("snaps to the dominant axis", () => {
    expect(constrainToAxis({ x: 10, y: 10 }, { x: 90, y: 14 })).toEqual({ x: 90, y: 10 });
    expect(constrainToAxis({ x: 10, y: 10 }, { x: 13, y: 90 })).toEqual({ x: 10, y: 90 });
  });

  it("formats the scale with sensible precision", () => {
    expect(formatScale(0.25, "mm")).toBe("1 px = 0.250 mm");
    expect(formatScale(0.0125, "cm")).toBe("1 px = 0.0125 cm");
    expect(formatScale(12.3456, "mm")).toBe("1 px = 12.3 mm");
    expect(formatScale(0, "mm")).toBe("—");
  });

  it("measures pixel distance", () => {
    expect(pixelDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});
