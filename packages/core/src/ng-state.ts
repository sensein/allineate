// Neuroglancer states for a DANDI 000108 slab / strip: our display pipeline as a shader (log window lo/hi from the exposure
// program, contrast, brightness, gamma as uicontrol sliders), explicit dimensions and displayDimensions.
// Built into demo/ng-state.js by scripts/build.mjs (the shell and the Playwright tests import it from there).
import type { VolumeInfo } from './source.js';
import { zarrLayerSource, zarrPlace } from './zarrimage.js';
import type { Exposure, ImageLayerSpec } from './layers.js';
import type { ViewState } from './view.js';
import { slabVolumeId, volumeUrl, type SlabValues } from './volumes.js';

export const NG_SHADER = `#uicontrol float lo slider(min=0, max=12, step=0.05, default=4)
#uicontrol float hi slider(min=0, max=12, step=0.05, default=9)
#uicontrol float contrast slider(min=0.2, max=4, step=0.05, default=1)
#uicontrol float brightness slider(min=-0.5, max=0.5, step=0.01, default=0)
#uicontrol float gamma slider(min=0.2, max=3, step=0.05, default=1)
void main() {
  float l = log(toNormalized(getDataValue()) * 65535.0 + 1.0);   // uint16 counts
  float u = clamp((l - lo) / max(hi - lo, 0.01), 0.0, 1.0);
  u = clamp((u - 0.5) * contrast + 0.5 + brightness, 0.0, 1.0);
  emitGrayscale(pow(u, gamma));
}`;
export const ZARR_URL = (id: string): string => `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/`;

/** Level-0 geometry: voxel spacing (um, z y x) and, for zarr sources, the translation of the volume origin (um, z y x). */
export interface Level0 {
  sp: readonly number[];
  off?: readonly number[];
}
/** A view: centre (um, local to the volume), displayed plane (level-0 index) and zoom (um per CSS pixel). */
export interface InitialView {
  cx: number;
  cy: number;
  z: number;
  p: number;
}

type NgState = ViewState & { layers: ImageLayerSpec[] };
const um = (v: number) => v * 1e-6;
const at = (a: readonly number[] | undefined, i: number) => a?.[i] ?? 0;

/**
 * State for one strip (one zarr id) or a stitched slab shown as Neuroglancer's native multi-source layer (several ids).
 * Dimension order t, z, y, x as in the zarr; the position includes each volume's OME translation.
 */
export function ngState(ids: readonly string[], L0: Level0, view: InitialView, exposure: Exposure | null = null): NgState {
  const sp = L0.sp;
  const off = L0.off;
  const name = ids.length > 1 ? `slab (${ids.length} strips)` : 'strip';
  return {
    dimensions: { t: [1, 's'], z: [um(at(sp, 0)), 'm'], y: [um(at(sp, 1)), 'm'], x: [um(at(sp, 2)), 'm'] },
    position: [
      0,
      view.z + at(off, 0) / at(sp, 0),
      view.cy / at(sp, 1) + at(off, 1) / at(sp, 1),
      view.cx / at(sp, 2) + at(off, 2) / at(sp, 2),
    ],
    crossSectionScale: view.p / at(sp, 2),
    layout: 'xy',
    displayDimensions: ['x', 'y', 'z'],
    showDefaultAnnotations: false,
    // Neuroglancer's own panel (program code, a second set of sliders) starts closed: the page has a button for it
    selectedLayer: { visible: false, layer: name },
    layers: [
      {
        type: 'image',
        name,
        source: ids.length > 1 ? ids.map(ZARR_URL) : ZARR_URL(ids[0] ?? ''),
        tab: 'rendering',
        shader: NG_SHADER,
        shaderControls: exposure ? { lo: +exposure.lo.toFixed(2), hi: +exposure.hi.toFixed(2), gamma: +exposure.gamma.toFixed(2) } : {},
      },
    ],
  };
}

/**
 * The whole stitched slab as ONE virtual Neuroglancer `precomputed` volume, computed on demand by our stitcher (smoothstep
 * cross-fade, optional even illumination) and served by the service worker (sw.js): no native overlap bands. Its coordinate
 * space is the slab's own level-0 voxel grid (x, y, z; origin 0), so there are no translations to account for.
 * `token`: the page token of the Neuroglancer page that serves it (issue #73). A new view's state goes without one (its page
 * picks a token when it starts and points the state at it); a layer added to an open view needs its page's token, which the
 * hook's `volumes.sourceUrl` / `volumes.slabUrl` put in.
 */
export const virtualUrl = (
  ids: readonly string[],
  values: SlabValues = false,
  base: string = location.href,
  token: string | null = null,
): string => volumeUrl('slab', slabVolumeId(ids, values), base, token);

/** `base`: the page the volume URL is relative to (default: this page). */
export function ngStateVirtual(ids: readonly string[], L0: Level0, view: InitialView, values: SlabValues = false, base?: string): NgState {
  const sp = L0.sp;
  const name = `slab (${ids.length} strips, stitched)`;
  return {
    dimensions: { x: [um(at(sp, 2)), 'm'], y: [um(at(sp, 1)), 'm'], z: [um(at(sp, 0)), 'm'] },
    position: [view.cx / at(sp, 2), view.cy / at(sp, 1), view.z],
    crossSectionScale: view.p / at(sp, 2),
    layout: 'xy',
    displayDimensions: ['x', 'y', 'z'],
    showDefaultAnnotations: false,
    selectedLayer: { visible: false, layer: name },
    layers: [
      {
        type: 'image',
        name,
        source: 'precomputed://' + virtualUrl(ids, values, base),
        tab: 'rendering',
        shader: NG_SHADER,
        shaderControls: {},
      },
    ],
  };
}

// ---- images opened from files (docs/design/DATA-SOURCES.md): the stored values between two limits, or a color image as it is

/** Color, which can be made brighter: a dark-field image is almost black as it is. With `as_stored` the pixels are those of the file. */
const FILE_RGB_SHADER = `#uicontrol bool as_stored checkbox(default=false)
#uicontrol float brightness slider(min=1, max=20, step=0.1, default=1)
#uicontrol float gamma slider(min=0.2, max=3, step=0.05, default=1)
void main() {
  vec3 v = vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2)));
  if (!as_stored) {
    v = min(v * brightness, vec3(1.0));
    if (gamma != 1.0) v = pow(v, vec3(gamma));
  }
  emitRGB(v);
}`;
export const FILE_CHANNELS_MAX = 8;
/** The shader of an opened image: RGB, one gray channel, or up to FILE_CHANNELS_MAX channels added up in their colors. */
export function fileShader(channels: number, rgb: boolean): string {
  if (rgb) return FILE_RGB_SHADER;
  if (channels === 1) return '#uicontrol invlerp value\nvoid main() {\n  emitGrayscale(value());\n}';
  const k = Array.from({ length: Math.min(channels, FILE_CHANNELS_MAX) }, (_, i) => i);
  return [
    ...k.map(
      (i) =>
        `#uicontrol invlerp value${i}(channel=${i})\n#uicontrol vec3 color${i} color(default="#ffffff")\n#uicontrol bool show${i} checkbox(default=true)`,
    ),
    'void main() {',
    '  vec3 v = vec3(0.0);',
    ...k.map((i) => `  if (show${i}) v += color${i} * value${i}();`),
    '  emitRGB(min(v, vec3(1.0)));',
    '}',
  ].join('\n');
}
/** The shader of one channel that is a layer of its own, added to the others (VolumeInfo.apart). */
export const APART_SHADER = `#uicontrol invlerp value
#uicontrol vec3 color color(default="#ffffff")
void main() {
  emitRGB(color * value());
}`;
const squashed = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Whether a shader is one that fileShader() writes. */
export const isFileShader = (s: string): boolean =>
  [FILE_RGB_SHADER, APART_SHADER, ...Array.from({ length: FILE_CHANNELS_MAX }, (_, i) => fileShader(i + 1, false))].some(
    (p) => squashed(p) === squashed(s),
  );

/**
 * The Neuroglancer state that shows an opened image: axes x, y, z (without a unit where the size is not known), the whole first or
 * middle plane, the shader for its channels. `windows`: per channel the values shown from black to white. Planes that are not a
 * volume are shown one at a time (`xy`), never cut across.
 */
export function fileNgState(
  v: Pick<VolumeInfo, 'name' | 'size' | 'voxel' | 'channels' | 'rgb' | 'shape' | 'dtype' | 'zarr' | 'apart'>,
  url: string,
  panel: { width: number; height: number },
  windows: readonly (readonly [number, number])[] | null = null,
) {
  const dim = (u: number | null): [number, string] => (u === null ? [1, ''] : [um(u), 'm']);
  const dims = { x: dim(v.voxel[2]), y: dim(v.voxel[1]), z: dim(v.voxel[0]) };
  const [nz, ny, nx] = v.size;
  const n = v.channels.length;
  // the smallest voxel side on display, as Neuroglancer counts it: meters on an axis with a unit, 1 on an axis without
  const side = v.voxel.map((u) => dim(u)[0]);
  const step = Math.min(...side.slice(v.shape === 'volume' ? 0 : 1));
  const extent = v.size.map((s, a) => (s * side[a]!) / step);
  // an axis of unknown size says nothing about how large the volume is beside the others
  const measured = extent.filter((_, a) => v.voxel[a] !== null || v.voxel.every((u) => u === null));
  const range = (c: number) => ({ range: [...(windows?.[c] ?? [0, 1])] });
  const controls: Record<string, unknown> = {};
  if (!v.rgb && n === 1 && windows) controls.value = range(0);
  // three channels without colors of their own: red, green and blue, as the small pictures of the list
  const colors = n === 3 && v.channels.every((c) => !c.color) ? RGB_COLORS : CHANNEL_COLORS;
  if (!v.rgb && n > 1)
    v.channels.slice(0, FILE_CHANNELS_MAX).forEach((c, i) => {
      if (windows) controls[`value${i}`] = range(i);
      controls[`color${i}`] = c.color ?? colors[i % colors.length];
    });
  return {
    dimensions: dims,
    // sections shown one at a time have no third axis on screen, and no scale bar for it
    displayDimensions: v.shape === 'volume' ? ['x', 'y', 'z'] : ['x', 'y'],
    position: [nx / 2, ny / 2, v.shape === 'volume' ? Math.floor(nz / 2) + 0.5 : 0.5],
    // Neuroglancer's zoom counts the smallest voxel side on display
    crossSectionScale: Math.max(extent[2]! / Math.max(panel.width, 300), extent[1]! / Math.max(panel.height, 300)) * 1.05,
    // the 3-D view starts with the whole volume in it (in voxels of the finest axis)
    ...(v.shape === 'volume' && v.zarr ? { projectionScale: Math.max(...measured) * 1.3 } : {}),
    layout: 'xy',
    showDefaultAnnotations: false,
    layers: v.apart
      ? v.channels.slice(0, FILE_CHANNELS_MAX).map((c, i) => ({
          type: 'image',
          name: apartName(i),
          source: zarrLayerSource(v),
          ...zarrPlace(v, i),
          tab: 'rendering',
          opacity: 1,
          ...(i ? { blend: 'additive' } : {}),
          shader: APART_SHADER,
          shaderControls: {
            ...(v.rgb ? { value: { range: [0, 255] } } : windows ? { value: range(i) } : {}),
            color: v.rgb ? RGB_COLORS[i]! : (c.color ?? colors[i % colors.length]),
          },
        }))
      : [
          {
            type: 'image',
            name: 'image',
            source: v.zarr ? zarrLayerSource(v) : n > 1 ? { url, transform: { outputDimensions: { ...dims, 'c^': [1, ''] } } } : url,
            // each slide is drawn over the one before: at the usual opacity of 0.5 all but the first would be dark
            ...(v.zarr ? { ...zarrPlace(v), opacity: 1 } : {}),
            tab: 'rendering',
            shader: fileShader(n, v.rgb),
            ...(Object.keys(controls).length ? { shaderControls: controls } : {}),
          },
        ],
  };
}
/** the layer of channel `i` when the channels are apart; the first one is the image to everything else */
export const apartName = (i: number): string => (i ? `image, channel ${i + 1}` : 'image');
const RGB_COLORS = ['#ff0000', '#00ff00', '#0000ff'];
const CHANNEL_COLORS = ['#ffffff', '#ff40ff', '#40ff40', '#40a0ff', '#ffd040', '#ff6040', '#40ffff', '#a080ff'];
