import type { Point } from "@/types/vector";

/**
 * Sub-pixel contour tracing (marching squares on a lightly blurred bitmap).
 *
 * Tracing pixel edges produces staircase outlines. Tracing the iso-line of a
 * smoothed bitmap places every vertex on an interpolated position instead, so
 * straight and curved edges come out smooth while topology is preserved.
 * Pixels that are ON are pinned inside the contour so 1 px strokes survive.
 */

function gaussianKernel(sigma: number) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let index = -radius; index <= radius; index += 1) {
    const value = Math.exp(-(index * index) / (2 * sigma * sigma));
    kernel[index + radius] = value;
    sum += value;
  }
  for (let index = 0; index < kernel.length; index += 1) kernel[index] /= sum;
  return { kernel, radius };
}

function blur(source: Float32Array, width: number, height: number, sigma: number) {
  const { kernel, radius } = gaussianKernel(sigma);
  const horizontal = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let total = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k;
        if (sx >= 0 && sx < width) total += source[row + sx] * kernel[k + radius];
      }
      horizontal[row + x] = total;
    }
  }
  const result = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let total = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k;
        if (sy >= 0 && sy < height) total += horizontal[sy * width + x] * kernel[k + radius];
      }
      result[y * width + x] = total;
    }
  }
  return result;
}

const ISO = 0.5;
// Edge identifiers: horizontal edge (i,j)->(i+1,j) is 2*(j*W+i); vertical edge (i,j)->(i,j+1) is 2*(j*W+i)+1.

export function traceSubpixelContours(data: Uint8Array, width: number, height: number, sigma: number): Point[][] {
  const W = width + 2;
  const H = height + 2;
  const raw = new Float32Array(W * H);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) if (data[y * width + x] === 1) raw[(y + 1) * W + x + 1] = 1;
  }
  const smooth = sigma > 0 ? blur(raw, W, H, sigma) : raw;
  const field = new Float32Array(W * H);
  for (let index = 0; index < field.length; index += 1) field[index] = Math.max(smooth[index], raw[index] * (ISO + 0.02));

  const position = new Map<number, Point>();
  const links = new Map<number, [number, number]>();

  const horizontal = (i: number, j: number): number => {
    const id = 2 * (j * W + i);
    if (!position.has(id)) {
      const a = field[j * W + i];
      const b = field[j * W + i + 1];
      const t = b === a ? 0.5 : (ISO - a) / (b - a);
      position.set(id, { x: i + t - 0.5, y: j - 0.5 });
    }
    return id;
  };
  const vertical = (i: number, j: number): number => {
    const id = 2 * (j * W + i) + 1;
    if (!position.has(id)) {
      const a = field[j * W + i];
      const b = field[(j + 1) * W + i];
      const t = b === a ? 0.5 : (ISO - a) / (b - a);
      position.set(id, { x: i - 0.5, y: j + t - 0.5 });
    }
    return id;
  };
  const link = (a: number, b: number) => {
    const existingA = links.get(a);
    if (existingA) existingA[1] = b; else links.set(a, [b, -1]);
    const existingB = links.get(b);
    if (existingB) existingB[1] = a; else links.set(b, [a, -1]);
  };

  for (let cy = 0; cy < H - 1; cy += 1) {
    for (let cx = 0; cx < W - 1; cx += 1) {
      const tl = field[cy * W + cx];
      const tr = field[cy * W + cx + 1];
      const br = field[(cy + 1) * W + cx + 1];
      const bl = field[(cy + 1) * W + cx];
      const index = (tl >= ISO ? 1 : 0) | (tr >= ISO ? 2 : 0) | (br >= ISO ? 4 : 0) | (bl >= ISO ? 8 : 0);
      if (index === 0 || index === 15) continue;
      const top = () => horizontal(cx, cy);
      const right = () => vertical(cx + 1, cy);
      const bottom = () => horizontal(cx, cy + 1);
      const left = () => vertical(cx, cy);
      switch (index) {
        case 1: case 14: link(left(), top()); break;
        case 2: case 13: link(top(), right()); break;
        case 3: case 12: link(left(), right()); break;
        case 4: case 11: link(right(), bottom()); break;
        case 6: case 9: link(top(), bottom()); break;
        case 7: case 8: link(left(), bottom()); break;
        case 5: {
          const center = (tl + tr + br + bl) / 4;
          if (center >= ISO) { link(top(), right()); link(left(), bottom()); } else { link(left(), top()); link(right(), bottom()); }
          break;
        }
        case 10: {
          const center = (tl + tr + br + bl) / 4;
          if (center >= ISO) { link(left(), top()); link(right(), bottom()); } else { link(top(), right()); link(left(), bottom()); }
          break;
        }
      }
    }
  }

  const visited = new Set<number>();
  const loops: Point[][] = [];
  for (const start of links.keys()) {
    if (visited.has(start)) continue;
    const loop: Point[] = [];
    let previous = -1;
    let current = start;
    let guard = 0;
    while (guard < links.size + 2) {
      guard += 1;
      visited.add(current);
      loop.push(position.get(current) as Point);
      const pair = links.get(current) as [number, number];
      const next = pair[0] !== previous ? pair[0] : pair[1];
      if (next < 0) break;
      previous = current;
      current = next;
      if (current === start) break;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
