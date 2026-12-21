// Types for scripts/check_remote_code.mjs (used by packages/runtime/test/remote-code.test.ts).
export interface Finding {
  file: string;
  line: number;
  rule: string;
  text: string;
}
export const ALLOWED_HOSTS: Record<string, string>;
export function stripComments(text: string, html?: boolean): string;
export function definesFunction(code: string, name: string): boolean;
export function scanText(file: string, text: string): Finding[];
export function servedFiles(root?: string): string[];
export function scanTree(root?: string): Finding[];
