// @allineate/readers, page side (built into packages/app/site/readers.js): opens images from files in a worker and gives their description, their values
// and the virtual volume that shows them. The page that serves a volume opens the files itself: arrays of another window are not
// ArrayBuffers here. Nothing is uploaded.
import {
  FILE_VOLUME_ID,
  parseFileVolumeAddress,
  volumeInfoJson,
  type Box3,
  type FileRef,
  type ValueWindow,
  type VolumeInfo,
  type VolumeLevel,
  type VolumeProvider,
} from '@allineate/core';
import type { OpenedInfo, OpenOptions } from './image.js';
import type { OpenReply, ReaderCall, ReaderReply, ReaderResults } from './protocol.js';
import { ReadError, type Input, type Samples } from './types.js';
export { wholeFile } from './remote.js';
export { READ_LIMITS, ReadError, type Input, type SizeHint } from './types.js';
export type { OpenedInfo, OpenOptions } from './image.js';
export { SlabPictures } from './slab-picture.js';
export { archiveJson, openOmeZarrs, readOmeZarr, ZARR_LIMITS, type GetJson, type OpenedZarr, type ScenePlace } from './omezarr.js';

export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

/** One image open in the worker. */
export class ImageHandle {
  constructor(
    private readonly reader: Reader,
    private readonly image: number,
    readonly opened: OpenedInfo,
    readonly levels: VolumeLevel[],
  ) {}
  get info(): VolumeInfo {
    return this.opened.info;
  }
  read(level: number, box: Box3): Promise<Samples> {
    return this.reader.call({ op: 'read', image: this.image, level, box });
  }
  /** per channel, where most values of plane `z` lie */
  window(z: number): Promise<ValueWindow[]> {
    return this.reader.call({ op: 'window', image: this.image, z });
  }
  /** the planes on screen, or soon, in the order they matter: they are decoded first */
  look(z: number[]): void {
    void this.reader.call({ op: 'look', image: this.image, z }).catch(() => {});
  }
  close(): void {
    void this.reader.call({ op: 'close', image: this.image }).catch(() => {});
  }
}

export class Reader {
  private worker: WorkerLike | null = null;
  private n = 0;
  private readonly waiting = new Map<number, { res: (v: never) => void; rej: (e: Error) => void }>();
  private watch: ReturnType<typeof setInterval> | null = null;
  private heard = 0;
  /** a worker has answered: they start in this browser */
  answered = false;
  /** called when the worker was ended: what was open in it is gone */
  onStop: (() => void) | null = null;
  /**
   * `silent`: ms the worker may be busy with one step without answering before it is ended. Waiting for the network does not count, a
   * file that keeps it working for ever does.
   */
  constructor(
    private readonly start: () => WorkerLike,
    private readonly silent = 60_000,
  ) {}

  /** asks the worker for a sign of life while anything waits for it */
  private guard(w: WorkerLike): void {
    this.heard = Date.now();
    this.watch ??= setInterval(
      () => {
        if (!this.waiting.size) {
          clearInterval(this.watch!);
          this.watch = null;
        } else if (Date.now() - this.heard > this.silent)
          this.stop(
            `reading was stopped: the file kept the page working for more than ${Math.round(this.silent / 1000)} s; it is damaged or too large`,
            false,
          );
        else w.postMessage({ op: 'ping' });
      },
      Math.max(20, this.silent / 12),
    );
  }

  call<C extends ReaderCall>(m: C): Promise<ReaderResults[C['op']]> {
    const w = (this.worker ??= this.connect());
    const n = ++this.n;
    return new Promise((res, rej) => {
      if (!this.waiting.size) this.guard(w);
      this.waiting.set(n, { res: res as (v: never) => void, rej });
      w.postMessage({ ...m, n });
    });
  }
  private connect(): WorkerLike {
    const w = this.start();
    w.onmessage = ({ data }: { data: ReaderReply }) => {
      this.heard = Date.now();
      this.answered = true;
      if ('pong' in data) return;
      const p = this.waiting.get(data.n);
      this.waiting.delete(data.n);
      if (data.ok) p?.res(data.value as never);
      else
        p?.rej(
          data.name === 'ReadError'
            ? new ReadError(data.message, data.passing)
            : Object.assign(new Error(data.message), { name: data.name }, data.transient ? { transient: true } : {}),
        );
    };
    w.onerror = (e) => {
      this.stop(`the image reader stopped: ${e.message || 'it could not start'}`);
    };
    w.postMessage({ op: 'ping' }); // it answers before its first work: one that ends at that work has started
    return w;
  }
  get running(): boolean {
    return !!this.worker;
  }
  /** ends the worker; what waits is refused (`passing`: not because of its file), and the next call starts a new one (images opened before are gone) */
  stop(why = 'the image reader was closed', passing = true): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    this.onStop?.();
    for (const p of waiting) p.rej(new ReadError(why, passing));
  }
  /** the name, size and digest of a file on the computer (a large file is sampled) */
  fingerprint(file: File): Promise<FileRef> {
    return this.call({ op: 'fingerprint', file });
  }
  async open(files: readonly Input[], options: OpenOptions = {}): Promise<ImageHandle> {
    const r: OpenReply = await this.call({ op: 'open', files: [...files], options });
    return new ImageHandle(this, r.image, r.opened, r.levels);
  }
}

/** What a page keeps of an opened image: the files, and the description with what the person said (voxel size, kind of stack). */
export interface OpenImage {
  files: readonly Input[];
  info: VolumeInfo;
  /** as in OpenOptions */
  quick?: boolean;
}

/** The images opened from files that this page can show, by id. The provider opens the files on the first request. */
export class FileVolumes {
  private readonly open = new Map<string, Promise<ImageHandle>>();
  /** images that ended the worker: they are not tried again */
  private readonly failed = new Map<string, string>();
  /** why the last read of a plane failed; `lasting`: the file is the reason, not the network */
  private readonly badPlanes = new Map<string, Map<number, { why: string; lasting: boolean }>>();
  private readonly looked = new Map<string, number[]>();
  /** when the first part of a plane was asked for, and whether one has come */
  private readonly first = new Map<string, { at: number; come: boolean }>();
  constructor(
    private readonly reader: Reader,
    /** the image with this id, if the person has opened it */
    readonly find: (id: string) => OpenImage | null | undefined,
  ) {
    reader.onStop = () => this.open.clear();
  }
  has(id: string): boolean {
    return FILE_VOLUME_ID.test(id) && !!this.find(id);
  }
  /** the image, opened here; its levels carry the voxel size the person gave */
  handle(id: string): Promise<ImageHandle> {
    const o = this.find(id);
    if (!FILE_VOLUME_ID.test(id) || !o) return Promise.reject(new ReadError('the image is not open in this page'));
    let p = this.open.get(id);
    if (!p) {
      p = this.reader.open(o.files, { ...o.info.options, known: o.info.files, ...(o.quick ? { quick: true } : {}) }).then((h) => {
        if (h.info.id !== id) throw new ReadError('the files are not those of the image');
        const z = this.looked.get(id);
        if (z !== undefined) h.look(z);
        return h;
      });
      this.open.set(id, p);
      p.catch(() => this.open.delete(id));
    }
    return p;
  }
  /** the planes of an image that are on screen, or soon, in the order they matter: they are read before their neighbors */
  look(id: string, z: number[]): void {
    if (this.looked.get(id)?.join() === z.join()) return;
    this.looked.set(id, z);
    void this.open.get(id)?.then(
      (h) => this.looked.get(id) === z && h.look(z),
      () => {},
    );
  }
  /** a plane is read for the first time, and no part of it has come for a moment */
  loading(id: string, z: number): boolean {
    const f = this.first.get(`${id}/${z}`);
    return !!f && !f.come && Date.now() - f.at > 300;
  }
  /** why a plane cannot be shown (`lasting`: and will not be, because of its file); null when nothing is known against it */
  problem(id: string, z: number): { why: string; lasting: boolean } | null {
    const all = this.failed.get(id);
    return this.badPlanes.get(id)?.get(z) ?? (all === undefined ? null : { why: all, lasting: true });
  }
  /** the volume at an address (fileVolumeAddress): an image open here, with the voxel size the address gives */
  provider(address: string): VolumeProvider | null {
    const a = parseFileVolumeAddress(address);
    const o = a && this.has(a.id) ? this.find(a.id) : null;
    if (!a || !o) return null;
    const { id, voxel } = a;
    return {
      info: async () => volumeInfoJson({ ...o.info, voxel }, withVoxel((await this.handle(id)).levels, voxel)),
      chunk: async (scale, box) => {
        const why = this.failed.get(id);
        if (why) throw new ReadError(why);
        const key = `${id}/${box[4]}`;
        const first = this.first.get(key) ?? { at: Date.now(), come: false };
        this.first.set(key, first);
        const h = await this.handle(id);
        try {
          const v = await h.read(Number(scale.key), box);
          first.come = true;
          this.badPlanes.get(id)?.delete(box[4]);
          return v;
        } catch (e) {
          if (!first.come) this.first.delete(key);
          const bad = this.badPlanes.get(id) ?? new Map<number, { why: string; lasting: boolean }>();
          this.badPlanes.set(id, bad.set(box[4], { why: (e as Error).message, lasting: e instanceof ReadError }));
          if ((await this.open.get(id)?.catch(() => null)) !== h) this.failed.set(id, (e as Error).message); // the worker was ended
          throw e;
        }
      },
    };
  }
}
/** Levels with the spacing of a voxel size (an axis without one counts pixels). */
export const withVoxel = (levels: readonly VolumeLevel[], voxel: VolumeInfo['voxel']): VolumeLevel[] =>
  levels.map((L) => ({ ...L, sp: L.factor.map((f, a) => f * (voxel[a] ?? 1)) as [number, number, number] }));
