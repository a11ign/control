/**
 * WHAT THE COMPUTE SERVER'S PLAYBOOK PUTS THERE FOR A PASS OF FORESAY: its code, the image its copies run in, and a login that keeps running with nobody signed in. The play's own tasks are run by
 * Ansible in a folder of the test's, against stand-ins for `podman`, `k3s` and `loginctl` that write down what they were asked, and a repository of the test's in the place of Foresay's.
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
type Task = { name: string; become_user?: string } & Record<string, unknown>;
const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8")) as [{ vars: Record<string, string>; tasks: Task[] }];
const IMAGE = play.vars["copy_image"]!;
const STEPS = ["Foresay's passes need no login", "Foresay's code", "Which images the server has", "The image of a copy, from Foresay's own file"];
const REPOSITORY = "https://github.com/a11ign/announcement-emulator.git";

/** A server as the play finds it: the images it has, and whether an image that was built can be saved. */
type Server = { images?: string[]; canSave?: boolean };

function onAServer({ images = [], canSave = true }: Server, look: (server: { home: string; run: () => { passed: boolean; asked: string[]; said: string } }) => void) {
  const home = mkdtempSync(join(tmpdir(), "compute-server-provision-"));
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: join(home, "origin"), encoding: "utf8", env: sandboxGitEnv() });
  const standIn = (name: string, does: string) => writeFileSync(join(home, "bin", name), `#!/bin/sh\necho "${name} $*" >> "${home}/asked"\n${does}\n`, { mode: 0o755 });
  try {
    for (const folder of ["bin", "origin", "linger"]) mkdirSync(join(home, folder));
    git("init", "-q", "-b", "main");
    writeFileSync(join(home, "origin/version"), "1");
    git("add", "."); git("commit", "-qm", "1");
    standIn("loginctl", `touch "${home}/linger/foresay"`);
    standIn("podman", `[ "$1" = save ] || exit 0\n${canSave ? "echo the-image" : "exit 1"}`);
    standIn("k3s", `case "$*" in *" ls "*) printf '%s\\n' ${images.join(" ")};; *) echo "imported $(cat)" >> "${home}/asked";; esac`);
    const moved = JSON.stringify(play.tasks.filter(({ name }) => STEPS.includes(name)).map((task) => ({ ...task, become_user: undefined })))
      .replaceAll(REPOSITORY, join(home, "origin")).replaceAll("/home/foresay/repo", join(home, "repo")).replaceAll("/usr/local/bin/k3s", join(home, "bin/k3s")).replaceAll("/var/lib/systemd/linger", join(home, "linger"));
    const tasks = JSON.parse(moved) as Task[];
    assert.equal(tasks.length, STEPS.length);
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: { copy_image: IMAGE }, environment: { PATH: `${join(home, "bin")}:${process.env["PATH"]}` }, tasks }], { version: "1.1" }));
    look({ home, run: () => {
      rmSync(join(home, "asked"), { force: true });
      const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...sandboxGitEnv(), ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
      const asked = existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n") : [];
      return { passed: ran.status === 0, asked, said: ran.stdout + ran.stderr };
    } });
  } finally {
    rmSync(home, { recursive: true });
  }
}

const LISTED = "k3s ctr images ls -q";

test("a new server gets Foresay's code, a login that lingers, and the image built from that code and handed to K3s", { skip }, () => onAServer({}, ({ home, run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.equal(readFileSync(join(home, "repo/version"), "utf8"), "1");
  assert.deepEqual([...asked].sort(), [
    "loginctl enable-linger foresay", LISTED, `podman build -q -t ${IMAGE} ${home}/repo/middleware/agreement/copy-image`, `podman save ${IMAGE}`, "k3s ctr images import -", "imported the-image",
  ].sort());
}));

test("a server that has all of it is left as it is, its checkout too where main has gone on", { skip }, () => onAServer({ images: [IMAGE] }, ({ home, run }) => {
  assert.ok(run().passed);
  writeFileSync(join(home, "origin/version"), "2");
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qam", "2"], { cwd: join(home, "origin"), env: sandboxGitEnv() });
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.deepEqual(asked, [LISTED]);
  assert.equal(readFileSync(join(home, "repo/version"), "utf8"), "1");
}));

test("the play fails where the image that was built cannot be saved", { skip }, () => onAServer({ canSave: false }, ({ run }) => {
  assert.equal(run().passed, false);
}));

test("the packages are the ones a pass runs and Foresay is built with", () => {
  const names = play.tasks.flatMap((task) => (task["ansible.builtin.apt"] as { name?: string[] } | undefined)?.name ?? []);
  for (const needed of ["acl", "git", "podman", "build-essential", "unzip", "zip"]) assert.ok(names.includes(needed), needed);
});
