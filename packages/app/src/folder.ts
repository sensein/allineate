// A folder on the person's computer as a collection (issue #269). Only names are read at first, up to a limit; a file is opened when its
// small picture is on screen or when it is chosen. Nothing leaves the computer. Two ways in: a directory handle (Chrome, Edge), which the
// browser can keep for the next visit, and the files of a folder input (Firefox, Safari).
import type { Collection, CollectionItem, FileRef, PlaneInfo, ResolvedItems } from '@hwseg/core';
import { bidsProperties, IMAGE_PROPERTIES } from './bids.js';
import { guessFacts } from './facts.js';
import { baseName, folderOf, inParts, ownPixel, SideFiles, together } from './side-files.js';

export interface FolderFile {
  /** inside the folder, `/` between parts */
  path: string;
  size?: number;
  file(): Promise<File>;
}
export interface Folder {
  name: string;
  /** the files, folder by folder, the ones at the top first */
  walk(signal?: AbortSignal): AsyncGenerator<FolderFile>;
  /** one file by its path, without going through the folder; null: not there */
  at(path: string): Promise<FolderFile | null>;
}
/** what the page uses of a FileSystemDirectoryHandle */
export interface DirHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  getDirectoryHandle(name: string): Promise<DirHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  queryPermission?(o: { mode: 'read' }): Promise<string>;
  requestPermission?(o: { mode: 'read' }): Promise<string>;
  isSameEntry?(o: unknown): Promise<boolean>;
}
export interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}
/** hidden files, and an OME-Zarr with its thousands of small files */
const skipped = (name: string) => name.startsWith('.') || name === '__MACOSX';
const isZarr = (name: string) => /\.zarr$/i.test(name);

export function folderOfHandle(top: DirHandle): Folder {
  return {
    name: top.name,
    async *walk(signal) {
      const next: [string, DirHandle][] = [['', top]];
      for (let d = next.shift(); d; d = next.shift()) {
        const [at, dir] = d;
        for await (const h of dir.values()) {
          if (signal?.aborted) return;
          if (skipped(h.name)) continue;
          if (h.kind === 'file') yield { path: at + h.name, file: () => h.getFile() };
          else if (!isZarr(h.name)) next.push([`${at}${h.name}/`, h]);
        }
      }
    },
    async at(path) {
      const parts = path.split('/');
      const name = parts.pop()!;
      try {
        let d = top;
        for (const p of parts) d = await d.getDirectoryHandle(p);
        const f = await d.getFileHandle(name);
        return { path, file: () => f.getFile() };
      } catch {
        return null;
      }
    },
  };
}
/** stands for the folder of files that the person chose or dropped one by one: the browser does not say where they lie */
export const CHOSEN = 'chosen files';
/** a file that a project or its labels are in, not an image */
export const isProject = (name: string) => /\.(json|zip)$/i.test(name);
/**
 * Files chosen one by one have no folder, so two of them can have the same name: each further one gets a folder of its own in the list.
 * Side files that could belong to either of them are left out, since a wrong pixel size would not be noticed.
 */
function apart(files: readonly FolderFile[]): FolderFile[] {
  const stem = (f: FolderFile) => f.path.replace(/\.[^.]*$/, '');
  const count = new Map<string, number>();
  for (const f of files) count.set(f.path, (count.get(f.path) ?? 0) + 1);
  const twice = new Set(files.filter((f) => count.get(f.path)! > 1).map(stem));
  if (!twice.size) return [...files];
  const seen = new Map<string, number>();
  return files
    .filter((f) => !/\.json$/i.test(f.path) || !twice.has(stem(f)))
    .map((f) => {
      const n = seen.get(f.path) ?? 0;
      seen.set(f.path, n + 1);
      // letters: a number would be read as the number of the section
      return n ? { ...f, path: `same name ${n < 26 ? String.fromCharCode(65 + n) : 'Z'.repeat(n - 24)}/${f.path}` } : f;
    });
}
/** the files of `<input type="file" webkitdirectory>`: their paths start with the name of the folder; or files chosen one by one */
export function folderOfFiles(files: readonly File[]): Folder {
  const name = files[0]?.webkitRelativePath?.split('/')[0] || CHOSEN;
  const named = files
    .map((f): FolderFile => ({ path: f.webkitRelativePath?.split('/').slice(1).join('/') || f.name, size: f.size, file: async () => f }))
    .filter((f) => !f.path.split('/').some((p) => skipped(p) || isZarr(p)));
  const all = name === CHOSEN ? apart(named) : named;
  const depth = (f: FolderFile) => f.path.split('/').length;
  all.sort((a, b) => depth(a) - depth(b));
  const by = new Map(all.map((f) => [f.path, f]));
  return {
    name,
    async *walk() {
      yield* all;
    },
    at: async (path) => by.get(path) ?? null,
  };
}

/** whether two choices of a folder input are the same folder: the same name, and at least half of the images unchanged in their places */
export async function sameFiles(a: Folder, b: Folder, items: readonly { path: string }[]): Promise<boolean> {
  if (a.name !== b.name || !items.length) return false;
  const stamp = async (f: Folder, path: string) => {
    const x = await (await f.at(path))?.file();
    return x && `${x.size} ${x.lastModified}`;
  };
  const same = await inParts(items, 8, async ({ path }) => {
    const [p, q] = [await stamp(a, path), await stamp(b, path)];
    return p !== undefined && p === q;
  });
  return 2 * same.filter(Boolean).length >= items.length;
}

const IMAGE = /\.(tiff?|btf|png|jpe?g)$/i;
/** images of formats this page does not read: they are counted, so that nobody misses them in silence */
const OTHER = /\.(czi|svs|nd2|bmp|lif|lsm|vsi|ndpi|scn|mrxs|oi[bf]|jp2|jpx|jxl|webp|gif|heic|dcm|dm[34]|vms|bif|qptiff)$/i;
/** files looked at before the page stops and asks whether to go on */
export const FOLDER_LIMIT = 20000;
const PART = 200;

export interface FolderItem extends CollectionItem {
  /** known without opening the file only in some browsers */
  size?: number;
}
export interface FolderTools {
  /** name, size and digest of a file (readers, in a worker) */
  fingerprint(file: File): Promise<FileRef>;
  thumbnail(file: File, format: unknown, px: number): Promise<Blob | null>;
  /** how many of the chosen files are checked */
  progress?(done: number, of: number): void;
}

export class FolderCollection implements Collection {
  readonly id: string;
  readonly title: string;
  readonly from: { kind: 'folder'; name: string };
  readonly properties = IMAGE_PROPERTIES;
  /** files looked at so far, and whether there are more */
  seen = 0;
  more = false;
  /** images of other formats, by their ending */
  readonly others = new Map<string, number>();
  /** project files among them, by name: one opens only by itself */
  readonly projects: string[] = [];
  private walking: AsyncGenerator<FolderFile> | null = null;
  private readonly files = new Map<string, FolderFile>();
  private readonly json = new Map<string, FolderFile[]>();
  private readonly side = new SideFiles<FolderFile>(
    async (folder) => this.json.get(folder) ?? [],
    async (f) => {
      const b = await f.file();
      return b.size < 1e6 ? JSON.parse(await b.text()) : null;
    },
  );
  constructor(
    readonly folder: Folder,
    private readonly tools: FolderTools,
    private readonly limit = FOLDER_LIMIT,
  ) {
    this.title = folder.name;
    this.id = `folder:${folder.name}`;
    this.from = { kind: 'folder', name: folder.name };
  }
  /** the images in parts, up to the limit; called again it goes on where it stopped */
  async *items(signal?: AbortSignal): AsyncGenerator<{ items: FolderItem[] }> {
    this.walking ??= this.folder.walk();
    let part: FolderItem[] = [];
    this.more = false;
    for (let n = 0; ; n++) {
      if (n >= this.limit || signal?.aborted) {
        this.more = true;
        break;
      }
      const { value: f, done } = await this.walking.next();
      if (done || !f) break;
      this.seen++;
      if (/\.json$/i.test(f.path)) {
        const at = folderOf(f.path);
        this.json.set(at, [...(this.json.get(at) ?? []), f]);
      } else if (IMAGE.test(f.path)) part.push(this.item(f));
      else {
        if (/\.zip$/i.test(f.path)) this.projects.push(baseName(f.path));
        const other = OTHER.exec(f.path)?.[1]?.toUpperCase();
        if (other) this.others.set(other, (this.others.get(other) ?? 0) + 1);
      }
      if (part.length >= PART || (n % 1000 === 999 && part.length)) {
        yield { items: part };
        part = [];
      }
    }
    yield { items: part };
  }
  /** says how many files are images of formats this page does not read; empty when there are none */
  othersText(): string {
    const l = [...this.others].sort((a, b) => b[1] - a[1]);
    const n = l.reduce((t, [, k]) => t + k, 0);
    return n
      ? `${n} file${n === 1 ? '' : 's'} of other formats ${n === 1 ? 'is' : 'are'} not shown (${l.map(([k, v]) => `${k}: ${v}`).join(', ')}).`
      : '';
  }
  private item(f: FolderFile): FolderItem {
    this.files.set(f.path, f);
    const props = bidsProperties(f.path);
    const g = guessFacts(f.path);
    return {
      id: f.path,
      kind: 'file',
      name: baseName(f.path),
      path: f.path,
      props: {
        ...props,
        ...(props.sample === undefined && g.section !== undefined ? { section: g.section } : {}),
        ...(props.contrast === undefined && g.contrast !== undefined ? { contrast: g.contrast } : {}),
        ...(f.size !== undefined ? { size: f.size } : {}),
      },
      ...(f.size !== undefined ? { size: f.size } : {}),
    };
  }
  async thumbnail(i: CollectionItem, px: number): Promise<Blob | null> {
    const f = this.files.get(i.id);
    return f ? this.tools.thumbnail(await f.file(), i.props.format, px) : null;
  }
  async resolve(items: readonly CollectionItem[], signal?: AbortSignal): Promise<ResolvedItems> {
    let done = 0;
    const local = await inParts(items, 8, (i) => this.files.get(i.id)!.file());
    const side = await this.side.ofAll(
      items.map((i) => i.path),
      signal,
    );
    const files = await inParts(local, 2, async (f, k): Promise<FileRef> => {
      if (signal?.aborted) throw new Error('stopped');
      const r = await this.tools.fingerprint(f);
      this.tools.progress?.(++done, items.length);
      return { ...r, local: { folder: this.folder.name, path: items[k]!.path } };
    });
    const planes = items.map((i, k): PlaneInfo => {
      const section = i.props.sample ?? i.props.section;
      const contrast = i.props.contrast ?? side[k]?.contrast;
      return {
        name: i.name,
        ...(section !== undefined ? { section: String(section), from: i.props.sample !== undefined ? 'stated' : 'assumed' } : {}),
        ...(contrast !== undefined ? { contrast: String(contrast) } : {}),
        ...ownPixel(side[k]),
      };
    });
    return { files, local, planes, ...together(side) };
  }
}

/** a project's files found again, in its order */
export interface FoundAgain {
  files: File[];
  /** where each stands now */
  paths: string[];
  /** the ones that have another name now */
  renamed: { was: string; now: string }[];
}
/**
 * The files of a project in the folder the person chose again: at the same path, else anywhere in it under the same name (they may have
 * chosen a folder above or below, or moved files), else under any name. Size and digest decide. Throws with the names that are missing.
 */
export async function findAgain(
  want: readonly { path: string; size: number; digest: string }[],
  folder: Folder,
  tools: Pick<FolderTools, 'fingerprint' | 'progress'>,
): Promise<FoundAgain> {
  const out = new Array<{ file: File; path: string } | undefined>(want.length);
  let done = 0;
  const sizes = new Set(want.map((w) => w.size));
  const read = new Map<string, Promise<{ file: File; digest: string } | null>>();
  /** a file with one of the sizes, and its digest, made once */
  const look = (f: FolderFile) => {
    let p = read.get(f.path);
    if (!p) {
      p = (async () => {
        const file = await f.file();
        return sizes.has(file.size) ? { file, digest: (await tools.fingerprint(file)).digest } : null;
      })().catch(() => null);
      read.set(f.path, p);
    }
    return p;
  };
  const fits = async (f: FolderFile, i: number): Promise<void> => {
    const w = want[i]!;
    const b = out[i] ? null : await look(f);
    if (!b || out[i] || b.file.size !== w.size || b.digest !== w.digest) return;
    out[i] = { file: b.file, path: f.path };
    tools.progress?.(++done, want.length);
  };
  await inParts(want, 2, async (w, i) => {
    const f = await folder.at(w.path);
    if (f) await fits(f, i);
  });
  if (done < want.length) {
    const named = new Map<string, number[]>();
    want.forEach((w, i) => out[i] || named.set(baseName(w.path), [...(named.get(baseName(w.path)) ?? []), i]));
    const others: FolderFile[] = [];
    let seen = 0;
    for await (const f of folder.walk()) {
      if (++seen > 10 * FOLDER_LIMIT || done === want.length) break;
      for (const i of named.get(baseName(f.path)) ?? []) await fits(f, i);
      if (IMAGE.test(f.path)) others.push(f);
    }
    await inParts(others, 2, async (f) => {
      for (let i = 0; i < want.length && done < want.length; i++) if (!out[i]) await fits(f, i);
    });
  }
  const missing = want.filter((_, i) => !out[i]).map((w) => w.path);
  const n = missing.length;
  if (n)
    throw new Error(
      `${n} of ${want.length} file${want.length === 1 ? '' : 's'} ${n === 1 ? 'is' : 'are'} not in "${folder.name}" ` +
        `as the project knows ${n === 1 ? 'it' : 'them'}: ${some(missing)}`,
    );
  const paths = out.map((x) => x!.path);
  return {
    files: out.map((x) => x!.file),
    paths,
    renamed: want.flatMap((w, i) =>
      baseName(w.path) === baseName(paths[i]!) ? [] : [{ was: baseName(w.path), now: baseName(paths[i]!) }],
    ),
  };
}
const some = (l: readonly string[]) => l.slice(0, 3).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : '');
export const renamedText = (r: FoundAgain['renamed']): string =>
  r.length
    ? `${r.length} file${r.length === 1 ? ' has' : 's have'} another name than in the project, with the same content: ` +
      `${some(r.map((x) => `${x.was} is now ${x.now}`))}.`
    : '';

/** what a browser says when a file or folder went away, in words for the person; null: it is something else */
export function goneText(e: unknown, folder: string): string | null {
  const { name } = e as Error;
  return name === 'NotFoundError' || name === 'NotReadableError'
    ? `The folder "${folder}", or a file in it, is no longer where it was. It may have been moved, renamed, changed or deleted. Choose the folder again.`
    : null;
}
