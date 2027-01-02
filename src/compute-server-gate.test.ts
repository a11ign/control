/**
 * WHAT A KEY OF ANOTHER COMPUTER MAY DO ON THE COMPUTE SERVER: hand in a pass of Foresay, ask after it and fetch what it found, and nothing else. The gate is run as sshd runs it, with what the key asked
 * for in SSH_ORIGINAL_COMMAND, over a home of the test's; a stand-in for `systemd-run` runs what it is given in the foreground, and one for `foresay-loop` says what it was given and leaves a result.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const main = commit("main");
  execFileSync("git", ["clone", "-q", join(home, "origin"), join(home, "repo")], { env: sandboxGitEnv() });
  git("origin", "checkout", "-qb", "work");
  const branch = commit("branch");
  git("origin", "checkout", "-q", "--detach", "main");
  const fork = commit("fork");
  git("repo", "fetch", "-q", join(home, "origin"), fork);
  const standIn = (name: string, does: string) => writeFileSync(join(home, "bin", name), `#!/bin/sh\n${does}\n`, { mode: 0o755 });
  standIn("systemd-run", 'echo "$@" >> "$HOME/units"\nwhile [ "$1" != -- ]; do case $1 in --setenv=*) export "${1#--setenv=}";; esac; shift; done\nshift\nexec "$@"');
  standIn("foresay-loop", 'printf "[%s] " "$@"; echo; cat "$FORESAY_REPO/version"; echo "$COPY_LIMIT_MIB MiB a copy"; echo "page clock $AE_PAGE_CLOCK"; ls "$DEV_LOOP_HOME/cache/earlier-probes"; mkdir -p "$DEV_LOOP_HOME/projects" "$DEV_LOOP_HOME/readings" "$1"; echo start > "$DEV_LOOP_HOME/cache/earlier-probes/$(basename "$1")"; echo found > "$1/result"; [ ! -f "$HOME/fails" ]');
  standIn("systemctl", 'echo "$@" >> "$HOME/looks"\n[ -f "$HOME/at-work" ] || exit 3\n[ "$(wc -l < "$HOME/looks")" -lt 3 ] && exit\nrm "$HOME/at-work"\necho 0 > "$HOME/runs/$(cat "$HOME/ends")/ended"');
  const ask = (asked: string) => {
    const { status, stdout, stderr } = spawnSync("python3", [GATE], { env: { ...sandboxGitEnv(), HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}`, SSH_ORIGINAL_COMMAND: asked, FORESAY_GATE_LOOK_EVERY: "0.01", FORESAY_GATE_FREE_BYTES: "100000000000" } });
    return { status, said: stdout.toString(), bytes: stdout, refused: stderr.toString() };
  };
  look({ home, ask, main, branch, fork });
});

test("a pass is run at its commit, asked after, and its result fetched", () => onAServer(({ home, ask, branch }) => {
  assert.deepEqual(JSON.parse(ask(`submit one ${branch} --full "a named reason"`).said), { pass: "one", state: "done", exit: 0 });
  assert.equal(ask("log one").said, `[${home}/${OUT}/one] [--full] [a named reason] [--pass] [one] [--primary-only] [--record] [--wait] [14400] \nbranch\n3072 MiB a copy\npage clock 1\n`);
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
  assert.equal(readFileSync(join(home, "runs/two/before"), "utf8"), "one\n");      // what a removal reads, so that it keeps that pass
  assert.match(ask("log two").said, new RegExp(`\\[--only\\] \\[18100,18527\\] \\[--before\\] \\[${home}/${OUT}/one\\] `));
  assert.deepEqual(ask("status").said.trim().split("\n").map((line) => JSON.parse(line).state), ["done", "failed"]);
  mkdirSync(join(home, "runs/three"));
  assert.equal(JSON.parse(ask("status three").said).state, "under way");
}));

test("a full pass reads one set beside the others where it is asked to", () => onAServer(({ home, ask, main }) => {
  ask(`submit one ${main} --full why --also wide-set-1`);
  assert.equal(ask("log one").said.split("\n")[0], `[${home}/${OUT}/one] [--full] [why] [--also] [wide-set-1] [--pass] [one] [--primary-only] [--record] [--wait] [14400] `);
}));

test("each pass has a home of its own, shares the walk starts, and leaves its readings and not its builds", () => onAServer(({ home, ask, main }) => {
  ask(`submit one ${main} --full why`);
  ask(`submit two ${main} --full why`);
  assert.match(ask("log two").said, /page clock 1\none\n$/);
  for (const name of ["one", "two"]) assert.deepEqual(readdirSync(join(home, `${OUT}/../../dev-loop-${name}`)), ["readings"]);
  assert.deepEqual(readdirSync(join(home, `${OUT}/../cache/earlier-probes`)), ["one", "two"]);
}));

test("a pass waits for the end of the one it is compared with", () => onAServer(({ home, ask, main }) => {
  mkdirSync(join(home, "runs/one"), { recursive: true });
  writeFileSync(join(home, "ends"), "one");
  writeFileSync(join(home, "at-work"), "");
  assert.equal(JSON.parse(ask(`submit two ${main} --only 18100 --before one`).said).state, "done");
  assert.equal(readFileSync(join(home, "looks"), "utf8"), "--user is-active --quiet foresay-pass-one\n".repeat(3));
  assert.match(ask("log two").said, /MiB a copy/);
}));

test("a pass whose earlier one is gone without an end says so, and reads nothing", () => onAServer(({ home, ask, main }) => {
  mkdirSync(join(home, "runs/one"), { recursive: true });
  assert.deepEqual(JSON.parse(ask(`submit two ${main} --only 18100 --before one`).said), { pass: "two", state: "failed", exit: 1 });
  assert.equal(ask("log two").said, "foresay-gate: the pass one, which this one is compared with, is gone without an end\n");
  assert.equal(existsSync(join(home, OUT, "two")), false);
}));

test("what is no pass of a commit of the repository is refused, and nothing is started", () => onAServer(({ home, ask, main, fork }) => {
  const refusals: Record<string, RegExp> = {
    "": /say one of/, "bash -i": /say one of/, "status; id": /say one of/,
    [`submit one ${fork} --full why`]: /in no branch/, [`submit one ${"0".repeat(40)} --full why`]: /in no branch/, "submit one main --full why": /40 characters/,
    [`submit ../one ${main} --full why`]: /no name of a pass/, [`submit one ${main} --score-only /etc x`]: /say --full/, [`submit one ${main} --only $(id) --before one`]: /say --full/,
    [`submit one ${main} --full why --tickets /etc/passwd`]: /say --full/, [`submit one ${main} --only 18100 --before one`]: /there is no pass one/, "submit one": /not asked so/,
    [`submit one ${main} --only 18100 --before one --also wide-set-1`]: /say --full/, [`submit one ${main} --only 18100 --also wide-set-1`]: /say --full/, [`submit one ${main} --also wide-set-1`]: /say --full/,
    [`submit one ${main} --full why --also`]: /say --full/, [`submit one ${main} --full why --also wide-set-1 --also wide-set-2`]: /say --full/, [`submit one ${main} --full why --also ../wide`]: /say --full/,
    [`submit one ${main} --full why --also --no-build`]: /say --full/, [`submit one ${main} --full why --tickets wide-set-1`]: /say --full/,
    "log ../..": /no name of a pass/, "fetch one": /there is no pass/, "status one": /there is no pass/, "log one -f": /not asked so/, "read one out": /say one of/,
  };
  for (const [asked, why] of Object.entries(refusals)) {
    const { status, said, refused } = ask(asked);
    assert.deepEqual([asked, status, said], [asked, 1, ""]);
    assert.match(refused, why, asked);
  }
  assert.equal(existsSync(join(home, "units")), false);
  assert.equal(existsSync(join(home, "runs")), false);
}));

test("a name that is taken is refused, and its pass left as it is", () => onAServer(({ ask, main, branch }) => {
  ask(`submit one ${main} --full why`);
  assert.match(ask(`submit one ${branch} --full why`).refused, /a pass one already/);
  assert.match(ask("log one").said, /\nmain\n/);
}));

test("the pages' server is installed once, and not while a pass is read", { skip }, () => inAFolder((home) => {
  const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8").replaceAll("/home/foresay", home));
  const names = ["The saved pages are served to every pass", "A pass is being read, so the pages' server is for a later play"];
  const tasks = play.tasks.filter(({ name }: { name: string }) => names.includes(name)).map((task: object) => ({ ...task, become_user: undefined }));
  const vars = { ansible_facts: { default_ipv4: { address: "192.0.2.7" } } };
  writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars, tasks }]));
  for (const folder of ["bin", "repo/middleware/agreement", ".config/systemd/user"]) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, "bin/flock"), `#!/bin/sh\n[ ! -f ${home}/reading ] || exit "$3"\necho "$4" >> ${home}/did\nshift 4\nexec "$@"\n`, { mode: 0o755 });
  writeFileSync(join(home, "repo/middleware/agreement/frozen_pages.sh"), `echo "$@" >> ${home}/did\ntouch ${home}/.config/systemd/user/announcement-emulator-frozen-pages.service\n`);
  const played = () => {
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, PATH: `${join(home, "bin")}:${process.env["PATH"]}`, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    return ran.stdout;
  };
  writeFileSync(join(home, "reading"), "");
  assert.match(played(), /Run this playbook again while no pass is read/);
  assert.equal(existsSync(join(home, "did")), false);
  rmSync(join(home, "reading"));
  assert.doesNotMatch(played(), /Run this playbook again/);
  played();
  assert.equal(readFileSync(join(home, "did"), "utf8"), `${home}/.local/share/a11ign/dev-loop-reading.lock\nservice-install 192.0.2.7 18100\n`);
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
