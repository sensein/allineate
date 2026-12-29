// packages/app/site/webgpu-compat.js: the WGSL rewrite for wgpu (Firefox) WebGPU, which inlines array aliases so the index types of
// rank > 4 tensors in ONNX Runtime's shaders stay one type in wgpu's Metal translation (gfx-rs/wgpu#10580).
import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { inlineArrayAliases, installWebGpuCompat, isWgpu, webGpuCompatNote, webGpuCompatStatus } from '@legacy/webgpu-compat.js';

// a real shader: the Concat that ONNX Runtime Web 1.31.1 generates for the 3-D U-Net (unet3d.onnx, 5-D tensors, subgroups off as
// on Firefox), captured from createShaderModule in Chromium; and its rewrite, which naga-cli 31.0.1 translates to Metal with
// one wrapper struct for array<u32, 5> (the original gives three, and the calls Firefox rejects; docs/dev/ONNX-BROWSER.md)
const fixture = (f: string) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const ORT_CONCAT = fixture('ort-1.31.1-concat-5d.wgsl');
const ORT_CONCAT_INLINED = fixture('ort-1.31.1-concat-5d.inlined.wgsl');

// the shape of ONNX Runtime Web 1.31.1's Concat shader for 5-D tensors (shortened), the one that failed on Firefox / Metal
const CONCAT = `alias input_0_value_t = f32;
alias input_0_indices_t = array<u32, 5>;
fn get_input_0_by_indices(indices: input_0_indices_t) -> input_0_value_t { return 0.0; }
alias input_1_indices_t = array<u32, 5>;
alias output_indices_t = array<u32, 5>;
alias output_value_t = vec4<f32>;
fn o2i_output(offset: u32) -> output_indices_t { var indices: output_indices_t; return indices; }
fn set_output_by_indices(indices: output_indices_t, value: f32) {}
fn main() {
  var input_0_indices: input_0_indices_t;
  set_output_by_indices(input_0_indices, 1.0);
  let my_output_indices_t_copy = 1u;
}`;

describe('inlineArrayAliases', () => {
  it('replaces every array alias by its type and keeps the other aliases', () => {
    const out = inlineArrayAliases(CONCAT);
    expect(out).not.toMatch(/alias \w+ = array/);
    expect(out).not.toMatch(/\b(input_0|input_1|output)_indices_t\b/);
    expect(out).toContain('fn set_output_by_indices(indices: array<u32, 5>, value: f32)');
    expect(out).toContain('var input_0_indices: array<u32, 5>;');
    expect(out).toContain('fn o2i_output(offset: u32) -> array<u32, 5> {');
    expect(out).toContain('alias input_0_value_t = f32;');
    expect(out).toContain('alias output_value_t = vec4<f32>;');
    expect(out).toContain('let my_output_indices_t_copy = 1u;'); // whole identifiers only
  });

  it('leaves shaders without array aliases as they are (rank <= 4 uses vectors)', () => {
    const v = 'alias output_indices_t = vec4<u32>;\nfn f(i: output_indices_t) {}';
    expect(inlineArrayAliases(v)).toBe(v);
    expect(inlineArrayAliases('fn main() {}')).toBe('fn main() {}');
  });

  it("rewrites ONNX Runtime's real Concat shader exactly as checked with naga", () => {
    expect(ORT_CONCAT).toContain('alias input_0_indices_t = array<u32, 5>;');
    expect(ORT_CONCAT).toContain('set_output_by_indices(output_indices, input_0[');
    const out = inlineArrayAliases(ORT_CONCAT);
    expect(out).toBe(ORT_CONCAT_INLINED);
    expect(out).not.toMatch(/_indices_t\b/);
    expect(out).toContain('fn set_output_by_indices(indices: array<u32, 5>, value: vec4<f32>) {');
    expect(inlineArrayAliases(out)).toBe(out); // idempotent
  });

  it('leaves declared names, members and member accesses that spell an alias name alone', () => {
    const src = [
      'alias idx_t = array<u32, 5>;',
      'struct S { idx_t: u32, other: idx_t };',
      'fn f(idx_t: u32) -> idx_t { var r: idx_t; return r; }',
      'fn g(s: S) -> u32 { return s.idx_t + s . idx_t; }',
      'fn h() { let idx_t = 1u; var idx_t2 = 2u; const c: idx_t = idx_t(); }',
      'fn k() { var idx_t = 3u; var<function> idx_t: u32; }',
      'override idx_t: u32 = 1u;',
      'fn idx_t() {}',
    ].join('\n');
    const out = inlineArrayAliases(src).split('\n');
    expect(out[0]).toBe('');
    expect(out[1]).toBe('struct S { idx_t: u32, other: array<u32, 5> };');
    expect(out[2]).toBe('fn f(idx_t: u32) -> array<u32, 5> { var r: array<u32, 5>; return r; }');
    expect(out[3]).toBe('fn g(s: S) -> u32 { return s.idx_t + s . idx_t; }');
    expect(out[4]).toBe('fn h() { let idx_t = 1u; var idx_t2 = 2u; const c: array<u32, 5> = array<u32, 5>(); }');
    expect(out[5]).toBe('fn k() { var idx_t = 3u; var<function> idx_t: u32; }');
    expect(out[6]).toBe('override idx_t: u32 = 1u;');
    expect(out[7]).toBe('fn idx_t() {}');
  });

  it('uses Unicode identifier boundaries', () => {
    const out = inlineArrayAliases('alias ñ_t = array<u32, 5>;\nvar<private> a: ñ_t;\nvar<private> b: añ_t;\nvar<private> c: ñ_tä;');
    expect(out.trim().split('\n')).toEqual(['var<private> a: array<u32, 5>;', 'var<private> b: añ_t;', 'var<private> c: ñ_tä;']);
  });

  it('resolves an alias of an array alias and nested array types', () => {
    const out = inlineArrayAliases('alias A = array<u32, 5>;\nalias B = array<A, 2>;\nvar<private> b: B;');
    expect(out.trim()).toBe('var<private> b: array<array<u32, 5>, 2>;');
  });
});

describe('isWgpu', () => {
  it('is true for Firefox only', () => {
    expect(isWgpu({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0' })).toBe(true);
    expect(isWgpu({ userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' })).toBe(
      false,
    );
    expect(isWgpu({ userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' })).toBe(
      false,
    );
    expect(isWgpu(undefined)).toBe(false);
  });
});

describe('installWebGpuCompat', () => {
  const g = globalThis as { GPUDevice?: unknown };
  afterEach(() => {
    delete g.GPUDevice;
  });
  const fakeDevice = () => {
    const seen: string[] = [];
    class FakeGPUDevice {
      createShaderModule(d: { code: string }) {
        seen.push(d.code);
        return {};
      }
    }
    g.GPUDevice = FakeGPUDevice;
    return { seen, device: new FakeGPUDevice() };
  };
  const chrome = { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' };
  const firefox = { userAgent: 'Mozilla/5.0 (Macintosh; rv:146.0) Gecko/20100101 Firefox/146.0' };

  it('does nothing without WebGPU or outside Firefox', () => {
    expect(installWebGpuCompat({ nav: firefox }).installed).toBe(false);
    const { seen, device } = fakeDevice();
    expect(installWebGpuCompat({ nav: chrome }).installed).toBe(false);
    device.createShaderModule({ code: CONCAT });
    expect(seen[0]).toBe(CONCAT);
  });

  it('rewrites shaders on Firefox, once per realm', () => {
    const { seen, device } = fakeDevice();
    const r = installWebGpuCompat({ nav: firefox });
    expect(r.installed).toBe(true);
    expect(installWebGpuCompat({ nav: firefox }).installed).toBe(true); // a second call keeps the one wrapper
    device.createShaderModule({ code: CONCAT });
    device.createShaderModule({ code: 'fn main() {}' });
    expect(seen[0]).toBe(inlineArrayAliases(CONCAT));
    expect(seen[1]).toBe('fn main() {}');
    expect(r.stats).toEqual({ shaders: 2, rewritten: 1 });
  });

  it('keeps the receiver, the label and the other descriptor fields, and reports its counts', () => {
    const calls: { self: unknown; desc: Record<string, unknown> }[] = [];
    class FakeGPUDevice {
      createShaderModule(desc: Record<string, unknown>) {
        calls.push({ self: this, desc });
        return { label: desc.label };
      }
    }
    g.GPUDevice = FakeGPUDevice;
    installWebGpuCompat({ nav: firefox });
    const device = new FakeGPUDevice();
    const hints = [{ entryPoint: 'main' }];
    const mod = device.createShaderModule({ label: 'Concat', code: ORT_CONCAT, compilationHints: hints });
    expect(mod).toEqual({ label: 'Concat' });
    expect(calls[0]!.self).toBe(device);
    expect(calls[0]!.desc.label).toBe('Concat');
    expect(calls[0]!.desc.compilationHints).toBe(hints);
    expect(calls[0]!.desc.code).toBe(ORT_CONCAT_INLINED);
    expect(webGpuCompatStatus().installed).toBe(true);
    expect(webGpuCompatNote()).toBe('Firefox WGSL compat: 1 of 1 shaders rewritten');
  });
});
