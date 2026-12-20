// Types for scripts/inject_csp.mjs (used by packages/core/test/csp.test.ts).
import type { Policy } from '../packages/core/src/csp.js';
export function injectCsp(html: string, policy: Policy): string;
