// The fit of two pictures (pair.ts) with WebGPU: the same steps as cpu.ts, which it is tested against. One step is a few small programs on
// the pixels; the numbers of the transform stay on the GPU, and only every `BATCH` steps the page asks how far it is, because waiting for
// an answer takes longer than a step. When the fit ends by itself, what is left of a batch changes nothing
// (dispatchWorkgroupsIndirect could skip it, but Chromium checks each such call on the GPU: about 5 ms a step instead of under .5).
import { EDGE, PART, TINY } from './cpu.js';
import { CALM, FIT, sized, STILL, type FitOptions, type Pair, type Six, type Small } from './pair.js';

export const BATCH = 25;
/** where the numbers stand in the buffer `st` */
const AT = { t: 0, m: 6, v: 12, b1: 18, b2: 19, old: 20, calm: 21, steps: 22, done: 23, most: 24, rate: 25, tolerance: 26, layers: 32 };
/** numbers per layer after that: the slope for each of the six, the score, the pixels */
const EACH = 8;

const WGSL = /* wgsl */ `
struct Sizes { w: u32, h: u32, mw: u32, mh: u32, n: u32, r: i32, layer: u32, layers: u32 }
@group(0) @binding(0) var<uniform> z: Sizes;
@group(0) @binding(1) var<storage, read> pic: array<vec2f>;        // value and data, of the fixed picture, then of the moving one
@group(0) @binding(2) var<storage, read_write> at: array<vec4f>;   // the moving picture there, whether both have data, change in x and y
@group(0) @binding(3) var<storage, read_write> sums: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> half: array<vec4f>; // sums along the rows only
@group(0) @binding(5) var<storage, read_write> fits: array<vec2f>; // the score of a pixel, and whether it counts
@group(0) @binding(6) var<storage, read_write> some: array<vec4f>; // totals of 256 pixels each
@group(0) @binding(7) var<storage, read_write> st: array<f32>;
override PARTS: u32 = 2;

fn sure(v: f32) -> f32 { return select(min(2 * v - 1, 1), 0, v < .5); }
fn norm(i: u32, n: u32) -> f32 { return 2 * f32(i) / f32(n - 1) - 1; }

@compute @workgroup_size(256) fn look(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= z.n) { return; }
  let X = norm(i % z.w, z.w);
  let Y = norm(i / z.w, z.h);
  let last = vec2f(f32(z.mw - 1), f32(z.mh - 1));
  let to = (vec2f(st[0] * X + st[1] * Y + st[2], st[3] * X + st[4] * Y + st[5]) + 1) * last * .5;
  let own = pic[i];
  if (!(all(to >= vec2f(-${EDGE})) && all(to <= last + ${EDGE})) || own.y < .5) {
    at[i] = vec4f(); sums[i] = vec4f(); sums[z.n + i] = vec4f();
    return;
  }
  let p = clamp(to, vec2f(), last);
  let c0 = min(vec2u(p), vec2u(z.mw - 2, z.mh - 2));
  let u = p - vec2f(c0);
  let j = z.n + c0.y * z.mw + c0.x;
  let a = pic[j]; let b = pic[j + 1]; let c = pic[j + z.mw]; let d = pic[j + z.mw + 1];
  let v = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  let k = sure(v.y) * sure(own.y);
  let f = own.x;
  at[i] = vec4f(v.x, k, mix(b.x - a.x, d.x - c.x, u.y), mix(c.x - a.x, d.x - b.x, u.x));
  sums[i] = k * vec4f(1, v.x, f, v.x * v.x);
  sums[z.n + i] = k * vec4f(f * f, v.x * f, 0, 0);
}
@compute @workgroup_size(256) fn along(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= z.n) { return; }
  let x = i32(id.x % z.w);
  for (var k = 0u; k < PARTS; k++) {
    var s = vec4f();
    for (var i = max(-z.r, -x); i <= min(z.r, i32(z.w) - 1 - x); i++) { s += sums[u32(i32(k * z.n + id.x) + i)]; }
    half[k * z.n + id.x] = s;
  }
}
@compute @workgroup_size(256) fn down(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= z.n) { return; }
  let y = i32(id.x / z.w);
  for (var k = 0u; k < PARTS; k++) {
    var s = vec4f();
    for (var i = max(-z.r, -y); i <= min(z.r, i32(z.h) - 1 - y); i++) { s += half[u32(i32(k * z.n + id.x) + i * i32(z.w))]; }
    sums[k * z.n + id.x] = s;
  }
}
@compute @workgroup_size(256) fn agree(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= z.n) { return; }
  let one = sums[i];
  let two = sums[z.n + i];
  if (one.x < ${PART} * f32((2 * z.r + 1) * (2 * z.r + 1)) || at[i].y < .5) { sums[i] = vec4f(); fits[i] = vec2f(); return; }
  let k = 1 / one.x;
  let a = one.y * k;
  let b = one.z * k;
  let c = two.y * k - a * b;
  let va = max(one.w * k - a * a, ${TINY});
  let vb = max(two.x * k - b * b, ${TINY});
  let top = c * c + ${TINY};
  let low = va * vb + ${TINY};
  fits[i] = vec2f(top / low, 1);
  // what a change of each of the three sums would do to the score
  sums[i] = vec4f(k * (2 * top * a * vb - 2 * c * b * low), -k * top * vb, 2 * k * c * low, 0) / (low * low);
}
var<workgroup> pa: array<vec4f, 256>;
var<workgroup> pb: array<vec4f, 256>;
@compute @workgroup_size(256) fn total(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) l: u32, @builtin(workgroup_id) g: vec3u) {
  let i = id.x;
  var a = vec4f(); var b = vec4f();
  if (i < z.n) {
    let q = at[i];
    let s = sums[i];
    let e = q.y * (s.x + 2 * q.x * s.y + pic[i].x * s.z) * q.zw;
    let X = norm(i % z.w, z.w);
    let Y = norm(i / z.w, z.h);
    a = vec4f(e.x * X, e.x * Y, e.x, e.y * X);
    b = vec4f(e.y * Y, e.y, fits[i]);
  }
  pa[l] = a; pb[l] = b;
  for (var s = 128u; s > 0; s /= 2) {
    workgroupBarrier();
    if (l < s) { pa[l] += pa[l + s]; pb[l] += pb[l + s]; }
  }
  workgroupBarrier();
  if (l == 0) { some[2 * g.x] = pa[0]; some[2 * g.x + 1] = pb[0]; }
}
@compute @workgroup_size(256) fn whole(@builtin(local_invocation_index) l: u32) {
  var a = vec4f(); var b = vec4f();
  for (var k = l; k < (z.n + 255) / 256; k += 256) { a += some[2 * k]; b += some[2 * k + 1]; }
  pa[l] = a; pb[l] = b;
  for (var s = 128u; s > 0; s /= 2) {
    workgroupBarrier();
    if (l < s) { pa[l] += pa[l + s]; pb[l] += pb[l + s]; }
  }
  workgroupBarrier();
  if (l == 0) {
    let k = 1 / max(pb[0].w, 1);
    let x = .5 * f32(z.mw - 1) * k;
    let y = .5 * f32(z.mh - 1) * k;
    let o = ${AT.layers} + ${EACH} * z.layer;
    st[o] = pa[0].x * x; st[o + 1] = pa[0].y * x; st[o + 2] = pa[0].z * x;
    st[o + 3] = pa[0].w * y; st[o + 4] = pb[0].x * y; st[o + 5] = pb[0].y * y;
    st[o + 6] = pb[0].z * k; st[o + 7] = pb[0].w;
  }
}
@compute @workgroup_size(1) fn next() {
  if (st[${AT.done}] > 0) { return; }
  let k = 1 / f32(z.layers);
  st[${AT.b1}] *= .9; st[${AT.b2}] *= .999;
  var score = 0.;
  for (var l = 0u; l < z.layers; l++) { score += k * st[${AT.layers} + ${EACH} * l + 6]; }
  for (var j = 0u; j < 6; j++) {
    var g = 0.;
    for (var l = 0u; l < z.layers; l++) { g += k * st[${AT.layers} + ${EACH} * l + j]; }
    let m = .9 * st[${AT.m} + j] + .1 * g;
    let v = .999 * st[${AT.v} + j] + .001 * g * g;
    st[${AT.m} + j] = m; st[${AT.v} + j] = v;
    st[j] += st[${AT.rate}] * (m / (1 - st[${AT.b1}])) / (sqrt(v / (1 - st[${AT.b2}])) + 1e-12);
  }
  st[${AT.calm}] = select(0, st[${AT.calm}] + 1, abs(score - st[${AT.old}]) < st[${AT.tolerance}]);
  st[${AT.old}] = score;
  st[${AT.steps}] += 1;
  if (st[${AT.calm}] >= ${CALM} || st[${AT.steps}] >= st[${AT.most}]) {
    st[${AT.done}] = 1;
  }
}`;

// the names of these numbers (GPUBufferUsage and others) exist in browsers only, not in the type library
const USE = { read: 1, from: 4, to: 8, uniform: 64, storage: 128 };
const [READ, COMPUTE] = [1, 4];

/** why the GPU did not do it */
export class GpuError extends Error {
  override name = 'GpuError';
}
/**
 * The device, or null when the browser has no WebGPU that is worth it: a GPU played by the CPU is far slower than cpu.ts.
 * `software`: take that too (tests).
 */
export async function askDevice(software = false): Promise<GPUDevice | null> {
  const gpu = (globalThis.navigator as Navigator | undefined)?.gpu as GPU | undefined;
  const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const { isFallbackAdapter, architecture } = adapter.info;
  if (!software && (isFallbackAdapter || /swiftshader/i.test(architecture))) return null;
  return adapter.requestDevice();
}

/** As fitOnCpu. Throws a GpuError when the GPU is lost or refuses: what it had by then is not used. */
export async function fitOnGpu(
  d: GPUDevice,
  p: Pair,
  start: Six = STILL,
  o: FitOptions = FIT,
  told: (done: number) => void = () => {},
): Promise<Six> {
  let lost = '';
  const gone = d.lost.then((i) => {
    lost = i.message || 'the GPU was lost';
    throw new GpuError(lost);
  });
  gone.catch(() => {});
  // a mapping can also wait for good when the device goes
  const orLost = <T>(q: Promise<T>): Promise<T> => Promise.race([q, gone]);
  const made: GPUBuffer[] = [];
  const buffer = (size: number, usage: GPUBufferUsageFlags) => {
    const b = d.createBuffer({ size, usage });
    made.push(b);
    return b;
  };
  d.pushErrorScope('out-of-memory');
  d.pushErrorScope('validation');
  let ended = false;
  try {
    const module = d.createShaderModule({ code: WGSL });
    const entry = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: COMPUTE,
      buffer: { type },
    });
    const main = d.createBindGroupLayout({
      entries: [entry(0, 'uniform'), entry(1, 'read-only-storage'), ...[2, 3, 4, 5, 6, 7].map((i) => entry(i, 'storage'))],
    });
    const program = (entryPoint: string, constants?: Record<string, number>) =>
      d.createComputePipelineAsync({
        layout: d.createPipelineLayout({ bindGroupLayouts: [main] }),
        compute: { module, entryPoint, ...(constants ? { constants } : {}) },
      });
    const [look, along2, down2, agree, along1, down1, total, whole, next] = (await orLost(
      Promise.all([
        program('look'),
        program('along', { PARTS: 2 }),
        program('down', { PARTS: 2 }),
        program('agree'),
        program('along', { PARTS: 1 }),
        program('down', { PARTS: 1 }),
        program('total'),
        program('whole'),
        program('next'),
      ]),
    )) as GPUComputePipeline[];
    const perPixel = [look!, along2!, down2!, agree!, along1!, down1!, total!];
    const N = p.layers.length;
    const st = buffer(4 * (AT.layers + EACH * N), USE.storage | USE.to | USE.from);
    const answer = buffer(4 * AT.layers, USE.to | USE.read);
    let t = [...start];
    const all = o.steps.reduce((a, b) => a + b, 0);
    let before = 0;
    for (const [k, f] of o.scales.entries()) {
      const mark = made.length;
      const pics = p.layers.map((l) => sized(p, l, f));
      const { w, h } = pics[0]!.f;
      const n = w * h;
      const groups = pics.map((q, i) => {
        const pic = buffer(8 * (n + q.m.v.length), USE.storage | USE.to);
        d.queue.writeBuffer(pic, 0, twos(q.f, q.m));
        const sizes = buffer(32, USE.uniform | USE.to);
        d.queue.writeBuffer(sizes, 0, new Uint32Array([w, h, q.m.w, q.m.h, n, o.window >> 1, i, N]));
        const work = [16 * n, 32 * n, 32 * n, 8 * n, 32 * Math.ceil(n / 256)].map((s) => buffer(s, USE.storage));
        return d.createBindGroup({
          layout: main,
          entries: [sizes, pic, ...work, st].map((b, binding) => ({ binding, resource: { buffer: b } })),
        });
      });
      const state = new Float32Array(AT.layers + EACH * N);
      state.set(t);
      state[AT.b1] = state[AT.b2] = 1;
      state[AT.old] = 1e9;
      [state[AT.most], state[AT.rate], state[AT.tolerance]] = [o.steps[k]!, o.rate, o.tolerance];
      d.queue.writeBuffer(st, 0, state);
      const groupsOf256 = Math.ceil(n / 256);
      for (let i = 0; ; i += BATCH) {
        const e = d.createCommandEncoder();
        const c = e.beginComputePass();
        for (let j = 0; j < Math.min(BATCH, o.steps[k]! - i); j++) {
          for (const g of groups) {
            c.setBindGroup(0, g);
            for (const q of perPixel) {
              c.setPipeline(q);
              c.dispatchWorkgroups(groupsOf256);
            }
            c.setPipeline(whole!);
            c.dispatchWorkgroups(1);
          }
          c.setPipeline(next!);
          c.dispatchWorkgroups(1);
        }
        c.end();
        e.copyBufferToBuffer(st, 0, answer, 0, answer.size);
        d.queue.submit([e.finish()]);
        await orLost(answer.mapAsync(READ));
        const now = new Float32Array(answer.getMappedRange().slice(0));
        answer.unmap();
        t = [...now.subarray(0, 6)];
        if (!t.every(Number.isFinite)) throw new GpuError('the GPU gave no number');
        const done = now[AT.done]! > 0;
        // a batch that did nothing at all: the programs did not run
        if (!done && now[AT.steps] !== i + BATCH) throw new GpuError('the GPU did not do its steps');
        told((before + (done ? o.steps[k]! : i + BATCH)) / all);
        if (done) break;
      }
      before += o.steps[k]!;
      for (const b of made.splice(mark)) b.destroy();
    }
    ended = true;
    const wrong = await orLost(Promise.all([d.popErrorScope(), d.popErrorScope()]));
    const first = wrong.find(Boolean);
    if (first) throw new GpuError(first.message);
    return t;
  } catch (e) {
    // the error behind it says more than what came of it
    const wrong = ended || lost ? [] : await Promise.all([d.popErrorScope(), d.popErrorScope()]).catch(() => []);
    throw new GpuError(lost || wrong.find(Boolean)?.message || String((e as Error)?.message ?? e));
  } finally {
    for (const b of made) b.destroy();
  }
}
function twos(...all: Small[]): Float32Array<ArrayBuffer> {
  const out = new Float32Array(2 * all.reduce((n, q) => n + q.v.length, 0));
  let i = 0;
  for (const q of all)
    for (let j = 0; j < q.v.length; j++) {
      out[i++] = q.v[j]!;
      out[i++] = q.m[j]!;
    }
  return out;
}
