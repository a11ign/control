/**
 * THE COMPUTE SERVER'S PLAYBOOK ASKS THE SERVER FOR EVERY ATTEMPT, and fails where the answer is not the one it wants. The play's own two tasks are run by Ansible against a stand-in for `kubectl`,
 * which says what the server would: whether Kubernetes itself refuses these jobs is what the play finds out on the server.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const attempts = parse(readFileSync(join(ANSIBLE, "compute/files/foresay-attempts.yaml"), "utf8"), { merge: true }) as { name: string; job: object }[];
const RIGHTS: Record<string, string> = { "create jobs -n foresay": "yes", "create pods -n foresay": "no", "get secrets -n foresay": "no", "create jobs -n default": "no" };
const AS_FORESAY = ["--as=system:serviceaccount:foresay:driver", "--as-group=system:serviceaccounts", "--as-group=system:serviceaccounts:foresay", "--as-group=system:authenticated"];

/** What the stand-in answers: the verdict on each job by its place in the file (the text of a refusal, or nothing where the job is taken), and what foresay may do. */
type Server = { refusals: (string | null)[]; rights: Record<string, string> };
const BY_THE_POLICY = "ValidatingAdmissionPolicy 'foresay-copies' with binding 'foresay-copies' denied request";
const sound: Server = { refusals: attempts.map((_, index) => index === 0 ? null : BY_THE_POLICY), rights: RIGHTS };

const KUBECTL = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const words = process.argv.slice(2), at = (name) => new URL(name, import.meta.url);
appendFileSync(at("words"), JSON.stringify(words) + "\\n");
const { refusals, rights } = JSON.parse(readFileSync(at("server.json"), "utf8"));
const may = words.indexOf("can-i");
if (may >= 0) { const says = rights[words.slice(may + 1).filter((word) => !word.startsWith("--as")).join(" ")]; console.log(says); process.exit(says === "yes" ? 0 : 1); }
const refusal = refusals[existsSync(at("asked")) ? readFileSync(at("asked"), "utf8").trim().split("\\n").length : 0];
appendFileSync(at("asked"), JSON.stringify({ words, job: JSON.parse(readFileSync(0, "utf8")) }) + "\\n");
if (refusal) { console.error(refusal); process.exit(1); }
`;

/** Runs the play's two tasks against `server`: whether they passed, and the jobs that were asked for. */
function ask(server: Server) {
  const home = mkdtempSync(join(tmpdir(), "compute-server-attempts-"));
  try {
    cpSync(join(ANSIBLE, "compute"), join(home, "compute"), { recursive: true });
    writeFileSync(join(home, "kubectl.mjs"), KUBECTL);
    writeFileSync(join(home, "server.json"), JSON.stringify(server));
    const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8"));
    const tasks = play.tasks.filter(({ name }: { name: string }) => ["What foresay may do in the cluster", "The server takes a copy of Foresay, and refuses every job that asks for more"].includes(name));
    assert.equal(tasks.length, 2);
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: { kubectl: `${process.execPath} ${join(home, "kubectl.mjs")}`, as_foresay: play.vars["as_foresay"] }, tasks }], { version: "1.1" }));
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, ANSIBLE_HOME: join(home, ".ansible"), ANSIBLE_REMOTE_TEMP: join(home, ".ansible/tmp"), ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
    const asked = existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { words: string[]; job: object }) : [];
    const words = existsSync(join(home, "words")) ? readFileSync(join(home, "words"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : [];
    return { passed: ran.status === 0, asked, words, said: ran.stdout + ran.stderr };
  } finally {
    rmSync(home, { recursive: true });
  }
}

test("the play asks for every attempt as foresay, starts none, and passes where the server answers as it should", { skip }, () => {
  const { passed, asked, words: every, said } = ask(sound);
  assert.ok(passed, said);
  assert.deepEqual(every.slice(0, 4), Object.keys(RIGHTS).map((right) => ["auth", "can-i", ...right.split(" "), ...AS_FORESAY]));
  assert.deepEqual(asked.map(({ job }) => job), attempts.map(({ job }) => job));
  for (const { words } of asked) assert.deepEqual(words, ["create", "--dry-run=server", "-n", "foresay", "-f", "-", ...AS_FORESAY]);
});

const tooMuch = attempts.slice(1).map(({ name }) => name);
const WRONG_ANSWERS: Record<string, { server: Server; failed: string[] }> = {
  "takes one job that asks for too much": { server: { ...sound, refusals: sound.refusals.map((each, index) => index === attempts.length - 1 ? null : each) }, failed: tooMuch.slice(-1) },
  "refuses a copy of Foresay": { server: { ...sound, refusals: sound.refusals.map(() => BY_THE_POLICY) }, failed: ["a copy of Foresay"] },
  "refuses for another reason than the policy": { server: { ...sound, refusals: sound.refusals.map((each) => each && "error: the server could not find the requested resource") }, failed: tooMuch },
  "lets foresay read secrets": { server: { ...sound, rights: { ...RIGHTS, "get secrets -n foresay": "yes" } }, failed: ["get secrets -n foresay"] },
};
for (const [what, { server, failed }] of Object.entries(WRONG_ANSWERS)) test(`the play fails where the server ${what}, and names it`, { skip }, () => {
  const { passed, said } = ask(server);
  assert.equal(passed, false);
  assert.deepEqual([...said.matchAll(/^failed: \[localhost\] \(item=(.+?)\) =>/gm)].map(([, item]) => item), failed);
});
