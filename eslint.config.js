import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/coverage/',
    '**/playwright-report/',
    '**/test-results/',
    'docs/',
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: [
      'apps/editor/**/*.{ts,tsx}',
      'packages/{renderer,canvas-runtime,ui-kit}/**/*.{ts,tsx}',
    ],
    extends: [reactHooks.configs.flat['recommended-latest']],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.{js,mjs,ts}', 'apps/editor/*.config.ts'],
    ignores: ['apps/editor/src/**', 'packages/{renderer,canvas-runtime,ui-kit}/src/**'],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
