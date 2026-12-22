// A folder on the person's computer as a collection (issue #269). Only names are read at first, up to a limit; a file is opened when its
// small picture is on screen or when it is chosen. Nothing leaves the computer. Two ways in: a directory handle (Chrome, Edge), which the
// browser can keep for the next visit, and the files of a folder input (Firefox, Safari).
import type { Collection, CollectionItem, FileRef, PlaneInfo, ResolvedItems } from '@hwseg/core';
import { bidsProperties, IMAGE_PROPERTIES } from './bids.js';
import { guessFacts } from './facts.js';
import { baseName, folderOf, inParts, SideFiles, together } from './side-files.js';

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
/** the files of `<input type="file" webkitdirectory>`: their paths start with the name of the folder */
export function folderOfFiles(files: readonly File[]): Folder {
  const name = files[0]?.webkitRelativePath.split('/')[0] ?? 'folder';
  const all = files
    .map((f): FolderFile => ({ path: f.webkitRelativePath.split('/').slice(1).join('/') || f.name, size: f.size, file: async () => f }))
    .filter((f) => !f.path.split('/').some((p) => skipped(p) || isZarr(p)));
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

const IMAGE = /\.(tiff?|btf|png|jpe?g)$/i;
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
  thumbnail(file: File, format: unknown, px: number, signal?: AbortSignal): Promise<Blob | null>;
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
      if (part.length >= PART || (n % 1000 === 999 && part.length)) {
        yield { items: part };
        part = [];
      }
    }
    yield { items: part };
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
  async thumbnail(i: CollectionItem, px: number, signal?: AbortSignal): Promise<Blob | null> {
    const f = this.files.get(i.id);
    return f ? this.tools.thumbnail(await f.file(), i.props.format, px, signal) : null;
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
      };
    });
    return { files, local, planes, ...together(side) };
  }
}

/**
 * The files of a project in the folder the person chose again: at the same path, else anywhere in it under the same name (they may have
 * chosen a folder above or below, or moved files). Size and digest decide. Throws with the names that are missing.
 */
export async function findAgain(
  want: readonly { path: string; size: number; digest: string }[],
  folder: Folder,
  tools: Pick<FolderTools, 'fingerprint' | 'progress'>,
): Promise<File[]> {
  const out = new Array<File | undefined>(want.length);
  let done = 0;
  const fits = async (f: FolderFile | null, w: (typeof want)[number]): Promise<File | null> => {
    const b = await f?.file().catch(() => null);
    return b && b.size === w.size && (await tools.fingerprint(b)).digest === w.digest ? b : null;
  };
  const take = (i: number, f: File) => {
    out[i] = f;
    tools.progress?.(++done, want.length);
  };
  await inParts(want, 2, async (w, i) => {
    const f = await fits(await folder.at(w.path), w);
    if (f) take(i, f);
  });
  const left = new Map<string, number[]>();
  want.forEach((w, i) => out[i] || left.set(baseName(w.path), [...(left.get(baseName(w.path)) ?? []), i]));
  if (left.size) {
    let seen = 0;
    for await (const f of folder.walk()) {
      if (++seen > 10 * FOLDER_LIMIT || done === want.length) break;
      for (const i of left.get(baseName(f.path)) ?? []) {
        const b = out[i] ? null : await fits(f, want[i]!);
        if (b) take(i, b);
      }
    }
  }
  const missing = want.filter((_, i) => !out[i]).map((w) => w.path);
  const n = missing.length;
  if (n) {
    const some = missing.slice(0, 3).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
    throw new Error(
      `${n} of ${want.length} file${want.length === 1 ? '' : 's'} ${n === 1 ? 'is' : 'are'} not in "${folder.name}" ` +
        `as the project knows ${n === 1 ? 'it' : 'them'}: ${some}`,
    );
  }
  return out as File[];
}
