// The code no-eval.patch puts in Neuroglancer gives the same bytes as the code the pinned source generated from strings
// (issue #94). Two bundles of the same checkout: the patched tree, and the tree with the two patched files read back from
// the pinned commit (git show HEAD:<file>), which still use `new Function`. On fixed inputs (a seeded generator):
//   - the compressed-segmentation encoder (encode_common.ts): its index writer on its own, for every width it has a case
//     for (0, 1, 2, 4, 8, 16, 32 bits) and some it has none for; then encodeChannels on uint32 and uint64 volumes of several
//     shapes, block sizes and channel counts, with as many distinct values per block as each width up to 16 bits needs
//     (encodeChannels never picks 32: with more than 65536 values in a block its width search does not end, before and
//     after the patch); the outputs must be the same words, and the patched output must decode back to the input;
//   - the annotation property serializers (annotation/index.ts): every property type alone, all together and in groups
//     past the 255-byte stride, ranks 1-4, several first-group offsets, annotation counts and base offsets, both
//     endiannesses; serialize must write the same bytes into a pre-filled buffer, deserialize must read the same values
//     (Object.is) from random bytes.
// Usage: node scripts/neuroglancer/no_eval_test.mjs <neuroglancer checkout with the patch applied and npm ci run>
// (scripts/build_neuroglancer.sh runs it before every build). Exits 1 on any difference.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SRC = fs.realpathSync(path.resolve(process.argv[2] || process.env.NG_SRC || 'build/ng-src'));
const FILES = ['src/annotation/index.ts', 'src/sliceview/compressed_segmentation/encode_common.ts'];
const ENCODER = path.join(SRC, FILES[1]);
// the writer is private to its module: both bundles export it under another name, for this test only
const WRITER_EXPORT = '\nexport { writeEncodedRepresentation as testOnlyWriteEncodedRepresentation };\n';
const t0 = Date.now();
const fail = (msg) => {
  console.error(`no_eval_test: ${msg}`);
  process.exit(1);
};

// ---- the two bundles
const pinned = Object.fromEntries(
  FILES.map((f) => [path.join(SRC, f), execFileSync('git', ['-C', SRC, 'show', `HEAD:${f}`], { encoding: 'utf8' })]),
);
for (const [file, text] of Object.entries(pinned)) {
  if (fs.readFileSync(file, 'utf8') === text)
    fail(`${path.relative(SRC, file)} is as committed: apply scripts/neuroglancer/no-eval.patch first`);
  if (!text.includes('new Function('))
    fail(`${path.relative(SRC, file)} at the pinned commit has no new Function(: nothing to compare with`);
}
const esbuild = createRequire(path.join(SRC, 'package.json'))('esbuild');
const ENTRY = `
export { AnnotationPropertySerializer, annotationPropertyTypeHandlers, makeAnnotationPropertySerializers } from "#src/annotation/index.js";
export { encodeChannels, testOnlyWriteEncodedRepresentation } from "#src/sliceview/compressed_segmentation/encode_common.js";
export { decodeChannels } from "#src/sliceview/compressed_segmentation/decode_common.js";
export { TypedArrayBuilder } from "#src/util/array.js";
`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-no-eval-'));
async function load(name, override) {
  const contents = (file) => (override ? pinned[file] : fs.readFileSync(file, 'utf8')) + (file === ENCODER ? WRITER_EXPORT : '');
  const plugins = [
    {
      name: 'sources',
      setup: (b) => b.onLoad({ filter: /\.ts$/ }, (a) => (a.path in pinned ? { contents: contents(a.path), loader: 'ts' } : undefined)),
    },
  ];
  const r = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: SRC, sourcefile: `${name}-entry.ts`, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins,
  });
  const text = r.outputFiles[0].text;
  if (override !== text.includes('new Function(')) fail(`the ${name} bundle ${override ? 'lacks' : 'still has'} new Function(`);
  const file = path.join(tmp, `${name}.mjs`);
  fs.writeFileSync(file, text);
  return import(pathToFileURL(file).href);
}
let gen, pat;
try {
  [gen, pat] = await Promise.all([load('generated', true), load('patched', false)]);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- helpers
function rng(seed) {
  // mulberry32: the same numbers on every run
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let compared = 0;
const failures = [];
const same = (what, a, b) => {
  ++compared;
  const ba = Buffer.from(a.buffer, a.byteOffset, a.byteLength),
    bb = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (!ba.equals(bb)) {
    let i = 0;
    while (i < ba.length && ba[i] === bb[i]) ++i;
    failures.push(`${what}: ${ba.length} vs ${bb.length} bytes, first difference at byte ${i}`);
  }
};

// ---- 1. compressed-segmentation encoder
// 1a. the index writer: every width, words of indices that overflow the width, entries that point past the index table
let writerCases = 0;
for (const bits of [0, 1, 2, 4, 8, 16, 32, 3, 5, 64, -1]) {
  for (const words of [0, 1, 7, 64]) {
    const random = rng(bits * 100 + words),
      per = bits > 0 && bits <= 32 ? Math.max(1, 32 / bits) : 1,
      n = words * per + 31;
    const encoding = Uint32Array.from({ length: n }, () => Math.floor(random() * 300)); // up to 299: past the table's 256
    const index = Uint32Array.from({ length: 256 }, (_, i) =>
      i % 5 === 4 ? Math.floor(random() * 2 ** 32) : Math.floor(random() * 2 ** Math.min(32, Math.max(bits, 1))),
    );
    const out = [gen, pat].map((m) => {
      const o = new Uint32Array(words + 9).fill(0xdeadbeef);
      m.testOnlyWriteEncodedRepresentation(o, 4, encoding, index, bits, words);
      return o;
    });
    same(`writeEncodedRepresentation ${bits} bits, ${words} words`, out[0], out[1]);
    ++writerCases;
  }
}
// 1b. encodeChannels, and back with the decoder
const bitsSeen = new Set();
function encodedBitsOf(words, numChannels, gridBlocks) {
  for (let c = 0; c < numChannels; ++c) for (let b = 0; b < gridBlocks; ++b) bitsSeen.add(words[words[c] + 2 * b] >>> 24);
}
const ENCODER_CASES = [
  // [volume x, y, z, channels], [block x, y, z], number of labels to draw from (Infinity: every voxel its own label)
  [[4, 4, 4, 1], [4, 4, 4], 1],
  [[8, 8, 8, 1], [8, 8, 8], 2],
  [[8, 8, 8, 2], [4, 4, 4], 4],
  [[16, 16, 4, 1], [8, 8, 4], 13],
  [[16, 16, 16, 1], [8, 8, 8], 200],
  [[13, 7, 5, 3], [4, 4, 2], 9], // partial blocks on every axis
  [[32, 32, 16, 1], [32, 32, 16], 3000],
  [[20, 9, 11, 2], [8, 8, 8], 70000],
  [[16, 16, 8, 1], [16, 16, 8], Infinity],
  [[64, 32, 32, 1], [64, 32, 32], Infinity], // 65536 distinct values in one block: the most 16-bit indices hold
];
let encoderCases = 0;
for (const [ci, [vol, block, labels]] of ENCODER_CASES.entries()) {
  for (const Arr of [Uint32Array, BigUint64Array]) {
    const random = rng(1000 + ci),
      n = vol[0] * vol[1] * vol[2] * vol[3],
      input = new Arr(n);
    const word = () => Math.floor(random() * 2 ** 32);
    const lo = Array.from({ length: Math.min(labels, n) }, word),
      hi = lo.map(word);
    for (let i = 0, k = 0; i < n; ++i) {
      if (labels >= n) k = i;
      else if (!i || random() >= 0.3) k = Math.floor(random() * lo.length); // else a run of equal neighbors, as in real labels
      input[i] = Arr === Uint32Array ? lo[k] : (BigInt(hi[k]) << 32n) | BigInt(lo[k]);
    }
    const out = {};
    for (const [name, m] of [
      ['generated', gen],
      ['patched', pat],
    ]) {
      const b = new m.TypedArrayBuilder(Uint32Array);
      m.encodeChannels(b, block, input, vol);
      out[name] = b.view;
    }
    const what = `encodeChannels ${Arr.name} volume ${vol} block ${block}`;
    same(what, out.generated, out.patched);
    const grid = [0, 1, 2].reduce((p, i) => p * Math.ceil(vol[i] / block[i]), 1);
    encodedBitsOf(out.patched, vol[3], grid);
    const back = pat.decodeChannels(new Arr(n), out.patched, 0, vol, block);
    same(`${what}: decoded`, back, input);
    ++encoderCases;
  }
}
for (const bits of [0, 1, 2, 4, 8, 16]) if (!bitsSeen.has(bits)) failures.push(`no encodeChannels case used ${bits}-bit indices`);

// ---- 2. annotation property serializers
const types = Object.keys(gen.annotationPropertyTypeHandlers);
if (types.join() !== Object.keys(pat.annotationPropertyTypeHandlers).join())
  fail(`property types differ: ${types} vs ${Object.keys(pat.annotationPropertyTypeHandlers)}`);
const VALUES = {
  rgb: [0, 0x123456, 0xffffff, 0x1000000, -1, 1.5, 0xabcdef],
  rgba: [0, 0x12345678, 0xffffffff, -1, 2 ** 32 + 5, 0x80000000],
  float32: [0, -0, 1.5, -3.25, 1e-40, 3.4e38, 1e39, NaN, Infinity, -Infinity, 0.1],
  uint32: [0, 1, 2 ** 32 - 1, 2 ** 32, -1, 123.9, 0x89abcdef],
  int32: [0, -1, 2 ** 31 - 1, -(2 ** 31), 2 ** 31, 7.7, -123456],
  uint16: [0, 65535, 65536, -1, 3.3, 0x1234],
  int16: [0, -32768, 32767, 32768, -1, 1000],
  uint8: [0, 255, 256, -1, 127, 128, 200.5],
  int8: [0, -128, 127, 128, -1, 64],
  bool: [0, 1, 2, true, false, -1, NaN],
};
for (const t of types) if (!VALUES[t]) fail(`no test values for property type ${t}`);
const spec = (type, i) => ({ type, identifier: `p${i}`, description: '', default: 0 });
const SPEC_SETS = [
  ...types.map((t) => [spec(t, 0)]),
  types.map(spec),
  [...types].reverse().map(spec),
  types.flatMap((t, i) => [spec(t, 2 * i), spec(t, 2 * i + 1)]),
  // past the 255-byte stride: several property groups
  [...Array.from({ length: 70 }, (_, i) => spec('float32', i)), ...types.map((t, i) => spec(t, 70 + i))],
  Array.from({ length: 300 }, (_, i) => spec(types[(i * 7) % types.length], i)),
];
let maxGroups = 0,
  serializerPairs = 0;
const random = rng(94);
function compareSerializers(label, g, p, numProperties) {
  ++serializerPairs;
  if (g.serializedBytes !== p.serializedBytes || g.propertyGroupBytes.join() !== p.propertyGroupBytes.join())
    failures.push(
      `${label}: layout differs (${g.serializedBytes} ${g.propertyGroupBytes} vs ${p.serializedBytes} ${p.propertyGroupBytes})`,
    );
  maxGroups = Math.max(maxGroups, p.propertyGroupBytes.length);
  for (const count of [1, 2, 5]) {
    for (const offset of [0, 3, 16]) {
      const size = offset + g.serializedBytes * count + 8;
      for (let index = 0; index < count; ++index) {
        for (const le of [true, false]) {
          const props = Array.from({ length: numProperties }, (_, i) => {
            const vs = VALUES[g.propertySpecs[i].type];
            return vs[Math.floor(random() * vs.length)];
          });
          const bufs = [new Uint8Array(size).fill(0xa5), new Uint8Array(size).fill(0xa5)];
          g.serialize(new DataView(bufs[0].buffer), offset, index, count, le, props);
          p.serialize(new DataView(bufs[1].buffer), offset, index, count, le, props);
          const where = `${label} count ${count} offset ${offset} index ${index} ${le ? 'little' : 'big'}-endian`;
          same(`serialize ${where}`, bufs[0], bufs[1]);
          const bytes = new Uint8Array(size).map(() => Math.floor(random() * 256));
          const outs = [new Array(numProperties).fill('unset'), new Array(numProperties).fill('unset')];
          g.deserialize(new DataView(bytes.buffer), offset, index, count, le, outs[0]);
          p.deserialize(new DataView(bytes.buffer), offset, index, count, le, outs[1]);
          ++compared;
          const k = outs[0].findIndex((v, i) => !Object.is(v, outs[1][i]));
          if (k !== -1) failures.push(`deserialize ${where}: property ${k} (${g.propertySpecs[k].type}) ${outs[0][k]} vs ${outs[1][k]}`);
        }
      }
    }
  }
}
for (const [si, specs] of SPEC_SETS.entries()) {
  for (const rank of [1, 2, 3, 4]) {
    const gs = gen.makeAnnotationPropertySerializers(rank, specs),
      ps = pat.makeAnnotationPropertySerializers(rank, specs);
    for (const t of Object.keys(gs)) compareSerializers(`set ${si} rank ${rank} annotation type ${t}`, gs[t], ps[t], specs.length);
  }
  for (const first of [0, 1, 2, 3, 5, 12, 200, 254, 255]) {
    const g = new gen.AnnotationPropertySerializer(3, first, specs),
      p = new pat.AnnotationPropertySerializer(3, first, specs);
    compareSerializers(`set ${si} first group offset ${first}`, g, p, specs.length);
  }
}
if (maxGroups < 3) failures.push(`the serializer cases reach only ${maxGroups} property groups`);

// ---- 3. the comparison itself catches a difference (one float32 written in the other byte order)
{
  const g = new gen.AnnotationPropertySerializer(3, 0, [spec('float32', 0)]),
    p = new pat.AnnotationPropertySerializer(3, 0, [spec('float32', 0)]);
  const a = new Uint8Array(8),
    b = new Uint8Array(8);
  g.serialize(new DataView(a.buffer), 0, 0, 1, true, [1.5]);
  p.serialize(new DataView(b.buffer), 0, 0, 1, false, [1.5]);
  const before = failures.length;
  same('self-check', a, b);
  if (failures.length === before) failures.push('self-check: a byte-order difference went unnoticed');
  else {
    failures.pop();
    --compared;
  }
}

for (const f of failures.slice(0, 20)) console.error('FAIL  ' + f);
console.log(
  `no_eval_test: ${writerCases} index-writer cases, ${encoderCases} encodeChannels cases ` +
    `(index widths ${[...bitsSeen].sort((a, b) => a - b).join(', ')} bits), ` +
    `${serializerPairs} serializer pairs over ${types.length} property types (up to ${maxGroups} property groups); ` +
    `${compared - failures.length}/${compared} comparisons identical in ${((Date.now() - t0) / 1000).toFixed(1)} s`,
);
process.exit(failures.length ? 1 : 0);
