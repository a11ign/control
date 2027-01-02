/**
 * THE COMMAND THAT STARTS A PASS ON THE COMPUTE SERVER (`foresay-loop`) hands Foresay's own script the containers, the image the playbook built, the address to serve the saved pages from and the pinned
 * Node, and starts for nobody but foresay. The playbook's template is filled in and run over a home whose `dev_loop.sh` says what it was given; a real pass is shown on the server.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8")) as [{ vars: Record<string, string> }];
const ADDRESS = "192.0.2.7";
/** What `crictl images -o json` answers on a server with this one image beside an unnamed one. */
const listing = (image: string) => JSON.stringify({ images: [{ repoTags: null }, { repoTags: [image], pinned: false }] });

/** The template with the play's values in it, as Ansible writes it. A value it asks for and the play has not ends the test. */
function filledIn() {
  const values: Record<string, string | undefined> = { ...play.vars, "ansible_facts['default_ipv4']['address']": ADDRESS };
  return readFileSync(join(ANSIBLE, "compute/files/foresay-loop.sh.j2"), "utf8").replace(/\{\{ (.+?) \}\}/g, (_, name: string) => {
    const value = values[name];
    assert.ok(value, `the play has no ${name}`);
    return value;
  });
}

/** Runs the command as `user` with these arguments, `FORESAY_REPO` being `checkout` of the home where one is named. The step before a pass and `sudo` are stand-ins that end and answer as `server` says. */
function start(user: string, words: string[], checkout?: string, server: { images?: string; ends?: number; tidyEnds?: number; order?: string | undefined; notingEnds?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), "foresay-loop-"));
  try {
    for (const repo of ["repo", ...(checkout ? [checkout] : [])]) {
      mkdirSync(join(home, repo, "middleware/agreement"), { recursive: true });
      writeFileSync(join(home, repo, "middleware/agreement/dev_loop.sh"), 'printf "%s\\n" "in=$PWD" "words=$*" "$(env)"\nexit 7\n');
    }
    const { images = listing(play.vars["copy_image"]!), ends = 0, tidyEnds = 0, order, notingEnds = 0 } = server;
    writeFileSync(join(home, "foresay_turns.py"), `#!/bin/sh\necho "noted as $FORESAY_PASS: $*"\nexit ${notingEnds}\n`, { mode: 0o755 });
    writeFileSync(join(home, "sudo"), `#!/bin/sh\necho "sudo $*" >> "${home}/asked"\n[ ${ends} = 0 ] || echo "sudo: refused" >&2\necho '${images}'\nexit ${ends}\n`, { mode: 0o755 });
    writeFileSync(join(home, "foresay_tidy.py"), `#!/bin/sh\necho "tidy: $*"\nexit ${tidyEnds}\n`, { mode: 0o755 });
    writeFileSync(join(home, "id"), `#!/bin/sh\n[ "$1" = -un ] && echo ${user} || echo 1500\n`, { mode: 0o755 });
    writeFileSync(join(home, "foresay-loop"), filledIn());
    const ran = spawnSync("sh", [join(home, "foresay-loop"), ...words], { encoding: "utf8", env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, ...(checkout && { FORESAY_REPO: join(home, checkout) }), ...(order && { FORESAY_COPY_ORDER: order }) } });
    const asked = existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8") : "";
    return { status: ran.status, stderr: ran.stderr, said: ran.stdout.split("\n"), asked, home };
  } finally {
    rmSync(home, { recursive: true });
  }
}

test("a pass is given its containers, their image, the address of its pages and the pinned Node, and its end is the command's", () => {
  const { status, said, home } = start("foresay", ["out", "--full", "why"]);
  assert.equal(status, 7);
  assert.ok(said.some((line) => line.startsWith("in=") && line.endsWith("/repo")));
  for (const line of [
    "words=out --full why", "FORESAY_COPY_IN=pod", "FORESAY_COPY_QUEUE=default", `FORESAY_COPY_IMAGE=${play.vars["copy_image"]}`, `FROZEN_BIND=${ADDRESS}`, "KUBECTL=foresay_turns.py kubectl", `KUBECONFIG=${home}/.kube/config`,
    "XDG_RUNTIME_DIR=/run/user/1500", "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1500/bus", `PATH=${play.vars["node_folder"]}/node-${play.vars["node_version"]}-linux-x64/bin:/usr/local/bin:/usr/bin:/bin`,
  ]) assert.ok(said.includes(line), line);
});

test("a full pass started by hand is first, what the gate chose stands, and another pass is given no order", () => {
  const order = (words: string[], given?: string) => start("foresay", words, undefined, { order: given }).said.find((line) => line.startsWith("FORESAY_COPY_ORDER="));
  assert.equal(order(["out", "--full", "why"]), "FORESAY_COPY_ORDER=first");
  assert.equal(order(["out", "--full", "why"], "last"), "FORESAY_COPY_ORDER=last");
  assert.equal(order(["out", "--only", "18100"]), undefined);
  assert.equal(order(["out", "--only", "18100", "--before", "a --full name"]), undefined);
});

test("a pass started by hand is written down under a name of its own, which its copies carry, and one of the gate's is not", () => {
  const { said } = start("foresay", ["out", "--full", "why"]);
  const [, name, pid] = /^noted as (hand\.(\d+)): by-hand \2 out --full why$/.exec(said.find((line) => line.startsWith("noted")) ?? "") ?? [];
  assert.ok(name && pid, said.join("\n"));
  assert.ok(said.includes(`FORESAY_PASS=${name}`));
  const gate = start("foresay", ["out"], "runs/one/repo").said;
  assert.ok(!gate.some((line) => line.startsWith("noted") || line.startsWith("FORESAY_PASS=")));
});

test("a pass that cannot be written down is read all the same, and says that status will not list it", () => {
  const { status, stderr } = start("foresay", ["out"], undefined, { notingEnds: 1 });
  assert.equal(status, 7);
  assert.match(stderr, /status will not list this pass/);
});

// A copy's container has foresay's home of the server and nothing else (announcement-emulator, middleware/agreement/copy_pod.py), and starts Node by the pass's PATH.
test("the Node a pass goes by is in foresay's home, where its copies see it", () => {
  const { said } = start("foresay", ["out"]);
  assert.match(said.find((line) => line.startsWith("PATH="))!, /^PATH=\/home\/foresay\/[^:]+\/bin:/);
});

test("a pass handed in through the gate runs in the checkout that was made for it", () => {
  const { said } = start("foresay", ["out"], "runs/one/repo");
  assert.ok(said.some((line) => line.startsWith("in=") && line.endsWith("/runs/one/repo")));
});

test("the removal is asked before a pass with the pass's arguments, and where it ends otherwise than well nothing is read", () => {
  assert.equal(start("foresay", ["out", "--full", "why"]).said[0], "tidy: before-pass out --full why");
  const { status, said } = start("foresay", ["out", "--full", "why"], undefined, { tidyEnds: 75 });
  assert.deepEqual([status, said], [75, ["tidy: before-pass out --full why", ""]]);
  assert.equal(start("foresay", ["out"], undefined, { tidyEnds: 75 }).asked, "");      // and the image, which the removal makes room for, is not looked for
});

test("a pass looks for the image of its copies first, by the one command foresay may run as root", () => {
  const { status, asked } = start("foresay", ["out"]);
  assert.equal(status, 7);
  assert.equal(asked, "sudo -n /usr/local/bin/k3s crictl images -o json\n");
});

for (const [what, server, reason] of [
  ["the image is gone", { images: listing("docker.io/other:1") }, `${play.vars["copy_image"]} is not on this server`],
  ["the server's images cannot be listed", { ends: 1 }, "the images of this server cannot be listed"],
  ["the list is not one", { images: "no list" }, `${play.vars["copy_image"]} is not on this server`],
] as const) {
  test(`where ${what} no pass begins, and one line says why, with a status that is not the full disk's 75`, () => {
    const { status, said, stderr, asked } = start("foresay", ["out"], undefined, server);
    assert.equal(status, 69);
    assert.deepEqual(said, ["tidy: before-pass out", ""]);
    assert.equal(stderr, `foresay-loop: ${reason}: play compute-server.yml\n`);
    assert.equal(asked.trim().split("\n").length, 1);
  });
}

test("nobody but foresay starts one", () => {
  const { status, said, stderr } = start("root", ["out"]);
  assert.equal(status, 2);
  assert.deepEqual(said, [""]);
  assert.match(stderr, /run it as foresay/);
});
