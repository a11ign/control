/**
 * THE CHECKOUT STEP (A11-1094, ADR 0006): every run starts from the one checkout on the control machine, and it is never changed under a running play in a
 * file that play reads. Moving it, and installing its packages, is one remote step under one short lock:
 *
 * ```
 * no other play runs, no other claim has passed this step  -> move (or install) as before
 * another does, and the checkout is on the asked commit     -> carry on
 * another does, and no file a play reads differs            -> leave the checkout where it is, and say so
 * another does, and one differs                             -> `differ`: the caller waits or refuses
 * ```
 *
 * A run held to the control machine's own commit (`stay`, A11-1154) never moves it: `same` or `kept` as above, else `moved-on`.
 *
 * A run has passed the step once it is named in `checkout-passed.json`: its play may not have started yet. It counts while its claim is open in the
 * fleet lock, or, for a play that claims nothing, for two minutes.
 *
 * The follower (`checkout-follow/follow.ts`) takes the same lock and reads the same records, and takes the checkout back from a branch this step put it on (A11-1246).
 */
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { FLEET_LOCK_PATH } from "../fleet-lock.ts";
import { PLAYS_THAT_HOLD_THE_CHECKOUT, BOX_DEPLOY_UNITS } from "../checkout-follow/plays.ts";
import { DEPLOYED_FILE, PASSED_FILE, STEP_LOCK_FILE } from "../checkout-follow/shared-checkout.ts";

/**
 * WHAT A PLAY, OR THIS COMMAND ON THE CONTROL MACHINE, READS FROM THE CHECKOUT: the playbooks, what they are installed from, and every module run there
 * with all it imports. `checkout-step.test.ts` works the list out again from the playbooks and the imports, so a new file cannot be missed.
 */
export const PLAY_READ_PATHS = [
  "ansible", "deploy-pins.json", "layers.json", "package.json", "pnpm-lock.yaml",
  "src/checkout-converge.ts",
  "src/control-plane-checkout.ts",
  "src/control-plane-host.ts",
  "src/deploy-read-back.ts",
  "src/fleet-asleep/asleep.ts",
  "src/fleet-asleep/wake-failed.ts",
  "src/fleet-deploy-runs/trial-records.ts",
  "src/fleet-jobs/paths.ts",
  "src/fleet-jobs/trial-recap.ts",
  "src/fleet-jobs/trial.ts",
  "src/fleet-leases/booking.ts",
  "src/fleet-leases/deploy-lease.ts",
  "src/fleet-leases/file-lock.ts",
  "src/fleet-leases/grant.ts",
  "src/fleet-leases/ledger.ts",
  "src/fleet-leases/paths.ts",
  "src/fleet-leases/types.ts",
  "src/fleet-parked.ts",
  "src/fleet-trials.ts",
  "src/layer-checkouts.ts",
  "src/layer-pins.ts",
  "src/worker-fleet-carried.ts",
];

/** How long a run without a claim counts after it passed the step: the time it takes to start its unit. */
const UNCLAIMED_PASS_MS = 120_000;

const PASSED_PATH = `${CONTROL_PLANE_CHECKOUT_PATH}/${PASSED_FILE}`;
const DEPLOYED_PATH = `${CONTROL_PLANE_CHECKOUT_PATH}/${DEPLOYED_FILE}`;
const STEP_LOCK_PATH = `${CONTROL_PLANE_CHECKOUT_PATH}/${STEP_LOCK_FILE}`;

const SCRIPT = [
  'const fs = require("fs"); const cp = require("child_process");',
  'const want = JSON.parse(Buffer.from(process.argv[1], "base64").toString());',
  'const out = (answer) => { console.log(JSON.stringify(answer)); process.exit(0); };',
  'const git = (...args) => cp.execFileSync("git", ["-C", ...args], { encoding: "utf8" }).trim();',
  // What the move prints goes to stderr, so that stdout holds the answer alone.
  'const shell = (command, failed) => { const done = cp.spawnSync("sh", ["-c", command], { stdio: ["ignore", 2, 2] }); if (done.status !== 0) { failed(); process.exit(done.status || 1); } };',
  'const read = (path) => { try { return JSON.parse(fs.readFileSync(path, "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };',
  'const plays = cp.execFileSync("systemctl", ["list-units", "--no-legend", "--plain", "--state=running,activating,deactivating,reloading", ...want.units], { encoding: "utf8" })',
  '  .split("\\n").map((l) => l.trim().split(" ")[0]).filter(Boolean);',
  // A lock file that cannot be read is not evidence that no claim is open: `read` throws, and nothing is moved.
  'const lock = read(want.lockFile); const claims = lock ? lock.claims || [lock] : [];',
  'const open = claims.filter((c) => c.expiresAt > want.now && c.endedAt === undefined).map((c) => c.holder);',
  'const still = (entry) => (entry.until === undefined ? open.includes(entry.holder) : entry.until > want.now);',
  'const passed = (read(want.passedFile) || []).filter((entry) => entry.holder !== want.holder && still(entry));',
  'const others = passed.map((entry) => entry.holder);',
  'const busy = plays.length > 0 || others.length > 0;',
  'const mine = open.includes(want.holder) ? { holder: want.holder } : { holder: want.holder, until: want.now + want.unclaimedMs };',
  'const pass = (action, head) => { if (action !== "installed") { fs.writeFileSync(want.passedFile + ".tmp", JSON.stringify([...passed, mine]));',
  '  fs.renameSync(want.passedFile + ".tmp", want.passedFile); } out({ action, head }); };',
  // Only a layer that is a clone is moved by `command`. A published one is under `node_modules/` and a laid one has no history: neither changes here.
  'const layersDiffer = () => want.layers.filter((layer) => fs.existsSync(`${want.checkout}/${layer.path}/.git`)',
  '  && git(`${want.checkout}/${layer.path}`, "rev-parse", "HEAD") !== layer.sha).map((layer) => layer.path);',
  'const changed = (from) => git(want.checkout, "diff", "--name-only", from, want.expected, "--", ...want.paths).split("\\n").filter(Boolean).concat(layersDiffer());',
  'if (want.mode === "stay") {',
  '  const at = git(want.checkout, "rev-parse", "HEAD");',
  '  if (at === want.expected && layersDiffer().length === 0) pass("same", at);',
  '  const files = changed(at);',
  '  if (files.length === 0) pass("kept", at);',
  '  out({ action: "moved-on", head: at, files }); }',
  // Written before the move, so that a move cut short is recorded too. The follower takes back only what is recorded here (A11-1246).
  'const write = (record) => { fs.writeFileSync(want.deployedFile + ".tmp", JSON.stringify(record)); fs.renameSync(want.deployedFile + ".tmp", want.deployedFile); };',
  // A move that fails can leave the checkout on an earlier deploy's commit (`git checkout` of a stale local branch, then no fast-forward): that record is put back.
  // As for the lock and the passed file, a record that cannot be read stops the step: it may be the only evidence of what a deploy left there.
  'const record = () => { const before = read(want.deployedFile); write({ commit: want.expected });',
  '  return () => { const onIt = cp.spawnSync("git", ["-C", want.checkout, "merge-base", "--is-ancestor", "HEAD", want.expected]).status === 0; if (before && !onIt) write(before); }; };',
  'if (!busy) { shell(want.command, want.mode === "move" ? record() : () => {}); pass(want.mode === "install" ? "installed" : "moved", git(want.checkout, "rev-parse", "HEAD")); }',
  'if (want.mode === "install") out({ action: "differ", plays: plays.concat(others), files: ["node_modules, which lags pnpm-lock.yaml"] });',
  'const head = git(want.checkout, "rev-parse", "HEAD");',
  'if (head === want.expected && layersDiffer().length === 0) pass("same", head);',
  'git(want.checkout, "fetch", "--quiet", "--all");',
  'const files = changed(head);',
  'if (files.length === 0) pass("kept", head);',
  'out({ action: "differ", head, plays: plays.concat(others), files });',
].join(" ");

export type CheckoutAnswer =
  /** `head` is where the checkout is left: the asked commit, or for `kept` the one it was on. */
  | { action: "moved" | "same" | "kept" | "installed"; head: string }
  /** Nothing was moved or installed: these play, and these files would change under them. */
  | { action: "differ"; head?: string; plays: string[]; files: string[] }
  /** `stay` only: the checkout is on `head`, where these files differ from the commit the run is of. */
  | { action: "moved-on"; head: string; files: string[] };

export type CheckoutRequest = {
  /** `move` runs `command` to put the checkout on `expected`; `install` runs it only when nothing else does; `stay` runs nothing. */
  mode: "move" | "install" | "stay";
  command: string; expected: string; holder: string; now: number;
  /** The separate layers' checkouts beside it, each with the commit it is to be on. */
  layers?: { path: string; sha: string }[];
};

export function checkoutStepCommand(request: CheckoutRequest, paths: string[] = PLAY_READ_PATHS): string {
  const full = { ...request, layers: request.layers ?? [], paths, unclaimedMs: UNCLAIMED_PASS_MS, checkout: CONTROL_PLANE_CHECKOUT_PATH, lockFile: FLEET_LOCK_PATH, passedFile: PASSED_PATH, deployedFile: DEPLOYED_PATH,
    units: [...PLAYS_THAT_HOLD_THE_CHECKOUT.map((name) => `a11y-fleet-${name}.service`), BOX_DEPLOY_UNITS] };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64");
  return `mkdir -p '${CONTROL_PLANE_CHECKOUT_PATH}/runs' && flock '${STEP_LOCK_PATH}' node -e '${SCRIPT}' ${encoded}`;
}

export function parseCheckoutAnswer(text: string): CheckoutAnswer {
  const line = text.trim().split("\n").at(-1) ?? "";
  try {
    const answer = JSON.parse(line) as CheckoutAnswer;
    if (typeof answer.action === "string") return answer;
  } catch { /* said below */ }
  throw new Error(`the checkout step on the control machine did not answer: ${JSON.stringify(text.slice(-200))}`);
}

/** Ends the command with `MOVED_ON_STATUS` when the checkout differs from `commit` in a file a play reads: the guarded start's own reading (A11-1154). */
export const stillOnCommitCheck = (commit: string, status: number): string =>
  `git -C ${CONTROL_PLANE_CHECKOUT_PATH} diff --quiet HEAD ${commit} -- ${PLAY_READ_PATHS.join(" ")} || exit ${status}; `;

export const differMessage = ({ plays, files }: { plays: string[]; files: string[] }): string =>
  `the checkout on the control machine is read by ${plays.join(", ")}, and moving it would change ${files.join(", ")} under it`;
