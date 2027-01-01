/**
 * WHAT THE COMPUTE SERVER'S PLAYBOOK PUTS THERE FOR A PASS OF FORESAY: its code, the image its copies run in, and a login that keeps running with nobody signed in. The play's own tasks are run by
 * Ansible in a folder of the test's, against stand-ins for `podman`, `k3s`, `sudo` and `loginctl` that write down what they were asked, and a repository of the test's in the place of Foresay's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { askedOf, programTemplate, standInImages, writeStandIn, type Held } from "./compute-server-image.fixture.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
type Task = { name: string; become_user?: string } & Record<string, unknown>;
const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8")) as [{ vars: Record<string, string>; tasks: Task[] }];
const IMAGE = play.vars["copy_image"]!;
const STEPS = [
  "Foresay's passes need no login", "Foresay's code", "The command that brings back and pins the image of a copy", "foresay may ask for that command as root", "Which images the server has",
  "The image of a copy, from Foresay's own file", "Whether podman's store holds the image that K3s has", "podman's store gets the image that only K3s has", "The image of a copy is pinned",
  "Read the images back, as the kubelet sees them", "The kubelet has the image of a copy, pinned", "foresay may ask for the image before a pass",
];
const REPOSITORY = "https://github.com/a11ign/announcement-emulator.git";

/** A server as the play finds it: what `standInImages` holds and fails at. */
type Server = { held?: Held[] };
type Played = { passed: boolean; asked: string[]; said: string; changed: number };

function onAServer({ held = [] }: Server, look: (server: { home: string; run: () => Played }) => void) {
  const home = mkdtempSync(join(tmpdir(), "compute-server-provision-"));
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: join(home, "origin"), encoding: "utf8", env: sandboxGitEnv() });
  try {
    for (const folder of ["origin", "linger"]) mkdirSync(join(home, folder));
    standInImages(home, IMAGE, held);
    git("init", "-q", "-b", "main");
    writeFileSync(join(home, "origin/version"), "1");
    git("add", "."); git("commit", "-qm", "1");
    writeStandIn(home, "loginctl", `touch "${home}/linger/foresay"`);
    writeStandIn(home, "sudo", `[ "$1" != -n ] || shift\nexec "$@"`);
    writeFileSync(join(home, "image.sh.j2"), programTemplate(home));
    // Nobody but root gives a file to root, so the play's owners are left out.
    const moved = JSON.stringify(play.tasks.filter(({ name }) => STEPS.includes(name)).map((task) => ({ ...task, become_user: undefined })), (key, value: unknown) => (key === "owner" || key === "group" ? undefined : value))
;
    // Each path of the server, and where the test's own stands for it.
    const places = [
      [REPOSITORY, "origin"], ["/home/foresay/repo", "repo"], ["/usr/local/bin/k3s", "bin/k3s"], ["/var/lib/systemd/linger", "linger"],
      ["compute/files/foresay-copy-image.sh.j2", "image.sh.j2"], ["/usr/local/sbin/foresay-copy-image", "foresay-copy-image"], ["/etc/sudoers.d/foresay-copy-image", "sudoers"],
    ] as const;
    const tasks = JSON.parse(places.reduce((text, [real, ours]) => text.replaceAll(real, join(home, ours)), moved)) as Task[];
    assert.equal(tasks.length, STEPS.length);
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: { copy_image: IMAGE }, environment: { PATH: `${join(home, "bin")}:${process.env["PATH"]}` }, tasks }], { version: "1.1" }));
    look({ home, run: () => {
      rmSync(join(home, "asked"), { force: true });
      const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...sandboxGitEnv(), ANSIBLE_HOME: join(home, ".ansible"), ANSIBLE_REMOTE_TEMP: join(home, ".ansible/tmp"), ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
      return { passed: ran.status === 0, asked: askedOf(home), said: ran.stdout + ran.stderr, changed: Number(/ changed=(\d+)/.exec(ran.stdout)?.[1]) };
    } });
  } finally {
    rmSync(home, { recursive: true });
  }
}

const LISTED = "k3s ctr images ls -q";
const LOOK = "k3s crictl images -o json";
const LABEL = `k3s ctr images label ${IMAGE} io.cri-containerd.pinned=pinned`;
const HAS_ALL: Held[] = ["in-k3s", "pinned", "in-podman"];
const changes = (asked: string[]) => asked.filter((line) => /^(podman (build|save|load|tag)|k3s ctr images (import|label|export))/.test(line));

test("a new server gets Foresay's code, a login that lingers, and the image built with the host's network, handed to K3s and then pinned", { skip }, () => onAServer({}, ({ home, run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.equal(readFileSync(join(home, "repo/version"), "utf8"), "1");
  assert.ok(asked.includes("loginctl enable-linger foresay"));
  assert.ok(asked.includes(LISTED));
  assert.deepEqual(changes(asked).sort(), [`podman build --network host -q -t ${IMAGE} ${home}/repo/middleware/agreement/copy-image`, `podman save ${IMAGE}`, "k3s ctr images import -", LABEL].sort());
  assert.ok(asked.includes("imported the-image"));
  assert.ok(asked.indexOf("imported the-image") < asked.indexOf(LABEL), asked.join("\n"));
  assert.equal(readFileSync(join(home, "sudoers"), "utf8"), `foresay ALL=(root) NOPASSWD: ${join(home, "foresay-copy-image")}\n`);
  assert.equal(statSync(join(home, "sudoers")).mode & 0o777, 0o440);
  assert.equal(statSync(join(home, "foresay-copy-image")).mode & 0o777, 0o755);
  assert.ok(asked.includes("sudo -n " + join(home, "foresay-copy-image")));
}));

test("a server that has all of it is left as it is, its checkout too where main has gone on", { skip }, () => onAServer({ held: HAS_ALL }, ({ home, run }) => {
  assert.ok(run().passed);
  writeFileSync(join(home, "origin/version"), "2");
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qam", "2"], { cwd: join(home, "origin"), env: sandboxGitEnv() });
  const { passed, asked, said, changed } = run();
  assert.ok(passed, said);
  assert.deepEqual(changes(asked), []);
  assert.equal(changed, 0, said);
  assert.equal(readFileSync(join(home, "repo/version"), "utf8"), "1");
}));

test("an image that is there without the pin gets it, with no build", { skip }, () => onAServer({ held: ["in-k3s", "in-podman"] }, ({ home, run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.deepEqual(changes(asked), [LABEL]);
  assert.ok(existsSync(join(home, "pinned")));
}));

test("where only K3s has the image, podman's store is filled from it under its whole name, with no build", { skip }, () => onAServer({ held: ["in-k3s", "pinned"] }, ({ run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.deepEqual(changes(asked).sort(), [`k3s ctr images export - ${IMAGE}`, "podman load -q", `podman tag localhost/3:latest ${IMAGE}`].sort());
  assert.ok(asked.includes("loaded the-image-of-k3s"));
}));

test("the play fails where the image that was built cannot be saved", { skip }, () => onAServer({ held: ["cannot-save"] }, ({ run }) => {
  assert.equal(run().passed, false);
}));

test("the play fails where the pin does not read back", { skip }, () => onAServer({ held: ["in-k3s", "in-podman", "label-lost"] }, ({ home, run }) => {
  writeStandIn(home, "sleep", "");
  const { passed, said } = run();
  assert.equal(passed, false);
  assert.match(said, /the pin does not read back/);
}));

// The program reads its own pin back; the play reads it once more, in a task of its own, and this holds that task where the program is wrong.
test("the play's own read-back fails on an image without the pin, whatever the program said", { skip }, () => onAServer({ held: ["in-k3s", "in-podman"] }, ({ home, run }) => {
  writeFileSync(join(home, "image.sh.j2"), "#!/bin/sh\n");
  const { passed, asked, said } = run();
  assert.equal(passed, false);
  assert.match(said, /the kubelet may remove it/);
  assert.equal(asked.at(-1), LOOK);
}));

test("the packages are the ones a pass runs and Foresay is built with", () => {
  const names = play.tasks.flatMap((task) => (task["ansible.builtin.apt"] as { name?: string[] } | undefined)?.name ?? []);
  for (const needed of ["acl", "git", "podman", "build-essential", "unzip", "zip"]) assert.ok(names.includes(needed), needed);
});
