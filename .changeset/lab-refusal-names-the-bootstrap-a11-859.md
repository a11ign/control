---
"@a11ign/control": patch
---

The lab's refusal of a missing or old `packages/lab` now says to run screenreader-fleet's `bootstrap-control-plane.sh`. It named `pnpm install` and `scripts/lay-layer.ts`, and neither lays it any more. `ansible/README.md`'s commands start from a checkout of this repository, not from `packages/control` in the core.
