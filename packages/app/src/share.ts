// What a copied link and an exported label file carry (issue #76, security review L6, M2 and its privacy section). Pure logic,
// no DOM: the layers of a view grouped by what they reveal (Python code, Python annotation points, model parameters, traced
// outlines), the layer list a link is copied with (with or without its Python layers, code and points; layers whose code this page
// may not run are left out unless the person keeps them), and a plain-language list of what a label file records (names, times,
// provenance).
// The dialogs are share-dialog.ts; both build into packages/app/site/share.js.
import { commentsIn, commentsText, earlierIn, earlierText, NO_NAME, type News } from '../../annotate/src/comments.js';
import { decodeParams, splitSegId, volumeIdOf, type LayerSpec, type ViewState } from '@allineate/core';

/** Characters that could reorder or hide the text around a name: bidirectional and other format characters, controls, private-use
 * characters, line and paragraph separators. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;
/** A name from a file, safe to show in a sentence: such characters become "?", and a long name is cut at `max` characters. */
export function shownName(name: string, max = 120): string {
  const chars = [...name.replace(HIDDEN, '?')];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
}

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
  /** segmentation layers recomputed from their run parameters (model, level, box, image ids), Python excluded */
  models: { name: string; kind: string }[];
  /** Python segmentation layers: their code is in the link */
  code: CodeLayer[];
  /** Python annotation layers: every point is in the link */
  pyAnnotations: { name: string; points: number }[];
  /** traced outlines (the `trace outlines` layer) */
  outlines: number;
  /** the names that a person typed for the shapes of these outlines */
  names: string[];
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
  const c: LinkContents = { images: [], models: [], code: [], pyAnnotations: [], outlines: 0, names: [], other: [] };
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
      if (/^trace outlines(: |$)/.test(l.name)) {
        c.outlines += n;
        c.names.push(...((l.annotations as unknown[] | undefined) ?? []).map(nameOfOutline).filter((x) => x !== null));
      } else if (isPyPointsLayer(l)) c.pyAnnotations.push({ name: l.name, points: n });
      else c.other.push(l.name);
    } else c.other.push(l.name);
  }
  return c;
}

/** the name that an outline of a link carries for its shape (in the description that shapeMeta wrote), or null */
function nameOfOutline(a: unknown): string | null {
  try {
    const { name } = JSON.parse(String((a as { description?: unknown }).description)) as { name?: unknown };
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** What is said of names that a person typed for shapes, before they leave the page in a link, a project file or a label file. */
export const namesLine = (names: readonly string[]): string => `names typed for ${plural(names.length, 'shape')}: free text, as written`;

/** what is said of comments on shapes before they leave the page in a file; '' for none. A link does not carry them (#462) */
export function commentsLine(docs: readonly LabelDocLike[]): string {
  const all = docs.map((d) => commentsIn(d.annotations));
  const n = { comments: all.reduce((k, x) => k + x.comments, 0), shapes: all.reduce((k, x) => k + x.shapes, 0) };
  const was = docs.reduce((k, d) => k + earlierIn(d.annotations), 0);
  const parts = [...(n.comments ? [commentsText(n)] : []), ...(was ? [earlierText(was)] : [])];
  return parts.length ? `${parts.join(', and ')}: free text, as written` : '';
}

/** "Ana (2), Ben, no name": whose, those with the most first */
function whose(by: readonly string[]): string {
  const n = new Map<string, number>();
  for (const b of by) n.set(b, (n.get(b) ?? 0) + 1);
  const all = [...n].sort((a, b) => b[1] - a[1]);
  const names = all.slice(0, 8).map(([b, k]) => `${b === NO_NAME ? 'no name' : shownName(b, 40)}${k > 1 ? ` (${k})` : ''}`);
  return [...names, ...(all.length > 8 ? [`${all.length - 8} more`] : [])].join(', ');
}
/** what the comments of a file would do to those that are here, one line each, before the person says yes */
export function newsLines(news: News): string[] {
  const line = (what: string, by: readonly string[], more = '') =>
    by.length ? [`${what}: ${plural(by.length, 'comment')}. Written by: ${whose(by)}${more}`] : [];
  return [
    ...line('New', news.added),
    ...line('Changed', news.changed, '. The text that is here now stays under it as "Earlier text"'),
    ...line("Deleted under the writer's name, or without a name", news.deleted, '. The text goes here, too. Names are not checked'),
    ...line('Deleted by another person', news.deletedByOther, '. The text that is here now stays there as "Earlier text"'),
    ...(news.threads ? [`Resolved or opened again: ${plural(news.threads, 'thread')}`] : []),
  ];
}

/** Plain-language lines: what a link with these contents carries (besides the view itself: position, zoom, layout, sidebar). */
export function describeLink(c: LinkContents): string[] {
  const out = ['the view: position, zoom, layout, layer settings and the sidebar choices'];
  if (c.images.length) out.push(`${plural(c.images.length, 'image layer')} (from the DANDI archive)`);
  if (c.models.length)
    out.push(
      `${plural(c.models.length, 'model layer')} with their run parameters (recomputed when the link is opened): ${c.models.map((m) => m.name).join(', ')}`,
    );
  for (const k of c.code)
    out.push(`Python code of "${k.name}": ${plural(k.lines, 'line')}${k.approved ? '' : ' (not approved on this page)'}`);
  for (const a of c.pyAnnotations) out.push(`Python annotation layer "${a.name}": ${plural(a.points, 'point')}`);
  if (c.outlines) out.push(`${plural(c.outlines, 'traced outline')} (the labels are filled again from them)`);
  if (c.names.length) out.push(namesLine(c.names));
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
  provenance?: {
    id?: number;
    source?: string;
    annotator?: string;
    date?: string;
    tool?: string;
    /** free text (a person can write a name here) */
    notes?: string;
    /** allineate.merge (#63) writes params.identity {display_name, annotator}; earlier drafts params.exported_annotator */
    params?: { identity?: unknown; exported_annotator?: unknown; [k: string]: unknown };
    [k: string]: unknown;
  }[];
  annotations?: unknown[];
  version?: { author?: string; [k: string]: unknown } | null;
  history?: { author?: string; [k: string]: unknown }[];
  /** the records of shapes that are no longer in the document (label schema 1.5.0, #451) */
  records?: unknown[];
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
  for (const p of mine) {
    const name = shownName(p.annotator ?? 'anonymous');
    out.push(`your labels: annotator "${name}" (from the tracing panel) and the export time ${p.date}${p.tool ? `, tool ${p.tool}` : ''}`);
  }
  const who = (p: (typeof prov)[number]) =>
    `"${shownName(p.annotator ?? p.source ?? 'unknown')}"${p.date ? ` (${shownName(p.date)})` : ''}`;
  if (loaded.length) out.push(`labels loaded from a file keep their provenance: ${loaded.map(who).join(', ')}`);
  const images = new Map<string, number>(); // the image each shape was drawn on (#273)
  for (const a of doc.annotations ?? []) {
    const v = (a as { properties?: { params?: { image?: unknown } } } | null)?.properties?.params?.image;
    if (typeof v === 'string') images.set(shownName(v, 20), (images.get(shownName(v, 20)) ?? 0) + 1);
  }
  // a line, or an outline without fill, has no voxels in the label sets: whoever counts areas must know
  const open = (doc.annotations ?? []).filter((a) => {
    const p = (a as { properties?: { tool?: unknown; fill?: unknown } } | null)?.properties;
    return p?.tool === 'trace' && p.fill === false;
  }).length;
  if (open) out.push(`${plural(open, 'shape')} ${open === 1 ? 'is' : 'are'} not filled: outlines only, no area`);
  const own = typedNames(doc);
  if (own.length) out.push(namesLine(own));
  if (commentsLine([doc])) out.push(commentsLine([doc]));
  if (images.size) out.push(`the image each outline was drawn on: ${[...images].map(([k, n]) => `${k} (${n})`).join(', ')}`);
  const authors = [doc.version?.author, ...(doc.history ?? []).map((h) => h.author)].filter((a): a is string => typeof a === 'string');
  if (authors.length) out.push(`version history authors: ${[...new Set(authors)].map((a) => shownName(a)).join(', ')}`);
  return out;
}

/**
 * The fields of a label document that hold names, as paths: the fields a project saved without names changes (#59,
 * docs/project/SCHEMA.md "Names"), with `identity.<key>` for each text in the `params.identity` that allineate.merge (#63) writes
 * (display_name, the input record's own annotator). Provenance `notes` is free text: a person can write a name there, so its
 * text is listed too (NOTES_FIELD).
 */
export const NAME_FIELDS = [
  'provenance[].annotator',
  'provenance[].params.identity',
  'provenance[].params.exported_annotator',
  'version.author',
  'history[].author',
] as const;
export const NOTES_FIELD = 'provenance[].notes (free text)';

/** A name (or a note) found in a label document, with the fields it is in. */
export interface NameInFile {
  name: string;
  fields: string[];
}

const PSEUDONYM_SEP = '__';
const SIGNING_PARAMS = ['key', 'sig', 'log', 'head'];
/** The version message a project saved without names records (ANONYMIZED_MESSAGE of the project writer, #59): it names nobody. */
const NAMES_REMOVED_MESSAGE = 'names removed when the project was saved (annotators and authors: anonymous)';

/**
 * Every name a label document carries in the fields that hold one (NAME_FIELDS), then the text of provenance notes, in the
 * order first found. "anonymous" and empty text are not names.
 */
export function namesInLabels(doc: LabelDocLike): NameInFile[] {
  const out = new Map<string, string[]>();
  const add = (v: unknown, f: string) => {
    if (typeof v !== 'string' || !v.trim() || v === 'anonymous') return;
    const fs = out.get(v) ?? [];
    if (!fs.includes(f)) fs.push(f);
    out.set(v, fs);
  };
  const prov = doc.provenance ?? [];
  for (const p of prov) {
    add(p.annotator, 'provenance[].annotator');
    const id = p.params?.identity;
    if (id && typeof id === 'object' && !Array.isArray(id))
      for (const [k, v] of Object.entries(id as Record<string, unknown>)) add(v, `provenance[].params.identity.${k}`);
    add(p.params?.exported_annotator, 'provenance[].params.exported_annotator');
  }
  add(doc.version?.author, 'version.author');
  for (const h of doc.history ?? []) add(h.author, 'history[].author');
  // who drew each shape (#145): a loaded file's shapes keep their authors; the shapes drawn here are this export's own records
  for (const a of doc.annotations ?? []) if (a && typeof a === 'object') add((a as { author?: unknown }).author, 'annotations[].author');
  // who edited a loaded shape (#254): kept for the shapes edited before, the current name is "anonymous" in the omitting export
  for (const a of doc.annotations ?? []) {
    const p = a && typeof a === 'object' ? (a as { properties?: unknown }).properties : null;
    if (p && typeof p === 'object') add((p as { edited_by?: unknown }).edited_by, 'annotations[].properties.edited_by');
  }
  // what people said about a shape (#462), and its history (#451): who edited or deleted it, and of an edit who drew the old shape and
  // who made what the edit replaced; also of the shapes that are no longer in the document
  const inRecords = (list: unknown, f: string) => {
    for (const r of Array.isArray(list) ? list : []) {
      const x = r as { by?: unknown; author?: unknown; from?: { annotator?: unknown } | null } | null;
      add(x?.by, `${f}.by`);
      add(x?.author, `${f}.author`);
      add(x?.from?.annotator, `${f}.from.annotator`);
    }
  };
  for (const a of doc.annotations ?? [])
    inRecords((a as { properties?: { records?: unknown } | null } | null)?.properties?.records, 'annotations[].properties.records[]');
  inRecords(doc.records, 'records[]');
  for (const p of prov) add(p.notes, NOTES_FIELD);
  return [...out].map(([name, fields]) => ({ name, fields }));
}

/** The names that a person typed for the shapes of a label document: one may be the name of a person. */
export const typedNames = (doc: LabelDocLike): string[] =>
  (doc.annotations ?? [])
    .map((a) => (a as { properties?: { name?: unknown } } | null)?.properties?.name)
    .filter((x): x is string => typeof x === 'string');

/**
 * Other things in a label document that may identify someone and that no export changes (the same list as a project saved
 * without names keeps, #59): version and history messages, the pseudonymous author ids in merged label set names
 * (`<task>__<id>`), and signing records (provenance params key, sig, log, head).
 */
export function otherIdentifiers(doc: LabelDocLike): string[] {
  const said = (m: unknown) => typeof m === 'string' && m !== '' && m !== NAMES_REMOVED_MESSAGE;
  const messages = [doc.version, ...(doc.history ?? [])].filter((v) => said(v?.message)).length;
  const ids = new Set(
    Object.keys(doc.label_sets ?? {})
      .map((k) => k.split(PSEUDONYM_SEP).slice(1).join(PSEUDONYM_SEP))
      .filter((id) => id && id !== 'candidate'),
  );
  const signed = (doc.provenance ?? []).filter((p) => p.params && SIGNING_PARAMS.some((k) => k in p.params!)).length;
  const out: string[] = [];
  if (typedNames(doc).length) out.push(`names typed for shapes (${typedNames(doc).length})`);
  const talk = commentsIn(doc.annotations).comments;
  if (talk) out.push(`the texts of comments (${talk})`);
  if (earlierIn(doc.annotations)) out.push(earlierText(earlierIn(doc.annotations)));
  if (messages) out.push(`version messages (${messages})`);
  if (ids.size)
    out.push(`pseudonymous author ids in the names of label sets and in shape ids (${[...ids].map((i) => shownName(i, 40)).join(', ')})`);
  if (signed) out.push(`signing keys and signatures (${plural(signed, 'provenance record')})`);
  return out;
}

/**
 * What "Omit my current name" leaves in a label file, for the export notice. `omitted` is the same export with the tracing
 * panel's name replaced by "anonymous" (the file that button writes): every name still in it came with labels loaded from a
 * file (their records pass through untouched) or is merged into them, and is listed with its fields. It is not a de-identified
 * export: that would need a separate file with imported records marked explicitly (issues #121 and #129).
 */
export function describeKeptNames(omitted: LabelDocLike, current: string): { intro: string; lines: string[] } {
  const kept = namesInLabels(omitted);
  const other = otherIdentifiers(omitted);
  const named = current !== 'anonymous';
  const any = kept.length > 0 || other.length > 0;
  const intro = named
    ? `"Omit my current name" writes "anonymous" instead of "${shownName(current)}" in the records this export adds, and changes nothing else. ` +
      (any ? 'These names stay in the file either way:' : 'No other names are in the file.')
    : any
      ? 'These names stay in the file:'
      : 'No names are in the file.';
  // names come from files: characters that could reorder or hide the sentence are shown as "?" (shownName)
  const lines = kept.map((k) => `"${shownName(k.name, 80)}": ${k.fields.join(', ')}`);
  if (other.length) lines.push(`also kept as written: ${other.join('; ')}`);
  if (any) lines.push('A de-identified export, which would remove every name, is not built yet (issues #121 and #129).');
  return { intro, lines };
}
