// no-token: gh -- `runBehindTheGates` runs with `ssh`, the claim and `exit` injected; nothing reaches the fleet-hold read, which is the only `gh` call.
/**
 * A DEPLOY WAKES THE BOXES IT NAMES (A11-1163): which boxes, when in the run, and what a box that stays down does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkGateFor } from "../fleet-playbook.ts";
import { controlMachine, type ControlMachine, type Run } from "./control.fixture.ts";
import { wakeCommand, type WakeDeps } from "./wake-named.ts";

const BOXES = ["a11y-worker-2", "a11y-worker-3", "a11y-worker-7", "a11y-worker-9"];
const PARKED = '          a11y_parked: "2026-12-22: no answer to Wake on LAN"';
const INVENTORY = ["all:", "  children:", "    a11y_workers:", "      hosts:",
  ...BOXES.flatMap((name, index) => [`        ${name}:`, `          ansible_host: 10.0.0.${index + 2}`, ...(name === "a11y-worker-9" ? [PARKED] : [])])].join("\n");

const gate = (chosen: string, limitFlag: string | undefined, silent: { off?: string[]; unknown?: string[]; asleep?: string[] }, argv: string[] = []) =>
  linkGateFor({ chosen, argv, limitFlag, ansibleCfgText: "inventory = /etc/a11ign/inventory.yml\n", groupVarsText: "a11y_port: 8765\n",
    readInventories: (paths) => [{ path: paths[0]!, text: INVENTORY }], asleepRead: () => ({ unreadable: "not asked" }),
    status: async () => ({ linkLayer: { lines: [], gate: { hold: Boolean(silent.off?.length || silent.unknown?.length), off: [], unknown: [], asleep: [], ...silent } } }) });

test("the boxes woken are exactly the named silent ones: not one that is not named, and not a parked one", async () => {
  const silent = { off: ["a11y-worker-2", "a11y-worker-9"], asleep: ["a11y-worker-7", "a11y-worker-3"] };
  const answer = await gate("deploy.yml", "a11y-worker-2,a11y-worker-7", silent, ["--allow-offline=a11y-worker-3"]);
  assert.equal(answer.refusal, null);
  assert.deepEqual(answer.wake, ["a11y-worker-2", "a11y-worker-7"]);
  assert.match(wakeCommand(answer.wake!), /src\/fleet-wake\.ts a11y-worker-2 a11y-worker-7$/);
  assert.match(answer.lines.join("\n"), /a11y-worker-2, a11y-worker-7: not answering; this run wakes them once it holds the lease/);
  // A named box that answers is not woken beside one that does not.
  const one = await gate("deploy.yml", "a11y-worker-2,a11y-worker-7", { off: ["a11y-worker-2"] });
  assert.deepEqual(one.wake, ["a11y-worker-2"]);
  // A named box that is parked keeps the hold it had.
  const parked = await gate("deploy.yml", "a11y-worker-9", { off: ["a11y-worker-9"] });
  assert.deepEqual([parked.wake, /off the network:\s+a11y-worker-9/.test(parked.refusal!)], [undefined, true]);
});

test("a box that is off and not named is neither woken nor held on, and a run over the fleet wakes none", async () => {
  const other = await gate("deploy.yml", "a11y-worker-2", { off: ["a11y-worker-2", "a11y-worker-3"] });
  assert.deepEqual([other.refusal, other.wake], [null, ["a11y-worker-2"]]);
  const fleet = await gate("deploy.yml", undefined, { asleep: ["a11y-worker-2"] });
  assert.equal(fleet.wake, undefined);
  assert.match(fleet.refusal!, /asleep: a11y-worker-2\. Wake them first/);
});

test("own-nvda.yml wakes its silent box, and takes no network hold of its own", async () => {
  const answer = await gate("own-nvda.yml", "a11y-worker-7", { off: ["a11y-worker-7", "a11y-worker-3"] });
  assert.deepEqual([answer.refusal, answer.wake], [null, ["a11y-worker-7"]]);
});

test("a box name that is not one does not reach the control plane's shell", () => {
  assert.throws(() => wakeCommand(["a11y-worker-2", "x;reboot"]), /may not reach a shell/);
});

/** What the run had taken and written at the moment it woke. */
function watching(control: ControlMachine, status: number | null, down: string[] = []) {
  const seen: { commands: string[]; leased: string[]; claims: number; records: number; units: number } = { commands: [], leased: [], claims: 0, records: 0, units: 0 };
  const said: string[] = [];
  const deps: WakeDeps = {
    run: async (command) => {
      seen.commands.push(command);
      Object.assign(seen, { leased: Object.keys(control.held()), claims: control.claims().length, records: control.records().length, units: Object.keys(control.units()).length });
      return status;
    },
    down: async () => down,
    say: (line) => said.push(line),
  };
  return { seen, said, deps };
}

type Woken = { status: number | null; down?: string[]; over?: Run["over"]; owner?: string | null };

async function woken({ status, down = [], over, owner = "A11-7" }: Woken, body: (control: ControlMachine, ran: Awaited<ReturnType<ControlMachine["run"]>>, watch: ReturnType<typeof watching>) => void) {
  const control = controlMachine();
  try {
    const watch = watching(control, status, down);
    const ran = await control.run({ holder: "a", boxes: "a11y-worker-7", owner, over, deps: { wakeDeps: watch.deps } });
    body(control, ran, watch);
  } finally { control.dispose(); }
}

const WAKE = { wake: ["a11y-worker-7"] };

test("a trial and a put-back wake after the lease and the claim and before any record, then start the play", async () => {
  for (const owner of ["A11-7", null]) {
    await woken({ status: 0, over: WAKE, owner }, (control, ran, { seen }) => {
      assert.deepEqual(seen.leased, ["a11y-worker-7"]);
      assert.deepEqual([seen.commands.length, seen.claims, seen.records, seen.units], [1, 1, 0, 0]);
      assert.equal(ran.status, 0, ran.out);
      assert.notEqual(ran.unit, null);
      assert.equal(control.records().length, owner ? 1 : 0);
    });
  }
});

test("a box that stays down: exit 2 naming it, no play, no record, no lease", async () => {
  await woken({ status: 1, down: ["a11y-worker-7"], over: WAKE }, (control, ran) => {
    assert.equal(ran.status, 2);
    assert.match(ran.out, /REFUSING deploy\.yml: did not come up: a11y-worker-7\. Nothing was started\./);
    assert.equal(ran.unit, null);
    assert.deepEqual([control.records(), control.held()], [[], {}]);
    assert.equal(control.claims().every((claim) => claim.endedAt !== undefined), true);
  });
});

test("with --allow-offline for the box that stays down, it is said and the play starts", async () => {
  await woken({ status: 1, down: ["a11y-worker-7"], over: { ...WAKE, allowOffline: ["a11y-worker-7"] } }, (_, ran, { said }) => {
    assert.equal(ran.status, 0, ran.out);
    assert.notEqual(ran.unit, null);
    assert.match(said.join(""), /goes on without: a11y-worker-7/);
  });
});

test("A11-1180: a woken box that stays down and is allowed offline joins the boxes the run leaves out", async () => {
  const control = controlMachine();
  try {
    let leftOut: string[] | undefined;
    const ran = await control.run({ holder: "a", boxes: "a11y-worker-7", owner: "A11-7", over: { ...WAKE, allowOffline: ["a11y-worker-7"], leaveOut: ["a11y-worker-2"] },
      deps: { wakeDeps: watching(control, 1, ["a11y-worker-7"]).deps, putPlaneOnRef: async (run) => { leftOut = run.leaveOut; return true; } } });
    assert.equal(ran.status, 0, ran.out);
    assert.deepEqual(leftOut, ["a11y-worker-2", "a11y-worker-7"]);
  } finally { control.dispose(); }
});

test("a wake that fails to say a box is down goes on when every box answers", async () => {
  await woken({ status: 1, over: WAKE }, (_, ran) => assert.notEqual(ran.unit, null, ran.out));
});

test("a control plane that cannot be asked to wake refuses the run, even with --allow-offline", async () => {
  for (const status of [255, 2, null]) {
    await woken({ status, over: { ...WAKE, allowOffline: ["a11y-worker-7"] } }, (control, ran) => {
      assert.equal(ran.status, 2);
      assert.match(ran.out, /the control plane could not be asked to wake a11y-worker-7/);
      assert.deepEqual([ran.unit, control.held()], [null, {}]);
    });
  }
});

test("the protocol check is asked after the wake, and its refusal then gives the lease back", async () => {
  const control = controlMachine();
  try {
    const order: string[] = [];
    const wakeDeps: WakeDeps = { run: async () => { order.push("wake"); return 0; }, down: async () => [], say: () => {} };
    const protocolCheck = async () => {
      order.push(`protocol, records ${control.records().length}`);
      throw new Error("the protocol differs");
    };
    await assert.rejects(control.run({ holder: "a", boxes: "a11y-worker-7", owner: "A11-7", over: { ...WAKE, protocolCheck }, deps: { wakeDeps } }), /the protocol differs/);
    assert.deepEqual(order, ["wake", "protocol, records 0"]);
    assert.deepEqual([control.held(), Object.keys(control.units())], [{}, []]);
  } finally { control.dispose(); }
});
