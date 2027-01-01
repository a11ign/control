/**
 * An `origin`, the control machine's checkout that follows it with its own `follow.ts`, and a worker's copy of control. The program origin carries is a
 * stand-in for `fleet-playbook.ts`: it says which commit's program ran and with what, and asks the control machine the real checkout step.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeSandbox } from "../checkout-follow/sandbox.fixture.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { onPlaneCommit, type Command, type OnPlane, type PlaneDeps } from "./run-at.ts";

const repoFile = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** `version` says whose program ran: it is changed by a merge along with the play. */
const standIn = (version: string): string => `
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { checkoutStepCommand, parseCheckoutAnswer } from ${JSON.stringify(repoFile("src/fleet-deploy-runs/checkout-step.ts"))};
const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith("--" + name + "="))?.slice(name.length + 3);
const head = (dir) => execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const planeAt = flag("plane-at");
const pin = flag("own-nvda-pin");
appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ version: "${version}", args, entry: process.argv[1], planeAt, tree: process.cwd(), pin: pin && JSON.parse(readFileSync(pin, "utf8")) }) + "\\n");
if (process.env.STAND_IN_WAITS) { process.on("SIGTERM", () => process.exit(143)); appendFileSync(process.env.STAND_IN_WAITS, "up"); await new Promise((done) => setTimeout(done, 30000)); }
if (process.env.STAND_IN_STATUS) process.exit(Number(process.env.STAND_IN_STATUS));
if (args.includes("--preflight") || !process.env.FAKE_CONTROL) process.exit(0);
const at = (text) => text.replaceAll("${CONTROL_PLANE_CHECKOUT_PATH}", process.env.FAKE_CONTROL);
const sent = checkoutStepCommand({ mode: "stay", command: "", expected: planeAt, holder: "stand-in", now: Date.now() });
const encoded = sent.split(" ").at(-1);
const local = Buffer.from(at(Buffer.from(encoded, "base64").toString())).toString("base64");
const answer = parseCheckoutAnswer(execFileSync("sh", ["-c", at(sent.replace(encoded, local))], { encoding: "utf8" }));
// A real run holds a claim while its play runs and ends it after; this one has none, so it ends its pass here, or the next follow waits two minutes for it.
writeFileSync(process.env.FAKE_CONTROL + "/runs/checkout-passed.json", "[]");
if (answer.action !== "same" || head(process.env.FAKE_CONTROL) !== planeAt) process.exit(72);
if (args.includes("--off")) {
  const records = JSON.parse(readFileSync(process.env.FAKE_TRIALS, "utf8"));
  writeFileSync(process.env.FAKE_TRIALS, JSON.stringify(records.filter((record) => !flag("limit").split(",").includes(record.box))));
}
`;

export type StandInRun = { entry: string; version: string; args: string[]; planeAt?: string; tree: string; pin?: { runId: string } };

export function planeSandbox(files: Record<string, string> = {}) {
  const sandbox = makeSandbox();
  const { root, origin, checkout, git, commit } = sandbox;
  const publish = (version: string, more: Record<string, string> = {}): string => {
    for (const dir of ["src/plane-commit", "ansible/files"]) mkdirSync(join(origin, dir), { recursive: true });
    return commit(origin, { "src/fleet-playbook.ts": standIn(version), "src/plane-commit/run-at.ts": "// held to --plane-at\n", "ansible/own-nvda.yml": `${version}\n`, ...more });
  };
  const follow = (): void => {
    sandbox.forgetFetch();
    const ran = sandbox.follow();
    if (ran.status !== 0) throw new Error(ran.stderr);
  };
  const first = publish("A", files);
  follow();
  const worker = join(root, "worker");
  git(root, "clone", "--quiet", origin, worker);
  mkdirSync(join(worker, "node_modules"));
  const log = join(root, "stand-in.log");
  const said: string[] = [];
  const env: Record<string, string> = { ...(sandbox.env as Record<string, string>), STAND_IN_LOG: log, FAKE_CONTROL: checkout, FAKE_TRIALS: join(root, "trials", "trials.json") };
  const deps: PlaneDeps = {
    root: worker, env, now: Date.now, say: (line) => said.push(line),
    remote: (command) => execFileSync("sh", ["-c", command.replaceAll(CONTROL_PLANE_CHECKOUT_PATH, checkout)], { encoding: "utf8" }),
    install: () => { throw new Error("nothing is installed where the lockfiles are equal"); },
  };
  return {
    ...sandbox, first, publish, follow, worker, env, deps,
    said: () => said.join(""),
    /** A pull request merged: origin moves, and the control machine follows it. */
    merge: (version: string, more: Record<string, string> = {}): string => {
      const sha = publish(version, more);
      follow();
      return sha;
    },
    runs: (): StandInRun[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as StandInRun) : []),
    worktrees: (): number => git(worker, "worktree", "list").split("\n").length,
    write: (path: string, text: string): void => writeFileSync(join(worker, path), text),
    on: (args: string[], over: Partial<Command> & { deps?: Partial<PlaneDeps> } = {}): Promise<OnPlane> =>
      onPlaneCommit({ entry: over.entry ?? "src/fleet-playbook.ts", args, again: over.again ?? true }, { ...deps, ...over.deps }),
  };
}
export type PlaneSandbox = ReturnType<typeof planeSandbox>;
