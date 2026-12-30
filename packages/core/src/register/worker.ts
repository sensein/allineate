// The worker that aligns two pictures (issue #654): with WebGPU, and on the CPU when the browser has none, the GPU is lost, or its run fails.
// One request per worker; the page ends the worker to stop it. Built into packages/app/site/register-worker.js.
import { fitOnCpu, scores } from './cpu.js';
import { askDevice, fitOnGpu } from './gpu.js';
import { STILL, type FitOptions, type Pair, type Six } from './pair.js';
import type { Fitted } from './judge.js';

export interface FitRequest {
  pair: Pair;
  start?: Six;
  options?: FitOptions;
  /** for tests: `cpu` leaves the GPU out, `software` takes a GPU that the CPU plays, `lose` ends the device in the middle of the run */
  test?: { cpu?: boolean; software?: boolean; lose?: boolean };
}
export interface FitAnswer extends Fitted {
  on: 'gpu' | 'cpu';
  /** on the CPU: why */
  why?: string;
  /** seconds of the fit alone */
  seconds: number;
}
export type FitReply = { done: number } | { answer: FitAnswer } | { error: string };

const send = (r: FitReply) => (globalThis as unknown as { postMessage(r: FitReply): void }).postMessage(r);
async function onGpu(q: FitRequest, start: Six): Promise<Six | string> {
  if (q.test?.cpu) return 'left out';
  let d: GPUDevice | null = null;
  try {
    d = await askDevice(q.test?.software);
    if (!d) return 'this browser has no WebGPU here';
    const device = d;
    const told = (done: number) => {
      send({ done });
      if (q.test?.lose && done > 0.2) device.destroy();
    };
    return await fitOnGpu(device, q.pair, start, q.options, told);
  } catch (e) {
    return String((e as Error)?.message ?? e);
  } finally {
    d?.destroy();
  }
}
async function answer(q: FitRequest): Promise<FitAnswer> {
  const start = q.start ?? STILL;
  let from = performance.now();
  const got = await onGpu(q, start);
  const why = typeof got === 'string' ? got : undefined;
  if (why !== undefined) from = performance.now();
  const found = typeof got === 'string' ? fitOnCpu(q.pair, start, q.options, (done) => send({ done })) : got;
  const seconds = (performance.now() - from) / 1000;
  const [before, after] = scores(q.pair, [start, found], q.options) as [Fitted['before'], Fitted['after']];
  return { start, found, before, after, on: why === undefined ? 'gpu' : 'cpu', ...(why === undefined ? {} : { why }), seconds };
}
globalThis.addEventListener('message', (e) => {
  answer((e as MessageEvent<FitRequest>).data).then(
    (a) => send({ answer: a }),
    (x: unknown) => send({ error: String((x as Error)?.message ?? x) }),
  );
});
