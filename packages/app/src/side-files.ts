// Side files of images (BIDS), for a dandiset and for a folder on the computer (issue #269): an image's own, and those it inherits from
// the folders above. How a folder is listed and a file is read is injected.
import type { ResolvedItems } from '@allineate/core';
import { inheritedFrom, sideFile } from './bids.js';

export const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export const inParts = async <T, R>(list: readonly T[], n: number, f: (t: T, i: number) => Promise<R>): Promise<R[]> => {
  const out = new Array<R>(list.length);
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (k < list.length) {
        const i = k++;
        out[i] = await f(list[i]!, i);
      }
    }),
  );
  return out;
};

export type Side = ReturnType<typeof sideFile> & { pixelFile?: string };
export class SideFiles<F extends { path: string; size?: number }> {
  private readonly folders = new Map<string, Promise<readonly F[]>>();
  private readonly json = new Map<string, Promise<unknown>>();
  constructor(
    /** the files directly in a folder (`''`: the top), JSON files at least */
    private readonly list: (folder: string, signal?: AbortSignal) => Promise<readonly F[]>,
    private readonly read: (file: F, signal?: AbortSignal) => Promise<unknown>,
  ) {}
  private kept<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
    let p = map.get(key);
    if (!p) {
      map.set(key, (p = make()));
      p.catch(() => map.delete(key));
    }
    return p;
  }
  /** what the side files say about an image: its own first, then the closest ones it inherits from */
  async of(path: string, signal?: AbortSignal): Promise<Side> {
    const found: F[] = [];
    for (let at = folderOf(path); ; at = folderOf(at.slice(0, -1))) {
      const files = await this.kept(this.folders, at, () => this.list(at, signal));
      const small = files.filter((f) => (f.size ?? 0) < 1e6);
      for (const p of inheritedFrom(
        path,
        small.map((f) => f.path),
      ))
        found.push(small.find((f) => f.path === p)!);
      if (!at || files.some((f) => f.path === `${at}dataset_description.json`)) break; // the top of this BIDS dataset
    }
    const said = await inParts(found, 4, async (f) => {
      const j = await this.kept(this.json, f.path, () => this.read(f, signal));
      return (j && typeof j === 'object' && !Array.isArray(j) ? j : {}) as Record<string, unknown>;
    });
    const k = said.findIndex((j) => j.PixelSize !== undefined);
    return { ...sideFile(Object.assign({}, ...[...said].reverse())), ...(k >= 0 ? { pixelFile: found[k]!.path } : {}) };
  }
  /** the same for several; null where the side files could not be read */
  ofAll(paths: readonly string[], signal?: AbortSignal): Promise<(Side | null)[]> {
    return inParts(paths, 6, (p) => this.of(p, signal).catch(() => null));
  }
}

/** The pixel size an image's side file gives, for a plane that keeps its own (PlaneInfo.pixel): square pixels only. */
export function ownPixel(s: Side | null | undefined): { pixel?: number } {
  const [, y, x] = s?.voxel ?? [];
  return x && y && Math.abs(x - y) <= 1e-3 * x ? { pixel: x } : {};
}
/** What the side files say about images that open together: only what is the same for all. */
export function together(side: readonly (Side | null)[]): Pick<ResolvedItems, 'voxel' | 'voxelFrom' | 'thickness' | 'sideFailed'> {
  const same = (a: number) => {
    const v = side.map((s) => s?.voxel[a] ?? null);
    return v.length && v.every((x) => x !== null && Math.abs(x - v[0]!) <= 1e-6 * v[0]!) ? v[0]! : null;
  };
  const voxel: ResolvedItems['voxel'] = [side.length > 1 ? null : same(0), same(1), same(2)];
  const t = side.map((s) => s?.thickness);
  const thick = t.length && t.every((x) => x !== undefined && x === t[0]) ? t[0] : undefined;
  const from = [...new Set(side.map((s) => s?.pixelFile ?? ''))];
  return {
    voxel,
    ...(voxel[1] !== null ? { voxelFrom: from.length > 1 ? 'the side files of the images' : `the side file ${baseName(from[0]!)}` } : {}),
    ...(side.includes(null) ? { sideFailed: true } : {}),
    ...(thick !== undefined ? { thickness: thick } : {}),
  };
}
