/**
 * NOTHING THAT RUNS ON A CLOCK INSTALLS ANYTHING (A11-205, docs/adr/0001).
 *
 * The decision: nothing on a fleet box upgrades by itself; a person edits `deploy-pins.json` and runs `fleet:patch -- --apply`. The 28-day patch window
 * was a timer that ran an installing play, so the check that replaces it is not "the timer is gone" but "no unit control ships can start an installing play".
 *
 * THREE READINGS, each over every file that could hold the answer:
 *
 *   1. EVERY SYSTEMD UNIT control ships (`ansible/files/*.service`, and any `[Service]` text inside a playbook such as the old `patch-schedule.yml`) runs commands
 *      from an ALLOWLIST of read-only or freeze-only ones, each with the reason it is safe. A command the list does not name FAILS, so the next timer someone adds is
 *      classified by an argument, not by luck. The old patch window's `ExecStart` is a fixture below and is refused.
 *   2. NO FILE THAT THE FREEZE RUNS reaches an install module: `freeze.yml` (the play, the role's freeze, attempt and Copilot eviction files, and the eviction's module)
 *      and `freeze-proof.yml`.
 *   3. NO SCHEDULED TASK ON A BOX runs an installer or an updater.
 *
 * The allowlist is a list of what each unit IS, restated here as literals: the file itself cannot be trusted to say it is safe. EACH CONTROL runs the same
 * predicate on a mutation, so it is shown to fail on the defect.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deriveShippedUnits } from "../control-unit-drift.ts";
import { BATCH_TIMEOUT_MS, DEADLINE_MS } from "../fleet-leases/freeze-daily.ts";
import { END_OF_DAY_HOUR_UTC } from "../fleet-leases/freeze-day.ts";
import { WAKE_DEADLINE_MS } from "../fleet-wake.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ANSIBLE = `${ROOT}ansible/`;
const read = (relative: string) => readFileSync(`${ROOT}${relative}`, "utf8");

/** A command a unit may run, and WHY it installs nothing. A reason, never a bare pattern. */
const ALLOWED: Array<{ command: RegExp; why: string }> = [
  { command: /^\/usr\/bin\/env ansible-playbook freeze\.yml$/,
    why: "The daily freeze: the role's freeze.yml, which sets policy values, disables services and tasks, and renames and firewalls the Edge updater, then its copilot.yml, which removes the Copilot apps and installs nothing. No install module is reachable from either (reading 2)." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/fleet-leases\/freeze-daily\.ts$/,
    why: "The daily freeze, booked (A11-244): it takes a lease on each box, wakes one that is off with the magic packet (A11-835), then runs `ansible-playbook freeze.yml --limit <boxes>` (the freeze, then the Copilot eviction, which installs nothing) and nothing else. The test below reads its source and refuses any other program or playbook (reading 2 covers freeze.yml itself)." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/fleet-drift\.ts --record$/,
    why: "The hourly drift check: it asks each box's /health what it runs, compares that with deploy-pins.json and writes runs/fleet-drift.json. It reads; `fleet-drift.ts` starts no process and runs no play (the test below reads it)." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/fleet-sweep\.ts$/,
    why: "The fleet sweep (A11-735): it wakes a silent box with the unauthenticated magic packet, reads /health and writes /var/lib/a11y-fleet-sweep/since.json; the wake also refreshes the wake proof auto-off reads, as fleet:wake does. It starts no process and runs no play (the test below reads it)." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/fleet-auto-off\.ts --apply$/,
    why: "Powers an idle worker off through sleep.yml. A shutdown, never an install." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/gate-heartbeat\.ts$/,
    why: "Posts the gate's heartbeat. Read-only on the fleet." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/fleet-jobs\/src\/fleet-jobs\/service\.ts$/,
    why: "The fleet job service (A11-243): a long-lived process, not a timer. It sends each worker its own /capture, wakes a box only through fleet-wake as lab:job does, and writes records to its store; it starts no play and names no playbook (src/fleet-jobs/fleet-jobs-unit.test.ts reads its sources). It installs nothing on any box." },
  { command: /^\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/checkout-follow\/jobs-copy\.ts$/,
    why: "Keeps the job service on main (A11-839, A11-1068): it installs control's own published layers, from the lockfile, into control's own version folders under /root/fleet-jobs-versions through fleet-jobs-install.yml, and reaches no fleet box. The test below reads its sources and refuses any other playbook." },
  { command: /^%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/checkout-follow\/cli-copy\.ts$/,
    why: "Keeps the agents host's `fleet` command on main (A11-839): it installs control's own packages, from the lockfile, into control's own version folders under ~/.atomaut through fleet-cli-agents-install.yml, and reaches no fleet box. The test below reads its sources and refuses any other playbook." },
  { command: /^%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/fleet-figures\/push\.ts$/,
    why: "The figures sender (A11-1061), on the agents host: it asks the control machine the two read-only commands `figures` and `errors` over the `fleet` command's own route, and posts the answers to the monitoring store. It starts no play and installs nothing anywhere. The test below reads its sources." },
  { command: /^%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/compute-figures\/push\.ts$/,
    why: "The compute server's figures sender (A11-1261), on the agents host: it runs `foresay-server figures`, which the server's gate answers without changing anything, and posts the numbers to the monitoring store. It starts no play and installs nothing anywhere. The test below reads its sources." },
  { command: /^%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/fleet-trial-waits\/end-idle\.ts$/,
    why: "Ends an idle trial (A11-1092), on the agents host: it runs `pnpm run fleet:deploy -- --limit=<one box>`, never `--trial`, the ordinary way back to the manifest, for the one box the control machine booked. After its report it starts the read-only drift check over ssh (`a11y-fleet-drift.service`, A11-1166). It CHANGES that box, to what deploy-pins.json names, and upgrades nothing past it. The test below reads its source." },
  { command: /^\/bin\/bash \/root\/fleet-bootstrap\/src\/provisioning\/bare-metal\/serve-bootstrap\.sh \/root\/\.ssh\/a11y-witness_ed25519\.pub \/root\/control\/deploy-pins\.json 8099$/,
    why: "The install server (A11-827): it serves four files over HTTP to a box that asks, answering GET and HEAD only. It starts nothing on any box." },
  { command: /^\/usr\/local\/bin\/foresay_tidy\.py auto$/,
    why: "Foresay's old passes, once a day on the compute server (A11-1239), as its user foresay. Neither read-only nor freeze-only: it DELETES raw readings and scoring scratch below that user's own data folder, by the rule at the head of the script, and only lists until a removal was made by hand. It installs nothing, starts only `systemctl` and reaches no fleet box. The test below reads its source." },
  { command: /^\/usr\/bin\/systemd-run --unit=a11y-job-corpus-snapshot /,
    why: "Dispatches the corpus snapshot as a lab job on the lab host. It touches no fleet box." },
];

/** The commands a unit's follow-main and skip-condition steps may run: they read systemd, move control's own checkout and install its packages, and install nothing on a box. */
const ALLOWED_GUARDS: Array<{ command: RegExp; why: string }> = [
  { command: /^-?\/usr\/bin\/systemctl (reset-failed|stop) a11y-job-corpus-snapshot$/, why: "Clears the corpus snapshot's own lab job before it is dispatched again." },
  { command: /^\/bin\/sh -c 'playing=\$\$\(systemctl list-units (?:[\w .,=-]|"a11y-fleet-deploy-\*\.service")*\) \|\| exit 1; test -z "\$\$playing" \|\| \{ echo "[^"]*"; exit 1; \}'$/,
    why: "The daily freeze's skip condition: it asks systemd whether a play is running, and moves nothing." },
  { command: /^\/bin\/sh -c '\{ systemctl list-units (?:[\w .,=-]|"a11y-fleet-deploy-\*\.service")*; echo "list-units-exit:\$\$\?"; \} \| \/usr\/bin\/node [\w ./-]*fleet-sweep\.ts --play-guard'$/,
    why: "The sweep's skip condition: it hands systemd's list of running plays to the tested guard, and moves nothing." },
  { command: /^-?\/bin\/sh -c 'exec \/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/checkout-follow\/follow\.ts'$/,
    why: "Follows main (A11-839): it fast-forwards control's own checkout /root/control and installs control's own published layers there, from the lockfile, and reaches no fleet box. The test below reads its sources and names every program and playbook they can start." },
  { command: /^-\/bin\/sh -c 'timeout 60 git fetch --quiet origin \+refs\/heads\/main:refs\/remotes\/origin\/main && git merge --ff-only --quiet origin\/main'$/,
    why: "The install server follows main before it serves (A11-827). It moves only the server's own checkout, /root/fleet-bootstrap, never a box." },
];

type Exec = { key: string; command: string };

/** Every `Exec*=` line of a unit's text, with its `\` continuations joined. */
function execsOf(unit: string): Exec[] {
  const joined = unit.replace(/\s*\\\n\s*/g, " ");
  return [...joined.matchAll(/^\s*(Exec[A-Za-z]*)=(.*)$/gm)].map((m) => ({ key: m[1], command: m[2].trim() }));
}

/** Why a command is not allowed, or null when the allowlist names it. `ExecStart` must be a main command; the others may also be guards. */
function refusal({ key, command }: Exec): string | null {
  const lists = key === "ExecStart" ? [ALLOWED] : [ALLOWED, ALLOWED_GUARDS];
  return lists.some((list) => list.some((entry) => entry.command.test(command))) ? null : `${key}=${command.slice(0, 160)}`;
}

/** The text of every unit control ships: the files, and any `[Service]` text a playbook writes. */
function shippedUnits(): Array<{ source: string; text: string }> {
  const files = readdirSync(`${ANSIBLE}files`).filter((name) => name.endsWith(".service"))
    .map((name) => ({ source: `ansible/files/${name}`, text: read(`ansible/files/${name}`) }));
  const embedded = readdirSync(ANSIBLE).filter((name) => name.endsWith(".yml") && existsSync(`${ANSIBLE}${name}`))
    .map((name) => ({ source: `ansible/${name}`, text: read(`ansible/${name}`) }))
    .filter(({ text }) => /^\s*\[Service\]\s*$/m.test(text));
  return [...files, ...embedded];
}

const unitViolations = (units: Array<{ source: string; text: string }>): string[] =>
  units.flatMap(({ source, text }) => execsOf(text).map(refusal).filter((r): r is string => r !== null).map((r) => `${source}: ${r}`));

/** The old patch window's service, as it stood at `origin/main` before A11-205: the thing this whole test exists to refuse. */
const OLD_PATCH_WINDOW_UNIT = `[Service]
Type=oneshot
ExecStart=/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs /root/control/src/fleet-playbook.ts --playbook=patch.yml --apply --scheduled --window-days=28 --retry-days=7 --weekday=6 --window-start-hour=2 --window-end-hour=6
`;

test("every unit control ships runs only commands on the read-only or freeze-only allowlist", () => {
  const units = shippedUnits();
  assert.ok(units.length >= 4, `positive control: found ${units.length} units, so the reading is not of nothing`);
  assert.deepEqual(unitViolations(units), [], "a unit control ships starts a command that is not on the allowlist");
  for (const unit of ["a11y-fleet-freeze-daily", "a11y-fleet-drift"]) {
    assert.ok(units.some(({ source }) => source === `ansible/files/${unit}.service`), `${unit} is among them`);
  }
});

test("the daily removal of Foresay's old passes (A11-1239) starts systemctl and no other program", () => {
  const source = read("ansible/compute/files/foresay_tidy.py");
  assert.deepEqual(source.match(/subprocess\.\w+\([^,)]*/g), ["subprocess.run(['systemctl'"]);
  assert.doesNotMatch(source, /os\.(system|popen|exec\w*|spawn\w*)\(/);
});

test("control: the old patch window's service, and any unit that starts an installing play, is REFUSED", () => {
  assert.deepEqual(unitViolations([{ source: "patch-schedule.yml (before A11-205)", text: OLD_PATCH_WINDOW_UNIT }]).length, 1);
  for (const command of [
    "/usr/bin/env ansible-playbook patch.yml",
    "/usr/bin/env ansible-playbook provision-role.yml",
    "/usr/bin/env ansible-playbook deploy.yml",
    "/usr/bin/env ansible-playbook freeze.yml patch.yml",
    "/usr/bin/env ansible-playbook freeze-proof.yml",
    "/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs /root/control/src/fleet-playbook.ts --playbook=freeze.yml",
    "/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs /root/control/src/fleet-playbook.ts --playbook=patch.yml --apply",
    "/usr/bin/pnpm run fleet:patch -- --apply",
  ]) {
    assert.equal(unitViolations([{ source: "x", text: `[Service]\nExecStart=${command}\n` }]).length, 1, command);
  }
  // A guard step may not be an install either, and ExecStartPre does not widen what ExecStart may be.
  assert.equal(unitViolations([{ source: "x", text: "[Service]\nExecStartPre=/usr/bin/env ansible-playbook patch.yml\nExecStart=/usr/bin/env ansible-playbook freeze.yml\n" }]).length, 1);
  assert.equal(unitViolations([{ source: "x", text: "[Service]\nExecStartPre=/bin/sh -c 'git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main && git merge --ff-only --quiet origin/main'\n" }]).length, 1,
    "nor may a step move control's checkout without its packages, as the units did until A11-839");
  const hiddenInGuard = "[Service]\nExecCondition=/bin/sh -c '{ systemctl list-units a.service; ansible-playbook patch.yml; echo \"list-units-exit:$$?\"; } | /usr/bin/node /root/control/src/fleet-sweep.ts --play-guard'\n";
  assert.equal(unitViolations([{ source: "x", text: hiddenInGuard }]).length, 1, "a play hidden inside a skip condition");
  assert.equal(unitViolations([{ source: "x", text: "[Service]\nExecStart=/bin/sh -c 'playing=$$(systemctl list-units --no-legend)'\n" }]).length, 1, "a guard command is not a main command");
});

test("control: the units that ship are each read, including a continuation line, so a command hidden after a backslash is seen", () => {
  const hidden = "[Service]\nExecStart=/usr/bin/env ansible-playbook freeze.yml \\\n  patch.yml\n";
  assert.equal(unitViolations([{ source: "x", text: hidden }]).length, 1);
  assert.equal(execsOf(hidden)[0].command, "/usr/bin/env ansible-playbook freeze.yml patch.yml");
});

test("the patch window is gone: no unit, playbook or package script installs or starts it", () => {
  assert.equal(existsSync(`${ANSIBLE}patch-schedule.yml`), false, "patch-schedule.yml is deleted");
  for (const unit of ["a11y-fleet-patch-window.service", "a11y-fleet-patch-window.timer"]) {
    assert.equal(existsSync(`${ANSIBLE}files/${unit}`), false, unit);
  }
  const freezeSchedule = read("ansible/freeze-schedule.yml");
  assert.match(freezeSchedule, /removed_patch_window_units:\n\s+- a11y-fleet-patch-window\.timer\n\s+- a11y-fleet-patch-window\.service/, "the schedule removes the old pair from the control plane");
  assert.match(freezeSchedule, /state: absent/, "and deletes their files");
  assert.match(freezeSchedule, /patch_window_files\.stdout \| trim \| length == 0/, "and reads the removal back");
  // The package scripts are pinned in `scripts/control-commands.test.ts`: the package.json this test sees laid inside the core carries no `scripts`.
});

test("the hourly drift check READS: its program starts no process and runs no play, and its unit is the only thing that schedules it", () => {
  const program = read("src/fleet-drift.ts").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");
  assert.doesNotMatch(program, /child_process|spawn|execFile|ansible|systemctl|\bssh\b/, "fleet-drift.ts must not run anything");
  const unit = read("ansible/files/a11y-fleet-drift.service");
  assert.match(unit, /^ExecStart=.*\/root\/control\/src\/fleet-drift\.ts --record$/m);
  assert.match(read("ansible/files/a11y-fleet-drift.timer"), /^OnCalendar=\*-\*-\* \*:\d\d:00$/m, "hourly");
  // negative control: the predicate sees a program that does run something
  assert.match("import { spawnSync } from 'node:child_process';", /child_process|spawn/);
});

/** The wrapper's code with its comments taken out, so a sentence about a playbook is not read as starting one. */
const wrapperProgram = (): string => read("src/fleet-leases/freeze-daily.ts").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");

test("the daily freeze's wrapper (A11-244) can start only `ansible-playbook freeze.yml`: one spawn, one program, one playbook", () => {
  const program = wrapperProgram();
  const spawns = [...program.matchAll(/\bspawn(?:Sync)?\(([^\n]*)/g)].map((m) => m[1]);
  assert.equal(spawns.length, 1, "the wrapper starts exactly one process");
  assert.match(program, /program = "ansible-playbook"/, "and the program it starts by default is ansible-playbook, which is what main() uses");
  assert.match(spawns[0], /^program, \["freeze\.yml", "--limit", boxes\.join\(","\), "-e", `freeze_record_path=\$\{recordPath\}`\]/);
  assert.deepEqual([...program.matchAll(/["'`]([\w./-]+\.yml)["'`]/g)].map((m) => m[1]), ["freeze.yml"], "no other playbook is named");
  assert.doesNotMatch(program, /\b(exec|execSync|execFile|execFileSync|fork)\(|\bsystemctl\b|\bssh\b|fleet-playbook/, "and it reaches no other way of running a command");
  assert.doesNotMatch(program, INSTALLERS, "and names no install module");
  // negative control: the playbook reading sees a second playbook
  assert.deepEqual([..."run('patch.yml'); run('freeze.yml')".matchAll(/["'`]([\w./-]+\.yml)["'`]/g)].map((m) => m[1]), ["patch.yml", "freeze.yml"]);
});

test("the freeze unit runs the wrapper, from the same working directory and under the same skip condition as before", () => {
  const unit = read("ansible/files/a11y-fleet-freeze-daily.service");
  assert.deepEqual(execsOf(unit).filter(({ key }) => key === "ExecStart").map(({ command }) => command),
    ["/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs /root/control/src/fleet-leases/freeze-daily.ts"]);
  assert.match(unit, /^WorkingDirectory=\/root\/control\/ansible$/m);
  assert.match(unit.replace(/\s*\\\n\s*/g, " "), /^ExecCondition=.*a11y-fleet-patch\.service/m);
  assert.match(unit, /^TimeoutStartSec=3h$/m);
  assert.ok(3 * 3_600_000 > DEADLINE_MS + WAKE_DEADLINE_MS + BATCH_TIMEOUT_MS, "and that is over the longest a firing can take");
});

test("A11-835: the freeze fires hourly from 04:11, so a play that runs at 04:11 costs an hour and not the day, and some firings are left after the end of the day", () => {
  const [, first, last] = /^OnCalendar=\*-\*-\* (\d\d)\.\.(\d\d):11:00$/m.exec(read("ansible/files/a11y-fleet-freeze-daily.timer")) ?? [];
  assert.deepEqual([first, last], ["04", "23"]);
  assert.ok(Number(last) > END_OF_DAY_HOUR_UTC, "a box missed at the end of the day can still be frozen that day");
  const condition = read("ansible/files/a11y-fleet-freeze-daily.service").replace(/\s*\\\n\s*/g, " ").match(/^ExecCondition=.*$/m)?.[0] ?? "";
  for (const play of ["deploy", "provision-role", "patch", "freeze", "freeze-proof", "recover", "os-rollback"]) assert.ok(condition.includes(`a11y-fleet-${play}.service`), play);
});

test("the fleet sweep wakes and READS: its program starts no process and runs no play, and its unit and timer are the ones the plan names", () => {
  const program = read("src/fleet-sweep.ts").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");
  assert.doesNotMatch(program, /child_process|spawn|execFile|ansible|systemctl|\bssh\b/, "fleet-sweep.ts must not run anything");
  const unit = read("ansible/files/a11y-fleet-sweep.service");
  assert.deepEqual(execsOf(unit).filter(({ key }) => key === "ExecStart").map(({ command }) => command),
    ["/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs /root/control/src/fleet-sweep.ts"]);
  assert.match(unit, /^StateDirectory=a11y-fleet-sweep$/m);
  const flat = unit.replace(/\s*\\\n\s*/g, " ");
  assert.match(flat, /^ExecStartPre=[^-].*\/checkout-follow\/follow\.ts'$/m, "it follows main first, and a follow that failed fails the sweep");
  const condition = flat.match(/^ExecCondition=.*$/m)?.[0] ?? "";
  for (const play of ["deploy", "provision-role", "patch", "freeze", "freeze-proof", "recover", "os-rollback"]) {
    assert.ok(condition.includes(`a11y-fleet-${play}.service`), `the running-play guard is an ExecCondition naming ${play}`);
  }
  assert.match(condition, /echo "list-units-exit:\$\$\?".*fleet-sweep\.ts --play-guard/, "the condition hands the list and its exit status to the tested guard");
  assert.match(read("ansible/files/a11y-fleet-sweep.timer"), /^OnCalendar=\*-\*-\* \*:05\/15:00$/m, "every 15 minutes, at :05, :20, :35 and :50");
  const derived = deriveShippedUnits({ playbooks: () => readdirSync(ANSIBLE).filter((name) => name.endsWith(".yml")).map((name) => read(`ansible/${name}`)) });
  assert.ok("units" in derived && derived.units.includes("a11y-fleet-sweep.timer") && derived.units.includes("a11y-fleet-sweep.service"), "control-unit-drift derives the pair as shipped");
});

/** `entry` and every module it imports at run time (`import type` is erased), by path from the root, with their code. */
function sourcesFrom(entry: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (url: URL): void => {
    const path = url.pathname.slice(ROOT.length);
    if (found.has(path)) return;
    const code = readFileSync(url, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    found.set(path, code);
    for (const [statement, spec] of code.matchAll(/^(?:import\s+|(?:import|export)\b[^"';=]*?\bfrom\s+)["']([^"']+)["']/gm)) {
      if (!/^(?:import|export) type /.test(statement) && spec!.startsWith(".")) walk(new URL(spec!, url));
    }
  };
  walk(new URL(`file://${ROOT}${entry}`));
  return found;
}

test("the figures sender (A11-1061) can start ssh or a shell to ask two read-only commands, and reaches no playbook, install or wake", () => {
  const sources = sourcesFrom("src/fleet-figures/push.ts");
  // The whole of what it can reach: a new import fails here and is classified by an argument, as a new unit is.
  // `checkout-follow/state.ts` and `failure.ts` (A11-1068): the sender reads this host's own updater's state file. Both import Node's built-ins only and start nothing.
  assert.deepEqual([...sources.keys()].sort(), [
    "src/checkout-follow/failure.ts", "src/checkout-follow/state.ts",
    "src/control-plane-checkout.ts", "src/control-plane-fleet.ts", "src/control-plane-host.ts", "src/fleet-asleep/asleep.ts", "src/fleet-figures/box-watch.ts", "src/fleet-figures/errors.ts",
    "src/fleet-figures/figures.ts", "src/fleet-figures/kinds.ts", "src/fleet-figures/leased.ts", "src/fleet-figures/metrics-address.ts", "src/fleet-figures/outbox.ts", "src/fleet-figures/push.ts",
    "src/fleet-figures/remote-write.ts", "src/fleet-figures/silence.ts", "src/fleet-jobs/paths.ts", "src/fleet-jobs/route.ts", "src/fleet-jobs/store.ts", "src/fleet-jobs/types.ts", "src/fleet-leases/types.ts",
    "src/fleet-parked.ts", "src/worker-fleet-carried.ts",
  ], "no module beyond these");
  const code = [...sources.values()].join("\n");
  // Both spawns take the program from `controlPlaneInvocation`, which names `ssh`, or `sh` on the control plane itself.
  assert.deepEqual([...code.matchAll(/(?<![.\w])(spawn|spawnSync|execSync|execFile|execFileSync|fork|exec)\(([^,\n]+),/g)].map((m) => `${m[1]} ${m[2]}`).sort(), ["execFileSync file", "spawn file"]);
  assert.deepEqual([...new Set([...code.matchAll(/\bfile: "([^"]+)"/g)].map((m) => m[1]))].sort(), ["sh", "ssh"]);
  assert.deepEqual([...sources.get("src/fleet-figures/push.ts")!.matchAll(/\["(figures|errors|[a-z-]+)"(?:, "--since"[^\]]*)?\]\)/g)].map((m) => m[1]), ["figures", "errors"], "and it asks these two and no other");
  // The only `.yml` names are the inventory's, read and never played.
  assert.deepEqual([...new Set([...code.matchAll(/["'`]([\w./-]+\.yml)["'`]/g)].map((m) => m[1]))].sort(), ["../ansible/inventory.yml", "/etc/a11ign/inventory.yml", "group_vars/a11y_workers.yml"]);
  assert.doesNotMatch(code, /ansible-playbook|fleet-playbook|fleet-wake|magicPacket|createSocket|node:dgram/);
  assert.doesNotMatch(code, INSTALLERS);
  // negative control: the walk follows imports as far as a module that wakes
  const reached = [...sourcesFrom("src/fleet-auto-off.ts").keys()];
  assert.ok(reached.includes("src/fleet-wake.ts"), "a module that wakes is seen when it is imported");
});

test("the compute server's figures sender (A11-1261) starts one process, the command that asks for `figures`, and reaches no playbook, install or wake", () => {
  const sources = sourcesFrom("src/compute-figures/push.ts");
  const code = [...sources.values()].join("\n");
  assert.deepEqual([...code.matchAll(/(?<![.\w])(spawn|spawnSync|execSync|execFile|execFileSync|fork|exec)\(([^,\n]+),/g)].map((m) => `${m[1]} ${m[2]}`), ["spawn file"]);
  assert.match(sources.get("src/compute-figures/push.ts")!, /command: \{ file: join\(homedir\(\), "\.local\/bin\/foresay-server"\), args: \["figures"\] \},/);
  assert.doesNotMatch(code, /ansible-playbook|fleet-playbook|fleet-wake|magicPacket|createSocket|node:dgram|\.yml["'`]/);
  assert.doesNotMatch(code, INSTALLERS);
});

test("the trial-ending program (A11-1092) starts `fleet:deploy` for one box, never `--trial`, and nothing else", () => {
  const program = read("src/fleet-trial-waits/end-idle.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.deepEqual([...program.matchAll(/(?<![.\w])(spawn|spawnSync|execSync|execFile|execFileSync|fork|exec)\(([^,\n]+),/g)].map((m) => `${m[1]} ${m[2]}`).sort(), ['spawn "pnpm"', "spawnSync file"]);
  assert.match(program, /\["run", "fleet:deploy", "--", `--limit=\$\{box\}`, `--lease=\$\{lease\}`, "--allow-protocol-change",/);
  assert.deepEqual(program.match(/"fleet:[a-z-]+"/g)!.sort(), ['"fleet:deploy"'], "no other script");
  assert.doesNotMatch(program, /--trial[=" ]|ansible-playbook|[a-z-]+\.yml",/);
  assert.doesNotMatch(program, INSTALLERS);
});

/** Every program in `sources` that starts a process, and every playbook they name: what the follow programs can reach. */
const reachOf = (sources: string[]) => {
  const code = sources.join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return {
    programs: [...new Set([...code.matchAll(/\bspawn(?:Sync)?\(([^,\n]+),/g)].map((m) => m[1]))].sort(),
    playbooks: [...new Set([...code.matchAll(/["'`]([\w./-]+\.yml)["'`]/g)].map((m) => m[1]))].sort(),
    otherWays: /(?<!\.)\b(exec|execSync|execFile|execFileSync|fork)\(|\bssh\b|fleet-playbook/.test(code),
  };
};

test("the follow programs (A11-839) install into control's own checkouts only: two playbooks, the lockfile install, and both plays name no fleet box", () => {
  const folder = `${ROOT}src/checkout-follow/`;
  const sources = readdirSync(folder).filter((name) => name.endsWith(".ts") && !/\.(test|fixture)\.ts$/.test(name));
  assert.ok(sources.includes("jobs-copy.ts") && sources.includes("cli-copy.ts") && sources.includes("follow.ts"), `the readdir found the programs: ${sources}`);
  const reach = reachOf(sources.map((name) => readFileSync(`${folder}${name}`, "utf8")));
  assert.deepEqual(reach, {
    programs: ['"ansible-playbook"', '"corepack"', '"flock"', '"git"', '"systemctl"', '"tar"'],
    playbooks: ["fleet-cli-agents-install.yml", "fleet-jobs-install.yml"],
    otherWays: false,
  });
  for (const playbook of reach.playbooks) {
    const hosts = [...read(`ansible/${playbook}`).matchAll(/^\s*(?:- )?hosts: (.*)$/gm)].map((m) => m[1]);
    assert.ok(hosts.length > 0 && hosts.every((host) => host === "localhost" || host === "a11y_control"), `${playbook} targets ${hosts}`);
  }
  // negative control: a third playbook, and a way round the spawns, are both seen
  const other = reachOf(['spawnSync("ansible-playbook", ["patch.yml"]);', "execFileSync(x);"]);
  assert.deepEqual([other.playbooks, other.otherWays], [["patch.yml"], true]);
});

test("control-unit-drift derives the freeze and drift pairs as shipped, and the patch window's names as NOT shipped", () => {
  const playbooks = readdirSync(ANSIBLE).filter((name) => name.endsWith(".yml")).map((name) => read(`ansible/${name}`));
  const derived = deriveShippedUnits({ playbooks: () => playbooks });
  assert.ok("units" in derived, JSON.stringify(derived));
  for (const unit of ["a11y-fleet-freeze-daily.timer", "a11y-fleet-freeze-daily.service", "a11y-fleet-drift.timer", "a11y-fleet-drift.service"]) {
    assert.ok(derived.units.includes(unit), `${unit} is derived as shipped`);
  }
  // Listed beside the units a play installs, a removed unit is derived as shipped, its repository copy is gone, and the whole control-plane reading is CANNOT_TELL.
  assert.deepEqual(derived.units.filter((unit) => unit.startsWith("a11y-fleet-patch-window")), []);
  const together = deriveShippedUnits({ playbooks: () => [`- name: x\n  hosts: a11y_control\n  tasks:\n    - ansible.builtin.copy:\n        src: "files/{{ item }}"\n        dest: "/etc/systemd/system/{{ item }}"\n      loop:\n        - a11y-fleet-patch-window.timer\n`] });
  assert.ok("units" in together && together.units.includes("a11y-fleet-patch-window.timer"), "negative control: in the same play the name IS derived as shipped");
  // and every derived unit has the repository copy `shippedText` will read
  for (const unit of derived.units) assert.ok(existsSync(`${ANSIBLE}files/${unit}`), `${unit} has a file under ansible/files`);
});

// ---- reading 2: the freeze reaches no install module ---------------------------------------------------------------------------------------------

const INSTALLERS = /\b(win_updates|win_package|win_get_url|win_chocolatey|win_hotfix|win_feature|win_dsc|a11y_nvda(?!_updates)|msiexec(\.exe)?["']?\s+\/[a-z]|choco(latey)?\b|winget|Install-WindowsUpdate|Install-Package|Install-Module|Start-BitsTransfer|Invoke-WebRequest|wuauclt|UsoClient[^\n]*Start(Download|Install))\b/;
const code = (text: string) => text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");

const FREEZE_FILES = ["ansible/freeze.yml", "ansible/freeze-proof.yml", "ansible/roles/worker/tasks/freeze.yml", "ansible/roles/worker/tasks/freeze-attempt.yml",
  "ansible/roles/worker/tasks/copilot.yml",
  "ansible/collections/ansible_collections/a11y/worker/plugins/modules/a11y_copilot.ps1"];

test("freeze.yml, freeze-proof.yml and the role files and module the daily run reaches use no install module", () => {
  for (const file of FREEZE_FILES) {
    assert.doesNotMatch(code(read(file)), INSTALLERS, `${file} reaches an install module`);
  }
  // The proof does start `UsoClient StartScan`, which asks and installs nothing: StartDownload and StartInstall would act on what is staged.
  assert.match(code(read("ansible/freeze-proof.yml")), /ArgumentList 'StartScan'/);
});

test("control: each install module, put into the freeze, is seen", () => {
  for (const module of ["ansible.windows.win_updates:", "ansible.windows.win_package:", "ansible.windows.win_get_url:", "chocolatey.chocolatey.win_chocolatey:",
    "msiexec /i x.msi", "winget install x", "UsoClient.exe StartInstall", "Install-Package x", "a11y.worker.a11y_nvda:"]) {
    assert.match(module, INSTALLERS, module);
  }
  assert.doesNotMatch("a11y.worker.a11y_nvda_updates:", INSTALLERS, "negative control: the module that turns NVDA's updates OFF is not an installer");
  assert.doesNotMatch("UsoClient.exe StartScan", INSTALLERS, "negative control: a scan installs nothing");
});

test("the plays the freeze's units start import only the freeze and the eviction: freeze.yml's role calls are those two task files", () => {
  const play = read("ansible/freeze.yml");
  const roleCalls = [...code(play).matchAll(/include_role:\n\s+name: (\S+)\n\s+tasks_from: (\S+)/g)].map((m) => `${m[1]}/${m[2]}`);
  assert.deepEqual(roleCalls, ["worker/freeze.yml", "worker/copilot.yml"], "the daily play runs these two of the role's task files and nothing else of it");
  assert.doesNotMatch(code(play), /import_role|import_playbook|include_tasks: (?!tasks\/require-inventory-group)/);
});

// ---- reading 3: no scheduled task on a box installs or updates ----------------------------------------------------------------------------------

test("no scheduled task the role or a play registers on a box runs an installer or an updater", () => {
  const files = ["ansible/roles/worker/tasks/tasks.yml", "ansible/roles/worker/tasks/worker-task.yml", "ansible/roles/worker/tasks/edge-version.yml",
    "ansible/tasks/run-interactive.yml", "ansible/auth-leak-check.yml"];
  for (const file of files) {
    const actions = [...code(read(file)).matchAll(/^\s+actions:\n((?:\s+.*\n)+?)\s+(?:triggers|state|enabled|username|logon_type|run_level|description|name):/gm)].map((m) => m[1]);
    for (const action of actions) assert.doesNotMatch(action, INSTALLERS, `${file}: a scheduled task runs an installer`);
    assert.doesNotMatch(code(read(file)), /MicrosoftEdgeUpdate\.exe["']?\s+\/(ua|install|update)|UsoClient[^\n]*Start(Install|Download)/, `${file} runs an updater`);
  }
  const edge = read("ansible/roles/worker/tasks/edge-version.yml");
  assert.match(edge, /arguments: -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "\{\{ edge_guard_dir \}\}\\edge-updater-guard\.ps1"/, "the one task this role registers for Edge is the detector");
});
