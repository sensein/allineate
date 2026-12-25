/**
 * A slab is named by all its strips (issue #295). Links and files made before that name only some of them for a slab with strips that
 * the archive states on top of others. Opened as they are, they would show that part of the slab.
 */
import { splitSegId, volumeIdOf } from './volumes.js';
import { SegmentationStore } from './segstore.js';

/** The strips of the whole slab that these strips belong to, or null when they are not of one slab. */
export type WholeSlab = (ids: readonly string[]) => readonly string[] | null;

/** A Neuroglancer state, or the parameters of a run in it, in which every stitched slab is named by all its strips. */
export function withWholeSlabs<T>(state: T, whole: WholeSlab): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return ofUrl(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (o.virtual === true && Array.isArray(o.ids) && o.ids.every((id) => typeof id === 'string')) o.ids = [...(whole(o.ids) ?? o.ids)];
    return o;
  };
  const ofUrl = (url: string): string => {
    const v = volumeIdOf(url);
    if (v?.which === 'slab') {
      const [strips = '', values] = v.id.split('~');
      const all = whole(strips.split('+'));
      return all ? url.replace(v.id, all.join('+') + (values === undefined ? '' : '~' + values)) : url;
    }
    if (v?.which === 'seg') {
      const { id, stamp } = splitSegId(v.id);
      try {
        const next = SegmentationStore.idOf(walk(SegmentationStore.paramsOf(id)) as { kind: string });
        return next === id ? url : url.replace(v.id, next + (stamp === null ? '' : '.' + stamp));
      } catch {
        return url; // not a run: the check of the state says so
      }
    }
    return url;
  };
  return walk(state) as T;
}
