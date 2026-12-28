#!/usr/bin/env bash
# THE FAILURES PUT BACK (A11-1067): in one throwaway copy of HEAD, each of them must be caught by `pnpm run check --changed`, and the copy without
# them must pass. Run from the checkout's root. The copy's `origin/main` is its own HEAD, so the faults are the only change.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
export XDG_CACHE_HOME="$work/cache"

git clone --quiet --no-local "$root" "$work/copy"
cd "$work/copy"
git update-ref refs/remotes/origin/main HEAD
ln -s "$root/node_modules" node_modules

# 1. #240: a type error only CI's tsc over src/ sees (TS7053).
cat > src/put-back-types.test.ts <<'EOF'
import { test } from "node:test";

const table = { one: 1 };

test("put back: a string-indexed object literal", () => {
  const key: string = "one";
  void table[key];
});
EOF
# 2. #241: the core's `max-params` and `complexity`.
{
  printf 'export function putBackLint(a: number, b: number, c: number, d: number, e: number): number {\n'
  for n in $(seq 1 16); do printf '  if (a === %s) return b + c + d + e;\n' "$n"; done
  printf '  return 0;\n}\n'
} > src/put-back-lint.ts
# 3. #239: one more folder in the laid file list, without the test's list.
sed -i 's/^export const LAID = \[/export const LAID = ["docs", /' scripts/check/core.ts
grep -q '^export const LAID = \["docs", ' scripts/check/core.ts
# 4. #243: a member the shim does not have.
cat > src/put-back-mock.test.ts <<'EOF'
import { test } from "node:test";

test("put back: t.mock", (t) => {
  t.mock.method(console, "log");
});
EOF
# 5. #243 again: passes under `node --test`, types and lint accept it, and CI's runner fails it.
cat > src/put-back-shim.test.ts <<'EOF'
import assert from "node:assert/strict";
import { mock, test } from "node:test";

test("put back: a spy's call read as node:test records it", () => {
  const spy = mock.fn((value: number) => value);
  spy(1);
  assert.deepEqual((spy.mock.calls[0] as unknown as { arguments: number[] }).arguments, [1]);
});
EOF

log="$work/faults.log"
status=0
node scripts/check/cli.ts --changed > "$log" 2>&1 || status=$?
cat "$log"

expect() { grep -q -E -- "$1" "$log" || { echo "NOT CAUGHT: $2"; exit 1; }; }
[ "$status" = 1 ] || { echo "expected exit 1, got $status"; exit 1; }
expect 'put-back-types\.test\.ts.*TS7053' "1, the type error"
expect '^FAILED [0-9]+s types' "1, the types stage"
expect 'max-params' "2, max-params"
expect 'has a complexity of' "2, complexity"
expect '^FAILED [0-9]+s lint' "2, the lint stage"
expect 'the core is laid with the root.s files' "3, the root's test"
expect '^FAILED [0-9]+s root tests' "3, the root tests stage"
expect "node:test's .t\.mock. is not in the shim" "4, t.mock"
expect 'put back: a spy.s call read as node:test records it' "5, the changed test file"
expect '^FAILED [0-9]+s changed test files' "5, the changed test files stage"
echo "all five were caught"

git checkout --quiet -- scripts/check/core.ts
rm src/put-back-types.test.ts src/put-back-lint.ts src/put-back-mock.test.ts src/put-back-shim.test.ts
node scripts/check/cli.ts --changed
echo "and without them the check passes"
