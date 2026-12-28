// What a label file says of itself and of its regions, in words for the person (issue #419): who made it, how far it can be trusted, which
// regions should not be used, and the levels above a region. The texts come from files that anybody could have written: they are cut, signs
// that hide or turn text are replaced, and they are shown as text only. Pure.
import { shownName } from '../share.js';
import type { TermList } from '../structures/terms.js';
import type { Named } from './zarr.js';

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown, n = 300): string => (typeof x === 'string' ? shownName(x.trim(), n) : '');
const number = (x: unknown): number | null => {
  const v = typeof x === 'string' && x.trim() ? Number(x) : x;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const MOST = 4000;

/** a table with names in its first line; `n/a` counts as nothing */
export function rowsOf(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/, MOST + 1).filter(Boolean);
  const heads = (lines.shift() ?? '').split('\t').slice(0, 40);
  return lines.map((l) => {
    const cells = l.split('\t');
    return Object.fromEntries(heads.map((h, i) => [h, (cells[i] ?? '').trim()]).filter(([, v]) => v && v !== 'n/a'));
  });
}

export interface Region {
  id: number;
  name: string;
  /** its name in the file, when it is shown in other words; else '' */
  inFile: string;
  color: string;
  /** the levels above it, the nearest first */
  above: string[];
  /** what the file says of how sure it is; '' when it says nothing */
  trust: string;
  /** why the file says that it should not be used; '' when it does not say so */
  unused: string;
  /** the file has no name for this place */
  none: boolean;
}
export interface SetFacts {
  /** who made it, and whether a person has checked it: our words, and after them what the file says */
  status: string;
  /** what is wrong with it: the page's own sentences, some for one stain only, and those of the file */
  warn: { text: string; file: boolean; stain?: string }[];
  /** the slab got a new place, by so many um: its labels lie off the MRI and the photo beside it. '' when they do not */
  beside: string;
  /** the same for the photo alone, when the MRI has its own labels */
  photo: string;
  /** of each stain: does its border tell whether the labels fit? Only the stains that do not */
  blind: { stain: string; text: string }[];
  /** what the file says of how sure it is */
  trust: string[];
  /** which template and which atlas, in one line */
  from: string;
  /** where it came from, in the words of the file */
  source: string;
}

/** Which template placed the labels, and whose names they have; labels of a slab came from the MRI of the same brain, without a template. */
function cameFrom(s: Obj): string {
  const [template, atlas] = [obj(s.template), obj(s.atlas)];
  if (str(template.name) && str(atlas.title)) {
    const of = (name: string, version: string) => (version && !name.includes(version) ? `${name} (${version})` : name);
    return `Template: ${of(str(template.name, 80), str(template.version, 80))} · Atlas: ${of(str(atlas.title, 80), str(atlas.version, 80))}`;
  }
  const mri = /[/_]ses-MRI[/_]/.test(str(s.SpatialReference, 400));
  const where = str(s.Template) ? `Template: ${str(s.Template)}` : mri ? 'From the MRI of this brain' : 'Template not stated';
  const program = str(obj(s.made_with).version, 80) || str(obj(s.made_with).program, 80);
  const names = /Desikan-Killiany/.test(str(s.Description, 1000)) ? 'Desikan-Killiany names' : 'names';
  const dandiset = str(obj(s.source_label).dandiset, 40);
  const kind = /\blayers?\b/.test(str(s.what_the_labels_are)) ? 'layer labels' : 'labels';
  const how = /^not documented/i.test(str(s.how_the_source_was_made)) ? ' (how they were made is not documented)' : '';
  const what = str(s.Atlas)
    ? `Atlas: ${str(s.Atlas).split(';')[0]!}`
    : program
      ? `${names} by ${program}`
      : dandiset
        ? `${kind} of ${dandiset}${how}`
        : 'atlas not stated';
  return `${where} · ${what}`;
}

const PIECE: Record<string, string> = { W: 'Whole section', L: 'Left half', R: 'Right half', H: 'Brainstem and cerebellum' };
/** Sections whose order along the brain is not settled: which ones, and what the other order would do to this one. '' when it is settled. */
function orderText(s: Obj): string {
  const o = obj(s.order_in_question);
  const which = list(o.sections).filter((n): n is number => Number.isInteger(n)).slice(0, 12); // prettier-ignore
  if (!which.length) return '';
  const series = str(o.series, 20);
  const all = which.length > 1 ? `sections ${which.slice(0, -1).join(', ')} and ${which.at(-1)}` : `section ${which[0]}`;
  const [here, there] = [number(s.depth_by_number_mm), number(s.depth_by_images_mm)];
  const far = here === null || there === null ? 0 : Math.abs(there - here);
  const moves =
    far >= 0.05
      ? ` The images suggest another order, which would move this section by ${far.toFixed(1)} mm.`
      : ' The images suggest another order.';
  return `The order of ${series ? `${series} ` : ''}${all} is in question. The regions follow the sample numbers.${moves} Names may be wrong here.`;
}
export const UNCHECKED = 'Made by software, not checked by an anatomist.';
/** a stain tells nothing about the fit when the labels lie hardly closer to its border than the same labels 8 mm away: more than this share */
export const NO_BETTER = 0.9;
/** A file can say that somebody checked it. That is said too, but it does not take our own sentence back: anybody can write such a file. */
export function setFacts(side: unknown): SetFacts {
  const s = obj(side);
  const checked = s.checked_by_person === true || s.CheckedByPerson === true;
  const by = str(s.checked_by, 80) || str(s.CheckedBy, 80) || 'a person';
  const warn: SetFacts['warn'] = list(s.known_problems)
    .slice(0, 5)
    .map((p) => ({ text: str(p, 400), file: true }))
    .filter((w) => w.text);
  // the images of one stain can be missing where those of another are there: `YO strip 3`
  const away = new Map<string, string[]>();
  for (const [strip, mm] of Object.entries(obj(obj(s.over_the_strips).strips_with_missing_images_that_lie_elsewhere_mm)).slice(0, 30)) {
    const stain = /^([A-Za-z0-9]{1,20}) strip /.exec(strip)?.[1] ?? '';
    const far = `${str(strip, 40)} (${number(mm) === null ? 'distance not known' : `${number(mm)} mm`})`;
    away.set(stain, [...(away.get(stain) ?? []), far]);
  }
  warn.unshift(
    ...[...away].map(([stain, far]) => ({
      text: `Images are missing in these strips, so their tissue can lie off the regions by up to: ${far.join(', ')}.`,
      file: false,
      stain,
    })),
  );
  const place = obj(s.place_in_the_MRI);
  const moved = number(place.moved_median_mm);
  const off = (over: string) =>
    place.state === 'moved'
      ? `Over ${over} beside the slab, the regions lie off${moved === null ? '' : ` by about ${moved.toFixed(1)} mm`}: this slab got a new place.`
      : '';
  const [beside, photo] = [off('the MRI and the photo'), off('the photo')];
  const barred = Object.values(obj(obj(s.do_not_use).regions)).slice(0, 40).map((n) => str(n, 80)).filter(Boolean); // prettier-ignore
  if (barred.length) {
    const why = str(obj(s.do_not_use).why);
    const all = barred.map((n) => freeSurfer(n)?.name ?? n.replaceAll('_', ' '));
    warn.unshift({
      text: `Do not use these regions: ${all.join(', ')}${why && `. ${why.replace(/^./, (c) => c.toUpperCase())}`}.`,
      file: true,
    });
  }

  const order = orderText(s);
  if (order) warn.unshift({ text: order, file: false });
  if (str(s.no_place)) warn.push({ text: `This section has no regions: ${str(s.no_place)}.`, file: true });

  const trust: string[] = [];
  for (const p of list(s.pieces).slice(0, 12).map(obj)) {
    const [sd, part] = [number(p.depth_sd_mm), PIECE[str(p.piece, 8)]];
    if (sd !== null) trust.push(`${part ?? 'Section'}: place along the brain uncertain by ${sd} mm.`);
  }
  if (str(s.not_assigned_note, 600)) trust.push(str(s.not_assigned_note, 600));
  for (const p of list(s.Pieces).slice(0, 12).map(obj)) {
    const [dice, sd, agree] = [number(p.outline_dice), number(p.depth_sd_mm), number(p.gray_white_agreement)];
    const said = [
      dice === null ? '' : `overlap of the outlines ${dice.toFixed(2)} (1 is full)`,
      agree === null ? '' : `gray and white agree on ${Math.round(agree * 100)} % of the area`,
      sd === null ? '' : `place along the brain uncertain by ${sd} mm`,
      p.damaged === true ? 'marked as damaged' : '',
    ].filter(Boolean);
    if (said.length) trust.push(`${(str(p.piece, 40) || 'section').replace(/^./, (c) => c.toUpperCase())}: ${said.join(', ')}.`);
  }
  const blind: SetFacts['blind'] = [];
  const stains = Object.entries(obj(obj(s.border_fit).after_the_bend))
    .slice(0, 8)
    .flatMap(([stain, q]) => {
      const [mm, wrong] = [number(obj(q).median_mm), number(obj(obj(q).labels_moved_8_mm).median_mm)];
      if (mm !== null && wrong !== null && mm > NO_BETTER * wrong)
        blind.push({
          stain: str(stain, 20),
          text: `${str(stain, 20)} does not tell whether the regions fit: they lie ${mm} mm from its border, and ${wrong} mm when put at a wrong place.`,
        });
      return mm === null ? [] : [`${str(stain, 20)} ${mm} mm${wrong === null ? '' : ` (${wrong} mm for labels put at a wrong place)`}`];
    });
  if (stains.length) trust.push(`From the border of gray and white in the stain, median: ${stains.join(', ')}.`);
  const assigned = number(s.AssignedPercent);
  if (assigned !== null) trust.push(`${assigned} % of the tissue has a name.`);
  const made = obj(s.made_with);
  const atlas = obj(s.atlas);
  const source = [
    str(s.Atlas) || str(atlas.atlas),
    str(s.Template) || '',
    str(atlas.terms),
    str(made.version) || str(made.program),
    str(s.how_the_source_was_made),
  ].map((t) => t.replace(/\.$/, ''));
  const status = checked ? `${UNCHECKED} The file says it was checked by ${by.replace(/\.$/, '')}.` : UNCHECKED;
  return { status, warn, beside, photo, blind, trust, from: cameFrom(s), source: source.filter(Boolean).join('. ') };
}

const NONE = /^(not assigned|unassigned|unknown|background)$/i;
const SIDE: Record<string, string> = { lh: 'left hemisphere', rh: 'right hemisphere', left: 'left hemisphere', right: 'right hemisphere' };
const WORDS =
  'caudal|rostral|lateral|medial|superior|inferior|anterior|posterior|middle|transverse|isthmus|pars|cingulate|frontal|temporal|parietal|' +
  'occipital|orbitofrontal|orbitalis|opercularis|triangularis|pole';
const JOINED = new RegExp(`^(?:${WORDS})+$`);
/** `caudalanteriorcingulate`: caudal anterior cingulate. A name that is not made of these words stays as it is. */
export const inWords = (name: string): string =>
  name === 'bankssts' ? 'banks of the superior temporal sulcus' : JOINED.test(name) ? name.match(new RegExp(WORDS, 'g'))!.join(' ') : name;
/** `CL_areas_24a_and_24b`: areas 24a and 24b. The letters before are the atlas (CHARM, SARM) and the side. */
const plain = (name: string): string => name.replace(/^[CS][LR]_/, '').replace(/_/g, ' ');
/** The levels above a region in the table of its atlas, the nearest first, each once: its numbered levels, or its groups. */
function levelsIn(row: Record<string, string>, own: string): string[] {
  const numbered = [6, 5, 4, 3, 2, 1].map((n) => plain(str(row[`level${n}_name`], 160)));
  const groups = [row.subgroup, row.group].map((g) => str(g, 160)).filter((g) => !/^no group/.test(g));
  const all = [...numbered, ...groups, SIDE[str(row.side, 20)] ?? ''].filter((t) => t && t !== own);
  return [...new Set(all)];
}
/** The names of FreeSurfer say where a region is: `ctx-rh-insula`, `Right-Putamen`. */
export function freeSurfer(name: string): { name: string; above: string[] } | null {
  const ctx = /^ctx-(lh|rh)-([a-z]+)$/.exec(name);
  if (ctx) return { name: inWords(ctx[2]!), above: ['cerebral cortex', SIDE[ctx[1]!]!] };
  const side = /^(Left|Right)-([A-Za-z-]+)$/.exec(name);
  return side ? { name: side[2]!.replace(/-/g, ' '), above: [SIDE[side[1]!.toLowerCase()]!] } : null;
}

/** the levels above a term, the nearest first */
export function levelsAbove(terms: readonly TermList[], curie: string, most = 12): string[] {
  const [prefix, local] = curie.split(':');
  const t = terms.find((q) => q.prefix === prefix);
  let row = t?.terms.find((r) => r[0] === local);
  const out: string[] = [];
  while (row && row[4] >= 0 && out.length < most) {
    row = t!.terms[row[4]];
    if (row) out.push(row[1]);
  }
  return out;
}

/** What is known of each region: from the label file, its description, and the table of its names. */
export function regionsOf(
  named: ReadonlyMap<number, Named>,
  side: unknown,
  table: readonly Record<string, string>[],
  terms: readonly TermList[],
): Map<number, Region> {
  const s = obj(side);
  const why = str(obj(s.do_not_use).why) || 'the file gives no reason';
  const barred = obj(obj(s.do_not_use).regions);
  const kinds = new Map(list(s.by_region).slice(0, MOST).map(obj).map((r) => [number(r.id), r])); // prettier-ignore
  const labels = obj(s.labels);
  const rows = new Map(table.map((r) => [number(r.index), r]));
  const out = new Map<number, Region>();
  for (const [id, n] of named) {
    const row = rows.get(id) ?? {};
    const full = n.name || str(obj(labels[String(id)]).name, 160) || str(row.name, 160);
    const fs = freeSurfer(full);
    const mm = number(row.border_median_mm);
    const verdict = str(kinds.get(id)?.verdict, 60);
    const own = str(row.plain_name, 160);
    const side = str(row.side, 20);
    const levels = levelsIn(row, own || full);
    out.set(id, {
      id,
      name: fs?.name ?? (own ? `${own}${SIDE[side] ? `, ${side}` : ''}` : full || `label ${id}, without a name`),
      inFile: fs || (own && own !== full) ? full : '',
      color: n.color,
      above: fs?.above ?? (levels.length || row.group ? levels : levelsAbove(terms, row.homba_id ?? row.uberon_id ?? '')),
      trust: [
        n.certainty && n.certainty.replace(/^./, (c) => c.toUpperCase()) + (n.testedAs ? `, as ${n.testedAs}` : ''),
        n.borderMm !== undefined && `border off by ${n.borderMm} mm there`,
        verdict && `${verdict} when the software runs on other forms of the image`,
        mm !== null &&
          `border off by ${mm} mm (median) in ${number(row.n_tests) ?? 'some'} tests against ${str(row.tested_with, 80) || 'others'}`,
      ]
        .filter(Boolean)
        .join('; '),
      unused: Object.hasOwn(barred, String(id)) ? why : '',
      none: NONE.test(full),
    });
  }
  return out;
}
