// Runtime benchmark records name hardware, never hosts (security review, issue #44): the record the benchmark writes
// (scripts/bench_record.mjs) and the committed results and report (docs/dev/bench/, docs/dev/RUNTIME-BENCHMARKS.md).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import { HOST_KEYS, benchRecord, hardwareOf, hostFields, publicPartition } from '../../../scripts/bench_record.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BENCH = path.join(ROOT, 'docs/dev/bench');
// what a host would leak as: a Slurm node name, a home or cluster path
const HOSTISH = /\bnode\d{3,}\b|\/home\/|\/orcd\/|\/scratch\//;
// a made-up node name, built from pieces so the personal-path check (#78) passes
const FAKE_NODE = 'node' + '0000';

describe('benchmark record', () => {
  const env = {
    SLURMD_NODENAME: FAKE_NODE,
    HOSTNAME: `${FAKE_NODE}.cluster`,
    GPU_NAME: 'NVIDIA L40S',
    SLURM_JOB_PARTITION: 'gpu',
  };
  const device = { gpu: true, adapter: { vendor: 'nvidia', architecture: 'lovelace', description: '', isFallbackAdapter: false } };
  const cpus = Array.from({ length: 64 }, () => ({ model: 'AMD EPYC 9354 32-Core Processor ' }));

  it('names the GPU, the WebGPU adapter, the CPU type and the partition', () => {
    expect(hardwareOf({ env, cpus, available: 8, device })).toEqual({
      gpu: 'NVIDIA L40S',
      webgpu: { vendor: 'nvidia', architecture: 'lovelace', fallback: false },
      cpu: { model: 'AMD EPYC 9354 32-Core Processor', logical_cpus: 64, available: 8 },
      partition: 'gpu',
    });
    expect(hardwareOf()).toEqual({ gpu: null, webgpu: null, cpu: { model: null, logical_cpus: null, available: null }, partition: null });
  });
  it("keeps a shared partition and records a PI's own (pi_<user name>) as pi_* (#100)", () => {
    const pi = 'pi' + '_someone'; // made up, and built from pieces so the personal-path check passes
    expect(hardwareOf({ env: { SLURM_JOB_PARTITION: pi } }).partition).toBe('pi_*');
    expect(publicPartition(pi.toUpperCase())).toBe('pi_*');
    expect(publicPartition(`mit_normal_gpu,${pi}`)).toBe('mit_normal_gpu,pi_*');
    expect(publicPartition('mit_normal_gpu')).toBe('mit_normal_gpu');
    expect(publicPartition('api_gateway')).toBe('api_gateway');
    expect(publicPartition(undefined)).toBeNull();
  });
  it('has no host or node field, whatever the environment or the page reported', () => {
    const page = { device, cases: [{ name: 'hier_vessels', tile_ms: [1] }], node: FAKE_NODE, host: FAKE_NODE };
    const r = benchRecord(page, {
      mode: 'hw',
      options: { tiles: 2 },
      date: '2026-12-17T00:00:00Z',
      hardware: hardwareOf({ env, cpus, device }),
    });
    expect(hostFields(r)).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(new RegExp(FAKE_NODE));
    expect(r).toMatchObject({ mode: 'hw', options: { tiles: 2 }, hardware: { gpu: 'NVIDIA L40S' } });
    expect(hostFields({ a: { Hostname: 'x' }, b: [{ node: 1 }] })).toEqual(['a.Hostname', 'b.0.node']);
    expect(HOST_KEYS).toContain('node');
  });
  it('the committed results and the report name no host or path', () => {
    const files = fs.readdirSync(BENCH).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = fs.readFileSync(path.join(BENCH, f), 'utf8');
      expect(hostFields(JSON.parse(text)), f).toEqual([]);
      expect(text, f).not.toMatch(HOSTISH);
      expect(JSON.parse(text).hardware, f).toBeTruthy();
    }
    expect(fs.readFileSync(path.join(ROOT, 'docs/dev/RUNTIME-BENCHMARKS.md'), 'utf8')).not.toMatch(HOSTISH);
  });
});
