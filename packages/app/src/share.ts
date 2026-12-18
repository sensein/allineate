// What a copied link and an exported label file carry (issue #76, security review L6, M2 and its privacy section). Pure logic,
// no DOM: the layers of a view grouped by what they reveal (Python code, Python annotation points, model parameters, traced
// outlines), the layer list a link is copied with (with or without its Python layers, code and points; layers whose code this page
// may not run are left out unless the person keeps them), and a plain-language list of what a label file records (names, times,
// provenance).
// The dialogs are share-dialog.ts; both build into demo/share.js.
import { decodeParams, splitSegId, volumeIdOf, type LayerSpec, type ViewState } from '@hwseg/core';

/** A Python segmentation layer: its code travels in the link (base64 in the layer's source URL). */
export interface CodeLayer {
  name: string;
  /** lines as Python counts them */
  lines: number;
  /** UTF-8 size of the code */
  bytes: number;
  /** false when this page may not run the code (waiting for approval, or declined) */
  approved: boolean;
}

/** What the layers of a view reveal when the view is shared. */
export interface LinkContents {
  /** image layers (DANDI sources) */
  images: string[];
  /** segmentation layers recomputed from their run parameters (model, level, box, exposure, image ids), Python excluded */
  models: { name: string; kind: string }[];
  /** Python segmentation layers: their code is in the link */
  code: CodeLayer[];
  /** Python annotation layers: every point is in the link */
  pyAnnotations: { name: string; points: number }[];
  /** traced outlines (the `trace outlines` layer) */
  outlines: number;
  /** other layers (annotation layers of other tools, sources this page does not know) */
  other: string[];
}

const sourceUrl = (l: LayerSpec): string => {
  const s = Array.isArray(l.source) ? l.source[0] : l.source;
  return typeof s === 'string'
    ? s
    : s && typeof s === 'object' && typeof (s as { url?: unknown }).url === 'string'
      ? (s as { url: string }).url
      : '';
};

/** The run parameters of a segmentation layer served as one of our virtual volumes, with its volume id (no stamp), or null. */
export function runOf(l: LayerSpec): { id: string; params: Record<string, unknown> } | null {
  if (l.type !== 'segmentation') return null;
  const v = volumeIdOf(sourceUrl(l));
  if (!v || v.which !== 'seg') return null;
  try {
    const id = splitSegId(v.id).id;
    const p = decodeParams<unknown>(id);
    return p && typeof p === 'object' && !Array.isArray(p) && typeof (p as { kind?: unknown }).kind === 'string'
      ? { id, params: p as Record<string, unknown> }
      : null;
  } catch {
    return null;
  }
}

/** Whether a layer carries Python code (a Python segmentation layer). */
export const isCodeLayer = (l: LayerSpec): boolean => runOf(l)?.params.kind === 'py';

/** Whether a layer holds the points of a Python annotation layer (`ng.annotations()`, named "py: ..."): every point travels in a link. */
export const isPyPointsLayer = (l: LayerSpec): boolean => l.type === 'annotation' && /^py: /.test(l.name);

/** Lines of code as Python counts them (\r\n, \r and \n end a line; a final line break does not start a new line). */
export function pythonLines(code: string): number {
  if (!code) return 0;
  const breaks = code.match(/\r\n|\r|\n/g)?.length ?? 0;
  return /(\r\n|\r|\n)$/.test(code) ? breaks : breaks + 1;
}

/**
 * Group the layers of a view by what they reveal. `approved(layer)` says whether this page may run a Python layer's code
 * (the viewer's approval check); layers it says no for are marked, and copied links leave them out unless asked.
 */
export function linkContents(ng: ViewState, approved: (l: LayerSpec) => boolean = () => true): LinkContents {
  const c: LinkContents = { images: [], models: [], code: [], pyAnnotations: [], outlines: 0, other: [] };
  for (const l of ng.layers ?? []) {
    const run = runOf(l);
    if (l.type === 'image') c.images.push(l.name);
    else if (run && run.params.kind === 'py') {
      const code = typeof run.params.code === 'string' ? run.params.code : '';
      c.code.push({ name: l.name, lines: pythonLines(code), bytes: new TextEncoder().encode(code).length, approved: approved(l) });
    } else if (run && run.params.kind === 'trace')
      continue; // painted labels: rebuilt from the traced outlines
    else if (run) c.models.push({ name: l.name, kind: String(run.params.kind) });
    else if (l.type === 'annotation') {
      const n = Array.isArray(l.annotations) ? l.annotations.length : 0;
      if (l.name === 'trace outlines') c.outlines += n;
      else if (isPyPointsLayer(l)) c.pyAnnotations.push({ name: l.name, points: n });
      else c.other.push(l.name);
    } else c.other.push(l.name);
  }
  return c;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Plain-language lines: what a link with these contents carries (besides the view itself: position, zoom, layout, sidebar). */
export function describeLink(c: LinkContents): string[] {
  const out = ['the view: position, zoom, layout, layer settings and the sidebar choices'];
  if (c.images.length) out.push(`${plural(c.images.length, 'image layer')} (DANDI 000108 sources)`);
  if (c.models.length)
    out.push(
      `${plural(c.models.length, 'model layer')} with their run parameters (recomputed when the link is opened): ${c.models.map((m) => m.name).join(', ')}`,
    );
  for (const k of c.code)
    out.push(`Python code of "${k.name}": ${plural(k.lines, 'line')}${k.approved ? '' : ' (not approved on this page)'}`);
  for (const a of c.pyAnnotations) out.push(`Python annotation layer "${a.name}": ${plural(a.points, 'point')}`);
  if (c.outlines) out.push(`${plural(c.outlines, 'traced outline')} (the labels are filled again from them)`);
  if (c.other.length) out.push(`other layers: ${c.other.join(', ')}`);
  return out;
}

/** Whether the link carries anything of Python: code layers or Python annotation points (the copy notice is shown then). */
export const hasPython = (c: LinkContents): boolean => c.code.length > 0 || c.pyAnnotations.length > 0;

export interface LinkChoice {
  /** keep the Python layers: code layers and Python annotation points (default true) */
  python?: boolean;
  /** keep Python layers whose code this page may not run (default false) */
  unapproved?: boolean;
}

/** Why a layer was left out of a copied link. */
export type LeftOut = { name: string; why: 'code' | 'points' | 'not approved' };

/**
 * The layers a link is copied with. Python layers whose code this page may not run (`approved` false: waiting for approval,
 * declined, or refused) are left out unless `choice.unapproved`; with `choice.python` false every Python code layer and every
 * Python annotation layer is left out. Returns the layers and the names left out, each with why.
 */
export function linkLayers<L extends LayerSpec>(
  layers: readonly L[],
  approved: (l: L) => boolean,
  choice: LinkChoice = {},
): { layers: L[]; left: LeftOut[] } {
  const keepPython = choice.python ?? true;
  const keepUnapproved = choice.unapproved ?? false;
  const left: LeftOut[] = [];
  const out = layers.filter((l) => {
    if (isPyPointsLayer(l)) return keepPython || (left.push({ name: l.name, why: 'points' }), false);
    if (!isCodeLayer(l)) return true;
    if (!keepPython) return (left.push({ name: l.name, why: 'code' }), false);
    if (!keepUnapproved && !approved(l)) return (left.push({ name: l.name, why: 'not approved' }), false);
    return true;
  });
  return { layers: out, left };
}

// ---------------------------------------------------------------------------------------------------- label files

/** The parts of a label document (docs/labels/SCHEMA.md) this description reads. */
export interface LabelDocLike {
  label_sets?: Record<string, { kind?: string; labels?: { data?: Record<string, unknown> } }>;
  provenance?: { id?: number; source?: string; annotator?: string; date?: string; tool?: string; [k: string]: unknown }[];
  annotations?: unknown[];
  version?: { author?: string; [k: string]: unknown } | null;
  history?: { author?: string; [k: string]: unknown }[];
}

/**
 * What an exported label file records, for the person about to download it. `since` and `until` (ISO) are when the export
 * started and ended: provenance records dated in between (give or take a second) were made by this export (the person's own
 * labels); the others, older or dated in the future, came with labels loaded from a file.
 */
export function describeLabelExport(doc: LabelDocLike, since: string, until: string = new Date().toISOString()): string[] {
  const sets = Object.entries(doc.label_sets ?? {}).map(([k, s]) => `${k} (${plural(Object.keys(s.labels?.data ?? {}).length, 'chunk')})`);
  const out = [
    `the labels: ${sets.join(', ') || 'no label sets'}; ${plural(doc.annotations?.length ?? 0, 'outline')}/annotations, with their positions in the volume`,
  ];
  const t0 = Date.parse(since);
  const t1 = Date.parse(until);
  const prov = doc.provenance ?? [];
  const at = (p: (typeof prov)[number]) => (typeof p.date === 'string' ? Date.parse(p.date) : NaN);
  const mine = prov.filter((p) => at(p) >= t0 - 1000 && at(p) <= t1 + 1000);
  const loaded = prov.filter((p) => !mine.includes(p));
  for (const p of mine)
    out.push(
      `your labels: annotator "${p.annotator ?? 'anonymous'}" (from the tracing panel) and the export time ${p.date}${p.tool ? `, tool ${p.tool}` : ''}`,
    );
  const who = (p: (typeof prov)[number]) => `"${p.annotator ?? p.source ?? 'unknown'}"${p.date ? ` (${p.date})` : ''}`;
  if (loaded.length) out.push(`labels loaded from a file keep their provenance: ${loaded.map(who).join(', ')}`);
  const authors = [doc.version?.author, ...(doc.history ?? []).map((h) => h.author)].filter((a): a is string => typeof a === 'string');
  if (authors.length) out.push(`version history authors: ${[...new Set(authors)].join(', ')}`);
  return out;
}
