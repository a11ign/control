/**
 * THE THREE RECORDS `asleep.ts` reads, from the control plane over its ssh (A11-1108), for a reader anywhere. Never throws. A file that is not there is an
 * empty record; a read that fails, or text that is not the record, is `unreadable`.
 */
import { sshToControlPlane } from "../control-plane-fleet.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { AUTO_OFF_STATE_FILE, SINCE_RECORD, WAKE_PROOF_FILE, asleepReadOf } from "./records.ts";
import type { AsleepRead } from "./asleep.ts";

const ABSENT = "a11y-asleep-absent";
const BETWEEN = "a11y-asleep-next";
// The path goes into a remote shell, so it is refused unless it is a plain path (as `fleet-wake.ts` does for its ledger).
const PLAIN_PATH = /^\/[\w./-]+$/;

const printFile = (path: string): string => `if [ -e ${path} ]; then cat ${path}; else echo ${ABSENT}; fi`;

/** ssh's last word. Never the error's own message, which carries the argv and so the key's path. */
function whyFailed(error: unknown): string {
  const { stderr, status } = error as { stderr?: unknown; status?: number | null };
  const last = String(stderr ?? "").trim().split("\n").pop();
  if (last) return last;
  return typeof status === "number" ? `the read exited ${status}` : "the read did not run";
}

type Transport = (command: string, options: { capture: boolean }) => string;

type LiveOptions = { transport?: Transport; checkout?: string; sinceRecord?: string };

/** One command on the control plane for all three files. */
export function readAsleepLive({ transport = sshToControlPlane, checkout = CONTROL_PLANE_CHECKOUT_PATH, sinceRecord = SINCE_RECORD }: LiveOptions = {}): AsleepRead {
  const paths = [...[AUTO_OFF_STATE_FILE, WAKE_PROOF_FILE].map((file) => `${checkout}/${file}`), sinceRecord];
  const refused = paths.find((path) => !PLAIN_PATH.test(path));
  if (refused !== undefined) return { unreadable: `not a plain absolute path: ${refused}` };
  let out: string;
  try {
    out = transport(paths.map((path) => `{ ${printFile(path)}; }`).join(` && echo && echo ${BETWEEN} && `), { capture: true });
  } catch (error) {
    return { unreadable: `the control plane's records could not be read: ${whyFailed(error)}` };
  }
  const [state, proof, since] = out.split(`\n${BETWEEN}\n`).map((text) => (text.trim() === ABSENT ? null : text));
  return since === undefined ? { unreadable: "the control plane's answer was cut short" } : asleepReadOf(state!, proof!, since);
}
