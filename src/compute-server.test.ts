/**
 * THE COMPUTE SERVER'S PLAYBOOK REACHES THAT SERVER ALONE, and takes nothing it has not named the hash of. Whether it sets a machine up is shown by running it, and the
 * playbook itself reads the one setting that could be lost without a word back from the running kubelet.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, parseAllDocuments } from "yaml";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const read = (file: string) => parse(readFileSync(resolve(ANSIBLE, file), "utf8"));
type Download = { url: string; checksum?: string };
type Task = { name: string; loop?: string[]; "ansible.builtin.command"?: string | { cmd: string }; "ansible.builtin.get_url"?: Download; "ansible.builtin.copy"?: { src?: string; dest: string }; "ansible.builtin.assert"?: { that: string | string[] } };
type Play = { hosts: string; vars: Record<string, string>; tasks: Task[] };
const plays = read("compute-server.yml") as Play[];

test("the playbook names the compute group alone, and the boxes' inventory has no such group", () => {
  assert.deepEqual(plays.map((play) => play.hosts), ["a11y_compute"]);
  assert.deepEqual(Object.keys(read("compute/inventory.example.yml").all.children), ["a11y_compute"]);
  const boxes = Object.keys(read("inventory.example.yml").all.children);
  assert.ok(boxes.includes("a11y_workers"), "positive control: the boxes' inventory was read");
  assert.ok(!boxes.includes("a11y_compute"));
});

test("every download is checked against a sha256 the playbook holds", () => {
  const [play] = plays as [Play];
  const downloads = play.tasks.flatMap((task) => task["ansible.builtin.get_url"] ?? []);
  assert.equal(downloads.length, 5, "K3s, its installer, Kueue, Node and the Containerfile of a copy");
  for (const { url, checksum } of downloads) {
    const name = /^sha256:\{\{ (\w+) \}\}$/.exec(checksum ?? "")?.[1];
    assert.ok(name, `${url} has no checksum`);
    assert.match(play.vars[name] ?? "", /^[0-9a-f]{64}$/, name);
  }
});

const settingsMode = (dest: string) => (plays[0]!.tasks.map((task) => task["ansible.builtin.copy"]).find((copy) => copy?.dest === dest) as { mode?: string } | undefined)?.mode;

/** Ubuntu's `ufw` as far as the playbook uses it, on two files: the rules it was given, and whether it is on and refuses. A command it does not know ends it. */
const UFW_STAND_IN = `#!/bin/bash
cd "$(dirname "$0")"
case "$*" in
  allow\\ *) shift; echo "$*" >> rules ;;
  "default deny incoming") echo deny > incoming ;;
  "--force enable") echo active > status ;;
  "--force disable") echo inactive > status ;;
  "status verbose") echo "Status: $(cat status)"; echo "Default: $(cat incoming) (incoming), allow (outgoing)" ;;
  *) echo "ufw stand-in: $*" >&2; exit 64 ;;
esac
`;

/** What the play's own `ufw` commands leave on a machine whose firewall is off and lets everything in, and what the last of them printed. */
function firewallAfterThePlay(): { rules: string[]; said: string } {
  const [play] = plays as [Play];
  const commands = play.tasks.flatMap((task) => {
    const command = task["ansible.builtin.command"];
    return typeof command === "string" ? (task.loop ?? [""]).map((item) => command.replace("{{ item }}", item)) : [];
  }).filter((command) => command.startsWith("ufw "));
  const machine = mkdtempSync(join(tmpdir(), "compute-server-ufw-"));
  try {
    writeFileSync(join(machine, "ufw"), UFW_STAND_IN, { mode: 0o755 });
    for (const [file, text] of [["status", "inactive"], ["incoming", "allow"], ["rules", ""]] as const) writeFileSync(join(machine, file), text);
    const ran = spawnSync("bash", ["-ec", commands.join("\n")], { encoding: "utf8", env: { ...process.env, PATH: `${machine}:${process.env.PATH}` } });
    assert.equal(ran.status, 0, ran.stderr);
    return { rules: readFileSync(join(machine, "rules"), "utf8").trim().split("\n"), said: ran.stdout };
  } finally {
    rmSync(machine, { recursive: true });
  }
}

test("the play's commands leave the firewall on, refusing all but login and the cluster's own networks", () => {
  const { rules, said } = firewallAfterThePlay();
  assert.match(said, /^Status: active$/m);
  assert.match(said, /^Default: deny \(incoming\)/m);
  assert.deepEqual(rules, ["22/tcp", "from 10.42.0.0/16 to any", "from 10.43.0.0/16 to any"]);
});

/** The settings the play puts at `dest`, a path as the play writes it. */
function settingsPutAt(dest: string) {
  const [play] = plays as [Play];
  const copy = play.tasks.map((task) => task["ansible.builtin.copy"]).find((each) => each?.dest === dest);
  assert.ok(copy?.src, `the play puts no file at ${dest}`);
  return read(copy.src);
}

test("a container over its memory limit loses one process, and the play fails where the running kubelet says otherwise", () => {
  assert.equal(settingsPutAt("{{ kubelet_conf_dir }}/90-a11ign.conf").singleProcessOOMKill, true);
  const [play] = plays as [Play];
  const conditions = play.tasks.flatMap((task) => task["ansible.builtin.assert"]?.that ?? []);
  assert.ok(conditions.includes("(configz.stdout | from_json).kubeletconfig.singleProcessOOMKill"));
});

test("the containers leave processors, memory and disk for the server itself", () => {
  const { systemReserved, evictionHard } = settingsPutAt("{{ kubelet_conf_dir }}/90-a11ign.conf");
  assert.deepEqual(systemReserved, { cpu: "2", memory: "8Gi" });
  assert.deepEqual(evictionHard, { "memory.available": "4Gi", "nodefs.available": "10%", "imagefs.available": "10%" });
});

test("the cluster's key is for root alone, and nothing of K3s's serves the network", () => {
  const settings = settingsPutAt("/etc/rancher/k3s/config.yaml");
  assert.equal(settings["write-kubeconfig-mode"], "0600");
  assert.deepEqual(settings.disable, ["traefik", "servicelb"]);
});

/** The objects of a file the play gives the cluster. */
const objects = (file: string) => parseAllDocuments(readFileSync(resolve(ANSIBLE, "compute/files", file), "utf8")).map((document) => document.toJS());

test("the two shares are equal, lend to each other, and add up to what the containers may have of the 128 GB server", () => {
  const queues = objects("queues.yaml").filter((each) => each.kind === "ClusterQueue");
  assert.deepEqual(queues.map((queue) => queue.metadata.name), ["foresay", "tests"]);
  for (const { spec } of queues) {
    assert.equal(spec.cohortName, "compute");
    assert.equal(spec.preemption, undefined, "nothing that runs is ended to give a share back");
    const [{ flavors: [{ resources }] }] = spec.resourceGroups;
    assert.deepEqual(resources, [{ name: "cpu", nominalQuota: 15 }, { name: "memory", nominalQuota: "55Gi" }]);
  }
});

test("the classes that order the copies are the ones the command labels them with, first above usual above last", () => {
  const classes = Object.fromEntries(objects("queues.yaml").filter((each) => each.kind === "WorkloadPriorityClass").map((each) => [each.metadata.name, each.value]));
  const named = /^CLASSES = \{'first': '(.+?)', 'last': '(.+?)'\}/m.exec(readFileSync(resolve(ANSIBLE, "compute/files/foresay_turns.py"), "utf8"));
  assert.deepEqual(classes, { [named![1]!]: 100, [named![2]!]: -100 });
});

test("the play reads the classes back, installs what orders the copies before what uses it, and removes the Owner's loop", () => {
  const [play] = plays as [Play];
  const at = (dest: string) => play.tasks.findIndex((task) => (task["ansible.builtin.copy"] ?? (task as Made)["ansible.builtin.template"] as { dest: string } | undefined)?.dest === dest);
  const turns = at("/usr/local/bin/foresay_turns.py");
  assert.ok(turns >= 0 && turns < at("/usr/local/bin/foresay-loop") && turns < at("/usr/local/bin/foresay-gate"));
  assert.equal(settingsMode("/usr/local/bin/foresay_turns.py"), "0755");
  const read = play.tasks.find((task) => String(task["ansible.builtin.command"]).includes("get workloadpriorityclass foresay-first foresay-last"));
  assert.equal((read as Made)["failed_when"], 'order_classes.rc != 0 or order_classes.stdout != "100 -100"');
  assert.ok(play.tasks.some((task) => JSON.stringify((task as Made)["ansible.builtin.file"]) === '{"path":"/usr/local/lib/owner-prio.py","state":"absent"}'));
});

test("a job that names no queue is put in its namespace's own", () => {
  const queues = objects("queues.yaml").filter((each) => each.kind === "LocalQueue");
  assert.deepEqual(queues.map(({ metadata, spec }) => [metadata.namespace, metadata.name, spec.clusterQueue]), [["foresay", "default", "foresay"], ["tests", "default", "tests"]]);
});

type Made = { [field: string]: unknown };
type Attempt = { name: string; taken?: boolean; job: Made };
const attempts = parse(readFileSync(resolve(ANSIBLE, "compute/files/foresay-attempts.yaml"), "utf8"), { merge: true }) as Attempt[];

/** A value of CEL's `a.?b`: what is there, or nothing, and `orValue` for the second. */
class Maybe {
  readonly value: unknown;
  constructor(value: unknown) { this.value = value; }
  at(field: string) { return new Maybe((this.value as Made | undefined)?.[field]); }
  orValue(other: unknown) { return this.value ?? other; }
}

/** What the policy says of a job: the messages of the rules it breaks. The rules are CEL, of which they use `?.`, `has`, `all`, `exists`, `size` and `startsWith`; each is put into JavaScript's words and run. */
function brokenRules(job: Made): string[] {
  const { variables, validations } = objects("foresay-access.yaml").find((each) => each.kind === "ValidatingAdmissionPolicy").spec;
  assert.deepEqual(variables, [{ name: "pod", expression: "object.spec.template.spec" }]);
  const pod = (job as { spec: { template: { spec: Made } } }).spec.template.spec;
  return validations.filter(({ expression }: { expression: string }) => {
    const words = expression
      .replace(/(\w[\w.]*?)((?:\.\?\w+)+)/g, (_, held: string, fields: string) => `(new Maybe(${held}))${fields.replace(/\.\?(\w+)/g, '.at("$1")')}`)
      .replace(/has\(([\w.]+)\)/g, "($1 !== undefined)").replace(/\.all\((\w+), /g, ".every(($1) => ").replace(/\.exists\((\w+), /g, ".some(($1) => ").replaceAll(".size()", ".length");
    return !new Function("Maybe", "variables", `return ${words}`)(Maybe, { pod });
  }).map(({ message }: { message: string }) => message);
}

test("the policy takes a copy of Foresay and refuses each job that asks for one thing more", () => {
  const refused = attempts.map(({ name, job }) => ({ name, broken: brokenRules(job) }));
  assert.deepEqual(refused.filter(({ broken }) => broken.length === 0).map(({ name }) => name), ["a copy of Foresay"]);
  assert.deepEqual(attempts.filter(({ taken }) => taken).map(({ name }) => name), ["a copy of Foresay"]);
  assert.equal(attempts.length, 22);
});

test("each rule of the policy is broken alone by some attempt, so none can go unseen", () => {
  const alone = new Set(attempts.map(({ job }) => brokenRules(job)).filter((broken) => broken.length === 1).flat());
  const { validations } = objects("foresay-access.yaml").find((each) => each.kind === "ValidatingAdmissionPolicy").spec;
  assert.deepEqual(validations.map(({ message }: { message: string }) => message).filter((message: string) => !alone.has(message)), []);
});

test("a copy of Foresay is asked for with the user and the home the play makes", () => {
  const [play] = plays as [Play];
  const user = play.tasks.map((task) => (task as Made)["ansible.builtin.user"] as { uid: number; home: string } | undefined).find(Boolean);
  const { securityContext, volumes } = (attempts[0]?.job as { spec: { template: { spec: { securityContext: Made; volumes: { hostPath?: Made }[] } } } }).spec.template.spec;
  assert.equal(securityContext.runAsUser, user?.uid);
  assert.equal(volumes[0]?.hostPath?.path, user?.home);
});

test("foresay may start, see and end jobs in its own namespace, and nothing more", () => {
  const access = objects("foresay-access.yaml");
  assert.deepEqual(access.filter((each) => /Role$/.test(each.kind)).map((role) => [role.kind, role.metadata.namespace, role.rules]), [["Role", "foresay", [
    { apiGroups: ["batch"], resources: ["jobs"], verbs: ["create", "get", "list", "watch", "delete"] },
    { apiGroups: [""], resources: ["pods", "pods/log"], verbs: ["get", "list", "watch"] },
  ]]]);
  assert.deepEqual(access.filter((each) => /Binding$/.test(each.kind)).map((binding) => [binding.kind, binding.roleRef?.name ?? binding.spec.validationActions]), [["RoleBinding", "driver"], ["ValidatingAdmissionPolicyBinding", ["Deny"]]]);
});
