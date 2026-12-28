/**
 * OUR NVDA ON NAMED BOXES (A11-1094): what `ansible/own-nvda.yml` is run with, and what it records. It is put on or taken off by a fleet command that names
 * its owner and books its boxes, because two tickets that ran the play by hand replaced each other's build without knowing.
 */
import { readFileSync } from "node:fs";
import { heldByOthers, withOwnNvda, withoutOwnNvda, type TrialRecord } from "../fleet-trials.ts";
import { HeldByAnother } from "../fleet-leases/deploy-lease.ts";

export type OwnNvdaPin = { repository: string; runId: string; artifact: string; archive: string; archiveSha256: string; fileList: string; fileListSha256: string };

export type OwnNvdaRun = {
  owner: string; present: boolean; pin: OwnNvdaPin;
  /** Whether the pin was named by hand (`--own-nvda-pin`), which the play is then told. */
  named: boolean;
};

const PIN_KEYS: (keyof OwnNvdaPin)[] = ["repository", "runId", "artifact", "archive", "archiveSha256", "fileList", "fileListSha256"];
const PINNED_FILE = new URL("../../ansible/files/own-nvda.json", import.meta.url);
/** Each value reaches a remote shell inside single quotes, so none may hold one. */
const SHELL_SAFE = /^[A-Za-z0-9._/-]+$/;

export function parseOwnNvdaPin(text: string): OwnNvdaPin | { refusal: string } {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch (cause) { return { refusal: `the pin is not JSON (${(cause as Error).message})` }; }
  const wrong = PIN_KEYS.filter((key) => !SHELL_SAFE.test(String(parsed?.[key] ?? "")));
  if (wrong.length) return { refusal: `the pin lacks a plain value for ${wrong.join(", ")}` };
  return Object.fromEntries(PIN_KEYS.map((key) => [key, String(parsed[key])])) as OwnNvdaPin;
}

/** The run the flags ask for, or the refusal. `pinPath` names another build than the pinned one. */
export function ownNvdaRun({ owner, off, pinPath }: { owner: string; off: boolean; pinPath: string | undefined }): OwnNvdaRun | { refusal: string } {
  if (off && pinPath !== undefined) return { refusal: "refusing --own-nvda-pin with --off: taking our NVDA off names no build" };
  let text: string;
  try { text = readFileSync(pinPath ?? PINNED_FILE, "utf8"); } catch (cause) { return { refusal: `the pin cannot be read: ${(cause as Error).message}` }; }
  const pin = parseOwnNvdaPin(text);
  return "refusal" in pin ? { refusal: `refusing --own-nvda-pin: ${pin.refusal}` } : { owner, present: !off, pin, named: pinPath !== undefined };
}

export function ownNvdaExtraVars({ present, pin, named }: OwnNvdaRun): string {
  return ` -e own_nvda_state=${present ? "present" : "absent"}${named ? ` -e '${JSON.stringify({ own_nvda_pin: pin })}'` : ""}`;
}

/** How a box's record words the build. */
export const ownNvdaBuild = ({ archive, runId }: OwnNvdaPin): string => `${archive} (run ${runId})`;

function refuseOthers(standing: TrialRecord[], boxes: string[], owner: string): void {
  const others = heldByOthers(standing, boxes, owner);
  if (others.length) throw new HeldByAnother(`on another ticket's trial: ${others.join(", ")}`);
}

/**
 * The records before the play: a box another ticket holds refuses the run. A build being put on is written now, so that a dead operator leaves it named.
 * One being taken off is left until the play has taken it off (`takenOff`).
 */
export function bookOwnNvda({ owner, present, pin }: OwnNvdaRun, boxes: string[], startedAt: string): (standing: TrialRecord[]) => TrialRecord[] {
  return (standing) => {
    refuseOthers(standing, boxes, owner);
    return present ? withOwnNvda(standing, { boxes, owner, build: ownNvdaBuild(pin), startedAt }) : standing;
  };
}

export const takenOff = (boxes: string[]) => (standing: TrialRecord[]): TrialRecord[] => withoutOwnNvda(standing, boxes);
