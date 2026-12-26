// The reader worker (built into demo/reader-worker.js): opens files and decodes planes, so the page stays responsive.
import { fingerprint, OpenedImage } from './image.js';
import type { ReaderReply, ReaderRequest } from './protocol.js';
import { RemoteFile, withSize } from './remote.js';

const scope = self as unknown as {
  onmessage: ((e: { data: ReaderRequest }) => void) | null;
  postMessage(m: ReaderReply, transfer?: Transferable[]): void;
};
const images = new Map<number, OpenedImage>();
let next = 1;
const need = (i: number) => {
  const im = images.get(i);
  if (!im) throw new Error('the image is not open');
  return im;
};
async function answer(m: Exclude<ReaderRequest, { op: 'ping' }>): Promise<{ value: unknown; transfer?: Transferable[] }> {
  if (m.op === 'open') {
    const files = await Promise.all(m.files.map(async (f) => ('url' in f ? new RemoteFile(await withSize(f)) : f)));
    const im = await OpenedImage.open(files, m.options);
    images.set(next, im);
    return { value: { image: next++, opened: im.opened, levels: im.levels } };
  }
  if (m.op === 'read') {
    const a = await need(m.image).read(m.level, m.box);
    return { value: a, transfer: [a.buffer] };
  }
  if (m.op === 'look') {
    images.get(m.image)?.look(m.z);
    return { value: null };
  }
  if (m.op === 'window') return { value: await need(m.image).window(m.z) };
  if (m.op === 'fingerprint') return { value: await fingerprint(m.file) };
  images.delete(m.image);
  return { value: null };
}
scope.onmessage = ({ data: m }) => {
  if (m.op === 'ping') return scope.postMessage({ pong: true }); // the page asks whether this worker still answers
  answer(m).then(
    ({ value, transfer }) => scope.postMessage({ n: m.n, ok: true, value }, transfer ?? []),
    (e: unknown) =>
      scope.postMessage({
        n: m.n,
        ok: false,
        name: (e as Error)?.name ?? 'Error',
        message: String((e as Error)?.message ?? e),
        ...((e as { transient?: boolean })?.transient ? { transient: true } : {}),
        ...((e as { passing?: boolean })?.passing ? { passing: true } : {}),
      }),
  );
};
