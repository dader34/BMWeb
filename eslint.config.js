// Flat ESLint config. Renderer scripts share one global scope, so `no-undef` is off there.

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'dist-web/**',
      'data/**',
      'vendor/**',
      'app/renderer/vendor/**',
      // Generated.
      'app/renderer/bundle.js',
      'app/renderer/core/generated/**',
      'app/renderer/data/**',
    ],
  },

  // The browser renderer: script scope, browser globals.
  {
    files: ['app/renderer/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        // Build-time and host globals.
        fflate: 'readonly',
        fzstd: 'readonly',
        bmwebPacks: 'readonly',
        bmweb: 'readonly',
        module: 'writable',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-undef': 'off',
      'no-unused-vars': [
        'error',
        { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-unreachable': 'error',
      'no-self-assign': 'error',
      'no-cond-assign': ['error', 'except-parens'],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-fallthrough': 'error',
      'no-redeclare': 'error',
      'valid-typeof': 'error',
      'use-isnan': 'error',
      'no-useless-assignment': 'error',
      'no-regex-spaces': 'warn',
    },
  },

  // Renderer ES modules: real imports, so `no-undef` stays on.
  {
    files: ['app/renderer/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: { ...js.configs.recommended.rules },
  },

  // Node tooling.
  {
    files: ['tools/**/*.js', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': [
        'error',
        { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-assignment': 'error',
      'no-regex-spaces': 'warn',
    },
  },

  // Verify harnesses run renderer code in a VM, mixing globals.
  {
    files: ['tools/verify/**/*.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: { 'no-undef': 'off' },
  },

  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { sourceType: 'module' },
  },

  // bmweb-cli build scripts; its TypeScript is checked by tsc.
  {
    files: ['cli/scripts/**/*.mjs'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node } },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': [
        'warn',
        { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },

  // The beta collector (a Cloudflare Worker).
  {
    files: ['tools/beta/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.serviceworker, ...globals.browser },
    },
  },
];
