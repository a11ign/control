A11-670 (https://linear.app/a11ign/issue/A11-670/docsadr-the-owner-may-move-worker-code-pins-under-the-self-agreement). Docs only: ADR 0001 gets a dated amendment letting the owner move the worker-code pins under a four-part gate; Windows, Edge, NVDA and Node stay the chairman's. CLAUDE.md, README.md and ansible/README.md stop saying only a person moves pins.

Acceptance:

```bash
set -euo pipefail
adr=docs/adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md
grep -q '^## Amendment 2026-12-17 (A11-670)' $adr
grep -q '99.5% overall' $adr && grep -q '98% on the Tab walk' $adr
grep -q 'fleet lease list' $adr && grep -q 'fleet job list' $adr && grep -q 'fleet:patch -- --apply' $adr
grep -q 'is the box.s runtime' $adr && grep -q '`windows`' $adr && grep -q '`edge`' $adr && grep -q '`nvda`' $adr
grep -q 'only when `nvda.version` stays the same' $adr
# nothing else in the ADR changed: no line removed
test "$(git diff origin/main -- $adr | grep -c '^-[^-]')" = 0
# only the four docs and this file
test "$(git diff --name-only origin/main | grep -v '^.acceptance/' | LC_ALL=C sort | tr '\n' ' ')" = "CLAUDE.md README.md ansible/README.md $adr "
grep -q 'owner may edit the worker-code pins' CLAUDE.md
grep -q 'owner for the worker-code pins only' README.md
grep -q 'owner for the worker-code pins only' ansible/README.md
```

Closes A11-670
