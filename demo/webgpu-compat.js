// WebGPU shader compatibility for browsers whose WebGPU is wgpu (Firefox): a WGSL rewrite applied in
// GPUDevice.createShaderModule before the shader reaches the browser.
//
// Why: ONNX Runtime Web's WebGPU execution provider names the index type of every tensor with an alias, e.g.
//   alias input_0_indices_t = array<u32, 5>;  alias output_indices_t = array<u32, 5>;
// and passes values of one alias where the other is expected. In WGSL an alias is only a name, so both are one type.
// For tensors of rank > 4 the type is a fixed-size array (rank <= 4 uses vecN<u32>, which is unaffected). wgpu's shader
// translator (naga) keeps the alias name on the type and its Metal backend (macOS) wraps each named array in a struct of
// its own, so the two aliases become unrelated Metal types and pipeline creation fails with
//   "no matching function for call to 'set_output_by_indices' ... no known conversion from 'input_0_indices_t' to
//   'output_indices_t'"
// This breaks every 5-D network (the 3-D U-Nets: N, C, D, H, W) on Firefox on macOS. Upstream: gfx-rs/wgpu#10580
// (closed as part of the type refactor gfx-rs/wgpu#7501, not fixed as of wgpu 31); Chromium (Dawn/Tint) is not affected.
//
// The rewrite: each module-scope `alias NAME = array<...>;` is removed and NAME is replaced by its array type, so all
// such aliases name one unnamed type, as WGSL already says they do. Aliases of other types are left alone. The shader's
// meaning is unchanged; only the spelling of the type differs. It is installed only where the WebGPU is wgpu (Firefox's
// user agent) unless forced, and only once per realm (page or worker). Verified by translating the WGSL that ONNX
// Runtime Web generates for the exported networks to Metal with naga (fails before the rewrite, compiles after); not
// verifiable here on real Firefox on a Mac.

// WGSL identifiers are Unicode (XID_Start / XID_Continue, or '_' first): boundaries are Unicode-aware, not ASCII \b
const ID_START = String.raw`[\p{XID_Start}_]`;
const ID_CONT = String.raw`\p{XID_Continue}`;
const ALIAS = new RegExp(String.raw`(?<![${ID_CONT}])alias\s+(${ID_START}[${ID_CONT}]*)\s*=\s*(array\s*<[^;]*>)\s*;`, 'gu');
// A use of an alias name that is a type, not a name being declared or a member: skip it when it follows '.' (member
// access), a declaring keyword (let / var / var<...> / const / override / fn), or when ':' follows (a struct member or a
// parameter named like the alias). Such a name shadows the alias or is unrelated to it and must stay as written.
const NOT_AFTER = String.raw`(?<!\.\s*)(?<!(?<![${ID_CONT}])(?:let|var|const|override|fn)\s+)(?<!(?<![${ID_CONT}])var\s*<[^<>;]*>\s*)`;
const NOT_BEFORE = String.raw`(?!\s*:)`;
const escape = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The WGSL with array aliases replaced by their types (the input itself when it declares none). */
export function inlineArrayAliases(code) {
  if (typeof code !== 'string' || !code.includes('alias')) return code;
  const types = new Map();
  const out = code.replace(ALIAS, (_, name, type) => {
    types.set(name, type.trim());
    return '';
  });
  if (!types.size) return code;
  // an alias may name another alias: resolve until no alias name is left in any type
  for (let pass = 0; pass < types.size; pass++) {
    let changed = false;
    for (const [n, t] of types) {
      const r = replaceNames(t, types, n);
      if (r !== t) {
        types.set(n, r);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return replaceNames(out, types);
}

function replaceNames(text, types, self) {
  const names = [...types.keys()].filter((n) => n !== self);
  if (!names.length) return text;
  const re = new RegExp(`${NOT_AFTER}(?<![${ID_CONT}])(?:${names.map(escape).join('|')})(?![${ID_CONT}])${NOT_BEFORE}`, 'gu');
  return text.replace(re, (n) => types.get(n));
}

/** True where navigator.gpu is wgpu's (Firefox); Chromium's Dawn and Safari's WebKit are not affected. */
export function isWgpu(nav = globalThis.navigator) {
  return /\bFirefox\//.test(nav?.userAgent ?? '');
}

const INSTALLED = Symbol.for('allineate.webgpu-compat');
let status = { installed: false, reason: 'not installed' };

/**
 * Wrap GPUDevice.prototype.createShaderModule in this realm so WGSL array aliases are inlined (see above).
 * Returns { installed, reason, stats } (stats: shaders seen and rewritten, counted live). Call it before any WebGPU device
 * compiles shaders (before ONNX Runtime loads). opts.force installs it whatever the browser (tests); opts.nav overrides
 * navigator (tests).
 */
export function installWebGpuCompat(opts = {}) {
  const G = globalThis.GPUDevice;
  if (!G?.prototype?.createShaderModule) return (status = { installed: false, reason: 'no WebGPU' });
  const had = G.prototype[INSTALLED];
  if (had) return (status = { installed: true, reason: status.installed ? status.reason : 'already installed', stats: had });
  if (!opts.force && !isWgpu(opts.nav)) return (status = { installed: false, reason: 'not wgpu (not Firefox)' });
  const orig = G.prototype.createShaderModule;
  const stats = { shaders: 0, rewritten: 0 };
  G.prototype.createShaderModule = function createShaderModule(desc) {
    stats.shaders++;
    if (desc && typeof desc.code === 'string') {
      const code = inlineArrayAliases(desc.code);
      if (code !== desc.code) {
        stats.rewritten++;
        desc = { ...desc, code };
      }
    }
    return orig.call(this, desc);
  };
  Object.defineProperty(G.prototype, INSTALLED, { value: stats });
  return (status = { installed: true, reason: opts.force ? 'forced' : 'Firefox WGSL compat', stats });
}

/** The last installWebGpuCompat result of this realm, with live counts. */
export function webGpuCompatStatus() {
  return status;
}

/** A short note for logs: '' when the rewrite is not installed, else e.g. 'Firefox WGSL compat: 10 of 20 shaders rewritten'. */
export function webGpuCompatNote() {
  const s = status;
  if (!s.installed) return '';
  return s.stats ? `Firefox WGSL compat: ${s.stats.rewritten} of ${s.stats.shaders} shaders rewritten` : 'Firefox WGSL compat';
}
