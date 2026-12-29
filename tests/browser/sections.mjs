// Made-up sections with a known truth, for the tests of comparing images (issue #280): the same tissue in three contrasts, each image with
// its own shift, turn, mirror and pixel size. Places are in um from the middle of the tissue, x right and y down.
/** where the round marks lie, and their radius */
export const MARKS = [[-1000, -300], [700, 500], [200, -650]], MARK_R = 60;
const inside = (x, y) => (x / 1800) ** 2 + (y / 1200) ** 2 < 1 && Math.hypot(x - 1000, y + 1000) > 500;
/** 0 around, 1 gray matter, 2 white matter, 3 a mark, 4 a small cell */
export function tissue(x, y) {
  if (!inside(x, y)) return 0;
  for (const [a, b] of MARKS) if (Math.hypot(x - a, y - b) < MARK_R) return 3;
  if (((x + 200) / 950) ** 2 + ((y - 100) / 550) ** 2 < 1) return 2;
  const i = Math.floor(x / 90), j = Math.floor(y / 90), u = x - (i + 0.5) * 90, v = y - (j + 0.5) * 90;
  return ((i * 7 + j * 13) & 3) === 0 && u * u + v * v < 200 ? 4 : 1;
}
/** what each contrast shows for 0..4; darkfield is gray, the others are in color */
export const LOOK = {
  DF: [[8], [90], [200], [250], [150]],
  BF: [[236, 232, 226], [190, 160, 130], [150, 110, 80], [60, 40, 30], [120, 80, 60]],
  NS: [[245, 243, 248], [190, 170, 215], [225, 215, 235], [70, 40, 120], [90, 60, 150]],
};
/**
 * An image: { c: contrast, w, h, um: pixel size, turn (degrees, clockwise on screen), mirror, x, y: where its middle lies }.
 * A pixel of it -> um in the tissue: mirrored about its middle, turned, and moved.
 */
export function toTissue(im, px, py) {
  const u = (px - im.w / 2) * im.um * (im.mirror ? -1 : 1), v = (py - im.h / 2) * im.um, a = (im.turn || 0) * Math.PI / 180;
  return [Math.cos(a) * u - Math.sin(a) * v + (im.x || 0), Math.sin(a) * u + Math.cos(a) * v + (im.y || 0)];
}
export function toPixel(im, x, y) {
  const a = (im.turn || 0) * Math.PI / 180, X = x - (im.x || 0), Y = y - (im.y || 0), u = Math.cos(a) * X + Math.sin(a) * Y, v = -Math.sin(a) * X + Math.cos(a) * Y;
  return [u * (im.mirror ? -1 : 1) / im.um + im.w / 2, v / im.um + im.h / 2];
}
/** the image as an uncompressed TIFF, gray or color; the pixel size stands in an OME description when `im.says` is set */
export function sectionTiff(im) {
  const look = LOOK[im.c], c = look[0].length, { w, h } = im, n = w * h * c;
  const text = im.says ? Buffer.from(`<?xml version="1.0"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint8" SizeX="${w}" SizeY="${h}" SizeZ="1" SizeC="${c}" SizeT="1" PhysicalSizeX="${im.um}" PhysicalSizeY="${im.um}"><Channel ID="Channel:0:0" SamplesPerPixel="${c}"/><TiffData IFD="0" PlaneCount="1"/></Pixels></Image></OME>\0`) : null;
  const tags = [[256, 4, 1, w], [257, 4, 1, h], [258, 3, c, 8], [259, 3, 1, 1], [262, 3, 1, c === 1 ? 1 : 2], ...(text ? [[270, 2, text.length, 0]] : []), [273, 4, 1, 8], [277, 3, 1, c], [278, 4, 1, h], [279, 4, 1, n], [284, 3, 1, 1]];
  const d = 8 + n + (n % 2), after = d + 2 + 12 * tags.length + 4, b = Buffer.alloc(after + 6 + (text ? text.length : 0));
  b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(d, 4); b.writeUInt16LE(tags.length, d);
  const a = (im.turn || 0) * Math.PI / 180, cos = Math.cos(a) * im.um, sin = Math.sin(a) * im.um, m = im.mirror ? -1 : 1, X = im.x || 0, Y = im.y || 0;
  for (let y = 0, i = 8; y < h; y++) for (let x = 0; x < w; x++) { const u = (x + 0.5 - w / 2) * m, v = y + 0.5 - h / 2, l = look[tissue(cos * u - sin * v + X, sin * u + cos * v + Y)]; for (let k = 0; k < c; k++) b[i++] = l[k]; }
  for (let k = 0; k < 3; k++) b.writeUInt16LE(8, after + 2 * k); if (text) text.copy(b, after + 6);
  tags.forEach(([t, k, count, v], q) => { const o = d + 2 + 12 * q; b.writeUInt16LE(t, o); b.writeUInt16LE(k, o + 2); b.writeUInt32LE(count, o + 4); if (t === 258 && c > 1) b.writeUInt32LE(after, o + 8); else if (t === 270) b.writeUInt32LE(after + 6, o + 8); else if (k === 3) b.writeUInt16LE(v, o + 8); else b.writeUInt32LE(v, o + 8); });
  return b;
}
