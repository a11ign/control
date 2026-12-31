/**
 * WHAT IS SHIPPED BESIDE THE CODE (A11-1061): the dashboard names only what is sent, the units and the play, and the import walks that keep the job service
 * away from this code and this code away from the boxes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOX_STATES, IDLE_WHILE_WAITING } from "./figures.ts";
import { logLine } from "./push.ts";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const DASHBOARD = JSON.parse(read("grafana/the-boxes.json"));
type Panel = { title: string; targets: { expr: string }[] };
const panels = DASHBOARD.panels as Panel[];
const logged = (line: Parameters<typeof logLine>[0]): string => (JSON.parse(logLine(line)) as { message: string }).message;

test("the dashboard is The boxes, and opens with the errors by box and then the latest errors", () => {
  assert.deepEqual([DASHBOARD.uid, DASHBOARD.title, DASHBOARD.refresh, DASHBOARD.time.from], ["the-boxes", "The boxes", "1m", "now-24h"]);
  assert.deepEqual(panels.slice(0, 2).map((p) => p.title), ["Errors by box over time", "Latest errors"]);
  for (const panel of panels.slice(0, 2)) assert.match(panel.targets[0]!.expr, /^unit:="a11y-box"/);
});

test("every metric the dashboard names is one the code sends, and every state is shown", () => {
  const sent = new Set([...`${read("src/fleet-figures/figures.ts")}`.matchAll(/sample\("([a-z_]+)"/g)].map((m) => `a11y_fleet_${m[1]}`));
  sent.add(IDLE_WHILE_WAITING);
  for (const [name] of read("src/fleet-figures/push.ts").matchAll(/a11y_fleet_[a-z_]+/g)) sent.add(name);
  const named = new Set(panels.flatMap((p) => p.targets.flatMap((t) => t.expr.match(/a11y_fleet_[a-z_]+/g) ?? [])));
  assert.deepEqual([...named].filter((name) => !sent.has(name)), []);
  assert.deepEqual([...sent].filter((name) => !named.has(name)), [], "no figure is sent and shown nowhere");
  const timeline = panels.find((p) => p.title === "What each box is doing")!.targets[0]!.expr;
  for (const state of BOX_STATES) assert.ok(timeline.includes(`state="${state}"`), state);
});

test("silent boxes and boxes idle while jobs wait go red at their limits", () => {
  const stepsAt = (title: string): string => JSON.stringify(DASHBOARD.panels.find((p: Panel) => p.title.startsWith(title)).fieldConfig);
  assert.match(stepsAt("Silent boxes"), /"color":"red","value":600/);
  assert.match(stepsAt("Boxes idle while jobs wait"), /"color":"red","value":300/);
});

test("the timer runs the sender from the fleet command's checkout once a minute, and the play can take it away", () => {
  assert.match(read("ansible/files/a11ign-fleet-figures.service"), /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/fleet-figures\/push\.ts$/m);
  assert.match(read("ansible/files/a11ign-fleet-figures.service"), /^EnvironmentFile=-%h\/\.config\/a11ign\/fleet\.env$/m);
  assert.match(read("ansible/files/a11ign-fleet-figures.timer"), /^OnCalendar=\*-\*-\* \*:\*:00$/m);
  const play = read("ansible/fleet-figures-schedule.yml");
  const [present, absent] = play.split("- name: Take the timer away");
  assert.match(play, /^\s*fleet_figures_timer: present$/m);
  assert.ok(present!.indexOf("Refuse to install a timer whose program is not there") < present!.indexOf("Install the unit files"));
  assert.match(present!, /enabled: true/);
  assert.match(absent!, /state: stopped[\s\S]*enabled: false[\s\S]*state: absent[\s\S]*daemon_reload: true[\s\S]*must not be listed/);
  assert.doesNotMatch(absent!, /fleet_figures_program/, "taking it away needs no program");
});

test("the trial-ending timer (A11-1092) fires once a minute, holds no GitHub login, and its play sets origin/HEAD and can take it away", () => {
  const unit = read("ansible/files/a11ign-fleet-trial-ends.service");
  assert.match(unit, /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/fleet-trial-waits\/end-idle\.ts$/m);
  assert.match(unit, /^EnvironmentFile=-%h\/\.config\/a11ign\/fleet\.env$/m);
  assert.match(unit, /^Environment=GH_CONFIG_DIR=%h\/\.local\/state\/a11ign\/fleet-trial-ends-gh$/m);
  assert.match(read("ansible/files/a11ign-fleet-trial-ends.timer"), /^OnCalendar=\*-\*-\* \*:\*:30$/m);
  const [present, absent] = read("ansible/fleet-trial-ends-schedule.yml").split("- name: Take the timer away");
  assert.ok(present!.indexOf("Refuse to install a timer whose program is not there") < present!.indexOf("Install the unit files"));
  assert.match(present!, /symbolic-ref, refs\/remotes\/origin\/HEAD, refs\/remotes\/origin\/main\][\s\S]*rev-parse, --verify, origin\/HEAD\]/);
  assert.match(present!, /enabled: true/);
  assert.match(absent!, /state: stopped[\s\S]*enabled: false[\s\S]*state: absent[\s\S]*must not be listed/);
});

/** Every relative module reachable from `entry` by an import that exists at run time (`import type` is erased). */
function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const walk = (url: URL): void => {
    if (seen.has(url.pathname)) return;
    seen.add(url.pathname);
    const source = readFileSync(url, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const [statement, spec] of source.matchAll(/^(?:import\s+|(?:import|export)\b[^"';=]*?\bfrom\s+)["']([^"']+)["']/gm)) {
      if (!/^(?:import|export) type /.test(statement) && spec!.startsWith(".")) walk(new URL(spec!, url));
      else if (spec!.startsWith("@")) seen.add(spec!);
    }
  };
  walk(new URL(entry, ROOT));
  return seen;
}

test("nothing the job service runs can reach the sending code, so the monitoring cannot delay a job", () => {
  const service = [...reachable("src/fleet-jobs/service.ts")];
  assert.ok(service.some((path) => path.endsWith("/fleet-figures/box-watch.ts")), "positive control: the walk reaches what auto-off imports");
  assert.deepEqual(service.filter((path) => /\/fleet-figures\/(push|outbox|remote-write)\.ts$/.test(path)), []);
});

test("what reads the records and watches the boxes imports no worker client and no wake module", () => {
  const forbidden = /screenreader-(fleet|worker)|worker-fleet-carried|fleet-wake|capture-client|worker-http/;
  assert.ok([...reachable("src/fleet-auto-off.ts")].some((path) => forbidden.test(path)), "positive control: the walk sees such an import");
  for (const entry of ["box-watch.ts", "figures.ts", "errors.ts", "read.ts"]) {
    assert.deepEqual([...reachable(`src/fleet-figures/${entry}`)].filter((path) => forbidden.test(path)), [], entry);
  }
});

test("A11-1095: the latest errors read a line with a program and one without, and show the program", () => {
  const panel = DASHBOARD.panels.find((p: Panel) => p.title === "Latest errors");
  const [, quoted] = panel.targets[0].expr.match(/extract_regexp ("(?:[^"\\]|\\.)*")/)!;
  const pattern = new RegExp((JSON.parse(quoted!) as string).replaceAll("(?P<", "(?<"));
  const read = (processMb?: number) => ({ ...logged({ id: "a", at: 0, box: "b", kind: "memory-low", job: "none", reader: "own", ...(processMb ? { process: "node.exe", processMb } : {}) }).match(pattern)!.groups });
  const plain = { kind: "memory-low", box: "b", job: "none", reader: "own", exit: undefined, during: undefined, module: undefined, module_version: undefined, offset: undefined, exception: undefined };
  assert.deepEqual(read(12), { ...plain, process: "node.exe", process_mb: "12" });
  assert.deepEqual(read(), { ...plain, process: undefined, process_mb: undefined });
  assert.match(panel.targets[0].expr, /\| fields [^|]*, process, process_mb \|/);
});

test("A11-1151: the latest errors read a browser-crashed line's exit code and moment, and show them", () => {
  const panel = DASHBOARD.panels.find((p: Panel) => p.title === "Latest errors");
  const [, quoted] = panel.targets[0].expr.match(/extract_regexp ("(?:[^"\\]|\\.)*")/)!;
  const pattern = new RegExp((JSON.parse(quoted!) as string).replaceAll("(?P<", "(?<"));
  const crash = { kind: "browser-crashed", box: "b", job: "none", reader: "own" } as const;
  const { exit, during } = { ...logged({ id: "a", at: 0, ...crash, exitCode: "0xc0000005", during: "closing" }).match(pattern)!.groups };
  assert.deepEqual([exit, during], ["0xc0000005", "closing"]);
  assert.match(panel.targets[0].expr, /\| fields [^|]*, exit, during, module, module_version, offset, exception, /);
  const faultOf = (line: string) => {
    const { exit: code, module, module_version: version, offset, exception } = { ...line.match(pattern)!.groups };
    return [code, module, version, offset, exception];
  };
  const read = { dump: "read", module: "msedge.dll", moduleVersion: "155.0.1.2", offset: "0x1a2b", exceptionCode: "0xc0000005" } as const;
  assert.deepEqual(faultOf(logged({ id: "a", at: 0, ...crash, exitCode: "0xc0000005", during: "capture", ...read })), ["0xc0000005", "msedge.dll", "155.0.1.2", "0x1a2b", "0xc0000005"]);
  assert.deepEqual(faultOf("error=browser-crashed box=b job=none reader=own exit=0xc0000005 during=capture"), ["0xc0000005", undefined, undefined, undefined, undefined], "a line from before the new part");
  const { indexByName } = panel.transformations.find((step: { id: string }) => step.id === "organize").options;
  assert.deepEqual(Object.keys(indexByName), ["Time", "box", "kind", "reader", "job", "exit", "during", "module", "module_version", "offset", "exception", "process", "process_mb"]);
  assert.deepEqual(Object.values(indexByName), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test("A11-1095: free memory by box is under the other panels, in bytes, with a line where a box stops taking work and a gap for a silent box", () => {
  const panel = DASHBOARD.panels.at(-1);
  assert.deepEqual([panel.title, panel.type, panel.targets[0].expr], ["Free memory by box", "timeseries", "a11y_fleet_box_memory_free_bytes"]);
  const { unit, noValue, custom, thresholds } = panel.fieldConfig.defaults;
  assert.deepEqual([unit, noValue, custom.spanNulls, custom.thresholdsStyle.mode, thresholds.steps.at(-1).value], ["bytes", "No figures received", false, "line", 1.5 * 1024 ** 3]);
});
