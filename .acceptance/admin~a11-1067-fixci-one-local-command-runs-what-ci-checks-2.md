`pnpm run check` runs what CI's `checks` and `suite` jobs run (A11-1067, step 2 of 2), and `ci.yml` calls it.

The block makes one throwaway copy of the branch, puts five failures back into it at once (the type error of #240, the lint of #241, a root test as in #239, `t.mock` of #243, and a test that only CI's runner fails), runs `pnpm run check --changed` and requires exit 1 with all five named. It then takes them out again and requires exit 0. The copy and its kept core are removed.

It needs this checkout's installed packages (linked into the copy) and the network (the core and the layers).

Acceptance:

```bash
bash scripts/check/put-back.sh
```
