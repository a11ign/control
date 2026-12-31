/**
 * A STOPPED DEPLOY GIVES BACK WHAT IT TOOK (A11-1163). Node ends on SIGTERM and SIGINT without running `finally` blocks or `exit` handlers, which are what
 * release the lease, so a deploy stopped by a signal kept it for an hour.
 *
 * Before the play has started, the run undoes what it took. After, the play is left to finish (it is a unit on the control machine, made to outlive this
 * command) and the control machine releases the lease once no play runs on the boxes: releasing at once would let a job take a box while it restarts.
 */
import { startCheckCommand } from "./start-check.ts";
import { releaseCommand } from "../fleet-leases/deploy-lease.ts";

export type StopSignal = "SIGTERM" | "SIGINT";
/** What a command stopped by each exits with: 128 and the signal's number. */
export const STOP_STATUS: Record<StopSignal, number> = { SIGTERM: 143, SIGINT: 130 };
const SIGNALS = Object.keys(STOP_STATUS) as StopSignal[];

/** Call `heard` on either signal, until the answer is called. */
export function onStopSignal(heard: (signal: StopSignal) => void): () => void {
  for (const signal of SIGNALS) process.on(signal, heard);
  return () => { for (const signal of SIGNALS) process.removeListener(signal, heard); };
}

/**
 * Let a signal that is waiting be heard. The run's reads and writes are synchronous, and a listener runs only when the event loop turns: so this is asked
 * between them, and above all before a play is started.
 */
export const hearSignals = (): Promise<void> => new Promise((resolve) => { setTimeout(() => setImmediate(resolve), 1); });

/** The one handler of a run. What it does is whatever the run last handed to `onStop`. */
export function stopHandler(exit: (status: number) => unknown, say: (line: string) => void = (line) => process.stderr.write(line)) {
  let undo: () => void = () => {};
  let stopping = false;
  // The listener stays while the undo runs: `pnpm` passes a Ctrl-C on a second time, and with no listener that one would end the process half way.
  const dispose = onStopSignal((signal) => {
    if (stopping) return;
    stopping = true;
    say(`\n  stopped by ${signal}.\n`);
    try { undo(); } finally { exit(STOP_STATUS[signal]); }
  });
  return { onStop: (next: () => void) => { undo = next; }, dispose };
}

export type HandOver = { id: string; chosenUnit: string; boxes: string[]; /** When the lease lapses by itself, and the watch ends with it. */ ttlMs: number };

const POLL_SECONDS = 5;

/**
 * One detached unit on the control machine: ask every few seconds whether a play runs on these boxes, and release the lease once none does. A read that
 * fails counts as "still running". It is passed as base64 so that systemd expands nothing in it, and uses only commands that machine already has.
 */
export function releaseAfterPlayCommand({ id, chosenUnit, boxes, ttlMs }: HandOver): string {
  const script = [
    `end=$(($(date +%s) + ${Math.ceil(ttlMs / 1000)}))`,
    `until ${startCheckCommand({ unit: chosenUnit, boxes, readOnly: true })} >/dev/null 2>&1; do`,
    `  [ "$(date +%s)" -ge "$end" ] && break`,
    `  sleep ${POLL_SECONDS}`,
    "done",
    releaseCommand(id),
  ].join("\n");
  const unit = `a11y-lease-release-${id.replace(/[^A-Za-z0-9-]/g, "-")}`;
  return `systemd-run --collect --unit=${unit} /bin/sh -c 'echo ${Buffer.from(script).toString("base64")} | base64 -d | sh'`;
}

/** Hand the release of a lease to the control machine; a hand-over that fails is said, and the lease lapses by itself. */
export function handOverRelease(lease: HandOver, remote: (command: string, options?: { capture?: boolean }) => unknown, say: (line: string) => void): void {
  try {
    remote(releaseAfterPlayCommand(lease), { capture: true });
    say(`  the lease ${lease.id} is released by the control plane as soon as no play runs on ${lease.boxes.join(", ")}.\n`);
  } catch (cause) {
    say(`  the release of the lease ${lease.id} could NOT be handed to the control plane (${cause instanceof Error ? cause.message : String(cause)}): it lapses by itself.\n`);
  }
}
