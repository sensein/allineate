// A list of images to choose from (issues #269 and #272): a dandiset, a folder on the computer, or a file that lists images. The list
// view reads names, thumbnails and properties; opening gives the images, in the order the person chose, to the readers. A new source of
// images implements this and nothing else. Types only.
import type { FileRef, PlaneInfo } from './source.js';

/** What a property holds, so that a list can sort, group and filter by it. Numbers are in the unit the label gives. */
export interface PropertyInfo {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date';
}
/**
 * Properties by key. These keys mean the same everywhere (from BIDS names and side files where they exist); a source may add its own:
 * `subject`, `session`, `sample` (a block or slab), `section` (one physical section: images of it show the same tissue), `contrast`
 * (stain or contrast), `suffix` (BIDS), `region`, `date`, `position` (um along the cut), `pixel` (um), `thickness` (um), `size` (bytes).
 */
export type Properties = Readonly<Record<string, string | number>>;

/** `file`: one image file; `zarr`: an OME-Zarr. */
export type ItemKind = 'file' | 'zarr';
export interface CollectionItem {
  /** stays the same between visits, unique in the collection (asset id, or path) */
  id: string;
  kind: ItemKind;
  /** shown in the list */
  name: string;
  /** in the dandiset or folder, `/` between parts, relative */
  path: string;
  props: Properties;
  /** why the app cannot open it; left out when it can, or when that is not known before opening */
  cannot?: string;
}
export interface Collection {
  id: string;
  title: string;
  /** where it is: nothing about a local folder but its own name */
  from: { kind: 'dandi'; dandiset: string; version: string } | { kind: 'folder'; name: string } | { kind: 'list'; url: string };
  /** the properties its items may have, in the order to offer them */
  properties: readonly PropertyInfo[];
  /** the items in parts, as they are found; stops when `signal` fires. `total` when it is known */
  items(signal?: AbortSignal): AsyncIterable<{ items: readonly CollectionItem[]; total?: number }>;
  /** a small image (at most `px` wide and high), made when the list shows the item; null: none */
  thumbnail(item: CollectionItem, px: number, signal?: AbortSignal): Promise<Blob | null>;
  /** what the readers need of these items, in this order: the files as they are named, and what is known about each plane and the pixel size */
  resolve(items: readonly CollectionItem[], signal?: AbortSignal): Promise<ResolvedItems>;
}
export interface ResolvedItems {
  /** one per item */
  files: FileRef[];
  /** the bytes behind each, when they are on the computer */
  local?: readonly File[];
  planes: PlaneInfo[];
  /** um per pixel (z, y, x) as the side files state it; null: not stated, or not the same for all */
  voxel: [number | null, number | null, number | null];
  /** where `voxel` comes from, for the person */
  voxelFrom?: string;
  /** thickness of a section in um, when all side files state the same */
  thickness?: number;
  /** side files could not be read, so what is missing here may be known */
  sideFailed?: boolean;
}
