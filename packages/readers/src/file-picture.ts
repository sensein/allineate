// The small picture of an image file in the lists of "Open data", made in the reader worker (issue #407): the page gets the packed
// picture only.
import { OpenedImage } from './image.js';
import { DANDI_BLOB, RemoteFile, withSize } from './remote.js';
import { ReadError, type Input } from './types.js';

function small(of: CanvasImageSource, nx: number, ny: number, px: number): Promise<Blob> {
  const f = Math.min(1, px / Math.max(nx, ny));
  const s = new OffscreenCanvas(Math.max(1, Math.round(nx * f)), Math.max(1, Math.round(ny * f)));
  const t = s.getContext('2d')!;
  t.imageSmoothingQuality = 'high';
  t.drawImage(of, 0, 0, s.width, s.height);
  return s.convertToBlob();
}
/** the first plane at the coarsest level, each channel windowed */
async function drawn(im: OpenedImage, px: number): Promise<Blob> {
  const { info } = im.opened;
  const l = im.levels.length - 1;
  const [, ny, nx] = im.levels[l]!.shape;
  const n = info.channels.length;
  const [data, win] = await Promise.all([im.read(l, [0, nx, 0, ny, 0, 1]), info.rgb ? null : im.window(0)]);
  const img = new ImageData(nx, ny);
  const size = nx * ny;
  const max = info.dtype === 'uint16' ? 257 : 1;
  for (let i = 0; i < size; i++) {
    for (let k = 0; k < 3; k++) {
      const at = n >= 3 ? k : 0;
      const v = data[at * size + i]!;
      const w = win?.[at];
      img.data[4 * i + k] = w ? (255 * (v - w[0])) / (w[1] - w[0]) : v / max;
    }
    img.data[4 * i + 3] = 255;
  }
  const c = new OffscreenCanvas(nx, ny);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return small(c, nx, ny, px);
}
/**
 * The picture of a file, at most `px` wide and high. `jpeg`: the browser's own decoder reads it (exact values do not matter here, and it
 * is many times faster; it turns photos as the camera noted). `key`: what stands for the file's digest, which a list does not need.
 */
export async function filePicture(file: Input, { jpeg, key, px }: { jpeg: boolean; key: string; px: number }): Promise<Blob> {
  if (jpeg) {
    let b: Blob;
    if ('url' in file) {
      if (!DANDI_BLOB.test(file.url)) throw new ReadError(`${file.name}: only files of the DANDI archive are read`);
      const r = await fetch(file.url, { redirect: 'error' }); // a worker has no content policy of the page
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      b = await r.blob();
    } else b = file;
    const m = await createImageBitmap(b);
    try {
      return await small(m, m.width, m.height, px);
    } finally {
      m.close();
    }
  }
  const f = 'url' in file ? new RemoteFile(await withSize(file)) : file;
  return drawn(await OpenedImage.open([f], { known: [{ name: f.name, size: f.size, digest: `list:${key}` }] }), px);
}
