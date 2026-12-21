// demo/webgpu-compat.js: the WGSL rewrite for wgpu (Firefox) WebGPU, which inlines array aliases so the index types of
// rank > 4 tensors in ONNX Runtime's shaders stay one type in wgpu's Metal translation (gfx-rs/wgpu#10580).
import { afterEach, describe, expect, it } from 'vitest';
import { inlineArrayAliases, installWebGpuCompat, isWgpu } from '@legacy/webgpu-compat.js';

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
    expect(installWebGpuCompat({ nav: firefox }).reason).toBe('already installed');
    device.createShaderModule({ code: CONCAT });
    device.createShaderModule({ code: 'fn main() {}' });
    expect(seen[0]).toBe(inlineArrayAliases(CONCAT));
    expect(seen[1]).toBe('fn main() {}');
    expect(r.stats).toEqual({ shaders: 2, rewritten: 1 });
  });
});
