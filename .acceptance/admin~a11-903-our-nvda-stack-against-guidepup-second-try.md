# The pinned build of our NVDA moves to the one whose add-on reports NVDA's mode (A11-903, step 3 of 4)

`ansible/files/own-nvda.json` names run 51221135139 (commit `3611bdd`, the merged head of nvda-speech-stream #14) in place of run 51164134896. The add-on of the older
build sends no `mode`, which the worker of screenreader-worker #202 checks before it reads. `deploy-pins.json` does not change. Nothing on the fleet changes until
`own-nvda.yml` is run.

The block downloads the named run's artifact and compares both hashes with the pin, so it fails for a wrong run, commit or hash. It needs `gh` and about 110 MB.

Acceptance:

```bash
set -euo pipefail
node -e 'const p=require("./ansible/files/own-nvda.json"); if(p.runId!==51221135139||p.commit!=="3611bdd280ffdd08e48993ec80f2049c1750ca4a") process.exit(1)'
test "$(gh api repos/a11ign/nvda-speech-stream/actions/runs/51221135139 --jq '.head_sha + " " + .conclusion')" = "3611bdd280ffdd08e48993ec80f2049c1750ca4a success"
dir=$(mktemp -d)
trap 'rm -rf "${dir:?}"' EXIT
gh run download 51221135139 --repo a11ign/nvda-speech-stream --name nvda-2026.3.2-a11ign --dir "${dir:?}"
node -e 'const p=require("./ansible/files/own-nvda.json"),{createHash}=require("node:crypto"),{readFileSync}=require("node:fs"); for (const [file,hash] of [[p.archive,p.archiveSha256],[p.fileList,p.fileListSha256]]) if (createHash("sha256").update(readFileSync(process.argv[1]+"/"+file)).digest("hex")!==hash) process.exit(1)' "${dir:?}"
node --test src/own-nvda-play.test.ts
ansible-playbook -i ansible/inventory.example.yml --syntax-check ansible/own-nvda.yml
```
