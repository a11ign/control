/**
 * A CAPTURE REQUEST'S FIELDS, HELD TO THE WORKER RELEASE THAT WILL READ THEM (A11-1160).
 *
 * The worker ignores a field it does not know, and says nothing, so a whole job can run without what it asked for. The list of fields is the release's
 * own (`dist/request-fields.mjs`), read from its published package on the control plane: control keeps no second list of it. A release that gives no
 * list, or could not be read, is said to be unknown, and the job goes on.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { makeStage, readDeployPins, stagePublished } from "../layer-pins.ts";
import { TRIAL_LAYER } from "./trial.ts";

/** What `submit` asks for unless told otherwise. */
export const DEFAULT_BODY = { probeForms: false, probeFocus: true, probeNavigation: true, probeFocusContext: true, probeFocusReveal: true, steps: 600 };
/** `--probe`'s names, as the worker's own flags. */
export const PROBES: Record<string, string> = { tables: "probeTables", typing: "probeTyping", dialog: "probeDialog" };

/** The fields `submit` writes itself. Only a `--body-json` can name another, so a job without one asks npm for nothing. */
const OWN_FIELDS = new Set([...Object.keys(DEFAULT_BODY), ...Object.values(PROBES)]);

export type Fields = { list: readonly string[] } | { unknown: string };

/** The list an unpacked release gives. */
export async function fieldsIn(dir: string): Promise<Fields> {
  const file = join(dir, "dist", "request-fields.mjs");
  if (!existsSync(file)) return { unknown: "it gives no list of the fields it takes" };
  try {
    const list = (await import(pathToFileURL(file).href)).CAPTURE_REQUEST_FIELDS;
    return Array.isArray(list) && list.length > 0 ? { list: list.map(String) } : { unknown: "its list of fields is empty" };
  } catch (error) { return { unknown: `its list of fields could not be read: ${(error as Error).message}` }; }
}

/** The pinned worker release's list, from the package `deploy-pins.json` names, checked against its pin before it is unpacked. */
export async function pinnedFields(): Promise<Fields> {
  const into = makeStage();
  try {
    const staged = stagePublished({ pins: { layers: { [TRIAL_LAYER]: readDeployPins().layers[TRIAL_LAYER]! } }, into });
    return "refusal" in staged ? { unknown: staged.refusal } : await fieldsIn(staged.dirs[TRIAL_LAYER]!);
  } finally { rmSync(into, { recursive: true, force: true }); }
}

/** What the check needs of a submit: its body, and the version it runs on, `null` for the pinned one. */
type Asked = { body?: Record<string, unknown>; trial?: { version: string } };

/** Refuses (throws) a body with a field the job's release does not take; otherwise the warning to print, empty when there is none. */
export async function checkFields(asked: Asked, { trialFields, pinned, pinnedVersion }: { trialFields: Fields | null; pinned: () => Promise<Fields>; pinnedVersion: () => string }): Promise<string> {
  const named = Object.keys(asked.body ?? {}).filter((field) => !OWN_FIELDS.has(field));
  if (named.length === 0) return "";
  const release = `${TRIAL_LAYER}@${asked.trial?.version ?? pinnedVersion()}`;
  const fields = asked.trial ? trialFields ?? { unknown: "its list of fields was not read" } : await pinned();
  if ("unknown" in fields) return `${release} is not known to take ${named.join(", ")}: ${fields.unknown}. A field it does not take is ignored\n`;
  const ignored = named.filter((field) => !fields.list.includes(field));
  if (ignored.length > 0) throw new Error(`${release} does not take ${ignored.join(", ")}: it would ignore ${ignored.length === 1 ? "it" : "them"}, so no job was made`);
  return "";
}
