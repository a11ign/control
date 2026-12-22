# The pinned build of our NVDA moves to the one that sends the queued strings (A11-814, pass 2 of step 8)

`ansible/files/own-nvda.json` names run 51164134896 (commit `562b2a9`) in place of run 51092998004. The worker from v0.27.1 on refuses the older build as
`own-nvda-build-outdated`, because its add-on sends no `strings`. Both sha256 values were computed from that run's downloaded artifact. Nothing on the fleet changes
until `own-nvda.yml` is run.

Acceptance:

```bash
node --test src/own-nvda-play.test.ts
node -e 'const p=require("./ansible/files/own-nvda.json"); if(p.runId!==51164134896||!p.commit.startsWith("562b2a9")) process.exit(1)'
```
