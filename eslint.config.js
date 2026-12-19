// ESLint (flat config). Lints the TypeScript packages, their tests and the build tooling. The pilot modules in demo/
// are not linted until they move into packages/ (the generated demo/*.js outputs are excluded too).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * HTML string sinks (security review F9, issue #74): text that reaches them is parsed as markup, so a status line, a layer
 * name or a peer's message could become an element or a script. Build elements with DOM methods and textContent instead.
 * The packages are linted for them; the pilot modules in demo/ are scanned by packages/app/test/html-sinks.test.ts.
 */
const HTML_SINKS = ['innerHTML', 'outerHTML', 'insertAdjacentHTML'];
const SINK_MESSAGE = 'HTML string sink: build elements with DOM methods and textContent (security review F9, #74).';
const SINK_NAME = `/^(${HTML_SINKS.join('|')})$/`;
/** What no-restricted-properties misses: a sink named in a string or an object key, and write() on any document. */
const SINK_SYNTAX = [
  `Literal[value=${SINK_NAME}]`, // Reflect.set(el, 'innerHTML', s)
  `Property > Identifier.key[name=${SINK_NAME}]`, // Object.assign(el, { innerHTML: s })
  "MemberExpression[property.name='writeln']",
  "MemberExpression[property.name='write'][object.name=/[dD]oc/]", // doc.write(s), iframeDoc.write(s)
  "MemberExpression[property.name='write'][object.property.name=/[dD]oc/]", // window.document.write(s), f.contentDocument.write(s)
  'MemberExpression[computed=true][property.value=/^write(ln)?$/]', // x['write'](s)
];

export default tseslint.config(
  {
    ignores: ['demo/**', 'build/**', 'node_modules/**', 'src/**', 'tests/**', 'weights/**', 'bank-manifests/**', 'scripts/model_gates/**'],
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
  {
    files: ['packages/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...HTML_SINKS.map((property) => ({ property, message: SINK_MESSAGE })),
        ...['write', 'writeln'].map((property) => ({ object: 'document', property, message: SINK_MESSAGE })),
      ],
      'no-restricted-syntax': ['error', ...SINK_SYNTAX.map((selector) => ({ selector, message: SINK_MESSAGE }))],
    },
  },
);
