// Channel message schemas and their validators (design 4.2, 4.4; security requirements S7, S12, S13).
//
// Hand-written, no dependency. Every message is checked before anything reads it:
// - its UTF-8 size against the channel's cap, before JSON.parse;
// - every field's type and range; strings shown to people refuse control and bidirectional-control characters;
// - a field the schema does not name rejects the whole message (stripping it would hide probing, and would break the
//   signature of an op).
// A validator returns a fresh object holding only the named fields, with the values unchanged, so the canonical bytes of a
// validated op are the bytes its author signed.

import { fitsBytes } from './encoding.js';
import { PUB_RE, SIG_RE, USER_ID_RE } from './identity.js';
import type { Channel } from './transport.js';

// ------------------------------------------------------------------------------------------------------------ limits

const KiB = 1024;
const MiB = 1024 * KiB;

/** Caps and rates from design 4.2 and 4.4. Rates are tokens per second; burst is the bucket size. */
export const LIMITS = {
  /** maximum UTF-8 bytes of one message, per channel */
  bytes: { presence: 1 * KiB, view: 4 * KiB, cur: 256, ops: 128 * KiB, sync: 1 * MiB, ctl: 4 * KiB } satisfies Record<Channel, number>,
  /** per sender and channel; ops count one token per op */
  rate: {
    presence: { rate: 2, burst: 4 },
    view: { rate: 10, burst: 20 },
    cur: { rate: 20, burst: 40 },
    ops: { rate: 20, burst: 200 },
    sync: { rate: 20, burst: 100 },
    ctl: { rate: 2, burst: 10 },
  } satisfies Record<Channel, { rate: number; burst: number }>,
  nameChars: 40,
  notesChars: 2000,
  outlineVertices: 5000,
  polylinePoints: 5000,
  /** logs named in one heads message */
  headsLogs: 512,
  /** ops in one sync chunk (the 1 MiB size cap binds first for real ops) */
  chunkOps: 10000,
} as const;

// ------------------------------------------------------------------------------------------------------------ types

export type SchemaReason =
  'too-large' | 'bad-json' | 'not-object' | 'unknown-field' | 'missing-field' | 'bad-type' | 'bad-value' | 'unknown-kind' | 'bad-version';

export type Result<T> = { ok: true; value: T } | { ok: false; reason: SchemaReason; path: string; message: string };

export type Vec3 = [number, number, number];
export type Role = 'host' | 'cohost' | 'member' | 'lobby';
export type Share = 'view' | 'cursor' | 'layers';

export interface Presence {
  /** protocol major version */
  v: number;
  name: string;
  color: string;
  pub: string;
  role: Role;
  shares: Share[];
  blind: boolean;
  /** userId of the person this one follows */
  follows?: string;
}

export const LAYOUTS = ['xy', 'yz', 'xz', 'xy-3d', 'yz-3d', 'xz-3d', '4panel', '4panel-alt', '3d'] as const;
export type Layout = (typeof LAYOUTS)[number];

/** A shared view. Only `seq`, `image` and `dims` are required: the leader sends the field groups they share. */
export interface View {
  seq: number;
  image: string;
  dims: string;
  position?: number[];
  crossSectionScale?: number;
  crossSectionOrientation?: [number, number, number, number];
  projectionScale?: number;
  projectionOrientation?: [number, number, number, number];
  layout?: Layout;
  displayDimensions?: string[];
  layers?: string[];
  shader?: { preset: string; controls?: Record<string, number> };
  settled?: boolean;
}

export interface Cursor {
  seq: number;
  pos: number[];
  panel: 'xy' | 'yz' | 'xz' | '3d';
  t: number;
}

export interface GridSet {
  asset: string;
  level: number;
  off: Vec3;
  shape: Vec3;
  voxel_size_um: Vec3;
}
export interface OutlineAdd {
  id: string;
  task: string;
  cls: number;
  mode: 'add' | 'subtract';
  axis: 'z' | 'y' | 'x';
  index: number;
  vertices: [number, number][];
  params?: Record<string, string | number | boolean>;
}
export interface PointAdd {
  id: string;
  class: string;
  geometry: { position_um: Vec3 };
}
export interface BoxAdd {
  id: string;
  class: string;
  geometry: { min_um: Vec3; max_um: Vec3 };
}
export interface PolylineAdd {
  id: string;
  class: string;
  geometry: { points_um: Vec3[]; radius_um?: number };
}
export interface ObjDelete {
  id: string;
}
export interface ObjUpdate {
  id: string;
  cls?: number;
  class?: string;
}
export interface Meta {
  name?: string;
  notes?: string;
}

/** Op kinds and their bodies (design 4.4). #25 adds review kinds later; until then they are unknown kinds. */
export interface OpBodies {
  'grid.set': GridSet;
  'outline.add': OutlineAdd;
  'point.add': PointAdd;
  'box.add': BoxAdd;
  'polyline.add': PolylineAdd;
  'obj.delete': ObjDelete;
  'obj.update': ObjUpdate;
  meta: Meta;
}
export type OpKind = keyof OpBodies;
export const OP_KINDS: readonly OpKind[] = [
  'grid.set',
  'outline.add',
  'point.add',
  'box.add',
  'polyline.add',
  'obj.delete',
  'obj.update',
  'meta',
];
/** Kinds that create an object with `body.id` (live until an obj.delete names it). */
export const ADD_KINDS: ReadonlySet<OpKind> = new Set<OpKind>(['outline.add', 'point.add', 'box.add', 'polyline.add']);

/** An op without its signature: the part that is signed and hashed. */
export type UnsignedOp<K extends OpKind = OpKind> = {
  [P in K]: { v: 1; log: string; seq: number; prev: string; hlc: [number, number]; kind: P; body: OpBodies[P]; pub: string };
}[K];
export type Op<K extends OpKind = OpKind> = UnsignedOp<K> & { sig: string };

/** log id -> [seq, hash] of the newest op held */
export type Heads = Record<string, [number, string]>;

export type SyncMessage =
  | { t: 'heads'; heads: Heads }
  | { t: 'req'; id: number; log: string; from: number }
  | { t: 'chunk'; id: number; log: string; ops: Op[]; more: boolean }
  | { t: 'viewreq'; id: number };

export type Ctl = { t: 'room'; locked: boolean; admitted: string[]; ended: boolean } | { t: 'rotate'; secret: string };

export interface ChannelMessages {
  presence: Presence;
  view: View;
  cur: Cursor;
  ops: Op;
  sync: SyncMessage;
  ctl: Ctl;
}

// ------------------------------------------------------------------------------------------------------------ checks

class Invalid extends Error {
  constructor(
    readonly reason: SchemaReason,
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

type Check<T> = (v: unknown, path: string) => T;
type Shape = Record<string, Check<unknown>>;
type Out<S extends Shape> = { [K in keyof S]: S[K] extends Check<infer T> ? T : never };

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function obj<R extends Shape, O extends Shape = Record<never, never>>(req: R, opt?: O): Check<Out<R> & Partial<Out<O>>> {
  return (v, path) => {
    if (!isPlainObject(v)) throw new Invalid('not-object', path, 'expected an object');
    for (const k of Object.keys(v)) {
      if (!hasOwn(req, k) && !(opt && hasOwn(opt, k))) throw new Invalid('unknown-field', `${path}.${k}`, 'unknown field');
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(req)) {
      if (!hasOwn(v, k)) throw new Invalid('missing-field', `${path}.${k}`, 'required field missing');
      out[k] = req[k]!(v[k], `${path}.${k}`);
    }
    if (opt) for (const k of Object.keys(opt)) if (hasOwn(v, k)) out[k] = opt[k]!(v[k], `${path}.${k}`);
    return out as Out<R> & Partial<Out<O>>;
  };
}

const bool: Check<boolean> = (v, path) => {
  if (typeof v !== 'boolean') throw new Invalid('bad-type', path, 'expected a boolean');
  return v;
};

function num(min: number, max: number, { above = false } = {}): Check<number> {
  return (v, path) => {
    if (typeof v !== 'number') throw new Invalid('bad-type', path, 'expected a number');
    if (!Number.isFinite(v) || (above ? v <= min : v < min) || v > max) throw new Invalid('bad-value', path, `out of range`);
    return v;
  };
}

function int(min: number, max: number): Check<number> {
  const n = num(min, max);
  return (v, path) => {
    n(v, path);
    if (!Number.isInteger(v)) throw new Invalid('bad-value', path, 'expected an integer');
    return v as number;
  };
}

function str(re: RegExp): Check<string> {
  return (v, path) => {
    if (typeof v !== 'string') throw new Invalid('bad-type', path, 'expected a string');
    if (!re.test(v)) throw new Invalid('bad-value', path, 'malformed');
    return v;
  };
}

function oneOf<T extends string | number>(...values: readonly T[]): Check<T> {
  return (v, path) => {
    if (typeof v !== typeof values[0]) throw new Invalid('bad-type', path, `expected a ${typeof values[0]}`);
    if (!values.includes(v as T)) throw new Invalid('bad-value', path, `expected one of ${values.join(', ')}`);
    return v as T;
  };
}

// Control characters (C0 except tab and newline in multi-line text, DEL, C1), line / paragraph separators, and the
// bidirectional controls that can make a name display as something else (U+061C, U+200E/F, U+202A-E, U+2066-9).
// eslint-disable-next-line no-control-regex
const CONTROL_MULTI = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/;
// eslint-disable-next-line no-control-regex
const CONTROL_LINE = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Text shown to people: at most `max` code points, at least `min`; no control or bidi-control characters. */
function text(max: number, { min = 0, multiline = false } = {}): Check<string> {
  return (v, path) => {
    if (typeof v !== 'string') throw new Invalid('bad-type', path, 'expected a string');
    if (v.length > 2 * max || Array.from(v).length > max) throw new Invalid('bad-value', path, `longer than ${max} characters`);
    if (Array.from(v).length < min) throw new Invalid('bad-value', path, `shorter than ${min} characters`);
    if ((multiline ? CONTROL_MULTI : CONTROL_LINE).test(v)) throw new Invalid('bad-value', path, 'control character');
    if (LONE_SURROGATE.test(v)) throw new Invalid('bad-value', path, 'lone surrogate');
    return v;
  };
}

function arr<T>(item: Check<T>, min: number, max: number, { unique = false } = {}): Check<T[]> {
  return (v, path) => {
    if (!Array.isArray(v)) throw new Invalid('bad-type', path, 'expected an array');
    if (v.length < min || v.length > max) throw new Invalid('bad-value', path, `expected ${min}-${max} items`);
    const out = v.map((x, i) => item(x, `${path}[${i}]`));
    if (unique && new Set(out).size !== out.length) throw new Invalid('bad-value', path, 'duplicate items');
    return out;
  };
}

const tuple = <T>(item: Check<T>, n: number): Check<T[]> => arr(item, n, n);

function record<T>(keyRe: RegExp, val: Check<T>, maxKeys: number): Check<Record<string, T>> {
  return (v, path) => {
    if (!isPlainObject(v)) throw new Invalid('not-object', path, 'expected an object');
    const keys = Object.keys(v);
    if (keys.length > maxKeys) throw new Invalid('bad-value', path, `more than ${maxKeys} entries`);
    const out: Record<string, T> = {};
    for (const k of keys) {
      if (!keyRe.test(k)) throw new Invalid('bad-value', `${path}.${k}`, 'malformed key');
      // `out.__proto__ = x` would set the prototype or be dropped, not add a key: refuse it instead of losing it
      if (k === '__proto__') throw new Invalid('bad-value', `${path}.${k}`, 'reserved key');
      out[k] = val(v[k], `${path}.${k}`);
    }
    return out;
  };
}

function refine<T>(c: Check<T>, ok: (v: T) => boolean, message: string): Check<T> {
  return (v, path) => {
    const out = c(v, path);
    if (!ok(out)) throw new Invalid('bad-value', path, message);
    return out;
  };
}

// ------------------------------------------------------------------------------------------------------------ fields

export const LOG_ID_RE = /^([0-9A-Za-z]{22})\/([A-Za-z0-9_-]{8})$/;
export const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const OBJ_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const TASK_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const CLASS_RE = /^[a-z][a-z0-9_]{0,63}$/;
const KEY_RE = /^[a-z_][a-z0-9_]{0,31}$/;
const ASSET_RE = /^[\x21-\x7e]{1,512}$/;
const DIGEST_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DIM_RE = /^[A-Za-z0-9_^'-]{1,16}$/;
const PRESET_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{22}$/;

const MAX_INT = Number.MAX_SAFE_INTEGER;
const coord = num(-1e9, 1e9);
const vec3 = tuple(coord, 3) as Check<Vec3>;
const positive = num(0, 1e9, { above: true });
const quat = tuple(num(-2, 2), 4) as Check<[number, number, number, number]>;
const logId = str(LOG_ID_RE);
const objId = str(OBJ_ID_RE);
const cls = int(0, 255);
const className = str(CLASS_RE);
const userId = str(USER_ID_RE);
const scalar: Check<string | number | boolean> = (v, path) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return num(-1e15, 1e15)(v, path);
  return text(128)(v, path);
};

// ------------------------------------------------------------------------------------------------------------ op bodies

const BODY: { [K in OpKind]: Check<OpBodies[K]> } = {
  'grid.set': obj({
    asset: str(ASSET_RE),
    level: int(0, 32),
    off: vec3,
    shape: tuple(int(1, 2 ** 31), 3) as Check<Vec3>,
    voxel_size_um: tuple(positive, 3) as Check<Vec3>,
  }),
  'outline.add': refine(
    obj(
      {
        id: objId,
        task: str(TASK_RE),
        cls,
        mode: oneOf('add', 'subtract'),
        axis: oneOf('z', 'y', 'x'),
        index: int(-(2 ** 31), 2 ** 31),
        vertices: arr(tuple(coord, 2) as Check<[number, number]>, 3, LIMITS.outlineVertices),
      },
      { params: record(KEY_RE, scalar, 16) },
    ),
    // a stroke filled by custom Python code cannot be reproduced by receivers, so it is never shared (design 4.4)
    (b) => !b.params?.custom_fill,
    'outlines with a custom fill are not shared',
  ),
  'point.add': obj({ id: objId, class: className, geometry: obj({ position_um: vec3 }) }),
  'box.add': refine(
    obj({ id: objId, class: className, geometry: obj({ min_um: vec3, max_um: vec3 }) }),
    (b) => b.geometry.min_um.every((lo, i) => lo < b.geometry.max_um[i]!),
    'min_um must be below max_um on every axis',
  ),
  'polyline.add': obj({
    id: objId,
    class: className,
    geometry: obj({ points_um: arr(vec3, 2, LIMITS.polylinePoints) }, { radius_um: positive }),
  }),
  'obj.delete': obj({ id: objId }),
  'obj.update': refine(
    obj({ id: objId }, { cls, class: className }),
    (b) => b.cls !== undefined || b.class !== undefined,
    'nothing to update',
  ),
  meta: refine(
    obj({}, { name: text(LIMITS.nameChars), notes: text(LIMITS.notesChars, { multiline: true }) }),
    (b) => b.name !== undefined || b.notes !== undefined,
    'empty meta',
  ),
};

const opEnvelope = obj({
  v: (v: unknown, path: string) => {
    if (v !== 1) throw new Invalid('bad-version', path, 'unsupported op version');
    return 1 as const;
  },
  log: logId,
  seq: int(1, 2 ** 31 - 1),
  prev: (v: unknown, path: string) => (v === '' ? '' : str(HASH_RE)(v, path)),
  hlc: tuple(int(0, MAX_INT), 2) as Check<[number, number]>,
  kind: (v: unknown, path: string) => {
    if (typeof v !== 'string') throw new Invalid('bad-type', path, 'expected a string');
    if (!(OP_KINDS as readonly string[]).includes(v)) throw new Invalid('unknown-kind', path, 'unknown op kind');
    return v as OpKind;
  },
  body: (v: unknown) => v,
  pub: str(PUB_RE),
  sig: str(SIG_RE),
});

const op: Check<Op> = (v, path) => {
  const e = opEnvelope(v, path);
  const body = (BODY[e.kind] as Check<unknown>)(e.body, `${path}.body`);
  if ((e.seq === 1) !== (e.prev === '')) throw new Invalid('bad-value', `${path}.prev`, 'prev must be empty exactly for seq 1');
  return { ...e, body } as Op;
};

// ------------------------------------------------------------------------------------------------------------ channels

const presence: Check<Presence> = obj(
  {
    v: int(1, 65535),
    name: text(LIMITS.nameChars, { min: 1 }),
    color: str(COLOR_RE),
    pub: str(PUB_RE),
    role: oneOf<Role>('host', 'cohost', 'member', 'lobby'),
    shares: arr(oneOf<Share>('view', 'cursor', 'layers'), 0, 3, { unique: true }),
    blind: bool,
  },
  { follows: userId },
);

const view: Check<View> = obj(
  { seq: int(0, MAX_INT), image: str(ASSET_RE), dims: str(DIGEST_RE) },
  {
    position: arr(coord, 1, 16),
    crossSectionScale: positive,
    crossSectionOrientation: quat,
    projectionScale: positive,
    projectionOrientation: quat,
    layout: oneOf(...LAYOUTS),
    displayDimensions: arr(str(DIM_RE), 1, 4, { unique: true }),
    layers: arr(text(128, { min: 1 }), 0, 32, { unique: true }),
    shader: obj({ preset: str(PRESET_RE) }, { controls: record(KEY_RE, num(-1e15, 1e15), 16) }),
    settled: bool,
  },
);

const cursor: Check<Cursor> = obj({
  seq: int(0, MAX_INT),
  pos: arr(coord, 1, 16),
  panel: oneOf('xy', 'yz', 'xz', '3d'),
  t: int(0, MAX_INT),
});

/** A union of objects told apart by a string field `t`. */
function tagged<T>(cases: Record<string, Check<T>>): Check<T> {
  return (v, path) => {
    if (!isPlainObject(v)) throw new Invalid('not-object', path, 'expected an object');
    if (!hasOwn(v, 't')) throw new Invalid('missing-field', `${path}.t`, 'required field missing');
    if (typeof v.t !== 'string') throw new Invalid('bad-type', `${path}.t`, 'expected a string');
    if (!hasOwn(cases, v.t)) throw new Invalid('bad-value', `${path}.t`, 'unknown message type');
    return cases[v.t]!(v, path);
  };
}

const reqId = int(0, 2 ** 31 - 1);
const head: Check<[number, string]> = (v, path) => {
  if (!Array.isArray(v)) throw new Invalid('bad-type', path, 'expected an array');
  if (v.length !== 2) throw new Invalid('bad-value', path, 'expected [seq, hash]');
  return [int(1, 2 ** 31 - 1)(v[0], `${path}[0]`), str(HASH_RE)(v[1], `${path}[1]`)];
};

const sync: Check<SyncMessage> = tagged<SyncMessage>({
  heads: obj({ t: oneOf('heads'), heads: record(LOG_ID_RE, head, LIMITS.headsLogs) }),
  req: obj({ t: oneOf('req'), id: reqId, log: logId, from: int(1, 2 ** 31 - 1) }),
  chunk: refine(
    obj({ t: oneOf('chunk'), id: reqId, log: logId, ops: arr(op, 0, LIMITS.chunkOps), more: bool }),
    (c) => c.ops.every((o) => o.log === c.log),
    'every op of a chunk belongs to its log',
  ),
  viewreq: obj({ t: oneOf('viewreq'), id: reqId }),
});

const ctl: Check<Ctl> = tagged<Ctl>({
  room: obj({ t: oneOf('room'), locked: bool, admitted: arr(userId, 0, 64, { unique: true }), ended: bool }),
  rotate: obj({ t: oneOf('rotate'), secret: str(SECRET_RE) }),
});

const VALIDATORS: { [C in Channel]: Check<ChannelMessages[C]> } = { presence, view, cur: cursor, ops: op, sync, ctl };

// ------------------------------------------------------------------------------------------------------------ entry points

function run<T>(f: () => T): Result<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, reason: e.reason, path: e.path, message: e.message };
    throw e;
  }
}

/** Check a value already parsed from JSON against a channel's schema. */
export function validate<C extends Channel>(channel: C, value: unknown): Result<ChannelMessages[C]> {
  return run(() => VALIDATORS[channel](value, channel));
}

/** Check one op (the `ops` channel schema). */
export const validateOp = (value: unknown): Result<Op> => validate('ops', value);

/** Size check, JSON.parse and schema check of one received message. */
export function parseMessage<C extends Channel>(channel: C, text: unknown): Result<ChannelMessages[C]> {
  if (typeof text !== 'string') return { ok: false, reason: 'bad-type', path: channel, message: 'payload is not text' };
  if (!fitsBytes(text, LIMITS.bytes[channel])) {
    return { ok: false, reason: 'too-large', path: channel, message: `over ${LIMITS.bytes[channel]} bytes` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'bad-json', path: channel, message: 'not JSON' };
  }
  return validate(channel, value);
}
