// The outlines of the regions of one plane of labels (issue #419). Pure.

export interface PlaneRegion {
  id: number;
  /** voxels in the plane */
  area: number;
  /** closed lines, x and y in turn, in voxels from the edge of the first one. Holes are lines of their own */
  rings: Float32Array[];
}

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * Follows the sides of the voxels between a region and what is not of it, with the region on the right. A line goes through the middles of
 * these sides, so that a border with steps looks like a border; two regions that touch share it exactly. The largest region comes first.
 */
export function outlines(v: ArrayLike<number>, width: number, height: number, from = 0): PlaneRegion[] {
  const W = width + 1;
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= width || y >= height ? 0 : v[from + y * width + x]!);
  const sides = new Uint8Array(W * (height + 1)); // per corner: the directions in which a side starts there
  const found = new Map<number, { area: number; rings: Float32Array[] }>();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const id = v[from + y * width + x]!;
      if (!id) continue;
      const r = found.get(id);
      if (r) r.area++;
      else found.set(id, { area: 1, rings: [] });
      if (at(x, y - 1) !== id) sides[y * W + x]! |= 1;
      if (at(x + 1, y) !== id) sides[y * W + x + 1]! |= 2;
      if (at(x, y + 1) !== id) sides[(y + 1) * W + x + 1]! |= 4;
      if (at(x - 1, y) !== id) sides[(y + 1) * W + x]! |= 8;
    }
  /** the region whose side starts at this corner in this direction */
  const owner = (x: number, y: number, d: number): number => at(d === 0 || d === 3 ? x : x - 1, d < 2 ? y : y - 1);
  for (let c = 0; c < sides.length; c++)
    while (sides[c]) {
      let [x, y] = [c % W, Math.floor(c / W)];
      let d = [0, 1, 2, 3].find((k) => sides[c]! & (1 << k))!;
      const id = owner(x, y, d);
      const ring: number[] = [];
      for (;;) {
        sides[y * W + x]! &= ~(1 << d);
        const [mx, my] = [x + DX[d]! / 2, y + DY[d]! / 2];
        const n = ring.length;
        // three points on a line: the middle one says nothing
        const [ax, ay, bx, by] = [ring[n - 4]!, ring[n - 3]!, ring[n - 2]!, ring[n - 1]!];
        if (n >= 4 && (bx - ax) * (my - by) === (by - ay) * (mx - bx)) ring.length = n - 2;
        ring.push(mx, my);
        x += DX[d]!;
        y += DY[d]!;
        // where two voxels of a region meet at a corner only, the line stays with the first one
        const next = [(d + 1) % 4, d, (d + 3) % 4].find((k) => sides[y * W + x]! & (1 << k) && owner(x, y, k) === id);
        if (next === undefined) break;
        d = next;
      }
      found.get(id)!.rings.push(Float32Array.from(ring));
    }
  return [...found].map(([id, r]) => ({ id, ...r })).sort((a, b) => b.area - a.area);
}

/** a closed ring (x, y, x, y, ...) with more places on its long sides: at most `most` from one to the next */
export function inSteps(ring: ArrayLike<number>, most: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < ring.length; k += 2) {
    const [x, y] = [ring[k]!, ring[k + 1]!];
    const [u, v] = [ring[(k + 2) % ring.length]!, ring[(k + 3) % ring.length]!];
    const n = Math.max(1, Math.ceil(Math.hypot(u - x, v - y) / most));
    for (let i = 0; i < n; i++) out.push(x + ((u - x) * i) / n, y + ((v - y) * i) / n);
  }
  return out;
}
