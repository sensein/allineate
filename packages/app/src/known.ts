// Facts about images of the archive that their own files do not say (issue #269): demo/open-data.json, a small file of data. Today it
// holds pixel sizes that were measured. Also the examples of the dialog. The code names no dataset. Pure; the file is checked when read.
import type { VolumeInfo } from '@hwseg/core';

export interface Known {
  examples: { name: string; open: string }[];
  /** by asset id: um per pixel of the image as it is stored (across, down), and which text says how that is known */
  pixels: Map<string, { um: [number, number]; how: string }>;
}
export const NOTHING_KNOWN: Known = { examples: [], pixels: new Map() };

export function readKnown(x: unknown): Known {
  const j = (x && typeof x === 'object' ? x : {}) as { examples?: unknown; pixel_sizes?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[];
  const pixels: Known['pixels'] = new Map();
  for (const g of list(j.pixel_sizes)) {
    const how = typeof g?.how === 'string' ? g.how.slice(0, 200) : '';
    for (const [id, v] of Object.entries((g?.assets ?? {}) as Record<string, unknown>))
      if (Array.isArray(v) && v.length === 2 && v.every((q) => typeof q === 'number' && q >= 1e-6 && q <= 1e6))
        pixels.set(id, { um: [v[0], v[1]], how });
  }
  return {
    examples: list(j.examples)
      .filter((e) => typeof e?.name === 'string' && typeof e.open === 'string')
      .map((e) => ({ name: e.name as string, open: e.open as string })),
    pixels,
  };
}

/** The pixel size known for these images: um (down, across) of the image as shown, or why the known sizes do not give one for all. */
export function knownPixel(
  k: Known,
  assets: readonly (string | undefined)[],
  planes: VolumeInfo['planes'],
): { um: [number, number]; how: string } | { differ: string; each: { pixel?: number }[] } | null {
  const all = assets.map((id, i) => {
    const p = id === undefined ? undefined : k.pixels.get(id);
    // a camera's orientation of 5 to 8 swaps the axes: the sizes are those of the stored image
    return p && { how: p.how, um: ((planes?.[i]?.orientation ?? 1) >= 5 ? p.um : [p.um[1], p.um[0]]) as [number, number] };
  });
  const a = all[0];
  if (!a || !all.every((p) => p)) return null;
  const across = all.map((p) => p!.um[1]);
  const [lo, hi] = [Math.min(...across), Math.max(...across)];
  // one size for a stack: as good as the measurements themselves
  if (hi / lo > 1.005)
    return {
      differ: `${+lo.toPrecision(3)} to ${+hi.toPrecision(3)} µm`,
      each: all.map((p) => (Math.abs(p!.um[0] - p!.um[1]) <= 5e-3 * p!.um[1] ? { pixel: p!.um[1] } : {})),
    };
  return a;
}
