---
"@a11ign/control": minor
---

Every capture job reports the fleet's self-agreement (A11-668). A finished page job with two or more passes carries `selfAgreement` in its manifest: per channel and overall, with the causes of each difference. `fleet job status` prints it and `fleet job diff <id> [--page <url>]` shows the differing items side by side. A worker release proposed for `deploy-pins.json` needs a report at `docs/worker-agreement/<version>.json` (61 pages, 99.5% overall, 98% focusOrder), checked by `src/worker-release-gate.test.ts`.
