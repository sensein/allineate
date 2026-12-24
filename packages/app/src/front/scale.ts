// Scale bars on the pictures of the front page (issue #289): a round length, true at the size the picture is shown. Pure.

export interface Bar {
  px: number;
  text: string;
}
const TEXT: [number, string][] = [
  [10000, 'cm'],
  [1000, 'mm'],
  [1, 'µm'],
];
/** a bar of 1, 2 or 5 times a power of ten, at most `longest` pixels long; `um`: micrometers per pixel on the screen */
export function scaleBar(um: number, longest: number): Bar | null {
  if (!(um > 0) || !(longest >= 1)) return null;
  const most = um * longest;
  const ten = 10 ** Math.floor(Math.log10(most) + 1e-9);
  const long = [5, 2, 1].map((k) => k * ten).find((v) => v <= most * (1 + 1e-9))!;
  const [unit, name] = TEXT.find(([u]) => long >= u) ?? [1, 'µm'];
  return { px: long / um, text: `${+(long / unit).toPrecision(3)} ${name}` };
}

/** a picture of w x h pixels that fills a box and is cut at its edges (object-fit: cover): the scale, and where its left and top edge lie */
export function cover(w: number, h: number, box: { width: number; height: number }): { k: number; x: number; y: number } {
  const k = Math.max(box.width / w, box.height / h);
  return { k, x: (box.width - w * k) / 2, y: (box.height - h * k) / 2 };
}
