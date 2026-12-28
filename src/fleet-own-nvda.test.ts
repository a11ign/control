// no-token: gh -- `ownNvdaCommand` runs with the plays and the control machine injected.
/** A11-1094: `fleet:own-nvda` alone books by itself; with `--trial` both plays run under the one lease it takes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ownNvdaCommand } from "./fleet-own-nvda.ts";
import { fileURLToPath } from "node:url";

const PIN = fileURLToPath(new URL("../ansible/files/own-nvda.json", import.meta.url));
const BOTH = ["--owner=A11-932", "--limit=a11y-worker-7", "--trial=@a11ign/screenreader-worker@0.30.7"];

/** The command over plays that exit with `statuses` in turn: what was run, what was asked of the control machine, and what was said. */
function observed(args: string[], { statuses = [0, 0], lease = { taken: true, takenAt: 1 } as object } = {}) {
  const plays: string[][] = [];
  const asked: string[] = [];
  const said: string[] = [];
  const status = ownNvdaCommand(args, {
    play: (given) => { plays.push(given); return statuses[plays.length - 1]!; },
    remote: (command) => { asked.push(command.split("deploy-lease.ts ")[1]!.split(" ")[0]!); return JSON.stringify(lease); },
    say: (line) => said.push(line),
  });
  return { status, plays, asked, said: said.join("") };
}

test("A11-1094: without --trial the command is own-nvda.yml with its flags, which books for itself", () => {
  const { plays, asked } = observed(["--owner=A11-932", "--limit=a11y-worker-7", "--off"]);
  assert.deepEqual(plays, [["--playbook=own-nvda.yml", "--owner=A11-932", "--limit=a11y-worker-7", "--off"]]);
  assert.deepEqual(asked, []);
});

test("A11-1094: with --trial one lease is taken, the trial worker and then our NVDA run under it, and it is released", () => {
  const { status, plays, asked } = observed([...BOTH, `--own-nvda-pin=${PIN}`]);
  assert.equal(status, 0);
  assert.deepEqual(asked, ["take", "release"]);
  const lease = plays[0]!.at(-1)!;
  assert.match(lease, /^--lease=fleet-deploy:A11-932:/);
  assert.deepEqual(plays, [["--playbook=deploy.yml", ...BOTH, lease],
    ["--playbook=own-nvda.yml", "--owner=A11-932", "--limit=a11y-worker-7", `--own-nvda-pin=${PIN}`, lease]]);
});

test("A11-1094: a trial worker that did not deploy stops there; the lease is kept only when a play may still be on the boxes", () => {
  for (const [exit, released] of [[2, true], [3, true], [6, true], [4, false], [7, false], [255, false]] as const) {
    const { status, plays, asked, said } = observed(BOTH, { statuses: [exit] });
    assert.equal(status, exit);
    assert.equal(plays.length, 1, "our NVDA is not put on after a failed trial");
    assert.equal(asked.includes("release"), released, String(exit));
    assert.equal(said.includes("left to lapse"), !released, String(exit));
  }
});

test("A11-1094: a refused lease, or a command line that could not be one lease, starts nothing", () => {
  const held = observed(BOTH, { lease: { taken: false, reason: "a11y-worker-7 is held by fleet-jobs:j" } });
  assert.deepEqual([held.status, held.plays.length], [2, 0]);
  assert.match(held.said, /held by fleet-jobs:j/);
  for (const extra of [["--off"], ["--lease=x"], ["--wait=5"]]) {
    const refused = observed([...BOTH, ...extra]);
    assert.deepEqual([refused.status, refused.plays.length, refused.asked.length], [2, 0, 0], extra.join(" "));
  }
  assert.equal(observed(["--trial=a@1", "--limit=a11y-worker-7"]).status, 2, "no owner");
  assert.equal(observed(["--trial=a@1", "--owner=A11-932"]).status, 2, "no boxes");
});

test("A11-1094: a pin that cannot be read refuses before the trial worker is deployed", () => {
  const refused = observed([...BOTH, "--own-nvda-pin=/nonexistent/pin.json"]);
  assert.deepEqual([refused.status, refused.plays.length, refused.asked.length], [2, 0, 0]);
});
