import js from '@eslint/js';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

/** @type {import('eslint').Linter.Config[]} */
export default [
  js.configs.recommended,
  ...ts.configs.recommended,
  ...svelte.configs['flat/recommended'],
  prettier,
  ...svelte.configs['flat/prettier'],
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.worker, ...globals.node }
    }
  },
  {
    files: ['**/*.svelte'],
    languageOptions: { parserOptions: { parser: ts.parser } }
  },
  {
    rules: {
      // `_`-prefixed bindings are intentional placeholders (e.g. `{#each xs as _, i}`).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ],
      // Engine/UI use a few deliberate escape-hatch `any`s — surface, don't block.
      '@typescript-eslint/no-explicit-any': 'warn',
      // svelte-check owns a11y `svelte-ignore` comments; this rule's list lags behind it.
      'svelte/no-unused-svelte-ignore': 'off'
    }
  },
  {
    ignores: ['dist/', 'public/', 'reference/']
  }
];
