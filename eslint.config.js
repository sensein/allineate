// ESLint (flat config). Lints the TypeScript packages, their tests and the build tooling. The pilot modules in demo/
// are not linted until they move into packages/ (the generated demo/*.js outputs are excluded too); the archive in pilot/ is not linted.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['demo/**', 'build/**', 'node_modules/**', 'src/**', 'tests/**', 'pilot/**', 'bank-manifests/**', 'scripts/model_gates/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,mjs,js}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { console: 'readonly', process: 'readonly', URL: 'readonly', structuredClone: 'readonly' },
    },
    rules: {
      'max-len': ['error', { code: 160, ignoreUrls: true, ignoreStrings: false, ignoreTemplateLiterals: false }],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
);
