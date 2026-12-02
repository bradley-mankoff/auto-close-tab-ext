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
    'anti-slop/no-runtime-typeof': 'error',
    'anti-slop/no-shape-in-symbol-names': 'error',
    'anti-slop/no-unknown-parameters': 'error',
    'anti-slop/require-readable-spacing': 'error',
    'anti-slop/require-safety-comment-for-type-assertion': 'error',
  },
});
