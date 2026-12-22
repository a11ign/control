// @ts-check
/**
 * DOES THIS HOST HOLD THE LAB'S CODE? Asked before a lab job plays a lab script (#3833, follow-up of #3505).
 *
 * `packages/lab` is not tracked by the core and not cloned by a guest: screenreader-fleet's `bootstrap-control-plane.sh` lays
 * `src/` and what `lays` names at the tag `deploy-pins.json`'s `lab` declares, plus `.layer-ref` and no `.git`. **A host that PULLS
 * and is not laid again holds no lab code, or the old one**, and a job that names `packages/lab/scripts/...` then dies in the unit
 * with `Cannot find module`, after the dispatch, the wake and the lock. Nothing in `tasks/run-job.yml` or `pnpm install` lays it,
 * so nothing else on the host says so.
 *
 * It runs ON THE LAB, from `tasks/run-job.yml`, and not in `lab-job.ts`'s `run()`: `run()` executes on the control plane or a laptop,
 * and the control plane's checkout never installs (ADR 0012), so a check there would refuse every dispatch and say nothing about the host
 * that runs the job. One predicate, two readers: the play runs this file as a command (`node packages/control/src/lab-laid-copy.ts`),
 * and the test imports `labLaidCopyRefusal`.
 *
 * Judged: the directory exists, is the LAID shape (`.layer-ref` beside `src/`, no `.git`: a clone holds the layer repository's own layout,
 * which nothing here imports), holds everything `lays` names, and was laid at the tag `pinned.lab` declares NOW (a pull that moved the
 * pin and no install behind it leaves the old tree, which runs and answers for the wrong code). Imports only `node:` modules
 * (`control-has-no-dependencies.test.ts`).
 *
 * THE TAG IS CONTROL'S OWN DECLARATION (ADR 0045 rule 3, #5085), and the bootstrap lays at it. A pin that moves leaves every lab
 * job refused here, naming both tags, until the host is laid again: loud, and before the dispatch.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readDeployPins, type LabPin } from "./layer-pins.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const LAYER = "lab";
const REF_FILE = ".layer-ref";
const REFUSED = 4;

/** @returns {string | null} what is wrong, in the words a person dispatching a job needs, or `null` when the lab's code is laid at its pin */
export function labLaidCopyRefusal({ lab, root }: { lab: LabPin | undefined; root: string; }): string | null {
  if (lab?.tag === undefined) return `deploy-pins.json declares no \`${LAYER}\` with a tag: there is no lab code to look for`;
  const { path, tag, lays = ["src"] } = lab;
  const dir = join(root, path);
  const layAgain = `run \`src/provisioning/bootstrap-control-plane.sh\` from screenreader-fleet's \`main\` (v0.16.5 or later, not the laid copy under packages/worker-fleet) on this host with A11Y_ROLE=lab and A11Y_REPO_PATH=${root}`;
  // The bootstrap replaces only a tree it laid, and refuses anything else by name.
  const moveAwayAndLay = `move ${path} away, then ${layAgain}`;
  if (!existsSync(dir)) return `this host holds NO lab code: ${path} does not exist (pulled and not laid?): ${layAgain}`;
  if (existsSync(join(dir, ".git"))) return `${path} is a clone, not a laid copy (no \`.git\`): ${moveAwayAndLay}`;
  const refFile = join(dir, REF_FILE);
  if (!existsSync(refFile)) return `${path} has no ${REF_FILE}, so it is not laid at any tag: ${moveAwayAndLay}`;
  const missing = lays.filter((name) => !existsSync(join(dir, name)));
  if (missing.length) return `${path} is laid but holds no ${missing.join(", ")}: ${layAgain}`;
  const laid = readFileSync(refFile, "utf8").trim();
  if (laid !== tag) return `${path} is laid at ${laid}, and deploy-pins.json pins ${tag} (the pin moved and this host was not laid again): ${layAgain}`;
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const refusal = labLaidCopyRefusal({ lab: readDeployPins().lab, root: REPO_ROOT });
  if (refusal === null) process.exit(0);
  process.stderr.write(`lab-laid-copy: REFUSING: ${refusal}\n`);
  process.exit(REFUSED);
}
