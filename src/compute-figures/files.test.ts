/** WHAT IS SHIPPED BESIDE THE SENDER (A11-1261): the page's queries, and the units and the play that run it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { skip } from "../checkout-follow/fleet-jobs-install-play.fixture.ts";
import { samplesOf } from "./samples.ts";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
type Panel = { type: string; title: string; gridPos: { y: number }; targets: { expr: string }[]; fieldConfig: { defaults: { noValue: string; thresholds: { steps: { color: string; value: number }[] }; custom: { spanNulls: boolean; thresholdsStyle?: { mode: string } } } } };
const page = JSON.parse(read("grafana/the-servers.json"));
const panels = page.panels as Panel[];
const lines = panels.filter((p) => p.type === "timeseries");
const HOSTS = ["agents", "ai-server", "compute-server"];

test("the page is The servers, refreshed every minute over the last day, with a tile for each server above the lines", () => {
  assert.deepEqual([page.uid, page.title, page.refresh, page.time.from], ["the-servers", "The servers", "1m", "now-24h"]);
  assert.deepEqual(panels.slice(0, 3).map((p) => [p.type, p.gridPos.y]), HOSTS.map(() => ["stat", 0]));
  for (const [i, host] of HOSTS.entries()) {
    assert.equal(panels[i]!.targets[0]!.expr, `time() - max by (host) (tlast_over_time(host_load1{host="${host}"}[7d]))`);
    assert.equal(panels[i]!.fieldConfig.defaults.thresholds.steps.at(-1)!.value, 600);
  }
});

test("every line is of the three servers over the page's own time, of figures the sender sends", () => {
  const disk = { total: 2, used: 1, available: 1 };
  const sent = new Set(samplesOf({
    logical_cpus: 1, cpu_seconds: { 0: { idle: 1 } }, load: { 1: 1 }, pressure_seconds: { cpu: { some: 1 } }, memory_bytes: { total: 1, available: 1 },
    disk_bytes: { root: disk }, temperature_celsius: { k10temp: 1 }, passes: { running: 1 },
  }).map((s) => s.name));
  assert.deepEqual(lines.map((p) => p.title), ["Processors busy", "Share of time work waited for a processor", "Memory in use", "Disk in use (red line at 80%)", "Processor temperature", "Passes of Foresay on the compute server"]);
  for (const panel of lines) {
    const { expr } = panel.targets[0]!;
    const selectors = [...expr.matchAll(/\b((?:host|a11y)_[a-z0-9_]+)\{([^}]*)\}/g)];
    assert.ok(selectors.length, panel.title);
    for (const [, name, filter] of selectors) {
      assert.ok(sent.has(name!), name);
      assert.match(filter!, /^host=~"agents\|ai-server\|compute-server"/, panel.title);
    }
    assert.ok(!("timeFrom" in panel) && !("timeShift" in panel), panel.title);
  }
  assert.match(lines[1]!.targets[0]!.expr, /resource="cpu",kind="some"/);
});

test("the disk has a red line at 80, and a figure that is missing is a gap and not 0", () => {
  const { custom, thresholds } = lines[3]!.fieldConfig.defaults;
  assert.deepEqual([custom.thresholdsStyle?.mode, thresholds.steps.at(-1)], ["line", { color: "red", value: 80 }]);
  for (const panel of panels) assert.equal(panel.fieldConfig.defaults.noValue, "No figures received", panel.title);
  for (const panel of lines) assert.equal(panel.fieldConfig.defaults.custom.spanNulls, false, panel.title);
  assert.doesNotMatch(panels.map((p) => p.targets[0]!.expr).join(), /or vector\(0\)|default 0/);
});

test("the play asks the server once before it installs the timer, and fails where no figures come", { skip }, () => {
  const [play] = parse(read("ansible/compute-figures-schedule.yml"));
  const block = play.tasks.find((each: { name: string }) => each.name === "Install the timer").block as { name: string }[];
  const names = block.map((each) => each.name);
  const asks = "Ask the compute server for its figures, sending nothing";
  assert.ok(names.indexOf(asks) >= 0 && names.indexOf(asks) < names.indexOf("Install the unit files"));
  const home = mkdtempSync(join(tmpdir(), "compute-schedule-"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  symlinkSync(process.execPath, join(home, ".local/bin/node"));
  const vars = { compute_figures_home: home, compute_figures_program: fileURLToPath(new URL("src/compute-figures/push.ts", ROOT)) };
  writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars, tasks: [block[names.indexOf(asks)]] }]));
  const played = (does: string) => {
    writeFileSync(join(home, ".local/bin/foresay-server"), `#!/bin/sh\n${does}\n`, { mode: 0o755 });
    return spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, HOME: home, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } }).status;
  };
  assert.equal(played('[ "$1" = figures ] && echo "{}"'), 0);
  assert.notEqual(played("echo 'foresay-gate: say one of' >&2; exit 1"), 0);
  rmSync(home, { recursive: true, force: true });
});

test("the timer runs the sender every 30 seconds to within 5, and the play can put it there and take it away", () => {
  const timer = read("ansible/files/a11ign-compute-figures.timer");
  assert.match(timer, /^OnCalendar=\*-\*-\* \*:\*:00,30$/m);
  assert.match(timer, /^AccuracySec=5s$/m);
  const service = read("ansible/files/a11ign-compute-figures.service");
  assert.match(service, /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/compute-figures\/push\.ts$/m);
  assert.match(service, /^Description=a11ign: send the compute server's figures \(fails while its disk is over 80%% full\)$/m);
  assert.match(service, /^TimeoutStartSec=1min$/m);
  const play = read("ansible/compute-figures-schedule.yml");
  const [present, absent] = play.split("- name: Take the timer away");
  assert.match(play, /^\s*compute_figures_timer: present$/m);
  assert.match(present!, /compute_figures_program: .*\/\.atomaut\/fleet-cli\/src\/compute-figures\/push\.ts"/);
  assert.ok(present!.indexOf("Refuse to install a timer whose program is not there") < present!.indexOf("Install the unit files"));
  assert.match(present!, /name: a11ign-compute-figures\.timer[\s\S]*enabled: true/);
  assert.match(absent!, /state: stopped[\s\S]*enabled: false[\s\S]*state: absent[\s\S]*daemon_reload: true[\s\S]*must not be listed/);
  assert.doesNotMatch(play, /fleet.figures|figures of the fleet|fleet's figures/);
});
