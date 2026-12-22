/**
 * THE CLOSED SHARE AND THE UPLOAD SERVER ARE REMOVED, AND NOTHING ELSE IS (A11-829).
 *
 * `ansible/remove-upload-services.yml` is run whole by ansible on this machine against a fake control plane. The only edits are where the play looks: each
 * directory it names is moved under a temporary root, each port is one this test owns or knows to be closed, and each pinned SHA-256 becomes that of the fake file.
 * The deletion cannot be undone on the real plane, so every reason to refuse is shown to leave the fake one untouched.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const PLAY_PATH = fileURLToPath(new URL("../ansible/remove-upload-services.yml", import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = Record<string, any>;
const PLAYS: Node[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", PLAY_PATH], { encoding: "utf8" }));

/** Every task, with those inside a block. */
function flatten(tasks: Node[]): Node[] {
  return tasks.flatMap((task) => (task.block ? [task, ...flatten(task.block)] : [task]));
}
const TASKS = PLAYS.flatMap((play) => flatten(play.tasks));
const VARS = PLAYS[1]!.vars;
function taskNamed(name: string): Node {
  const found = TASKS.find((task) => task.name === name);
  assert.ok(found, `the play has no task named "${name}"`);
  return found;
}

const PACKAGES = ["samba", "samba-common", "samba-common-bin", "samba-libs", "samba-vfs-modules", "samba-dsdb-modules", "samba-ad-provision", "python3-samba"];
const DOOMED = ["/etc/samba/smb.conf", "/srv/upload/probe.txt", "/tmp/uploads/test.txt", "/root/upload.py"];
const NEIGHBOURS = ["/etc/samba/keep", "/srv/keep", "/tmp/keep", "/root/keep"];
const REMOVAL = `apt-get remove -y -o APT::Get::AutomaticRemove=false -o APT::Get::Purge=false ${PACKAGES.join(" ")}`;
const SIMULATION = `apt-get -s -o APT::Get::AutomaticRemove=false -o APT::Get::Purge=false remove ${PACKAGES.join(" ")}`;

test("the play names the approved paths, each with the content that was approved, and no other", () => {
  assert.deepEqual(VARS.doomed_files.map((file: Node) => file.path), DOOMED);
  for (const file of VARS.doomed_files) assert.match(file.sha256, /^[0-9a-f]{64}$/, file.path);
  assert.deepEqual(VARS.doomed_directories, [{ path: "/srv/upload", holds: "probe.txt" }, { path: "/tmp/uploads", holds: "test.txt" }]);
  assert.deepEqual(VARS.samba_packages, PACKAGES);
});

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

test("the outside probe says which ports accept a connection and what the kept server answers", async () => {
  const open = createServer((socket) => socket.end());
  const gone = createServer();
  const web = createHttpServer((_request, response) => response.end("ok"));
  const [openPort, closedPort, webPort] = [await listen(open), await listen(gone), await listen(web)];
  await new Promise((resolve) => gone.close(resolve));
  try {
    const { stdout } = await promisify(execFile)("python3", ["-I", "-c", String(VARS.outside_probe), "127.0.0.1", String(webPort), String(openPort), String(closedPort)]);
    assert.deepEqual(stdout.trim().split("\n"), [`${openPort} open`, `${closedPort} closed`, `${webPort} HTTP 200`]);
  } finally {
    open.close();
    web.close();
  }
});

test("the only remote group is the control plane, and nothing is delegated anywhere but here", () => {
  assert.deepEqual(PLAYS.map((play) => play.hosts), ["localhost", "a11y_control"]);
  assert.deepEqual([...new Set(TASKS.map((task) => task.delegate_to).filter(Boolean))], ["localhost"]);
});

test("8099's service is only ever read: `systemctl show`, never stopped, started or restarted", () => {
  const naming = TASKS.filter((task) => !task.block && JSON.stringify(task).includes("a11y-bootstrap") && !task["ansible.builtin.assert"]);
  assert.equal(naming.length, 2, "positive control: the two reads of its MainPID are found");
  for (const task of naming) assert.deepEqual(task["ansible.builtin.command"].argv.slice(0, 2), ["systemctl", "show"], task.name);
});

// A package module goes to this machine's own package database, not to a command the fake plane can stand in for.
test("the play uses no module that removes packages by itself", () => {
  const modules = new Set(TASKS.flatMap((task) => Object.keys(task).filter((key) => key.startsWith("ansible."))));
  const expected = ["assert", "command", "debug", "include_tasks", "set_fact", "shell", "stat", "uri"];
  assert.deepEqual([...modules].sort(), expected.map((name) => `ansible.builtin.${name}`));
});

const NO_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0 ? false : "ansible-playbook is not installed on this machine, so the play cannot be run";

const lines = (...stdout: string[]) => ({ stdout_lines: stdout });
const stats = (present: string[] = []) => ({
  results: [...DOOMED, "/srv/upload", "/tmp/uploads"].map((item) => ({ item, stat: { exists: present.includes(item) } })),
});

/** What the play registers on a control plane that is as promised. */
const REMOVED = {
  paths_after: stats(), packages_after: lines("samba config-files", "samba-libs not-installed"),
  tcp_listeners: lines(), udp_sockets: lines(),
  outside: lines("139 closed", "445 closed", "8100 closed", "8099 HTTP 200"),
  bootstrap_http: { status: 200 }, bootstrap_before: { stdout: "24051" }, bootstrap_after: { stdout: "24051" },
};

/** The play's own two judging tasks, run by ansible on this machine over these registered results. */
function judge(registered: Record<string, unknown>): { passed: boolean; said: string } {
  const root = mkdtempSync(join(tmpdir(), "remove-upload-verdict-"));
  try {
    const tasks = [taskNamed("Collect the read-back"), taskNamed("The share and the upload server are gone and 8099 was left alone")];
    const play = [{ hosts: "localhost", gather_facts: false, vars: { ...VARS, ...registered }, tasks }];
    writeFileSync(join(root, "verdict.yml"), JSON.stringify(play));
    const run = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", join(root, "verdict.yml")], { cwd: root, encoding: "utf8" });
    return { passed: run.status === 0, said: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the verdict passes the promised state", { skip: NO_ANSIBLE }, () => {
  const verdict = judge(REMOVED);
  assert.equal(verdict.passed, true, verdict.said);
});

test("the verdict fails on any one difference", { skip: NO_ANSIBLE }, () => {
  const differences = {
    paths_after: stats(["/tmp/uploads"]),
    packages_after: lines("samba-libs half-configured"),
    tcp_listeners: lines("LISTEN 0 5 0.0.0.0:8100 0.0.0.0:*"),
    udp_sockets: lines("UNCONN 0 0 0.0.0.0:137 0.0.0.0:*"),
    outside: lines("139 closed", "445 open", "8100 closed", "8099 HTTP 200"),
    bootstrap_http: { status: -1 },
    bootstrap_after: { stdout: "99" },
  };
  for (const [name, value] of Object.entries(differences)) {
    const verdict = judge({ ...REMOVED, [name]: value });
    assert.equal(verdict.passed, false, name);
    assert.match(verdict.said, /not in the state this play promises/, `${name}: ${verdict.said}`);
  }
});

/** Every file and directory under `root`, by its path there, with a file's content: a deletion, a move or a rewrite changes it. */
function treeUnder(root: string): Record<string, string> {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(entries.map((entry) => [join(entry.parentPath, entry.name), entry] as const).sort(([a], [b]) => a.localeCompare(b))
    .map(([path, entry]) => [relative(root, path), entry.isFile() ? readFileSync(path, "utf8") : entry.isDirectory() ? "directory" : "link"]));
}

const EXECUTABLE = 0o755;
const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, EXECUTABLE);
};

/** The commands of a control plane whose Samba is stopped but installed. Each call is written to `$FAKE/calls`; what a test changes is a file under `$FAKE`. */
function writeFakeCommands(bin: string, fake: string) {
  const record = `printf '%s\\n' "\${0##*/} $*" >>"$FAKE/calls"`;
  writeFileSync(join(fake, "installed"), `${PACKAGES.join("\n")}\n`);
  writeFileSync(join(fake, "shares"), "[global]\n[upload]\n");
  writeFileSync(join(fake, "listeners"), "");
  writeFileSync(join(fake, "also"), "");
  script(join(bin, "systemctl"), `${record}\necho 24051`);
  // As the real `ss` does, a listener is shown only to a filter that asks for its port.
  script(join(bin, "ss"), `${record}
[ ! -e "$FAKE/ss-fails" ] || exit 1
[ "$1" = -Hltn ] || exit 0
while read -r port; do case "$2" in *"sport = :$port "*) echo "LISTEN 0 5 0.0.0.0:$port 0.0.0.0:*" ;; esac; done <"$FAKE/listeners"`);
  for (const name of ["apt", "dpkg", "kill"]) script(join(bin, name), record);
  script(join(bin, "testparm"), `${record}\ncat "$FAKE/shares"`);
  script(join(bin, "dpkg-query"), `${record}
shift 2
for name in "$@"; do
  if grep -qx -- "$name" "$FAKE/installed"; then echo "$name installed"; else echo "$name config-files"; fi
done`);
  script(join(bin, "apt-get"), `${record}
case "$1" in
  -s) sed 's/.*/Remv & [1]/' "$FAKE/installed"; cat "$FAKE/also" ;;
  remove) : >"$FAKE/installed" ;;
esac`);
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
const contentOf = (file: string) => `the control plane's ${file}\n`;

/** A copy of the play under `root`, beside a fake plane that still holds everything, and what a test needs to run it and look. */
async function buildFakePlane(root: string, webPort: number) {
  const [plane, bin, fake, ansible] = ["plane", "bin", "fake", "ansible"].map((name) => join(root, name)) as [string, string, string, string];
  for (const directory of [bin, fake, join(ansible, "tasks")]) mkdirSync(directory, { recursive: true });
  for (const file of [...DOOMED, ...NEIGHBOURS]) {
    mkdirSync(dirname(join(plane, file)), { recursive: true });
    writeFileSync(join(plane, file), contentOf(file));
  }
  const ports: Record<string, number> = { 139: await freePort(), 445: await freePort(), 8100: await freePort(), 8099: webPort };
  writeFakeCommands(bin, fake);
  let play = readFileSync(PLAY_PATH, "utf8");
  for (const { path, sha256: pinned } of VARS.doomed_files) play = play.replace(pinned, sha256(contentOf(path)));
  writeFileSync(join(ansible, "play.yml"), play
    .replace(/(?<![\w}])\/(etc\/samba|root|srv\/upload|tmp\/uploads)(?![\w-])/g, (directory) => `${plane}${directory}`)
    .replace(/\b(139|445|8100|8099)\b/g, (port) => String(ports[port])));
  cpSync(join(dirname(PLAY_PATH), "tasks"), join(ansible, "tasks"), { recursive: true });
  writeFileSync(join(ansible, "inventory.yml"), JSON.stringify({ all: { children: { a11y_control: { hosts: {
    "fake-plane": { ansible_host: "127.0.0.1", ansible_connection: "local", ansible_python_interpreter: "{{ ansible_playbook_python }}" },
  } } } } }));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, A11Y_PVE_KEY: "unused", ANSIBLE_HOME: join(root, "home") };
  const callLog = join(fake, "calls");
  return {
    plane, fake, ports,
    tree: () => treeUnder(plane),
    calls: () => (existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n") : []),
    run: (...flags: string[]) => promisify(execFile)("ansible-playbook", ["-i", "inventory.yml", "play.yml", ...flags], { cwd: ansible, env })
      .then(({ stdout }) => ({ passed: true, said: stdout }), (error) => ({ passed: false, said: `${error.stdout}${error.stderr}` })),
  };
}

type FakePlane = Awaited<ReturnType<typeof buildFakePlane>>;

async function withFakePlane(body: (plane: FakePlane) => Promise<void>, status = 200) {
  const root = mkdtempSync(join(tmpdir(), "remove-upload-plane-"));
  const web = createHttpServer((_request, response) => response.writeHead(status).end("ok"));
  try {
    await body(await buildFakePlane(root, await listen(web)));
  } finally {
    web.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Every call to a fake command that is not one of the play's known reads: what changed the plane, or could have. */
const changingCalls = (plane: FakePlane) =>
  plane.calls().filter((call) => !/^(systemctl show|ss -Hl[tu]n|testparm -s|dpkg-query --show|apt-get -s) /.test(`${call} `));

/** The recap of the fake plane's own line, as `changed=N`. */
const changed = (said: string) => said.match(/^fake-plane\s.*?(changed=\d+)/m)?.[1];

test("--check passes and changes nothing, the run removes exactly the named things, and a second run changes nothing", { skip: NO_ANSIBLE }, async () => {
  await withFakePlane(async (plane) => {
    const before = plane.tree();
    const checked = await plane.run("--check");
    assert.equal(checked.passed, true, checked.said);
    assert.deepEqual(plane.tree(), before, checked.said);
    assert.deepEqual(changingCalls(plane), []);

    const first = await plane.run();
    assert.equal(first.passed, true, first.said);
    const removed = new Set([...DOOMED, "/srv/upload", "/tmp/uploads"].map((path) => path.slice(1)));
    assert.deepEqual(plane.tree(), Object.fromEntries(Object.entries(before).filter(([path]) => !removed.has(path))), first.said);
    assert.ok(plane.calls().includes(SIMULATION), plane.calls().join("; "));
    assert.deepEqual(changingCalls(plane), [REMOVAL]);

    const second = await plane.run();
    assert.equal(second.passed, true, second.said);
    assert.equal(changed(second.said), "changed=0", second.said);
    assert.deepEqual(changingCalls(plane), [REMOVAL]);
  });
});

/** One reason to refuse each, made on a fake plane that would otherwise pass. */
const REASONS: Record<string, { arrange: (plane: FakePlane) => void; says: RegExp }> = {
  "a hidden file in the shared folder": { arrange: ({ plane }) => writeFileSync(join(plane, "srv/upload/.hidden"), "x"), says: /holds more than probe\.txt/ },
  "a subdirectory among the uploads": { arrange: ({ plane }) => mkdirSync(join(plane, "tmp/uploads/more")), says: /holds more than test\.txt/ },
  "a link where a test file was": {
    arrange: ({ plane }) => {
      rmSync(join(plane, "root/upload.py"));
      symlinkSync("keep", join(plane, "root/upload.py"));
    },
    says: /upload\.py is not a plain file/,
  },
  ...Object.fromEntries(DOOMED.map((file) => [`a changed ${file}`, {
    arrange: ({ plane }: FakePlane) => writeFileSync(join(plane, file), "somebody else's work\n"),
    says: /has changed: sha256/,
  }])),
  "another share": { arrange: ({ fake }) => writeFileSync(join(fake, "shares"), "[global]\n[upload]\n[homes]\n"), says: /another share: homes/ },
  ...Object.fromEntries(["139", "445", "8100"].map((port) => [`port ${port} listening again`, {
    arrange: ({ fake, ports }: FakePlane) => writeFileSync(join(fake, "listeners"), `${ports[port]}\n`),
    says: /listening again/,
  }])),
  "an `ss` that fails": { arrange: ({ fake }) => writeFileSync(join(fake, "ss-fails"), ""), says: /REFUSED|non-zero return code/ },
  "apt purging instead of removing": { arrange: ({ fake }) => writeFileSync(join(fake, "also"), "Purg samba-common [1]\n"), says: /outside the approved set: Purg samba-common/ },
  "apt configuring a package on the way": { arrange: ({ fake }) => writeFileSync(join(fake, "also"), "Conf nfs-common (1)\n"), says: /outside the approved set: Conf nfs-common/ },
  "apt removing a package outside Samba": { arrange: ({ fake }) => writeFileSync(join(fake, "also"), "Remv nfs-common [1]\n"), says: /outside the approved set: Remv nfs-common/ },
  "apt installing a package": { arrange: ({ fake }) => writeFileSync(join(fake, "also"), "Inst samba [2]\n"), says: /outside the approved set: Inst samba/ },
};

for (const [reason, { arrange, says }] of Object.entries(REASONS)) {
  test(`${reason} stops the play with nothing changed`, { skip: NO_ANSIBLE }, async () => {
    await withFakePlane(async (plane) => {
      arrange(plane);
      const before = plane.tree();
      const run = await plane.run();
      assert.equal(run.passed, false, run.said);
      assert.match(run.said, says);
      assert.deepEqual(plane.tree(), before, run.said);
      assert.deepEqual(changingCalls(plane), []);
    });
  });
}

const SERVICE_UNAVAILABLE = 503;

test("8099 not answering 200 stops the play with nothing changed", { skip: NO_ANSIBLE }, async () => {
  await withFakePlane(async (plane) => {
    const before = plane.tree();
    const run = await plane.run();
    assert.equal(run.passed, false, run.said);
    assert.match(run.said, /must answer before anything changes[\s\S]*503/);
    assert.deepEqual(plane.tree(), before, run.said);
    assert.deepEqual(changingCalls(plane), []);
  }, SERVICE_UNAVAILABLE);
});
