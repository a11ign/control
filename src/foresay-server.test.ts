/** `foresay-server`, the agents host's command for the compute server, and the play that installs it (A11-1228). A stand-in `ssh` says what it was given. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const SCRIPT = join(ANSIBLE, "compute/files/foresay-server.sh");

function inAFolder(look: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "foresay-server-"));
  try { look(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

test("a recording is asked for with its words quoted, and what comes is the command's output", () => inAFolder((home) => {
  for (const folder of ["bin", ".config/a11ign"]) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, ".config/a11ign/compute-server"), "server.example\n");
  writeFileSync(join(home, "bin/ssh"), '#!/bin/sh\nfor each; do last=$each; done\nprintf %s "$last"\n', { mode: 0o755 });
  const ran = spawnSync("sh", [SCRIPT, "recording", "one", "18100", "160.0.1.1", "--large"], { encoding: "utf8", env: { ...process.env, HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}` } });
  assert.deepEqual([ran.status, ran.stdout], [0, "'recording' 'one' '18100' '160.0.1.1' '--large' "]);
}));

test("with no words it says how to ask for a recording and replay it, on a host with no server named", () => inAFolder((home) => {
  const ran = spawnSync("sh", [SCRIPT], { encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /foresay-server recording <pass> <page> \[<browser version>\] \[--large\]/);
  assert.match(ran.stderr, /compare_replays\.py .* --recordings recording-<pass>-<page>:<page>/);
  assert.match(ran.stderr, /never committed \(ADR 0047\)/);
}));

test("a wait goes on past a pass that only says `done`, and ends with the state that says it", () => inAFolder((home) => {
  for (const folder of ["bin", ".config/a11ign"]) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, ".config/a11ign/compute-server"), "server.example\n");
  const answers = [`{"pass": "one", "state": "under way", "order": "first", "orderBecause": "done"}`, `{"pass": "one", "state": "failed", "exit": 1}`];
  writeFileSync(join(home, "bin/ssh"), `#!/bin/sh\nif [ -f "$HOME/asked" ]; then echo '${answers[1]}'; else : > "$HOME/asked"; echo '${answers[0]}'; fi\n`, { mode: 0o755 });
  writeFileSync(join(home, "bin/sleep"), "#!/bin/sh\n", { mode: 0o755 });
  const ran = spawnSync("sh", [SCRIPT, "wait", "one"], { encoding: "utf8", env: { ...process.env, HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}` } });
  assert.deepEqual([ran.status, ran.stdout], [1, `${answers[1]}\n`]);
}));

test("with no words it names --first", () => inAFolder((home) => {
  const ran = spawnSync("sh", [SCRIPT], { encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.match(ran.stderr, /submit <name> .*\[--first "<why>"\]/);
  assert.match(ran.stderr, /never committed \(ADR 0047\)/);
}));

test("the play installs the command and reads it back", { skip }, () => inAFolder((home) => {
  const installed = join(home, "bin/foresay-server");
  const ran = spawnSync("ansible-playbook", ["-i", "localhost,", join(ANSIBLE, "foresay-server-install.yml"), "-e", `foresay_server_path=${installed}`], { encoding: "utf8", env: { ...process.env, HOME: home, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(readFileSync(installed, "utf8"), readFileSync(SCRIPT, "utf8"));
  assert.equal(statSync(installed).mode & 0o777, 0o755);
}));
