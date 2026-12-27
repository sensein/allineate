import { describe, expect, it } from 'vitest';
import type { JobDescription } from '../src/job.js';
import { withSettings } from '../src/runtime.js';

const job = { model: 'm', onnx: { decode: { kind: 'threshold', channel: 0, threshold: 0.5 } } } as unknown as JobDescription;
describe('settings of a run', () => {
  it('take the place of the values of the registry entry, which stay as they are', () => {
    const now = withSettings(job, { threshold: 0.7 });
    expect(now.onnx!.decode).toEqual({ kind: 'threshold', channel: 0, threshold: 0.7 });
    expect(job.onnx!.decode).toMatchObject({ threshold: 0.5 });
    expect(withSettings(job, {})).toBe(job);
    expect(withSettings(job, undefined)).toBe(job);
  });
  it('that the entry does not have, or that are no number, are refused', () => {
    for (const bad of [{ kind: 'instances' }, { threshold: '0.7' }, { threshold: NaN }, { sp: 1 }, { constructor: 1 }])
      expect(() => withSettings(job, bad as Record<string, unknown>)).toThrow(/cannot be changed/);
    expect(() => withSettings({ model: 'm' } as unknown as JobDescription, { threshold: 1 })).toThrow(/cannot be changed/);
  });
});
