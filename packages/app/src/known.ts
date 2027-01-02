// Facts about images of the archive that their own files do not say (issue #269): packages/app/site/open-data.json, a small file of data. Today it
// holds pixel sizes that were measured. Also the examples of the dialog. The code names no dataset. Pure; the file is checked when read.
import { laidText, type FileRef, type VolumeInfo } from '@allineate/core';

export interface Known {
  examples: { name: string; open: string }[];
  /** by asset id: um per pixel of the image as it is stored (across, down), and which text says how that is known */
  pixels: Map<string, { um: [number, number]; how: string }>;
  /** files of a dandiset that lie in one space, where the files beside them say so and they themselves do not; `note`: what a person should know of it */
  spaces: { name: string; title?: string; note?: string; files: Set<string> }[];
}
export const NOTHING_KNOWN: Known = { examples: [], pixels: new Map(), spaces: [] };

export function readKnown(x: unknown): Known {
  const j = (x && typeof x === 'object' ? x : {}) as { examples?: unknown; pixel_sizes?: unknown; spaces?: unknown };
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
    spaces: list(j.spaces).flatMap((s) =>
      typeof s?.name === 'string' && typeof s.dandiset === 'string' && Array.isArray(s.files)
        ? [
            {
              name: s.name.slice(0, 80),
              ...(typeof s.title === 'string' ? { title: s.title.slice(0, 80) } : {}),
              ...(typeof s.note === 'string' ? { note: s.note.slice(0, 200) } : {}),
              files: new Set(s.files.map((f) => `${s.dandiset as string}/${f}`)),
            },
          ]
        : [],
    ),
  };
}
/** Images that lie where the numbers in their files say: known to be in the space of the first one, or not. */
export function inKnownSpace<V extends Pick<VolumeInfo, 'files' | 'beside' | 'title' | 'name' | 'notes'>>(k: Known, v: V): V {
  const of = (f?: FileRef) => k.spaces.find((s) => f?.dandi && s.files.has(`${f.dandi.dandiset}/${f.dandi.path}`));
  const mine = v.beside && of(v.files[0]);
  if (!mine) return v;
  const beside = v.beside!.map((b) =>
    b.how === 'own' && of(b.file) === mine ? { ...b, how: 'space' as const, space: mine.name, toldBeside: true as const } : b,
  );
  // the reader wrote its line about the places before this was known
  const [old, now] = [laidText(v.beside, v.name), laidText(beside, v.name)];
  return {
    ...v,
    beside,
    notes: [...v.notes.map((t) => (t === old ? now : t)), ...(mine.note ? [mine.note] : [])],
    ...(mine.title && v.beside!.every((b) => of(b.file) === mine) ? { title: mine.title } : {}),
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
