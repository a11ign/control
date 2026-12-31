/**
 * A DEPLOY WAKES THE BOXES IT NAMES (A11-1163), as a capture job does. The boxes are switched off after five idle minutes, so a deploy of named boxes
 * usually meets some that are off. It runs `fleet:wake` on the control machine, under the deploy's lease, and goes on once each box answers.
 *
 * `fleet-playbook.ts` decides which boxes (named, silent, not parked); this wakes them and says which did not come up. The command is the one the control
 * machine already has, given without a `--`, so it works whichever commit that checkout is on. It is a child process and not the synchronous `ssh`: a wake
 * can take five minutes, and a signal to the deploy has to be heard meanwhile.
 */
import { spawn } from "node:child_process";
import { controlPlaneInvocation, readControlPlaneFleet } from "../control-plane-fleet.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { CONTROL_TSX_LOADER } from "../fleet-jobs/paths.ts";
import { inventoryName, probeWorker, stateOf } from "../fleet-status.ts";
import { HEALTH_TIMEOUT_MS, WAKE_DEADLINE_MS } from "../fleet-wake.ts";

/** `fleet:wake`'s own deadline, the probe that may outlive it, and what ssh and node take to start there. */
export const WAKE_LIMIT_MS = WAKE_DEADLINE_MS + HEALTH_TIMEOUT_MS + 108_000;

const BOX_NAME = /^a11y-worker-[0-9]{1,3}$/;

export function wakeCommand(boxes: string[]): string {
  const unsafe = boxes.filter((box) => !BOX_NAME.test(box));
  if (unsafe.length) throw new Error(`may not reach a shell: ${unsafe.join(" ")}`);
  return `cd ${CONTROL_PLANE_CHECKOUT_PATH} && /usr/bin/node --import ${CONTROL_TSX_LOADER} src/fleet-wake.ts ${boxes.join(" ")}`;
}

export type WakeDeps = {
  /** The command on the control machine; its exit status, null when it was stopped or could not be started. */
  run: (command: string) => Promise<number | null>;
  /** The boxes of `names` that are neither ready nor busy now. */
  down: (names: string[]) => Promise<string[]>;
  say: (line: string) => void;
};

/** Its own group, so that a Ctrl-C does not read as a failed wake; ended with the deploy, so that nothing is left holding the deploy's output open. */
export function runThere(command: string, invocation: typeof controlPlaneInvocation = controlPlaneInvocation): Promise<number | null> {
  const { file, args } = invocation(command);
  return new Promise((done) => {
    const child = spawn(file, args, { stdio: ["ignore", "inherit", "inherit"], timeout: WAKE_LIMIT_MS, detached: true });
    const end = () => { child.kill(); };
    process.once("exit", end);
    const ended = (status: number | null) => {
      process.removeListener("exit", end);
      done(status);
    };
    child.on("error", () => ended(null));
    child.on("close", ended);
  });
}

/** Asked of each box's `/health`, not read from the wake report's wording. A box the inventory does not hold is down. */
async function stillDown(names: string[]): Promise<string[]> {
  const fleet = readControlPlaneFleet();
  if (fleet.refusal) return names;
  const answers = await Promise.all(names.map(async (name) => {
    const worker = fleet.workers.find((entry) => inventoryName(entry.name) === name);
    return worker ? ["ready", "busy"].includes(stateOf(await probeWorker(worker))) : false;
  }));
  return names.filter((_, index) => !answers[index]);
}

export const REAL_WAKE_DEPS: WakeDeps = { run: (command) => runThere(command), down: stillDown, say: (line) => process.stdout.write(line) };

/**
 * Wake `boxes`. Null when the run may go on; otherwise why it may not. A box named with `--allow-offline` is tried like the others and, if it stays down,
 * is said and passed over, since that flag already allows a part.
 */
export async function wakeNamed({ boxes, allowOffline, passedOver }: { boxes: string[]; allowOffline: string[]; passedOver?: (boxes: string[]) => void }, { run, down, say }: WakeDeps = REAL_WAKE_DEPS): Promise<{ blocked: string } | null> {
  say(`  waking ${boxes.join(", ")} from the control plane, and waiting until they are ready\n`);
  const status = await run(wakeCommand(boxes));
  if (status === 0) return null;
  // 1 is `fleet:wake`'s "a box did not come back". Any other ending says nothing about the boxes.
  if (status !== 1) return { blocked: `the control plane could not be asked to wake ${boxes.join(", ")} (${status === null ? "stopped or timed out" : `exit ${status}`})` };
  const stayedDown = await down(boxes);
  const passed = stayedDown.filter((box) => allowOffline.includes(box));
  if (passed.length) say(`  did not come up, and the run goes on without: ${passed.join(", ")} (--allow-offline)\n`);
  passedOver?.(passed);
  const stopping = stayedDown.filter((box) => !allowOffline.includes(box));
  return stopping.length ? { blocked: `did not come up: ${stopping.join(", ")}` } : null;
}
