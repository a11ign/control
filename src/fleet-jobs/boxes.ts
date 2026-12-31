import { resolveDispatch } from "../fleet-dispatch.ts";
import type { DispatchRequest } from "../fleet-dispatch.ts";
import { readControlPlaneFleet } from "../control-plane-fleet.ts";
import type { FleetWorker } from "../control-plane-fleet.ts";
import { leaveOutParked } from "../fleet-parked.ts";
import { wakeFailed, wakeFleet, wakeOutcomeWords } from "../fleet-wake.ts";
import type { WakeResult, WakeTarget } from "../fleet-wake.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { Box, BoxRequest } from "./types.ts";
import { withoutAddresses } from "./without-addresses.ts";

/** A box that was chosen and did not come up when woken. `reason` names it and holds no address. */
export type DroppedBox = Box & { reason: string };
export type Chosen = { boxes: Box[]; dropped: DroppedBox[]; short: boolean; notes: string[] };
export type Choose = { chosen: Chosen } | { refusal: string };

/**
 * HOW THE SERVICE FINDS ITS BOXES. Two questions, both answered from the control plane's own inventory: which boxes does a request get right now
 * (`choose`), and where are these named boxes (`locate`, for a restart and for a named request).
 */
export interface BoxResolver {
  /**
   * `claimed` are the boxes other jobs hold; a count or `ready` is chosen from the rest. A chosen box that does not wake is `dropped` and the others are
   * given, unless none is left or `everyBox` asked for all of the named ones.
   */
  choose(request: BoxRequest, claimed: ReadonlySet<string>, everyBox?: boolean): Promise<Choose>;
  locate(names: string[]): Promise<{ found: Box[]; missing: string[] }>;
  /** One line for each of `names` that is parked (A11-825): a job that names one fails now, since waiting cannot change the answer. */
  parked(names: string[]): Promise<string[]>;
  /** Every box the inventory names, for a submit to check a named box against. */
  known(): Promise<string[]>;
  /** Every box the inventory names, each with its parked mark, for what a waiting job cannot use (A11-1114). */
  inventory(): Promise<IdleFleet["boxes"]>;
}

type Inventory = () => FleetWorker[];

const targetOf = (box: { name: string; url: string; mac?: string }): WakeTarget =>
  ({ name: box.name, host: new URL(box.url).hostname, mac: box.mac ?? null });

/** How long a box that did not come up when woken is left alone: a try takes `WAKE_DEADLINE_MS`, in which the service starts no other job. */
const LEFT_ASLEEP_MS = 30 * 60_000;

/** The real resolver: the inventory is read over the control plane's route, boxes are chosen least-loaded by `resolveDispatch` and woken. */
export function inventoryResolver({ inventory = readInventory, log = () => {}, wake = wakeFleet, dispatch = resolveDispatch, now = Date.now }:
  { now?: () => number; inventory?: Inventory; log?: (line: string) => void; wake?: typeof wakeFleet; dispatch?: typeof resolveDispatch } = {}): BoxResolver {
  const stayedDown = new Map<string, number>();
  const mayWake = (name: string) => now() - (stayedDown.get(name) ?? -Infinity) >= LEFT_ASLEEP_MS;
  return {
    async known() { return inventory().map((box) => box.name); },

    async inventory() { return inventory().map(({ name, parked }) => ({ name, ...(parked ? { parked } : {}) })); },

    async parked(names) { return leaveOutParked(inventory().filter((box) => names.includes(box.name))).skipped; },

    async locate(names) {
      const all = inventory();
      const found = names.flatMap((name) => { const box = all.find((b) => b.name === name); return box ? [{ name, url: box.url }] : []; });
      return { found, missing: names.filter((name) => !found.some((box) => box.name === name)) };
    },

    async choose(request, claimed, everyBox = false) {
      // A parked box is never chosen by `ready` or a count, even one that answers: it is behind the manifest until a person unparks it.
      const all = leaveOutParked(inventory()).usable.filter((box) => !claimed.has(box.name));
      if (request.kind === "named") return chooseNamed(request.names, all, { everyBox, log, wake });
      const asked: DispatchRequest = request.kind === "ready" ? "ready" : request.count;
      if (!all.length) return { refusal: "every box in the inventory is held by another job, or parked" };
      const choice = await dispatch({ request: asked, pool: all.map(targetOf), mayWake: all.map((box) => box.name).filter(mayWake) }, { log, wake });
      if (choice.refusal !== null) return { refusal: choice.refusal };
      const gone = choice.dropped ?? [];
      for (const { name } of gone) stayedDown.set(name, now());
      const notes = choice.notes.map((note) => withoutAddresses(note, gone));
      if (!choice.chosen.length) return { refusal: notes.join(" ") || "no box is ready" };
      const boxNamed = (name: string): Box => ({ name, url: all.find((box) => box.name === name)!.url });
      return { chosen: {
        boxes: choice.chosen.map(boxNamed), dropped: gone.map((result) => droppedBox(result, boxNamed(result.name))),
        short: choice.short, notes } };
    },
  };
}

const droppedBox = (result: WakeResult, box: Box): DroppedBox =>
  ({ ...box, reason: withoutAddresses(`did not come up when woken: ${wakeOutcomeWords(result)}`, [result]) });

type NamedWake = { everyBox: boolean; log: (line: string) => void; wake: typeof wakeFleet };

async function chooseNamed(names: string[], all: { name: string; url: string; mac?: string }[], { everyBox, log, wake }: NamedWake): Promise<Choose> {
  const boxes = names.map((name) => all.find((box) => box.name === name));
  const missing = names.filter((_, i) => !boxes[i]);
  if (missing.length) return { refusal: `not in the inventory, or held by another job: ${missing.join(", ")}` };
  const woken = await wake(boxes.map((box) => targetOf(box!)), { log });
  const down = woken.filter(wakeFailed);
  if (down.length && (everyBox || down.length === names.length)) {
    const seen = down.map((r) => `${r.name}: ${wakeOutcomeWords(r)}`).join("; ");
    return { refusal: withoutAddresses(`did not come up when woken: ${seen}`, down) };
  }
  const chosen = boxes.map((box) => ({ name: box!.name, url: box!.url }));
  const resultOf = (name: string) => down.find((result) => result.name === name);
  return { chosen: {
    boxes: chosen.filter((box) => !resultOf(box.name)), dropped: chosen.flatMap((box) => { const result = resultOf(box.name); return result ? [droppedBox(result, box)] : []; }),
    short: false, notes: [] } };
}

function readInventory() {
  const { workers, refusal } = readControlPlaneFleet();
  if (refusal !== null) throw new Error(refusal);
  return workers;
}
