/**
 * WHAT THE COMPUTE SERVER'S PLAYBOOK PUTS THERE FOR A PASS OF FORESAY: its code, the image its copies run in, and a login that keeps running with nobody signed in. The play's own tasks are run by
 * Ansible in a folder of the test's, against stand-ins for `podman`, `k3s`, `sudo` and `loginctl` that write down what they were asked, and a repository of the test's in the place of Foresay's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";
import { sandboxGitEnv } from "./git-safe-env.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
type Task = { name: string; become_user?: string } & Record<string, unknown>;
const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8")) as [{ vars: Record<string, string>; tasks: Task[] }];
const IMAGE = play.vars["copy_image"]!;
const STEPS = [
  "Foresay's passes need no login", "Foresay's code", "Where Foresay's code is fetched from", "A clone of another address is repointed", "foresay may ask which images the server has, as root", "Which images the server has", "Whether podman's store holds the image of a copy",
  "The folder the image of a copy is built in", "The Containerfile of a copy, as it was checked", "Nothing is built from another file", "The image of a copy is built", "K3s gets the image from podman's store", "podman's store gets the image that only K3s has",
  "Read the images, as the kubelet sees them", "The image of a copy is pinned", "Read the pin back", "The kubelet has the image of a copy, pinned", "foresay may ask for the images before a pass",
];
const REPOSITORY = "https://github.com/a11ign/foresay.git";
const RAW = "https://raw.githubusercontent.com/a11ign/foresay";
const CONTAINERFILE = "FROM docker.io/library/ubuntu:26.04\n";

/** What the stand-ins hold or do, each a file of the test's folder: where the image is, whether it is pinned, and what fails. */
type Held = "in-k3s" | "pinned" | "in-podman" | "cannot-save" | "label-lost";
/** A server as the play finds it. `late` is how many looks at K3s still miss a pin that was set; `file` is what Foresay's main holds as the Containerfile. */
type Server = { held?: Held[]; late?: number; file?: string };
type Played = { passed: boolean; asked: string[]; said: string; changed: number };

const writeStandIn = (home: string, name: string, does: string) => writeFileSync(join(home, "bin", name), `#!/bin/sh\necho "${name} $*" >> "${home}/asked"\n${does}\n`, { mode: 0o755 });

/** `k3s` and `podman` that keep what they hold, so that a read-back sees what an import or a label did. */
function standInImages(home: string, held: Held[]) {
  for (const each of held) writeFileSync(join(home, each), "");
  writeStandIn(home, "k3s", `cd "${home}"
case "$*" in
  "crictl images -o json")
    pinned=false
    if [ -e pinned ]; then
      late=$(cat late 2>/dev/null || echo 0)
      if [ "$late" -gt 0 ]; then echo $((late - 1)) > late; else pinned=true; fi
    fi
    if [ -e in-k3s ]; then printf '{"images":[{"repoTags":null},{"repoTags":["${IMAGE}"],"pinned":%s}]}\\n' "$pinned"
    else printf '{"images":[{"repoTags":["docker.io/other:1"],"pinned":true}]}\\n'; fi ;;
  "ctr images ls -q") [ ! -e in-k3s ] || echo "${IMAGE}" ;;
  "ctr images import -") echo "imported $(cat)" >> asked; touch in-k3s; rm -f pinned ;;
  "ctr images label ${IMAGE} io.cri-containerd.pinned=pinned") [ -e label-lost ] || touch pinned ;;
  "ctr images export - ${IMAGE}") echo the-image-of-k3s ;;
  *) exit 64 ;;
esac`);
  writeStandIn(home, "podman", `cd "${home}"
case "$*" in
  "build "*) touch in-podman ;;
  "image exists ${IMAGE}") [ -e in-podman ] ;;
  "save ${IMAGE}") [ ! -e cannot-save ] || exit 1; echo the-image ;;
  "load -q") echo "loaded $(cat)" >> asked; echo "Loaded image: localhost/3:latest" ;;
  "tag localhost/3:latest ${IMAGE}") touch in-podman ;;
  *) exit 64 ;;
esac`);
}

function onAServer({ held = [], late, file = CONTAINERFILE }: Server, look: (server: { home: string; run: () => Played }) => void) {
  const home = mkdtempSync(join(tmpdir(), "compute-server-provision-"));
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: join(home, "origin"), encoding: "utf8", env: sandboxGitEnv() });
  try {
    const commit = play.vars["copy_image_commit"]!;
    for (const folder of ["bin", "origin", "linger", "downloads", `raw/${commit}/middleware/agreement/copy-image`]) mkdirSync(join(home, folder), { recursive: true });
    writeFileSync(join(home, `raw/${commit}/middleware/agreement/copy-image/Containerfile`), file);
    standInImages(home, held);
    if (late !== undefined) writeFileSync(join(home, "late"), String(late));
    git("init", "-q", "-b", "main");
    writeFileSync(join(home, "origin/version"), "1");
    git("add", "."); git("commit", "-qm", "1");
    writeStandIn(home, "loginctl", `touch "${home}/linger/foresay"`);
    writeStandIn(home, "sudo", `[ "$1" != -n ] || shift\nexec "$@"`);
    // Nobody but root gives a file to root, so the play's owners are left out.
    const moved = JSON.stringify(play.tasks.filter(({ name }) => STEPS.includes(name)).map((task) => ({ ...task, become_user: undefined })), (key, value: unknown) => (key === "owner" || key === "group" ? undefined : value));
    // Each place of the server, and where the test's own stands for it.
    const places = [
      [RAW, `file://${home}/raw`], ["/home/foresay/repo", join(home, "repo")], ["/usr/local/bin/k3s", join(home, "bin/k3s")],
      ["/var/lib/systemd/linger", join(home, "linger")], ["/etc/sudoers.d/foresay-images", join(home, "sudoers")],
    ] as const;
    const tasks = JSON.parse(places.reduce((text, [real, ours]) => text.replaceAll(real, ours), moved)) as Task[];
    assert.equal(tasks.length, STEPS.length);
    // The file of this test stands for the one on main, so its hash stands for the play's.
    assert.equal(play.vars["foresay_repository"], REPOSITORY);
    // The test's repository stands where GitHub's does.
    const vars = { ...play.vars, foresay_repository: join(home, "origin"), downloads: join(home, "downloads"), copy_containerfile_sha256: createHash("sha256").update(CONTAINERFILE).digest("hex") };
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars, environment: { PATH: `${join(home, "bin")}:${process.env["PATH"]}` }, tasks }], { version: "1.1" }));
    look({ home, run: () => {
      rmSync(join(home, "asked"), { force: true });
      const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...sandboxGitEnv(), ANSIBLE_HOME: join(home, ".ansible"), ANSIBLE_REMOTE_TEMP: join(home, ".ansible/tmp"), ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
      const asked = existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n") : [];
      return { passed: ran.status === 0, asked, said: ran.stdout + ran.stderr, changed: Number(/ changed=(\d+)/.exec(ran.stdout)?.[1]) };
    } });
  } finally {
    rmSync(home, { recursive: true });
  }
}

const LISTED = "k3s ctr images ls -q";
const LOOK = "k3s crictl images -o json";
const LABEL = `k3s ctr images label ${IMAGE} io.cri-containerd.pinned=pinned`;
const SAVE = `podman save ${IMAGE}`;
const IMPORT = "k3s ctr images import -";
const buildOf = (home: string) => `podman build --network host -q -t ${IMAGE} -f ${home}/downloads/copy-image/Containerfile ${home}/downloads/copy-image`;
const changes = (asked: string[]) => asked.filter((line) => /^(podman (build|save|load|tag)|k3s ctr images (import|label|export))/.test(line));

test("a new server gets Foresay's code, a login that lingers, and the image built with the host's network from the checked file, handed to K3s and then pinned", { skip }, () => onAServer({}, ({ home, run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.equal(readFileSync(join(home, "repo/version"), "utf8"), "1");
  assert.ok(asked.includes("loginctl enable-linger foresay"));
  assert.ok(asked.includes(LISTED));
  assert.deepEqual(changes(asked).sort(), [buildOf(home), SAVE, IMPORT, LABEL].sort());
  assert.equal(readFileSync(join(home, "downloads/copy-image/Containerfile"), "utf8"), CONTAINERFILE);
  assert.ok(asked.includes("imported the-image"));
  assert.ok(asked.indexOf("imported the-image") < asked.indexOf(LABEL), asked.join("\n"));
  assert.equal(readFileSync(join(home, "sudoers"), "utf8"), `foresay ALL=(root) NOPASSWD: ${home}/bin/${LOOK}\n`);
  assert.equal(statSync(join(home, "sudoers")).mode & 0o777, 0o440);
  assert.ok(asked.includes(`sudo -n ${home}/bin/${LOOK}`));
}));

test("a server that has all of it is left as it is, its checkout too where main has gone on", { skip }, () => onAServer({ held: ["in-k3s", "pinned", "in-podman"] }, ({ home, run }) => {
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

test("an image that K3s lost is brought back from podman's store, and pinned, with no build", { skip }, () => onAServer({ held: ["in-podman"] }, ({ run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.deepEqual(changes(asked).sort(), [SAVE, IMPORT, LABEL].sort());
}));

test("a clone of another address is repointed at the play's, and stays on its commit", { skip }, () => onAServer({}, ({ home, run }) => {
  const git = (folder: string, ...words: string[]) => execFileSync("git", ["-C", join(home, folder), "-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { encoding: "utf8", env: sandboxGitEnv() }).trim();
  execFileSync("git", ["clone", "-q", join(home, "origin"), join(home, "repo")], { env: sandboxGitEnv() });
  git("repo", "remote", "set-url", "origin", join(home, "the-earlier-address"));
  const held = git("repo", "rev-parse", "HEAD");
  git("origin", "commit", "-qm", "2", "--allow-empty");
  const { passed, said } = run();
  assert.ok(passed, said);
  assert.equal(git("repo", "config", "--get", "remote.origin.url"), join(home, "origin"));
  assert.equal(git("repo", "rev-parse", "HEAD"), held);
}));

test("where only K3s has the image, podman's store is filled from it under its whole name, with no build", { skip }, () => onAServer({ held: ["in-k3s", "pinned"] }, ({ run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.deepEqual(changes(asked).sort(), [`k3s ctr images export - ${IMAGE}`, "podman load -q", `podman tag localhost/3:latest ${IMAGE}`].sort());
  assert.ok(asked.includes("loaded the-image-of-k3s"));
}));

test("a Containerfile other than the checked one ends the play, which says so and builds nothing", { skip }, () => onAServer({ file: `${CONTAINERFILE}RUN id\n` }, ({ run }) => {
  const { passed, asked, said } = run();
  assert.equal(passed, false);
  assert.match(said, /The Containerfile of Foresay at \w{40} is not the checked one, or could not be fetched: nothing is built\./);
  assert.deepEqual(changes(asked), []);
}));

test("the play fails where the image that was built cannot be saved", { skip }, () => onAServer({ held: ["cannot-save"] }, ({ run }) => {
  assert.equal(run().passed, false);
}));

test("a pin that reads back late is waited for", { skip }, () => onAServer({ held: ["in-k3s", "in-podman"], late: 2 }, ({ run }) => {
  const { passed, asked, said } = run();
  assert.ok(passed, said);
  assert.equal(asked.filter((line) => line === LOOK).length, 5);      // before the label, three read-backs, and foresay's own look
}));

test("the play fails where the pin does not read back", { skip }, () => onAServer({ held: ["in-k3s", "in-podman", "label-lost"] }, ({ run }) => {
  const { passed, said } = run();
  assert.equal(passed, false);
  assert.match(said, /the kubelet may remove it/);
}));

/** The one task root runs that names foresay's home: it makes the account, and writes nothing below it that a link of foresay's could move. */
const NAMES_THE_HOME = ["The user foresay, with a home of its own"];

/** The tasks root runs that name something of foresay's home, in whatever they build from, execute or write. */
function rootTasksInForesays(tasks: Task[]) {
  const filled = (text: string) => { let out = text; for (let turn = 0; turn < 3; turn++) out = out.replace(/\{\{ (\w+) \}\}/g, (all, name: string) => play.vars[name] ?? all); return out; };
  return tasks
    .filter((task) => (task.become_user ?? "root") === "root" && !NAMES_THE_HOME.includes(task.name))
    .filter((task) => /\/home\/foresay|~foresay/.test(filled(JSON.stringify(task))))
    .map(({ name }) => name);
}

// foresay runs the code of a branch and writes its home: what root builds from or runs there is foresay's to choose, and a link there takes what root writes anywhere (A11-1266).
test("no task of the play that runs as root builds from, executes or writes a path under foresay's home", () => {
  assert.deepEqual(rootTasksInForesays(play.tasks), []);
  const offends: Task[] = [
    { name: "builds", "ansible.builtin.shell": "podman build /home/foresay/repo" },
    { name: "runs by a variable", "ansible.builtin.command": { cmd: "{{ node_folder }}/bin/corepack" } },
    { name: "searches it", command: "corepack", environment: { PATH: "/home/foresay/bin" } },
    { name: "writes", "ansible.builtin.copy": { dest: "/home/foresay/.kube/config", content: "" } },
  ];
  assert.deepEqual(rootTasksInForesays(offends), ["builds", "runs by a variable", "searches it", "writes"]);
  assert.deepEqual(rootTasksInForesays(offends.map((task) => ({ ...task, become_user: "foresay" }))), []);
});

test("the packages are the ones a pass runs and Foresay is built with", () => {
  const names = play.tasks.flatMap((task) => (task["ansible.builtin.apt"] as { name?: string[] } | undefined)?.name ?? []);
  for (const needed of ["acl", "git", "podman", "build-essential", "unzip", "zip"]) assert.ok(names.includes(needed), needed);
});
