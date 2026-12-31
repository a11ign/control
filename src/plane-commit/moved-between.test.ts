// no-token: gh -- `ownNvdaCommand` runs with the plays, the control machine and `gh` injected.
/**
 * A11-1154: a merge into `control` between the two plays of a put-back, or of a put-on, leaves no box half put back. Real git repositories: the control
 * machine's checkout is moved by `follow.ts` itself after the first play, and `ownNvdaCommand` runs each play through `onPlaneCommit`, as the dispatcher does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownNvdaCommand, pinIn, type OwnNvdaDeps } from "../fleet-own-nvda.ts";
import type { OwnNvdaPin } from "../fleet-deploy-runs/own-nvda.ts";
import { planeSandbox, type PlaneSandbox } from "./plane.fixture.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const PIN_FILE = "ansible/files/own-nvda.json";
const pinOf = (runId: string): OwnNvdaPin => ({ repository: "a11ign/nvda-speech-stream", runId, artifact: "nvda", archive: "nvda.zip",
  archiveSha256: sha("zip"), fileList: "nvda.files.sha256", fileListSha256: sha("list") });
const BOXES = ["--owner=A11-1138", "--limit=a11y-worker-6"];
const PUT_BACK = ["--put-back", ...BOXES, "--allow-protocol-change"];
const RECORD = { box: "a11y-worker-6", owner: "A11-1138", release: "manifest", code: "manifest", core: "manifest", startedAt: "2026-12-30T06:00:00.000Z", ownNvda: "nvda.zip (run 51)" };

/** The control machine's files outside its checkout are under the sandbox. */
function machine(plane: PlaneSandbox) {
  const here = (path: string): string => path.replaceAll("/var/lib/a11y-fleet-trials", join(plane.root, "trials")).replaceAll("/var/lib/a11y/", `${plane.root}/lib/`)
    .replaceAll("/root/control", plane.checkout);
  const put = (path: string, text: string) => { mkdirSync(dirname(here(path)), { recursive: true }); writeFileSync(here(path), text); };
  const records = (): unknown[] => JSON.parse(readFileSync(here("/var/lib/a11y-fleet-trials/trials.json"), "utf8")) as unknown[];
  return { here, put, records };
}

type Given = { afterFirstPlay: () => void; planeProductionFails?: boolean };

async function command(plane: PlaneSandbox, args: string[], { afterFirstPlay, planeProductionFails = false }: Given) {
  const { here } = machine(plane);
  const asked: string[] = [];
  const said: string[] = [];
  let merged = false;
  const deps: OwnNvdaDeps = {
    play: async (playArgs) => {
      const at = await plane.on(playArgs);
      assert.equal(at.kind, "ran");
      const status = (at as { status: number }).status;
      if (!merged && !playArgs.includes("--preflight")) {
        merged = true;
        afterFirstPlay();
      }
      return status;
    },
    remote: (sent) => {
      const lease = /deploy-lease\.ts (\S+)/.exec(sent);
      if (lease) {
        asked.push(lease[1]!);
        return JSON.stringify({ taken: true, takenAt: 1 });
      }
      if (sent.includes("a11y-fleet-drift.service")) return `${new Date().toISOString()}\n`;
      return execFileSync("sh", ["-c", here(sent)], { encoding: "utf8" });
    },
    production: () => pinOf("51"),
    planeProduction: () => {
      if (planeProductionFails) throw new Error("ssh: no route");
      return pinIn(readFileSync(join(plane.checkout, PIN_FILE), "utf8"));
    },
    askRelease: () => ({ accepted: true, found: "a", needed: "a" }),
    leases: () => [],
    send: () => assert.fail("the build is held: nothing is sent"),
    gh: () => assert.fail("the build is held: nothing is fetched"),
    unzip: () => assert.fail("nothing is unzipped"),
    say: (line) => said.push(line),
  };
  const status = await ownNvdaCommand(args, deps);
  return { status, asked, said: said.join("") };
}

/** Each run of the program that was not a gate: which commit's program, held to which commit, and the play. */
const plays = (plane: PlaneSandbox) => plane.runs().filter((run) => !run.args.includes("--preflight")).map((run) => [run.version, run.planeAt, run.args[0]]);

async function inPlane(files: Record<string, string>, body: (plane: PlaneSandbox) => Promise<void>): Promise<void> {
  const plane = planeSandbox(files);
  try { await body(plane); } finally { plane.dispose(); }
}

test("A11-1154: a merge between the plays of a put-back: the second play runs the new commit's program, and the box is all back", () => inPlane({}, async (plane) => {
  const { put, records } = machine(plane);
  put("/var/lib/a11y-fleet-trials/trials.json", JSON.stringify([RECORD]));
  let merged = "";
  const run = await command(plane, PUT_BACK, { afterFirstPlay: () => { merged = plane.merge("B"); } });
  assert.equal(run.status, 0, `${run.said}${plane.said()}`);
  assert.equal(plane.head(), merged, "the control machine's checkout was moved between the plays");
  assert.deepEqual(plays(plane), [["A", plane.first, "--playbook=deploy.yml"], ["B", merged, "--playbook=own-nvda.yml"]]);
  assert.deepEqual(records(), [], "no trial record is left");
  assert.deepEqual(run.asked, ["take", "release"]);
  assert.equal(plane.worktrees(), 1, "the worktree of the new commit is removed");
  assert.match(plane.said(), new RegExp(`running the program and the plays of control ${merged.slice(0, 12)}`));
}));

test("A11-1154: a copy older than the control machine runs both plays of a put-back from the control machine's commit", () => inPlane({}, async (plane) => {
  machine(plane).put("/var/lib/a11y-fleet-trials/trials.json", JSON.stringify([RECORD]));
  const merged = plane.merge("B");
  const run = await command(plane, PUT_BACK, { afterFirstPlay: () => {} });
  assert.equal(run.status, 0, `${run.said}${plane.said()}`);
  assert.deepEqual(plays(plane), [["B", merged, "--playbook=deploy.yml"], ["B", merged, "--playbook=own-nvda.yml"]]);
  assert.ok(plane.runs().every((ran) => ran.tree !== plane.worker), "none ran from the old copy");
  assert.equal(plane.worktrees(), 1);
}));

const TRIAL = [...BOXES, "--trial=nvda-worker@0.30.7", `--trial-core=${"7".repeat(40)}`, "--allow-protocol-change"];

async function putOn(plane: PlaneSandbox, mergedPin: OwnNvdaPin, over: Partial<Given> = {}) {
  const { put } = machine(plane);
  put("/var/lib/a11y/own-nvda/nvda.zip", "zip");
  put("/var/lib/a11y/own-nvda/nvda.files.sha256", "list");
  let merged = "";
  const run = await command(plane, TRIAL, { ...over, afterFirstPlay: () => { merged = plane.merge("B", { [PIN_FILE]: JSON.stringify(mergedPin) }); } });
  assert.equal(run.status, 0, `${run.said}${plane.said()}`);
  assert.deepEqual(plays(plane), [["A", plane.first, "--playbook=deploy.yml"], ["B", merged, "--playbook=own-nvda.yml"]]);
  return { run, second: plane.runs().at(-1)! };
}

test("A11-1154: a merge between the plays of a put-on: the second play runs the new commit, with the build the gates accepted", () =>
  inPlane({ [PIN_FILE]: JSON.stringify(pinOf("51")) }, async (plane) => {
    const { second, run } = await putOn(plane, pinOf("52"));
    assert.equal(second.pin?.runId, "51", "the new commit's pin is not the build that was checked");
    assert.ok(second.args.includes("--own-nvda-dir=/var/lib/a11y/own-nvda"), second.args.join(" "));
    assert.match(run.said, /another production build of our NVDA: the one this run checked \(run 51\)/);
  }));

test("A11-1154: a pin file that is no pin reads as none", () => {
  assert.deepEqual([pinIn(JSON.stringify(pinOf("51"))), pinIn("{}"), pinIn("not json")], [pinOf("51"), null, null]);
});

test("A11-1154: a control machine that cannot be asked for its pin does not stop a trial after its first play", () =>
  inPlane({ [PIN_FILE]: JSON.stringify(pinOf("51")) }, async (plane) => {
    const { second, run } = await putOn(plane, pinOf("51"), { planeProductionFails: true });
    assert.equal(second.pin?.runId, "51");
    assert.match(run.said, /could not be asked for its production build of our NVDA/);
  }));

test("A11-1154: a merge that leaves the production pin alone adds no flag to the second play", () =>
  inPlane({ [PIN_FILE]: JSON.stringify(pinOf("51")) }, async (plane) => {
    const { second, run } = await putOn(plane, pinOf("51"));
    assert.deepEqual([second.pin, second.args.filter((arg) => arg.startsWith("--own-nvda"))], [undefined, []]);
    assert.doesNotMatch(run.said, /another production build/);
  }));
