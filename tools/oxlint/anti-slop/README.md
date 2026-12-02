# Vendored anti-slop rules

These files are copied from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at commit `63dbb09f73438e550a6991dc6d778f979ffbf183`, which was committed on 2026-11-20. They were copied by hand on 2026-12-02 from a clone of that commit.

Only the rules that `@cloudflare/oxlint-config` 0.2.0 does not enable were copied. They are `no-module-mocking`, `no-runtime-typeof`, `no-shape-in-symbol-names`, `no-unknown-parameters`, `require-readable-spacing`, and `require-safety-comment-for-type-assertion`. The other anti-slop rules come from the preset, and the Effect rules are not copied because this project does not use Effect.

The rules are copied with their helpers in `shared/`, and `require-readable-spacing` also needs `vendor/eslint-stylistic/`, which has its own `LICENSE` and `UPSTREAM.md`. The rule tests are not copied. `LICENSE` is anti-slop's MIT license.

`oxlint.config.ts` at the repo root registers `index.ts` as the `anti-slop` plugin.
