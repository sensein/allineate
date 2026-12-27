// Multi-channel views (issue #18). Several stains of one acquisition share one voxel grid; each stain is its own image layer
// (a channel) and the layers are blended additively. This module is the pure part: the channel shader and its controls,
// reading the channels of a layer list, presets, solo / mute, the Neuroglancer edits that show a channel state, the JSON form
// of that state (links now, the project file later) and the offset of a channel's grid. The channel manager (demo/channels-ui.js)
// renders it, and the viewer core applies the edits (ViewerCore.patchLayer: no reload of the image data).
// Why one layer per channel and not one volume with num_channels > 1: see docs/user/CHANNELS.md ("Design").
import {
  AUTO_PARTS,
  imageSource,
  layerSourceUrl,
  NG_SHADER,
  patchLayerSpec,
  type BlendMode,
  type ImageLayerSpec,
  type LayerPatch,
  type LayerSpec,
  volumeIdOf,
} from '@hwseg/core';

export { STAIN_NOTES } from './stains.js';

/** First line of the channel shader: marks an image layer as a channel the channel manager may edit. */
export const CHANNEL_TAG = '// hwseg channel v1';
/**
 * The shader of every channel: the app's display pipeline (log(I+1) window lo / hi, contrast, brightness, gamma; the same
 * controls as the single-stain shader, so the model's exposure window still applies) plus a color and a fire look-up table.
 * Everything that differs between channels is a shader control, so a channel edit never recompiles a different program.
 */
export const CHANNEL_SHADER = `${CHANNEL_TAG}: one stain of a multi-channel view (color or fire LUT, log window, gamma)
#uicontrol vec3 color color(default="#ffffff")
#uicontrol bool fire checkbox(default=false)
#uicontrol float lo slider(min=0, max=12, step=0.05, default=4)
#uicontrol float hi slider(min=0, max=12, step=0.05, default=9)
#uicontrol float contrast slider(min=0.2, max=4, step=0.05, default=1)
#uicontrol float brightness slider(min=-0.5, max=0.5, step=0.01, default=0)
#uicontrol float gamma slider(min=0.2, max=3, step=0.05, default=1)
vec3 fireLut(float u) { return clamp(vec3(3.0 * u, 3.0 * u - 1.0, 3.0 * u - 2.0), 0.0, 1.0); }
void main() {
  float l = log(toNormalized(getDataValue()) * 65535.0 + 1.0);   // uint16 counts
  float u = clamp((l - lo) / max(hi - lo, 0.01), 0.0, 1.0);
  u = pow(clamp((u - 0.5) * contrast + 0.5 + brightness, 0.0, 1.0), gamma);
  emitRGB(fire ? fireLut(u) : color * u);
}`;

/** Look-up table of a channel: its color times the intensity, or fire (black, red, yellow, white). */
export type Lut = 'color' | 'fire';
export const LUTS: readonly Lut[] = ['color', 'fire'];
/**
 * - `channel`: an image layer with the channel shader (every control editable);
 * - `plain`: the app's single-stain shader (lo / hi / contrast / brightness / gamma); the first color or LUT edit turns it
 *   into a channel with the same window;
 * - `custom`: any other shader (someone wrote their own): only visibility, opacity and blending are edited.
 */
export type ChannelKind = 'channel' | 'plain' | 'custom';

/** Display of one channel. Window `lo` / `hi` in log(I+1) units (as the exposure program reports it). */
export interface ChannelDisplay {
  color: string;
  lut: Lut;
  lo: number;
  hi: number;
  contrast: number;
  brightness: number;
  gamma: number;
  /** layer opacity: the channel's weight in the additive blend */
  opacity: number;
}
export interface Channel extends ChannelDisplay {
  /** Neuroglancer layer name */
  layer: string;
  /** stain (YO, NN, LEC, ...), '' when unknown */
  stain: string;
  kind: ChannelKind;
  /** the channel's own visibility (false: muted); what the viewer shows also depends on solo */
  visible: boolean;
}
/** A model result (segmentation layer) listed next to the channels: visibility and selected-segment opacity. */
export interface Overlay {
  layer: string;
  visible: boolean;
  opacity: number;
}

export const PRESETS = ['gray', 'fire', 'red-green', 'composite'] as const;
export type Preset = (typeof PRESETS)[number];

/** Everything the channel manager shows; saved in links (`ui.ch`) and meant for the project file. */
export interface ChannelState {
  v: 1;
  /** blending of the channel layers: additive (composite) or default (each layer over the ones below) */
  blend: BlendMode;
  /** layer name of the soloed channel: only it is shown; the channels' own visibility comes back when solo ends */
  solo: string | null;
  /** last preset applied (the person may have changed things since) */
  preset: Preset | null;
  channels: Channel[];
  overlays: Overlay[];
  /** in a link: what was on screen before the person changed colors, when they did (issue #482) */
  start?: ChannelState;
}

/** Colors of a composite, in channel order: green and magenta first (they stay distinct for red-green color blindness). */
export const CHANNEL_PALETTE: readonly string[] = ['#00ff00', '#ff00ff', '#00ffff', '#ffff00', '#ff8000', '#4080ff'];
export const paletteColor = (i: number): string =>
  CHANNEL_PALETTE[((i % CHANNEL_PALETTE.length) + CHANNEL_PALETTE.length) % CHANNEL_PALETTE.length]!;

/** the largest value of a stain as the ranges count it: log(I+1) of 16 bits */
export const MOST_LOG = Math.log(65536);
/** Neuroglancer's opacity of an image layer when its spec has none. */
const NG_IMAGE_OPACITY = 0.5;
/** Range of each control (the channel shader's slider limits); values from a link are clamped to them. */
export const CONTROL_RANGE = {
  lo: [0, 12],
  hi: [0, 12],
  contrast: [0.2, 4],
  brightness: [-0.5, 0.5],
  gamma: [0.2, 3],
  opacity: [0, 1],
} as const satisfies Record<string, readonly [number, number]>;
type NumericKey = keyof typeof CONTROL_RANGE;
const NUMERIC: readonly NumericKey[] = ['lo', 'hi', 'contrast', 'brightness', 'gamma', 'opacity'];

// ---- shader controls

export type ControlValue = number | string | boolean;
const DIRECTIVE = /^#uicontrol\s+\w+\s+(\w+)\s+\w+\s*\((.*)\)\s*$/;
/** Default value of every `#uicontrol` of a shader that declares one (numbers, booleans, quoted strings). */
export function controlDefaults(shader: string): Record<string, ControlValue> {
  const out: Record<string, ControlValue> = {};
  for (const line of shader.split('\n')) {
    const m = line.trim().match(DIRECTIVE);
    if (!m) continue;
    const d = (m[2] ?? '').match(/(?:^|,)\s*default\s*=\s*("[^"]*"|[^,\s)]+)/);
    if (!d) continue;
    const v = d[1] ?? '';
    out[m[1] ?? ''] = v.startsWith('"') ? v.slice(1, -1) : v === 'true' ? true : v === 'false' ? false : Number(v);
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const NAMED: Record<string, string> = { white: '#ffffff', black: '#000000', red: '#ff0000', green: '#00ff00', blue: '#0000ff' };
/** A color as '#rrggbb' (lower case), or null when it is not one ('#rgb' and a few CSS names are accepted). */
export function normColor(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  const s = c.trim().toLowerCase();
  if (HEX.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + [...s.slice(1)].map((h) => h + h).join('');
  return NAMED[s] ?? null;
}

const clamp = (v: number, [a, b]: readonly [number, number]) => Math.min(b, Math.max(a, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

// ---- reading channels from layers

export const isChannelShader = (shader: unknown): boolean => typeof shader === 'string' && shader.startsWith(CHANNEL_TAG);
/** The app's single-stain shader (demo/ng-state.js NG_SHADER) and look-alikes: a log window with lo / hi / gamma, gray output. */
const isPlainShader = (shader: unknown): boolean =>
  typeof shader === 'string' &&
  /#uicontrol float lo\b/.test(shader) &&
  /#uicontrol float hi\b/.test(shader) &&
  /emitGrayscale/.test(shader);

export function channelKind(l: LayerSpec): ChannelKind {
  return isChannelShader(l.shader) ? 'channel' : isPlainShader(l.shader) ? 'plain' : 'custom';
}

/** DANDI zarr ids a layer reads (a virtual stitched slab or zarr sources), [] when it reads something else. */
export function zarrIdsOf(l: LayerSpec): string[] {
  try {
    return imageSource([{ ...l, type: 'image' }]).ids;
  } catch {
    return [];
  }
}

/** The stain at the start of a channel layer's name ('NN slab (8 strips, stitched)' -> 'NN'), '' when there is none. */
export function stainFromName(name: string): string {
  const m = name.match(/^([A-Za-z0-9]+) (?:slab|strip)\b/);
  return m?.[1] ?? '';
}
/** Name of a channel layer: the stain, then the view's own layer name. */
export const channelLayerName = (stain: string, base: string): string => (stainFromName(base) ? base : `${stain} ${base}`);

/** One image layer as a channel. `stainOf` names the stain of a layer (e.g. from its zarr ids); the name is the fallback. */
export function channelFromLayer(l: LayerSpec, stainOf?: (l: LayerSpec) => string | undefined): Channel {
  const kind = channelKind(l);
  const shader = typeof l.shader === 'string' ? l.shader : '';
  const sc = (l.shaderControls ?? {}) as Record<string, unknown>;
  const ctl = { ...(kind === 'custom' ? {} : controlDefaults(shader)), ...sc };
  const num = (k: NumericKey, dflt: number) => {
    const v = Number(ctl[k]);
    return Number.isFinite(v) ? clamp(v, CONTROL_RANGE[k]) : dflt;
  };
  const opacity = typeof l.opacity === 'number' ? l.opacity : kind === 'channel' ? NG_IMAGE_OPACITY : 1;
  return {
    layer: l.name,
    stain: stainOf?.(l) || stainFromName(l.name),
    kind,
    color: kind === 'channel' ? (normColor(ctl.color) ?? '#ffffff') : '#ffffff',
    lut: kind === 'channel' && ctl.fire === true ? 'fire' : 'color',
    lo: num('lo', 4),
    hi: num('hi', 9),
    contrast: num('contrast', 1),
    brightness: num('brightness', 0),
    gamma: num('gamma', 1),
    opacity: clamp(opacity, CONTROL_RANGE.opacity),
    visible: l.visible !== false,
  };
}

/** What the channel manager remembers between reads that the viewer does not show: solo and the visibility under it. */
export interface ChannelMemory {
  solo: string | null;
  visible: Record<string, boolean>;
  preset: Preset | null;
}
export const memoryOf = (s: ChannelState | null | undefined): ChannelMemory | null =>
  s ? { solo: s.solo, visible: Object.fromEntries(s.channels.map((c) => [c.layer, c.visible])), preset: s.preset } : null;

/**
 * The channel state of a layer list: every image layer is a channel (in layer order), every segmentation layer an overlay.
 * The viewer only shows what is visible; `memory` (from the previous state or a link) brings back solo and the channels'
 * own visibility, as long as what the viewer shows still matches that solo (else the person changed it in Neuroglancer).
 */
export function channelState(
  layers: readonly LayerSpec[],
  o: { stainOf?: (l: LayerSpec) => string | undefined; memory?: ChannelMemory | null } = {},
): ChannelState {
  const channels = layers.filter((l) => l.type === 'image').map((l) => channelFromLayer(l, o.stainOf));
  const overlays = layers
    .filter((l) => l.type === 'segmentation')
    .map((l) => ({ layer: l.name, visible: l.visible !== false, opacity: clamp(Number(l.selectedAlpha ?? 0.5), CONTROL_RANGE.opacity) }));
  const first = layers.find((l) => l.type === 'image' && channelKind(l) !== 'plain');
  const blend: BlendMode = first?.blend === 'additive' ? 'additive' : 'default';
  const m = o.memory;
  let solo: string | null = null;
  if (m?.solo && channels.some((c) => c.layer === m.solo) && channels.every((c) => c.visible === (c.layer === m.solo))) {
    solo = m.solo;
    for (const c of channels) c.visible = m.visible[c.layer] ?? true;
  }
  return { v: 1, blend, solo, preset: m?.preset ?? null, channels, overlays };
}

/** Whether the viewer shows a channel (solo wins over the channel's own visibility). */
export const isShown = (s: ChannelState, c: Channel): boolean => (s.solo ? c.layer === s.solo : c.visible);

// ---- edits (each returns a new state)

const withChannels = (s: ChannelState, f: (c: Channel, i: number) => Channel): ChannelState => ({ ...s, channels: s.channels.map(f) });
/** A plain (single-stain shader) channel becomes a channel at its first display edit (color, LUT, window, opacity). */
const converts = (c: Channel, d: Partial<ChannelDisplay>): ChannelKind =>
  c.kind === 'plain' && Object.keys(d).length ? 'channel' : c.kind;

/** Edit one channel's display; values are clamped to the shader's ranges. A custom-shader channel only takes opacity. */
export function setDisplay(s: ChannelState, layer: string, d: Partial<ChannelDisplay>): ChannelState {
  return withChannels(s, (c) => {
    if (c.layer !== layer) return c;
    const out: Channel = { ...c, kind: converts(c, d) };
    for (const k of NUMERIC) {
      const v = d[k];
      if (v !== undefined && Number.isFinite(+v) && (k === 'opacity' || c.kind !== 'custom')) out[k] = r3(clamp(+v, CONTROL_RANGE[k]));
    }
    if (c.kind !== 'custom') {
      const col = d.color === undefined ? null : normColor(d.color);
      if (col) out.color = col;
      if (d.lut && LUTS.includes(d.lut)) out.lut = d.lut;
    }
    return out;
  });
}

/** Solo a channel (only it is shown), or end solo with null; soloing the soloed channel again ends it. */
export function setSolo(s: ChannelState, layer: string | null): ChannelState {
  const solo = layer && layer !== s.solo && s.channels.some((c) => c.layer === layer) ? layer : null;
  return { ...s, solo };
}

/** Mute or unmute a channel. Muting the soloed channel ends solo (showing nothing helps no one). */
export function setMuted(s: ChannelState, layer: string, muted: boolean): ChannelState {
  const out = withChannels(s, (c) => (c.layer === layer ? { ...c, visible: !muted } : c));
  return muted && s.solo === layer ? { ...out, solo: null } : out;
}

export const setBlend = (s: ChannelState, blend: BlendMode): ChannelState => ({
  ...s,
  blend: blend === 'additive' ? 'additive' : 'default',
});

/** Visibility and selected-segment opacity of an overlay (model result). */
export function setOverlay(s: ChannelState, layer: string, o: { visible?: boolean; opacity?: number }): ChannelState {
  return {
    ...s,
    overlays: s.overlays.map((v) =>
      v.layer !== layer
        ? v
        : {
            ...v,
            ...(o.visible === undefined ? {} : { visible: !!o.visible }),
            ...(o.opacity === undefined || !Number.isFinite(+o.opacity) ? {} : { opacity: r3(clamp(+o.opacity, CONTROL_RANGE.opacity)) }),
          },
    ),
  };
}

/** The channel single-channel presets act on: the soloed one, else the first shown, else the first. */
export function activeChannel(s: ChannelState): Channel | undefined {
  return s.channels.find((c) => c.layer === s.solo) ?? s.channels.find((c) => isShown(s, c)) ?? s.channels[0];
}

/** What a preset makes of channel `i`, of a slab or of any other image; `active`: the one that the panel is about. No color: it keeps its own. */
export interface Look {
  visible: boolean;
  color?: string;
  fire?: boolean;
}
export function presetLook(p: Preset, i: number, active: boolean): Look {
  switch (p) {
    case 'gray':
      return active ? { visible: true, color: '#ffffff', fire: false } : { visible: false };
    case 'fire':
      return active ? { visible: true, fire: true } : { visible: false };
    case 'red-green':
      return i < 2 ? { visible: true, color: i ? '#00ff00' : '#ff0000', fire: false } : { visible: false };
    case 'composite':
      return { visible: true, color: paletteColor(i), fire: false };
  }
}
/** The preset that these channels look like, if any. */
export const presetOf = (all: readonly Required<Look>[], active: number): Preset | null =>
  PRESETS.find((p) =>
    all.every((c, i) => {
      const r = presetLook(p, i, i === active);
      return r.visible === c.visible && (!c.visible || (!!r.fire === c.fire && (r.fire || r.color === c.color)));
    }),
  ) ?? null;

/**
 * Presets (solo ends, and the blend becomes additive):
 * - `gray`: the active channel alone, white (`active`: its layer);
 * - `fire`: the active channel alone, fire LUT;
 * - `red-green`: the first two channels, red and green (yellow where both are bright), the others muted;
 * - `composite`: every channel, in the palette colors (green, magenta, cyan, ...).
 * Windows, gamma and opacity are kept. A custom-shader channel only changes its visibility.
 */
export function applyPreset(s: ChannelState, p: Preset, active = activeChannel(s)?.layer): ChannelState {
  let out: ChannelState = { ...s, blend: 'additive', solo: null, preset: p };
  s.channels.forEach((c, i) => {
    const r = presetLook(p, i, c.layer === active);
    if (r.visible) out = setDisplay(out, c.layer, { ...(r.color ? { color: r.color } : {}), lut: r.fire ? 'fire' : 'color' });
    out = setMuted(out, c.layer, !r.visible);
  });
  return out;
}

// ---- the way back (issue #482): `start` is what was on screen before the person changed colors

const entry = (s: ChannelState, layer: string) => s.channels.find((c) => c.layer === layer);
/** Whether `s` maps every channel that both have to the same color. */
export const sameColors = (s: ChannelState, start: ChannelState): boolean =>
  s.blend === start.blend &&
  s.channels.every((c) => {
    const o = entry(start, c.layer);
    return !o || (c.color === o.color && c.lut === o.lut);
  });
/** Whether `s` shows the stains of `start`, in its colors. Ranges, gamma and opacity do not count. */
export const isOriginal = (s: ChannelState, start: ChannelState): boolean =>
  sameColors(s, start) && s.solo === start.solo && s.channels.every((c) => c.visible === (entry(start, c.layer)?.visible ?? c.visible));
/** How a view opened, with the stains added since; `wanted`: the stains the person showed or took away since then, by layer. */
export interface Opened {
  view: ChannelState;
  wanted: Record<string, boolean>;
}
const NUMBERS = ['lo', 'hi', 'gamma', 'contrast', 'brightness'] as const;
/** a stain's entry at the opening. A layer that was alone has another name once a second stain is there */
const openedEntry = (o: Opened, now: ChannelState, c: Channel) =>
  entry(o.view, c.layer) ?? o.view.channels.find((q) => q.stain && q.stain === c.stain && !entry(now, q.layer));
/** The view as it opened, or `was` with the stains that are new in `now`. Those of `added` got their color from the page: they have none of their own. */
export function openedAs(now: ChannelState, was: Opened | null, added: ReadonlySet<string> = new Set()): Opened {
  if (!was || !was.view.channels.length) return { view: now, wanted: {} };
  const more = now.channels.filter((c) => !openedEntry(was, now, c));
  if (!more.length) return was;
  const bare = (c: Channel): Channel => (added.has(c.layer) ? { ...c, color: '#ffffff', lut: 'color' } : c);
  const wanted = Object.fromEntries(more.map((c) => [c.layer, c.visible]));
  return {
    view: { ...was.view, channels: [...was.view.channels, ...more.map((c) => ({ ...bare(c), visible: false }))] },
    wanted: { ...was.wanted, ...wanted },
  };
}
/** The person showed or hid stains. One of the opening that is switched off comes back with "Original"; `gone`: it does not. */
export function wantShown(o: Opened, now: ChannelState, shown: readonly boolean[], gone = false): Opened {
  const wanted = { ...o.wanted };
  now.channels.forEach((c, i) => {
    const e = openedEntry(o, now, c);
    if (!e || (!gone && isShown(now, c) === !!shown[i])) return;
    if (shown[i] || !e.visible || gone) wanted[e.layer] = !!shown[i];
    else delete wanted[e.layer];
  });
  return { ...o, wanted };
}
/** The stains of `now` as they opened, with these ones shown: only what is shown decides the colors, not the order in which it was shown. */
export function openedLook(o: Opened, now: ChannelState, shown: readonly boolean[]): ChannelState {
  const channels = now.channels.map((c, i): Channel => {
    const e = openedEntry(o, now, c);
    return { ...(e ?? c), layer: c.layer, visible: !!shown[i] };
  });
  const solo = channels.some((c) => c.layer === o.view.solo) ? o.view.solo : null;
  const look = { ...now, channels, blend: o.view.blend, solo, preset: o.view.preset };
  // exactly what the view opened with is left as it was; of other stains, those without a color of their own get one
  return now.channels.every((c, i) => !!shown[i] === !!openedEntry(o, now, c)?.visible) ? look : colored(look);
}
/** What "Original" gives: the stains of the opening and those that the person showed since, in the colors of the opening. */
export const originalOf = (o: Opened, now: ChannelState): ChannelState =>
  openedLook(
    o,
    now,
    now.channels.map((c) => {
      const e = openedEntry(o, now, c);
      return !e || (o.wanted[e.layer] ?? e.visible);
    }),
  );
/**
 * Shows these stains and no others. As long as no color was changed, the colors are those of the opening for what is shown (gray for a
 * stain alone that opened gray); a color that was changed stays.
 */
export const showStains = (o: Opened, s: ChannelState, shown: readonly boolean[], untouched = colorsUntouched(o, s)): ChannelState =>
  untouched ? { ...backTo(s, openedLook(o, s, shown)), solo: null } : setShown(s, shown);
/** Whether every color is the one that the page gave. */
export function colorsUntouched(o: Opened, s: ChannelState): boolean {
  const shown = s.channels.map((c) => c.visible);
  return sameColors(s, openedLook(o, s, shown));
}
const numbersOf = (c: Channel) => ({ ...Object.fromEntries(NUMBERS.map((k) => [k, c[k]])), opacity: c.opacity }) as Partial<Channel>;
/**
 * Goes back to the start: `s` with the stains, colors, tables and blending of `start`. No preset changes a range, gamma or opacity, so what they are now was
 * set by hand, and they stay. A channel that `start` does not have stays as it is.
 */
export function backTo(s: ChannelState, start: ChannelState): ChannelState {
  const solo = s.channels.some((c) => c.layer === start.solo) ? start.solo : null;
  return {
    ...withChannels(s, (c) => {
      const o = entry(start, c.layer);
      return o ? { ...c, kind: c.kind === 'custom' ? 'custom' : o.kind, color: o.color, lut: o.lut, visible: o.visible } : c;
    }),
    blend: start.blend,
    solo,
    preset: start.preset,
  };
}
const sameNumbers = (c: Channel, o: Channel, keys: readonly (keyof ChannelDisplay)[] = NUMBERS) =>
  keys.every((k) => Math.abs((c[k] as number) - (o[k] as number)) < 1e-6);
/** Whether a range or gamma differs from that of `start`: the person set it. */
export const rangesKept = (s: ChannelState, start: ChannelState): boolean =>
  s.channels.some((c) => {
    const o = entry(start, c.layer);
    return !!o && !sameNumbers(c, o);
  });
/** Whether one channel is as in `start`, and shown: "Reset" has nothing to do. */
export function isReset(s: ChannelState, start: ChannelState, layer: string): boolean {
  const [c, o] = [entry(s, layer), entry(start, layer)];
  return !c || !o || (isShown(s, c) && c.color === o.color && c.lut === o.lut && sameNumbers(c, o, [...NUMBERS, 'opacity']));
}
/** One channel back to the start with all of its settings, and shown ("Reset"). The others stay as they are. */
export function resetChannel(s: ChannelState, start: ChannelState, layer: string): ChannelState {
  const o = entry(start, layer);
  if (!o) return s;
  const solo = s.solo === layer ? layer : null;
  const seen = (c: Channel) => c.layer === layer || (solo ? c.visible : isShown(s, c));
  const out = {
    ...withChannels(s, (c) => ({
      ...c,
      // a stain that opened hidden has the shader of a stain alone, which knows no color
      ...(c.layer === layer ? { ...numbersOf(o), color: o.color, lut: o.lut, kind: c.kind === 'plain' ? o.kind : c.kind } : {}),
      visible: seen(c),
    })),
    solo,
  };
  // the only one, or the last one that differed: the view has the shader and the blending of the start again
  const blend = out.channels.length === 1 ? start.blend : out.blend;
  if (!sameColors({ ...out, blend }, start)) return out;
  return withChannels({ ...out, blend }, (c) => ({ ...c, kind: c.kind === 'custom' ? c.kind : (entry(start, c.layer)?.kind ?? c.kind) }));
}
/** What "Reset" gives one stain: how it opened, in the color it has beside the stains that are shown with it. A hidden one has none in the start. */
const lookWith = (o: Opened, s: ChannelState, layer: string): ChannelState =>
  openedLook(
    o,
    s,
    s.channels.map((c) => c.layer === layer || (s.solo === layer ? c.visible : isShown(s, c))),
  );
/** Whether one stain is as "Reset" gives it. */
export const isStainReset = (o: Opened, s: ChannelState, layer: string): boolean => isReset(s, lookWith(o, s, layer), layer);
/** "Reset" for one stain: as it opened, shown, and with a color where others are shown too; they add up then. The others keep what they have. */
export function resetStain(o: Opened, s: ChannelState, layer: string): ChannelState {
  const look = lookWith(o, s, layer);
  const c = entry(s, layer);
  const comesUp = !!c && !isShown(s, c) && look.channels.filter((q) => q.visible).length > 1;
  const out = colored(resetChannel(s, look, layer));
  return comesUp ? { ...out, blend: look.blend } : out;
}
/** White is for a stain alone: of several, each one without a color of its own gets one of the palette, and they add up. */
function colored(s: ChannelState): ChannelState {
  const bare = (c: Channel) => c.kind !== 'custom' && c.color === '#ffffff' && c.lut === 'color';
  if (s.channels.filter((c) => c.visible).length < 2 || !s.channels.some((c) => c.visible && bare(c))) return s;
  return s.channels.reduce(
    (t, c, i) => (c.visible && bare(c) ? setDisplay(t, c.layer, { color: paletteColor(i) }) : t),
    setBlend(s, 'additive'),
  );
}
/** Shows these channels, in their order, and no others; solo ends. */
export const setShown = (s: ChannelState, shown: readonly boolean[]): ChannelState =>
  colored({ ...withChannels(s, (c, i) => ({ ...c, visible: !!shown[i] })), solo: null });
/** "Only": this channel alone. Again: what was shown before, or all of them when this one was alone already. */
export function showOnly(s: ChannelState, layer: string): ChannelState {
  const alone = !s.solo && s.channels.every((c) => c.visible === (c.layer === layer));
  return alone
    ? setShown(
        s,
        s.channels.map(() => true),
      )
    : setSolo(s, layer);
}
// ---- what the viewer must show

/** Shader controls of a channel (the whole map: patchLayer resets controls it leaves out). */
export function channelControls(c: ChannelDisplay): Record<string, ControlValue> {
  return { color: c.color, fire: c.lut === 'fire', lo: c.lo, hi: c.hi, contrast: c.contrast, brightness: c.brightness, gamma: c.gamma };
}

/** The layer properties that show channel `c` of state `s`. */
export function channelPatch(s: ChannelState, c: Channel): LayerPatch {
  const base: LayerPatch = { visible: isShown(s, c), opacity: c.opacity };
  if (c.kind === 'plain') return base; // untouched single-stain layer: its own shader, blending and controls stay
  base.blend = s.blend;
  if (c.kind === 'channel') {
    base.shader = CHANNEL_SHADER;
    base.shaderControls = channelControls(c);
  }
  return base;
}
/** What makes a colored channel a single stain again: the shader it opened with, and the window it has now. */
const plainPatch = ({ lo, hi, contrast, brightness, gamma }: ChannelDisplay): LayerPatch => ({
  blend: 'default',
  shader: NG_SHADER,
  shaderControls: { lo, hi, contrast, brightness, gamma },
});
const overlayPatch = (o: Overlay): LayerPatch => ({ visible: o.visible, selectedAlpha: o.opacity });

/**
 * The edits that take the viewer from showing `prev` to showing `next`: one patch per layer whose properties differ, with
 * only the properties that differ (shader controls as a whole map). With prev null, every layer gets its full patch.
 */
export function layerPatches(prev: ChannelState | null, next: ChannelState): { layer: string; patch: LayerPatch }[] {
  const out: { layer: string; patch: LayerPatch }[] = [];
  const diff = (layer: string, a: LayerPatch | undefined, b: LayerPatch) => {
    const patch: LayerPatch = {};
    for (const k of Object.keys(b) as (keyof LayerPatch)[])
      if (!a || JSON.stringify(a[k]) !== JSON.stringify(b[k])) (patch as Record<string, unknown>)[k] = b[k];
    if (Object.keys(patch).length) out.push({ layer, patch });
  };
  const pc = new Map(prev?.channels.map((c) => [c.layer, channelPatch(prev, c)]));
  const before = new Map(prev?.channels.map((c) => [c.layer, c]));
  for (const c of next.channels) {
    const was = before.get(c.layer);
    const back = c.kind === 'plain' && !!was && (was.kind === 'channel' || !sameNumbers(was, c));
    diff(c.layer, prev ? pc.get(c.layer) : undefined, { ...channelPatch(next, c), ...(back ? plainPatch(c) : {}) });
    // a layer that opened as a single stain says nothing about its opacity, and Neuroglancer's own is half: added up, it would be half as
    // bright. Back as a single stain it is as before
    if (was && was.kind !== c.kind && c.kind !== 'custom' && c.opacity === 1) {
      const p = out.find((q) => q.layer === c.layer);
      if (p) p.patch.opacity = back ? NG_IMAGE_OPACITY : 1;
    }
  }
  const po = new Map(prev?.overlays.map((o) => [o.layer, overlayPatch(o)]));
  for (const o of next.overlays) diff(o.layer, prev ? po.get(o.layer) : undefined, overlayPatch(o));
  return out;
}

/** A layer list showing `s` (for a new view, or the layer-list fallback): each named layer patched, the others kept. */
export function applyChannelState(layers: readonly LayerSpec[], s: ChannelState): LayerSpec[] {
  const patches = new Map(layerPatches(null, s).map((p) => [p.layer, p.patch]));
  const plain = new Map(s.channels.filter((c) => c.kind === 'plain').map((c) => [c.layer, plainPatch(c)]));
  return layers.map((l) => {
    const p = patches.get(l.name);
    return p ? patchLayerSpec(l, isChannelShader(l.shader) ? { ...p, ...plain.get(l.name) } : p) : l;
  });
}

/**
 * A single-stain image layer as a channel layer: the channel shader with the layer's window (lo / hi / contrast / brightness /
 * gamma), a color, opacity 1 and additive blending, renamed after its stain.
 */
export function asChannelLayer(l: ImageLayerSpec, stain: string, color: string): ImageLayerSpec {
  const c = channelFromLayer(l);
  const d = {
    ...c,
    kind: 'channel' as const,
    color: normColor(color) ?? '#ffffff',
    lut: c.kind === 'channel' ? c.lut : ('color' as const),
  };
  return {
    ...l,
    name: stain ? channelLayerName(stain, l.name) : l.name,
    shader: CHANNEL_SHADER,
    shaderControls: channelControls(d),
    opacity: c.kind === 'channel' ? c.opacity : 1,
    blend: 'additive',
  };
}

// ---- JSON form (links: `ui.ch`; the project file later). Numbers rounded to 3 decimals; parse validates and clamps.

export const MAX_CHANNELS = 16;
const MAX_OVERLAYS = 64;
const MAX_NAME = 300;

export function serializeChannelState(s: ChannelState, start?: ChannelState | null): ChannelState {
  return {
    ...(start ? { start: serializeChannelState(start) } : {}),
    v: 1,
    blend: s.blend,
    solo: s.solo,
    preset: s.preset,
    channels: s.channels.map((c) => ({
      layer: c.layer,
      stain: c.stain,
      kind: c.kind,
      color: c.color,
      lut: c.lut,
      lo: r3(c.lo),
      hi: r3(c.hi),
      contrast: r3(c.contrast),
      brightness: r3(c.brightness),
      gamma: r3(c.gamma),
      opacity: r3(c.opacity),
      visible: c.visible,
    })),
    overlays: s.overlays.map((o) => ({ layer: o.layer, visible: o.visible, opacity: r3(o.opacity) })),
  };
}

const str = (v: unknown, max = MAX_NAME): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const numIn = (v: unknown, k: NumericKey, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? r3(clamp(v, CONTROL_RANGE[k])) : dflt;

/**
 * A channel state from JSON (a link, a project file). Returns null when it is not one (wrong version or shape); entries that
 * are not valid channels or overlays are dropped, numbers are clamped to the controls' ranges, unknown keys are ignored.
 */
export function parseChannelState(x: unknown, inner = false): ChannelState | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (o.v !== 1 || !Array.isArray(o.channels)) return null;
  const channels: Channel[] = [];
  for (const e of o.channels.slice(0, MAX_CHANNELS)) {
    if (!e || typeof e !== 'object') continue;
    const c = e as Record<string, unknown>;
    const layer = str(c.layer);
    if (!layer || channels.some((q) => q.layer === layer)) continue;
    channels.push({
      layer,
      stain: str(c.stain, 40) ?? '',
      kind: c.kind === 'plain' || c.kind === 'custom' ? c.kind : 'channel',
      color: normColor(c.color) ?? '#ffffff',
      lut: c.lut === 'fire' ? 'fire' : 'color',
      lo: numIn(c.lo, 'lo', 4),
      hi: numIn(c.hi, 'hi', 9),
      contrast: numIn(c.contrast, 'contrast', 1),
      brightness: numIn(c.brightness, 'brightness', 0),
      gamma: numIn(c.gamma, 'gamma', 1),
      opacity: numIn(c.opacity, 'opacity', 1),
      visible: c.visible !== false,
    });
  }
  const overlays: Overlay[] = [];
  for (const e of Array.isArray(o.overlays) ? o.overlays.slice(0, MAX_OVERLAYS) : []) {
    const layer = e && typeof e === 'object' ? str((e as Record<string, unknown>).layer) : null;
    if (!layer || overlays.some((q) => q.layer === layer)) continue;
    const v = e as Record<string, unknown>;
    overlays.push({ layer, visible: v.visible !== false, opacity: numIn(v.opacity, 'opacity', 0.5) });
  }
  const solo = typeof o.solo === 'string' && channels.some((c) => c.layer === o.solo) ? o.solo : null;
  const preset = PRESETS.find((p) => p === o.preset) ?? null;
  const start = inner ? null : parseChannelState(o.start, true);
  return { v: 1, blend: o.blend === 'additive' ? 'additive' : 'default', solo, preset, channels, overlays, ...(start ? { start } : {}) };
}

// ---- automatic window

/**
 * The range of a channel from a sample of its image (log(I+1) values, e.g. the part of one plane in view), by the rule of every image
 * (AUTO_PARTS): 0.5 % of the voxels above `floor` become black and 0.2 % white. Below the floor is outside the tissue (tissueEdge). null when
 * fewer than 100 voxels are above it.
 */
export function autoWindow(v: ArrayLike<number>, floor = Math.log(11)): { lo: number; hi: number } | null {
  const BINS = 1200,
    W = 12 / BINS,
    hist = new Float64Array(BINS);
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i] ?? 0;
    if (!(x >= floor)) continue;
    hist[Math.min(BINS - 1, Math.floor(x / W))]!++;
    n++;
  }
  if (n < 100) return null;
  const pct = (p: number) => {
    let acc = 0;
    for (let b = 0; b < BINS; b++) if ((acc += hist[b]!) >= p * n) return (b + 0.5) * W;
    return 12;
  };
  const lo = clamp(pct(AUTO_PARTS.black), CONTROL_RANGE.lo);
  const hi = clamp(Math.max(pct(AUTO_PARTS.white), lo + 0.5), CONTROL_RANGE.hi);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { lo: r2(lo), hi: r2(hi) };
}

/** the values from `floor` on, and from which bin on they are tissue: the cut between the two groups they fall in (Otsu) */
function tissueParts(v: ArrayLike<number>, floor: number) {
  const BINS = 240;
  const at = (b: number) => ((b + 0.5) * 12) / BINS;
  const hist = new Float64Array(BINS);
  for (let i = 0; i < v.length; i++) if (v[i]! >= floor) hist[Math.min(BINS - 1, Math.floor((v[i]! / 12) * BINS))]!++;
  const n = hist.reduce((t, k) => t + k, 0);
  const all = hist.reduce((t, k, b) => t + k * at(b), 0);
  let [best, cut, below, sum] = [0, 0, 0, 0];
  for (let b = 0; b < BINS - 1; b++) {
    below += hist[b]!;
    sum += hist[b]! * at(b);
    if (!below || n - below < 1) continue;
    const apart = below * (n - below) * (sum / below - (all - sum) / (n - below)) ** 2;
    if (apart > best) [best, cut] = [apart, b + 1];
  }
  return { hist, cut, at };
}

/**
 * Where the tissue starts in a sample of the whole plane (log(I+1)): below it is the empty part of the scan, which has counts of its own.
 * The values are parted into three groups (Otsu): empty, faint tissue and bright tissue. With two, the faint tissue of a plane that is
 * bright elsewhere would be in one group with the empty part, and black.
 */
export function tissueEdge(v: ArrayLike<number>, floor = Math.log(11)): number {
  const { hist, at } = tissueParts(v, floor);
  const BINS = hist.length;
  const [count, sum] = [new Float64Array(BINS + 1), new Float64Array(BINS + 1)]; // of the bins before b
  for (let b = 0; b < BINS; b++) {
    count[b + 1] = count[b]! + hist[b]!;
    sum[b + 1] = sum[b]! + hist[b]! * at(b);
  }
  const part = (a: number, b: number) => (count[b]! > count[a]! ? (sum[b]! - sum[a]!) ** 2 / (count[b]! - count[a]!) : 0);
  let [best, cut] = [0, 0];
  for (let a = 1; a < BINS - 1; a++) {
    for (let b = a + 1; b < BINS; b++) {
      const apart = part(0, a) + part(a, b) + part(b, BINS);
      if (apart > best * (1 + 1e-12)) [best, cut] = [apart, a];
    }
  }
  return Math.max(floor, (cut * 12) / BINS);
}

/**
 * The range of a stain where several are laid over each other in color (issue #306): from the darker part of the tissue to its brightest
 * parts. With one range for all, or one that begins at black, tissue is bright in every stain and the sum is white. `v`: log(I+1); the
 * tissue is what lies above the threshold that parts dark and bright best (Otsu). null when there is hardly any.
 */
export function tissueWindow(v: ArrayLike<number>, floor = Math.log(11)): { lo: number; hi: number; gamma: number } | null {
  const { hist, cut, at } = tissueParts(v, floor);
  const BINS = hist.length;
  const tissue = hist.slice(cut).reduce((t, k) => t + k, 0);
  if (tissue < 100) return null;
  const part = (p: number) => {
    let t = 0;
    for (let b = cut; b < BINS; b++) if ((t += hist[b]!) >= p * tissue) return at(b);
    return 12;
  };
  const lo = part(0.25);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { lo: r2(lo), hi: r2(Math.min(12, Math.max(part(0.997), lo + 0.3))), gamma: 1 };
}

/**
 * What to sample for an automatic window: the field of view (x and y ranges in level-0 voxels of the channel) at the finest
 * pyramid level where it has at most `maxVoxels` voxels (the coarsest level when none does), clipped to that level.
 * `levels`: per level, its factor to level 0 and its size (x, y). Returns null when the field of view misses the volume.
 */
export function sampleBox(
  xr: readonly [number, number],
  yr: readonly [number, number],
  levels: readonly { factor: number; size: readonly [number, number] }[],
  maxVoxels = 512 * 512,
): { level: number; box: [number, number, number, number] } | null {
  const [xa, xb] = [Math.min(...xr), Math.max(...xr)];
  const [ya, yb] = [Math.min(...yr), Math.max(...yr)];
  let last: { level: number; box: [number, number, number, number] } | null = null;
  for (let l = 0; l < levels.length; l++) {
    const { factor: f, size } = levels[l]!;
    const box: [number, number, number, number] = [
      Math.max(0, Math.floor(xa / f)),
      Math.min(size[0], Math.ceil(xb / f)),
      Math.max(0, Math.floor(ya / f)),
      Math.min(size[1], Math.ceil(yb / f)),
    ];
    if (box[1] <= box[0] || box[3] <= box[2]) continue;
    last = { level: l, box };
    if ((box[1] - box[0]) * (box[3] - box[2]) <= maxVoxels) return last;
  }
  return last;
}

/**
 * Where a channel's voxels come from: our virtual slab (its URL and the offset of its grid, voxels x y z) or DANDI zarr ids.
 * The slab URL is read with the core's parser, so both forms count: with this page's token (`virtual/<token>/slab/...`, every
 * layer of an open view since #73) and without one (a state written before its page rewrote it). Reading only the plain form
 * made a tokenized stitched channel fall back to its zarr ids, and the automatic window then sampled the first strip.
 */
export type ChannelVolume = { kind: 'virtual'; url: string; offset: [number, number, number] } | { kind: 'zarr'; ids: string[] };
export function channelVolume(l: LayerSpec): ChannelVolume | null {
  const u = layerSourceUrl(l);
  if (u && volumeIdOf(u)?.which === 'slab' && !Array.isArray(l.source)) {
    const m = (typeof l.source === 'object' ? (l.source.transform as { matrix?: number[][] } | undefined)?.matrix : undefined) ?? [];
    const t = (i: number) => Number(m[i]?.[3] ?? 0) || 0;
    return { kind: 'virtual', url: u.replace(/^precomputed:\/\//, ''), offset: [t(0), t(1), t(2)] };
  }
  const ids = zarrIdsOf(l);
  return ids.length ? { kind: 'zarr', ids } : null;
}

// ---- grids: which stains can be channels of one view, and where a channel's volume sits

/**
 * Relative difference in voxel size that two stains of one acquisition may state: some strips round it (2.564 um for
 * 2.563262 um, three parts in 10,000), which moves the far end of a slab by a few voxels (about 10 um).
 */
export const SP_TOL = 3e-4;

/** Whether two voxel sizes (um, z y x) are the same grid spacing (relative tolerance). */
export function sameSpacing(a: readonly number[], b: readonly number[], tol = 1e-6): boolean {
  return a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) <= tol * Math.max(1, Math.abs(v)));
}

/** Largest difference between the places two stains of one acquisition have by their strips' stated positions (um, z y x, by strip
 * number), along the axis where it is largest; null when they share no strip. `over` of the `shared` strips differ by more than `tol`. */
export function statedGap(
  a: ReadonlyMap<number, readonly number[]>,
  b: ReadonlyMap<number, readonly number[]>,
  tol = 0,
): { axis: 'z' | 'y' | 'x'; um: number; over: number; shared: number } | null {
  let best: { axis: 'z' | 'y' | 'x'; um: number } | null = null;
  let over = 0;
  let shared = 0;
  for (const [n, p] of a) {
    const q = b.get(n);
    if (!q) continue;
    shared++;
    let far = false;
    for (const [d, axis] of (['z', 'y', 'x'] as const).entries()) {
      const um = Math.abs((q[d] ?? 0) - (p[d] ?? 0));
      far ||= um > tol;
      if (!best || um > best.um) best = { axis, um };
    }
    if (far) over++;
  }
  return best && { ...best, over, shared };
}

/** Which strips of `stain` a gap is about: all, most, some or one of them, e.g. "some strips of YO are up to 3.4 mm". */
export function gapText(stain: string, g: { um: number; over: number; shared: number }): string {
  const mm = `${(g.um / 1000).toFixed(1)} mm`;
  if (g.over >= g.shared) return `${stain} is ${g.shared > 1 ? 'up to ' : ''}${mm}`;
  if (g.over === 1) return `one strip of ${stain} is ${mm}`;
  return `${2 * g.over > g.shared ? 'most' : 'some'} strips of ${stain} are up to ${mm}`;
}

/**
 * Source transform that places a channel's stitched-slab volume (its own grid starts at its own origin) in the first channel's
 * grid: the translation is the difference of the two origins (um, z y x) in voxels of size `spUm`. null when they coincide.
 */
export function offsetTransform(
  origin0: readonly number[],
  origin: readonly number[],
  spUm: readonly number[],
): { outputDimensions: Record<string, [number, string]>; matrix: number[][] } | null {
  const t = [2, 1, 0].map((a) => r3(((origin[a] ?? 0) - (origin0[a] ?? 0)) / (spUm[a] ?? 1)));
  if (t.every((v) => Math.abs(v) < 1e-6)) return null;
  const m = (a: number): [number, string] => [(spUm[a] ?? 1) * 1e-6, 'm'];
  return {
    outputDimensions: { x: m(2), y: m(1), z: m(0) },
    matrix: [
      [1, 0, 0, t[0]!],
      [0, 1, 0, t[1]!],
      [0, 0, 1, t[2]!],
    ],
  };
}

/** An asset row (demo/assets.json): one zarr = one strip (chunk) of one stain of one acquisition (session) of a sample. */
export interface AssetRow {
  zarr: string;
  sub: string;
  session: string;
  sample: string;
  stain: string;
  chunk: number;
}
/**
 * Stains that can be channels of a view of (subject, sample, session): those imaged in the same acquisition (one grid), each
 * with its strips in chunk order. `first` comes first; the others keep the order of `order` (then by name).
 */
export function acquisitionStains(
  assets: readonly AssetRow[],
  at: { sub: string; sample: string; session: string },
  first: string,
  order: readonly string[] = [],
): { stain: string; rows: AssetRow[] }[] {
  const by = new Map<string, AssetRow[]>();
  for (const a of assets)
    if (a.sub === at.sub && a.sample === at.sample && a.session === at.session) by.set(a.stain, [...(by.get(a.stain) ?? []), a]);
  const rank = (s: string) => (s === first ? -1 : order.includes(s) ? order.indexOf(s) : order.length);
  return [...by.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([stain, rows]) => ({ stain, rows: rows.sort((p, q) => p.chunk - q.chunk) }));
}

/** Channel stains a link or deep link asks for (`?channels=YO,NN`): known names only, no repeats, at most MAX_CHANNELS. */
export function parseStainList(v: string | null | undefined, known: readonly string[]): string[] {
  const out: string[] = [];
  for (const s of String(v ?? '').split(/[,+ ]/)) if (s && known.includes(s) && !out.includes(s) && out.length < MAX_CHANNELS) out.push(s);
  return out;
}
