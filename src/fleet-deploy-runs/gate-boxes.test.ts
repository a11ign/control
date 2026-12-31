// no-token: gh -- `linkGateFor` is driven with the inventory and the fleet status injected.
/** A DEPLOY OF NAMED BOXES ASKS ONLY ABOUT THE BOXES IT NAMES, AND NOBODY IS TOLD TO WAKE A PARKED ONE (A11-1175). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkGate, linkGateFor } from "../fleet-playbook.ts";
import { heldBoxes } from "../fleet-trial-waits/end-idle.ts";

const NAME = (n: number) => `a11y-worker-${n}`;
const [PARKED, NAMED, OUTSIDE] = [NAME(2), NAME(6), NAME(7)];
const PARKED_WORDS = "parked since 2026-12-22: no answer to Wake on LAN";
const BOXES = [PARKED, NAMED, OUTSIDE];
const INVENTORY = ["all:", "  children:", "    a11y_workers:", "      hosts:",
  ...BOXES.flatMap((name, index) => [`        ${name}:`, `          ansible_host: 192.0.2.${index + 2}`,
    ...(name === PARKED ? ['          a11y_parked: "2026-12-22: no answer to Wake on LAN"'] : [])])].join("\n");

type Silent = { off?: string[]; unknown?: string[] };

/** The gate of a play. `status` answers for the whole fleet whatever it is handed, and `asked` records what it was handed. */
async function gate(limitFlag: string | undefined, silent: Silent, { chosen = "deploy.yml", argv = [] as string[] } = {}) {
  const asked: string[] = [];
  const answer = await linkGateFor({ chosen, argv, limitFlag, ansibleCfgText: "inventory = /etc/a11ign/inventory.yml\n", groupVarsText: "a11y_port: 8765\n",
    readInventories: (paths) => [{ path: paths[0]!, text: INVENTORY }], asleepRead: () => ({ unreadable: "not asked" }),
    status: async ({ workers }) => {
      asked.push(...workers().map(({ name }) => name));
      return { linkLayer: { lines: [], gate: { hold: true, off: [], unknown: [], ...silent } } };
    } });
  return { ...answer, asked };
}

test("A11-1175: a deploy of a named box goes ahead with no flag when a box outside is off, unknown, or parked and off", async () => {
  for (const silent of [{ off: [OUTSIDE] }, { unknown: [OUTSIDE] }, { off: [PARKED] }, { off: [PARKED, OUTSIDE] }]) {
    const { refusal, notice, wake } = await gate(NAMED, silent);
    assert.deepEqual([refusal, notice, wake], [null, null, undefined], JSON.stringify(silent));
  }
});

test("A11-1175: the fleet status is asked about the named boxes only, and no line names an unparked box outside", async () => {
  const one = await gate(NAMED, { off: [OUTSIDE] });
  assert.deepEqual(one.asked, [NAMED]);
  assert.deepEqual(one.lines, [`${PARKED} is left out: ${PARKED_WORDS}`]);
});

test("A11-1175: a named box that is off or unknown is still woken, or refused when it is parked", async () => {
  for (const silent of [{ off: [NAMED] }, { unknown: [NAMED] }]) assert.deepEqual((await gate(NAMED, silent)).wake, [NAMED]);
  for (const silent of [{ off: [PARKED] }, { unknown: [PARKED] }]) assert.match((await gate(PARKED, silent)).refusal!, /holds this write at layer 2/);
});

test("A11-1175: a --limit nobody can read as inventory workers, or none, asks every box that is not parked (A11-1180); so does a play that books no box", async () => {
  const runs = [[`${NAMED},a11y-worker-99`], ["a11y-worker-*"], [undefined], ["a11y_workers"], [NAMED, "provision-role.yml"], [NAMED, "patch.yml"]];
  for (const [limit, chosen] of runs) {
    const { asked, refusal } = await gate(limit, { off: [OUTSIDE] }, { chosen });
    assert.deepEqual(asked, [NAMED, OUTSIDE], `${chosen} ${limit}`);
    assert.match(refusal!, /off the network: {2}a11y-worker-7\n/, `${chosen} ${limit}`);
  }
});

test("A11-1175: --allow-offline for a box outside --limit is accepted, and for a name not in the inventory it is refused", async () => {
  assert.equal((await gate(NAMED, {}, { argv: [`--allow-offline=${OUTSIDE}`] })).refusal, null);
  assert.match((await gate(NAMED, {}, { argv: ["--allow-offline=a11y-worker-99"] })).refusal!, /refusing --allow-offline=a11y-worker-99/);
});

test("A11-1175: a refusal for parked boxes tells nobody to wake them; beside an unparked box the advice stays", () => {
  const parked = new Map([[PARKED, { since: "2026-12-22", reason: "no answer to Wake on LAN" }]]);
  const refused = (off: string[], unknown: string[] = []) => linkGate({ chosen: "deploy.yml", gate: { hold: true, off, unknown }, allowOffline: [], parked }).refusal!;
  const line = `  ${PARKED} is ${PARKED_WORDS}; do not wake it`;
  for (const only of [refused([PARKED]), refused([], [PARKED])]) {
    assert.ok(only.split("\n").includes(line), only);
    assert.doesNotMatch(only, /fleet:wake|needs:chairman/);
    assert.deepEqual(heldBoxes(only), [PARKED]);
  }
  const both = refused([PARKED, OUTSIDE]);
  assert.ok(both.split("\n").includes(line), both);
  assert.match(both, /fleet:wake[^]*needs:chairman[^]*fleet:link-view/);
  assert.deepEqual(heldBoxes(both), [PARKED, OUTSIDE]);
  // The only OFF box is parked: the unknown one gets its better read, and nobody a walk.
  const mixed = refused([PARKED], [OUTSIDE]);
  assert.doesNotMatch(mixed, /fleet:wake|needs:chairman/);
  assert.match(mixed, /fleet:link-view/);
  assert.match(refused([], [OUTSIDE]), /fleet:wake[^]*needs:chairman/, "an unparked unknown box alone keeps the advice it had");
});

test("A11-1175: the gate's own refusal of a parked box the run names carries the parked words", async () => {
  for (const [limit, chosen] of [[PARKED, "deploy.yml"], [PARKED, "patch.yml"], [`${PARKED},${NAMED}`, "provision-role.yml"]] as const) {
    const { refusal } = await gate(limit, { off: [PARKED] }, { chosen });
    assert.match(refusal!, /do not wake it/, `${chosen} ${limit}`);
    assert.doesNotMatch(refusal!, /fleet:wake|needs:chairman/, `${chosen} ${limit}`);
  }
});
