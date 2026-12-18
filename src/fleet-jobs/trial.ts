/**
 * A TRIAL (A11-673): a candidate worker release on named boxes, tried before the manifest moves to it.
 *
 * The manifest (`deploy-pins.json`) says which release the fleet runs, and ADR 0001 refused a per-box exception in it. So a trial is a choice
 * made for ONE run, on the command line: `fleet:deploy --trial=nvda-worker@<version>` puts the release on the boxes, and `fleet capture submit
 * --trial nvda-worker@<version>` lets a job capture on them. Nothing else changes: the hourly drift check still reports a trial box as off the
 * manifest, and every job without `--trial` is still refused it. This file is the pure half: what a trial is, and who may use a box that has it.
 */

/** The one layer a trial may try: the worker release is what the self-agreement gate (ADR 0001's amendment) is about. */
export const TRIAL_LAYER = "nvda-worker";

/**
 * The most boxes a trial puts a candidate on: eight, which is what a worker trial gate uses (A11-673, A11-696, A11-699: a 2-pass job across 8 boxes).
 * More would take more of the fleet off the manifest, so the cap stays.
 */
export const TRIAL_MAX_BOXES = 8;

/** The drift field a trial box is allowed to differ in, as `fleet-pins.ts` names it. */
const WORKER_CODE_FIELD = "Worker code";

/** What a submit says when `--trial` comes with a number of boxes or `ready`: the CLI and the service refuse it in the same words. */
export const TRIAL_NEEDS_NAMED_BOXES =
  "--trial needs --boxes <name,name>: a trial job names the boxes that carry the release, never a number or `ready`";

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** What a job and a deploy record of their trial: the layer, its package, the release, and the code that release's own `code-version` answers. */
export type Trial = { layer: typeof TRIAL_LAYER; package: string; version: string; code: string };

/** `nvda-worker@0.19.0` as a layer and an exact release, or the refusal naming what was wrong. */
export function parseTrialSpec(text: unknown): { layer: typeof TRIAL_LAYER; version: string } | { refusal: string } {
  if (typeof text !== "string") return { refusal: "--trial is <layer>@<version>, e.g. nvda-worker@0.19.0" };
  const at = text.lastIndexOf("@");
  const layer = at < 0 ? text : text.slice(0, at);
  const version = at < 0 ? "" : text.slice(at + 1);
  if (layer !== TRIAL_LAYER) return { refusal: `--trial=${text}: only the ${TRIAL_LAYER} layer can be tried, ${JSON.stringify(layer)} is not it` };
  if (!VERSION.test(version)) return { refusal: `--trial=${text}: the release is an exact x.y.z, e.g. ${TRIAL_LAYER}@0.19.0` };
  return { layer: TRIAL_LAYER, version };
}

/** The first thing wrong with the boxes a trial deploy names, or null: named boxes only, in the inventory, and at most `TRIAL_MAX_BOXES`. */
export function trialBoxesRefusal(names: string[] | undefined, inventory: string[]): string | null {
  if (names === undefined || names.length === 0) return "a trial needs --limit=<box>[,<box>,...]: it is tried on named boxes, never the fleet";
  if (names.length > TRIAL_MAX_BOXES) return `a trial is tried on at most ${TRIAL_MAX_BOXES} boxes, and --limit names ${names.length}`;
  const unknown = names.filter((name) => !inventory.includes(name));
  return unknown.length ? `not boxes in the inventory: ${unknown.join(", ")}` : null;
}

/**
 * May a job of this trial use this box? `fields` are the manifest differences the drift record gives it (the record is hourly, so it may not yet
 * know a box that was deployed a minute ago), `code` is what the box's own `/health` says.
 *
 * Yes only when the box serves exactly the trial release's code AND the worker code is at most its one difference from the manifest. A box that
 * differs in Windows, Edge or NVDA is not measured: the trial would then say nothing about the release. A box serving any other code is not on the trial.
 */
export function trialBoxRefusal({ box, fields, code, trial }: { box: string; fields: string[]; code: unknown; trial: Trial }): string | null {
  const others = fields.filter((field) => field !== WORKER_CODE_FIELD);
  if (others.length) return `${box} differs from the manifest in more than the worker code (${others.join(", ")}), so a trial on it would measure the release and that difference together`;
  return code === trial.code ? null : `${box} serves worker code ${String(code ?? "unread")}, not the trial's ${trial.code} (${trial.package}@${trial.version})`;
}

/** What a request says of its trial, or null for a job without one: read from a file, so every field is checked. */
export function trialOf(value: unknown): Trial | null {
  if (typeof value !== "object" || value === null) return null;
  const { layer, package: pkg, version, code } = value as Record<string, unknown>;
  if (layer !== TRIAL_LAYER || typeof pkg !== "string" || typeof version !== "string" || typeof code !== "string" || !VERSION.test(version) || code === "") return null;
  return { layer, package: pkg, version, code };
}
