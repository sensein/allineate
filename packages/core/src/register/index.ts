// Aligning two pictures by software (issue #654). The fit itself runs in packages/app/site/register-worker.js and is not part of core.js.
export type { FitAnswer, FitRequest } from './worker.js';
export { fitInWorker } from './run.js';
export { LIMITS, moved, notUsed, type Fitted } from './judge.js';
export { STILL, type Layer, type Pair, type Six } from './pair.js';
