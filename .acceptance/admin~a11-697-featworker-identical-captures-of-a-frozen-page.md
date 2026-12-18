A11-697 step 2 of 2: the worker release gate's dev-set job asks for frozen-page mode.

Acceptance:

```bash
cd control && node -e 'const b=JSON.parse(require("fs").readFileSync("docs/worker-agreement/frozen-page.body.json","utf8"));if(!b.frozenPage||typeof b.frozenPage!=="object")process.exit(1)' && grep -q -- '--body-json docs/worker-agreement/frozen-page.body.json' docs/worker-agreement/README.md
```

Documentation only: `--body-json` already merges any field into the worker's `/capture` body (`src/fleet-jobs/cli.ts`).
