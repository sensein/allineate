// The record a runtime benchmark writes (scripts/bench_runtime.mjs): what ran and on which hardware, never on which host.
// Results are committed (docs/dev/bench/), so they name the GPU and CPU types and the WebGPU adapter, not node names or
// paths (security review, issue #44). Tested in packages/runtime/test/bench-record.test.ts.

/** keys that would name the machine a benchmark ran on */
export const HOST_KEYS = ['node', 'nodename', 'host', 'hostname'];

/**
 * The hardware a benchmark ran on.
 * @param {{ env?: Record<string, string | undefined>, cpus?: { model: string }[], available?: number, device?: any }} o
 *   env: the process environment (GPU_NAME is set by scripts/run_bench_runtime.sh from nvidia-smi; SLURM_JOB_PARTITION by
 *   Slurm); cpus: os.cpus(); available: os.availableParallelism() (the CPUs this job may use); device: what the runtime
 *   reported (its WebGPU adapter)
 */
export function hardwareOf({ env = {}, cpus = [], available, device = null } = {}) {
  const a = device && device.adapter ? device.adapter : null;
  return {
    gpu: env.GPU_NAME || null,
    webgpu: a ? { vendor: a.vendor || '', architecture: a.architecture || '', fallback: !!a.isFallbackAdapter } : null,
    cpu: {
      model: cpus.length ? String(cpus[0].model).trim() : null,
      logical_cpus: cpus.length || null,
      available: available ?? null,
    },
    partition: env.SLURM_JOB_PARTITION || null,
  };
}

/** paths of fields in a record that would name a host (`HOST_KEYS`, at any depth) */
export function hostFields(x, at = '') {
  if (!x || typeof x !== 'object') return [];
  return Object.entries(x).flatMap(([k, v]) => [
    ...(HOST_KEYS.includes(k.toLowerCase()) ? [at + k] : []),
    ...hostFields(v, `${at}${k}.`),
  ]);
}

/** the benchmark record: the page's results plus mode, options, date and hardware; any host field is dropped */
export function benchRecord(res, { mode, options, date = new Date().toISOString(), hardware }) {
  const out = { ...res, mode, options, date, hardware };
  for (const k of Object.keys(out)) if (HOST_KEYS.includes(k.toLowerCase())) delete out[k];
  return out;
}
