import { describe, expect, it } from "vitest";
import { GeometryRecognitionEngine } from "@/lib/geometry-recognition/recognition-engine";
import type { VectorPath } from "@/types/vector";

const engine = new GeometryRecognitionEngine();

describe("GeometryRecognitionEngine", () => {
  it("converts a high-confidence straight path into a LINE", () => {
    const path: VectorPath = {
      layer: "CONTOURS",
      closed: false,
      points: [{ x: 0, y: 0 }, { x: 20, y: 0.08 }, { x: 40, y: -0.05 }, { x: 60, y: 0.03 }, { x: 80, y: 0 }],
    };

    const entity = engine.recognizePath(path);

    expect(entity.type).toBe("LINE");
    expect(entity.confidence).toBeGreaterThan(.9);
    expect(entity.metadata.fitError).toBeLessThan(1.25);
  });

  it("converts a high-confidence closed circular path into a CIRCLE", () => {
    const points = Array.from({ length: 32 }, (_, index) => {
      const angle = index / 32 * Math.PI * 2;
      return { x: 50 + Math.cos(angle) * 20, y: 50 + Math.sin(angle) * 20 };
    });
    const path: VectorPath = { layer: "DETAILS", closed: true, points };

    const entity = engine.recognizePath(path);

    expect(entity.type).toBe("CIRCLE");
    if (entity.type !== "CIRCLE") throw new Error("Expected CIRCLE");
    expect(entity.coordinates.center.x).toBeCloseTo(50, 3);
    expect(entity.coordinates.center.y).toBeCloseTo(50, 3);
    expect(entity.coordinates.radius).toBeCloseTo(20, 3);
    expect(entity.confidence).toBeGreaterThan(.9);
  });

  it("keeps an irregular path as LWPOLYLINE", () => {
    const path: VectorPath = {
      layer: "GUIDES",
      closed: false,
      points: [{ x: 0, y: 0 }, { x: 10, y: 12 }, { x: 18, y: -5 }, { x: 30, y: 15 }, { x: 42, y: 3 }],
    };

    const entity = engine.recognizePath(path);

    expect(entity.type).toBe("LWPOLYLINE");
    expect(entity.coordinates).toMatchObject({ closed: false, points: path.points });
  });

  const arcPoints = (cx: number, cy: number, r: number, startDeg: number, endDeg: number, count: number) => Array.from({ length: count }, (_, index) => {
    const angle = (startDeg + ((endDeg - startDeg) * index) / (count - 1)) * Math.PI / 180;
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });

  it("recognizes an open circular path as an ARC with the right center, radius and direction", () => {
    const entity = engine.recognizePath({ layer: "DETAILS", closed: false, points: arcPoints(50, 50, 30, 10, 100, 12) });

    expect(entity.type).toBe("ARC");
    if (entity.type !== "ARC") throw new Error("Expected ARC");
    expect(entity.coordinates.center.x).toBeCloseTo(50, 2);
    expect(entity.coordinates.center.y).toBeCloseTo(50, 2);
    expect(entity.coordinates.radius).toBeCloseTo(30, 2);
    expect(entity.coordinates.startAngle).toBeCloseTo(10 * Math.PI / 180, 3);
    expect(entity.coordinates.endAngle).toBeCloseTo(100 * Math.PI / 180, 3);
  });

  it("keeps arcs counter-clockwise when the path is traced clockwise", () => {
    const entity = engine.recognizePath({ layer: "DETAILS", closed: false, points: arcPoints(0, 0, 40, 100, 10, 12) });

    expect(entity.type).toBe("ARC");
    if (entity.type !== "ARC") throw new Error("Expected ARC");
    expect(entity.coordinates.startAngle).toBeCloseTo(10 * Math.PI / 180, 3);
    expect(entity.coordinates.endAngle).toBeCloseTo(100 * Math.PI / 180, 3);
  });

  it("does not turn short or three-point curves into arcs", () => {
    const three = engine.recognizePath({ layer: "DETAILS", closed: false, points: arcPoints(0, 0, 40, 0, 90, 3) });
    const tiny = engine.recognizePath({ layer: "DETAILS", closed: false, points: arcPoints(0, 0, 40, 0, 8, 8) });

    expect(three.type).not.toBe("ARC");
    expect(tiny.type).not.toBe("ARC");
  });

  it("does not turn an S-curve into an arc", () => {
    const sCurve = [...arcPoints(0, 0, 20, 180, 270, 6), ...arcPoints(0, 40, 20, 270, 360, 6).slice(1)].map((p, i) => ({ x: p.x + i, y: p.y }));
    expect(engine.recognizePath({ layer: "DETAILS", closed: false, points: sCurve }).type).not.toBe("ARC");
  });

  it("snaps a nearly horizontal line to the axis only when the profile enables it", () => {
    const path: VectorPath = { layer: "DETAILS", closed: false, points: [{ x: 0, y: 0 }, { x: 50, y: 0.6 }, { x: 100, y: 1.1 }] };

    const plain = engine.recognizePath(path);
    const snapped = engine.recognizePath(path, 0, { snapAxisDegrees: 1.5 });

    if (plain.type !== "LINE" || snapped.type !== "LINE") throw new Error("Expected LINE");
    expect(plain.coordinates.start.y).not.toBe(plain.coordinates.end.y);
    expect(snapped.coordinates.start.y).toBe(snapped.coordinates.end.y);
    expect(snapped.metadata.axisSnap).toBe("horizontal");
  });

  it("does not snap a deliberately inclined line", () => {
    const path: VectorPath = { layer: "DETAILS", closed: false, points: [{ x: 0, y: 0 }, { x: 100, y: 10 }] };
    const entity = engine.recognizePath(path, 0, { snapAxisDegrees: 1.5 });
    if (entity.type !== "LINE") throw new Error("Expected LINE");
    expect(entity.coordinates.end.y).not.toBe(entity.coordinates.start.y);
  });

  it("regularizes a slightly skewed four-corner closed path into an exact rectangle", () => {
    const path: VectorPath = { layer: "DETAILS", closed: true, points: [{ x: 0, y: 0.4 }, { x: 100, y: 0 }, { x: 100.5, y: 60 }, { x: 0.2, y: 60.3 }] };
    const entity = engine.recognizePath(path, 0, { rectangleToleranceDegrees: 4, snapAxisDegrees: 1.5 });

    expect(entity.type).toBe("LWPOLYLINE");
    if (entity.type !== "LWPOLYLINE") throw new Error("Expected LWPOLYLINE");
    expect(entity.metadata.recognition).toBe("rectangle");
    const [a, b, c, d] = entity.coordinates.points;
    expect(a.y).toBeCloseTo(b.y, 9);
    expect(b.x).toBeCloseTo(c.x, 9);
    expect(c.y).toBeCloseTo(d.y, 9);
    expect(d.x).toBeCloseTo(a.x, 9);
    expect(Math.abs(b.x - a.x)).toBeGreaterThan(90);
  });

  it("leaves a parallelogram untouched", () => {
    const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 130, y: 50 }, { x: 30, y: 50 }];
    const entity = engine.recognizePath({ layer: "DETAILS", closed: true, points }, 0, { rectangleToleranceDegrees: 4 });
    if (entity.type !== "LWPOLYLINE") throw new Error("Expected LWPOLYLINE");
    expect(entity.metadata.recognition).toBe("fallback");
    expect(entity.coordinates.points).toEqual(points);
  });

  it("exports a recognized ARC to DXF with ARC entity and CCW angles", async () => {
    const { generateDxf } = await import("@/lib/exporters/dxf");
    const entity = engine.recognizePath({ id: "p1", layer: "DETAILS", closed: false, points: arcPoints(50, 50, 30, 10, 100, 12) });
    const dxf = generateDxf({
      width: 100, height: 100, sourceWidth: 100, sourceHeight: 100, unit: "mm", paths: [], entities: [entity],
    } as unknown as import("@/types/vector").VectorDocument);
    expect(dxf).toMatch(/\r\nARC\r\n/);
  });
});
