// Unit tests for packages/*. '@legacy/<file>.js' resolves to the pilot module packages/app/site/<file>.js, so the migrated code is
// tested against the same pilot modules it runs with on the page.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: [{ find: /^@legacy\/(.*)$/, replacement: fileURLToPath(new URL('./packages/app/site/$1', import.meta.url)) }] },
  test: { include: ['packages/*/test/**/*.test.ts'], environment: 'node' },
});
