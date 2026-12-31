/**
 * WHAT A KEY OF ANOTHER COMPUTER MAY DO ON THE COMPUTE SERVER: hand in a pass of Foresay, ask after it and fetch what it found, and nothing else. The gate is run as sshd runs it, with what the key asked
 * for in SSH_ORIGINAL_COMMAND, over a home of the test's; a stand-in for `systemd-run` runs what it is given in the foreground, and one for `foresay-loop` says what it was given and leaves a result.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";
import { sandboxGitEnv } from "./git-safe-env.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const GATE = join(ANSIBLE, "compute/files/foresay-gate.py");
const OUT = ".local/share/a11ign/dev-loop/out";

type Answer = { status: number | null; said: string; bytes: Buffer; refused: string };
type Server = { home: string; ask: (asked: string) => Answer; main: string; branch: string; fork: string };

function inAFolder(look: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "foresay-gate-"));
  try { look(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

/** A server with Foresay's repository on it, one commit on main, one on a branch and one on no branch, as a fork's is. */
const onAServer = (look: (server: Server) => void) => inAFolder((home) => {
  const git = (folder: string, ...words: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: join(home, folder), encoding: "utf8", env: sandboxGitEnv() }).trim();
  for (const folder of ["bin", "origin"]) mkdirSync(join(home, folder));
  git("origin", "init", "-q", "-b", "main");
  const commit = (text: string) => { writeFileSync(join(home, "origin/version"), `${text}\n`); git("origin", "add", "."); git("origin", "commit", "-qm", text); return git("origin", "rev-parse", "HEAD"); };
  mkdirSync(join(home, "origin/set"));
  writeFileSync(join(home, "origin/set/captures"), "the repository's\n");
  writeFileSync(join(home, "origin/set/host-records.json"), "{}");
  const main = commit("main");
  execFileSync("git", ["clone", "-q", join(home, "origin"), join(home, "repo")], { env: sandboxGitEnv() });
  git("origin", "checkout", "-qb", "work");
  const branch = commit("branch");
  git("origin", "checkout", "-q", "--detach", "main");
  const fork = commit("fork");
  git("repo", "fetch", "-q", join(home, "origin"), fork);
  const standIn = (name: string, does: string) => writeFileSync(join(home, "bin", name), `#!/bin/sh\n${does}\n`, { mode: 0o755 });
  standIn("systemd-run", 'echo "$@" >> "$HOME/units"\nwhile [ "$1" != -- ]; do case $1 in --setenv=*) export "${1#--setenv=}";; esac; shift; done\nshift\nexec "$@"');
  standIn("foresay-loop", 'printf "[%s] " "$@"; echo; cat "$FORESAY_REPO/version"; echo "$COPY_LIMIT_MIB MiB a copy"; mkdir -p "$1"; echo found > "$1/result"; [ ! -f "$HOME/fails" ]');
  const ask = (asked: string) => {
    const { status, stdout, stderr } = spawnSync("python3", [GATE], { env: { ...sandboxGitEnv(), HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}`, SSH_ORIGINAL_COMMAND: asked } });
    return { status, said: stdout.toString(), bytes: stdout, refused: stderr.toString() };
  };
  look({ home, ask, main, branch, fork });
});

test("a pass is run at its commit, asked after, and its result fetched", () => onAServer(({ home, ask, branch }) => {
  assert.deepEqual(JSON.parse(ask(`submit one ${branch} --full "a named reason"`).said), { pass: "one", state: "done", exit: 0 });
  assert.equal(ask("log one").said, `[${home}/${OUT}/one] [--full] [a named reason] [--pass] [one] [--primary-only] [--record] [--wait] [14400] \nbranch\n3072 MiB a copy\n`);
  assert.match(readFileSync(join(home, "units"), "utf8"), /--unit=foresay-pass-one /);
  const unpacked = join(home, "unpacked");
  mkdirSync(unpacked);
  execFileSync("tar", ["-xzf", "-", "-C", unpacked], { input: ask("fetch one").bytes });
  assert.equal(readFileSync(join(unpacked, "one/result"), "utf8"), "found\n");
}));

test("a pass of some pages is read beside an earlier one, and one that fails says so", () => onAServer(({ home, ask, main }) => {
  ask(`submit one ${main} --full why`);
  writeFileSync(join(home, "fails"), "");
  assert.deepEqual(JSON.parse(ask(`submit two ${main} --only 18100,18527 --before one`).said), { pass: "two", state: "failed", exit: 1 });
  assert.match(ask("log two").said, new RegExp(`\\[--only\\] \\[18100,18527\\] \\[--before\\] \\[${home}/${OUT}/one\\] `));
  assert.deepEqual(ask("status").said.trim().split("\n").map((line) => JSON.parse(line).state), ["done", "failed"]);
  mkdirSync(join(home, "runs/three"));
  assert.equal(JSON.parse(ask("status three").said).state, "under way");
}));

test("a pass is scored against the captures the owner has put on the server, and by the repository's own where there are none", () => onAServer(({ home, ask, main }) => {
  writeFileSync(join(home, "bin/foresay-loop"), '#!/bin/sh\ncd "$FORESAY_REPO/set" && cat captures && ls\n', { mode: 0o755 });
  ask(`submit before ${main} --full why`);
  assert.equal(ask("log before").said, "the repository's\ncaptures\nhost-records.json\n");
  mkdirSync(join(home, "new/set"), { recursive: true });
  writeFileSync(join(home, "new/set/captures"), "the owner's\n");
  execFileSync("tar", ["-czf", join(home, "fleet-records.tar.gz"), "-C", join(home, "new"), "set/captures"]);
  ask(`submit after ${main} --full why`);
  assert.equal(ask("log after").said, "the owner's\ncaptures\n");
}));

test("what is no pass of a commit of the repository is refused, and nothing is started", () => onAServer(({ home, ask, main, fork }) => {
  const refusals: Record<string, RegExp> = {
    "": /say one of/, "bash -i": /say one of/, "status; id": /say one of/,
    [`submit one ${fork} --full why`]: /in no branch/, [`submit one ${"0".repeat(40)} --full why`]: /in no branch/, "submit one main --full why": /40 characters/,
    [`submit ../one ${main} --full why`]: /no name of a pass/, [`submit one ${main} --score-only /etc x`]: /say --full/, [`submit one ${main} --only $(id) --before one`]: /say --full/,
    [`submit one ${main} --full why --tickets /etc/passwd`]: /say --full/, [`submit one ${main} --only 18100 --before one`]: /there is no pass one/, "submit one": /not asked so/,
    "log ../..": /no name of a pass/, "fetch one": /there is no pass/, "status one": /there is no pass/, "log one -f": /not asked so/,
  };
  for (const [asked, why] of Object.entries(refusals)) {
    const { status, said, refused } = ask(asked);
    assert.deepEqual([asked, status, said], [asked, 1, ""]);
    assert.match(refused, why, asked);
  }
  assert.equal(existsSync(join(home, "units")), false);
}));

test("a name that is taken is refused, and its pass left as it is", () => onAServer(({ ask, main, branch }) => {
  ask(`submit one ${main} --full why`);
  assert.match(ask(`submit one ${branch} --full why`).refused, /a pass one already/);
  assert.match(ask("log one").said, /\nmain\n/);
}));

test("each key of the inventory is held to the gate, and with none named no key gets in", { skip }, () => inAFolder((home) => {
  const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8"));
  const copy = play.tasks.find(({ name }: { name: string }) => name === "Who may ask it")["ansible.builtin.copy"];
  const keysOf = (vars: object) => {
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: { foresay_submitters: play.vars.foresay_submitters, ...vars }, tasks: [{ "ansible.builtin.copy": { ...copy, owner: undefined, group: undefined, dest: join(home, "keys") } }] }], { version: "1.1" }));
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    return readFileSync(join(home, "keys"), "utf8");
  };
  const written = "# compute-server.yml writes this file\n";
  assert.equal(keysOf({ foresay_submitters: ["ssh-ed25519 AAAA one", "ssh-ed25519 BBBB two"] }), written + 'restrict,command="/usr/local/bin/foresay-gate" ssh-ed25519 AAAA one\nrestrict,command="/usr/local/bin/foresay-gate" ssh-ed25519 BBBB two\n');
  assert.equal(keysOf({}), written);
}));
