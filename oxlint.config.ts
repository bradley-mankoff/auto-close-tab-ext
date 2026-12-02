import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    // Build output and coverage reports are generated, not written by hand.
    'dist/**',
    'coverage/**',
    // The Safari project is an Xcode project, and its built copy is generated.
    'safari-ext/**',
    // The anti-slop copy stays byte-identical to one pinned upstream commit. Linting it here
    // would mean fixing findings inside the copy, which a later sync must re-apply by hand.
    'tools/oxlint/anti-slop/**',
    // Agent and planning folders hold tool state and generated notes, not project code.
    '.agents/**',
    '.claude/**',
    '.pi/**',
    '.archon/**',
    '.beads/**',
    '.gitnexus/**',
  ],
  jsPlugins: [
    { name: 'anti-slop', specifier: './tools/oxlint/anti-slop/index.ts' },
  ],
  rules: {
    // The six anti-slop rules that Cloudflare's preset does not enable.
    'anti-slop/no-module-mocking': 'error',
    // Type guard functions are where storage values and messages get parsed, because the project has no schema library.
    'anti-slop/no-runtime-typeof': ['error', { allowInTypeGuards: true }],
    'anti-slop/no-shape-in-symbol-names': 'error',
    'anti-slop/no-unknown-parameters': 'error',
    'anti-slop/require-readable-spacing': 'error',
    'anti-slop/require-safety-comment-for-type-assertion': 'error',
    // Catch callbacks name their unknown parameter cause, the one name anti-slop/no-unknown-parameters allows.
    'unicorn/catch-error-name': ['error', { ignore: ['^cause$'] }],
  },
  overrides: [
    {
      // These are command-line tools that print their progress on purpose.
      files: ['scripts/**', 'scenarios/**', 'build.mjs'],
      rules: {
        'no-console': 'off',
      },
    },
    {
      // The callbacks passed to Playwright's page.evaluate run inside the extension's own pages, where these globals exist.
      files: ['scenarios/**', 'scripts/screenshot*.mjs'],
      globals: {
        browser: 'readonly',
        chrome: 'readonly',
      },
    },
    {
      // build.mjs bundles the extension as iife, which cannot hold top-level await, and a Manifest V3 service worker refuses it too.
      files: ['src/**'],
      rules: {
        'unicorn/prefer-top-level-await': 'off',
      },
    },
  ],
});
