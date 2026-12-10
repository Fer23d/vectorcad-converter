import { describe, expect, it } from "vitest";
import { vectorizeBitmap } from "@/lib/vectorize/contours";
import type { VectorSettings } from "@/types/vector";

const base: VectorSettings = { mode: "logo", outputMode: "cad", simplification: 1, minArea: 4, smoothIterations: 0, closePaths: true, joinDistance: 0, recognitionProfile: "default" };

function raster(width: number, height: number, inside: (x: number, y: number) => boolean) {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data[y * width + x] = inside(x + 0.5, y + 0.5) ? 1 : 0;
  return data;
}

describe("sub-pixel contour tracing", () => {
  it("turns a rotated rectangle into a handful of straight edges instead of a staircase", () => {
    const angle = (30 * Math.PI) / 180;
    const cx = 60, cy = 60;
    const data = raster(120, 120, (x, y) => {
      const u = (x - cx) * Math.cos(angle) + (y - cy) * Math.sin(angle);
      const v = -(x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle);
      return Math.abs(u) <= 35 && Math.abs(v) <= 15;
    });

    const pixel = vectorizeBitmap(data, 120, 120, { ...base, outputMode: "pixel", simplification: 0 });
    const cad = vectorizeBitmap(data, 120, 120, base);

    expect(cad.paths).toHaveLength(1);
    expect(cad.paths[0].points.length).toBeLessThanOrEqual(8);
    expect(cad.paths[0].points.length).toBeLessThan(pixel.paths[0].points.length / 10);
    // The long edges must follow 30 degrees closely (a staircase would be 0/90).
    const points = cad.paths[0].points;
    const edgeAngles = points.map((point, index) => {
      const next = points[(index + 1) % points.length];
      return { length: Math.hypot(next.x - point.x, next.y - point.y), degrees: ((Math.atan2(next.y - point.y, next.x - point.x) * 180) / Math.PI + 180) % 180 };
    }).filter(edge => edge.length > 20);
    expect(edgeAngles.length).toBeGreaterThanOrEqual(2);
    for (const edge of edgeAngles) expect(Math.min(Math.abs(edge.degrees - 30), Math.abs(edge.degrees - 120))).toBeLessThan(1.5);
  });

  it("keeps a circle round within a fraction of a pixel", () => {
    const data = raster(100, 100, (x, y) => Math.hypot(x - 50, y - 50) <= 30);
    const doc = vectorizeBitmap(data, 100, 100, { ...base, simplification: 0.4 });

    expect(doc.paths).toHaveLength(1);
    const deviations = doc.paths[0].points.map(point => Math.abs(Math.hypot(point.x - 50, point.y - 50) - 30));
    expect(Math.max(...deviations)).toBeLessThan(0.8);
  });

  it("preserves the filled area of the shape", () => {
    const data = raster(100, 100, (x, y) => Math.hypot(x - 50, y - 50) <= 30);
    const doc = vectorizeBitmap(data, 100, 100, { ...base, simplification: 0.4 });
    const points = doc.paths[0].points;
    const area = Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p.x * q.y - q.x * p.y; }, 0) / 2);
    expect(Math.abs(area - Math.PI * 900) / (Math.PI * 900)).toBeLessThan(0.03);
  });

  it("keeps one-pixel-wide strokes instead of dropping them", () => {
    const data = raster(80, 40, (x, y) => y >= 20 && y < 21 && x > 10 && x < 70);
    const doc = vectorizeBitmap(data, 80, 40, { ...base, minArea: 0, simplification: 0.3 });
    expect(doc.paths.length).toBeGreaterThanOrEqual(1);
    const xs = doc.paths.flatMap(path => path.points.map(point => point.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(55);
  });

  it("keeps holes as separate closed contours", () => {
    const data = raster(100, 100, (x, y) => Math.abs(x - 50) <= 30 && Math.abs(y - 50) <= 30 && !(Math.abs(x - 50) <= 12 && Math.abs(y - 50) <= 12));
    const doc = vectorizeBitmap(data, 100, 100, { ...base, simplification: 0.5 });
    expect(doc.paths).toHaveLength(2);
    expect(doc.paths.every(path => path.closed)).toBe(true);
  });

  it("keeps sharp corners of an axis-aligned square (error under one pixel)", () => {
    const data = raster(60, 60, (x, y) => x >= 10 && x < 50 && y >= 10 && y < 50);
    const doc = vectorizeBitmap(data, 60, 60, { ...base, simplification: 0.5 });
    const points = doc.paths[0].points;
    for (const corner of [[10, 10], [50, 10], [50, 50], [10, 50]]) {
      const nearest = Math.min(...points.map(p => Math.hypot(p.x - corner[0], p.y - corner[1])));
      expect(nearest).toBeLessThan(1.1);
    }
  });
});
