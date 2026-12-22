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

/** The drift field a trial box is allowed to differ in, as `fleet-pins.ts` names it. */
export const WORKER_CODE_FIELD = "Worker code";

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** An NVDA release, `2026.3` or `2026.3.2`: the shape `deploy-pins.json`'s `nvda.version` has. */
const NVDA_VERSION = /^[0-9]{4}\.[0-9]+(\.[0-9]+)?$/;

/** The drift field a trial that names an NVDA version may also differ in, as `fleet-pins.ts` names it. */
export const NVDA_FIELD = "NVDA";

/**
 * What a job and a deploy record of their trial: the layer, its package, the release, and the code that release's own `code-version` answers. `nvda` is the
 * NVDA version `--trial-nvda` named (A11-813), for a release whose guidepup brings another NVDA than the manifest's; a trial without it leaves it out.
 */
export type Trial = { layer: typeof TRIAL_LAYER; package: string; version: string; code: string; nvda?: string };

/** `--trial-nvda=<version>` as a version, or the refusal. */
export function parseTrialNvda(text: unknown): { nvda: string } | { refusal: string } {
  if (typeof text !== "string" || !NVDA_VERSION.test(text)) return { refusal: `--trial-nvda=${String(text ?? "")}: an NVDA release, <year>.<n> or <year>.<n>.<n>` };
  return { nvda: text };
}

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

/**
 * The first thing wrong with the boxes a trial deploy names with `--limit`, or null: in the inventory, and at least one. There is no cap (A11-731): a trial always
 * ends with a put-back and has an owner, and a cap is what left boxes idle while a gate ran on eight.
 */
export function trialBoxesRefusal(names: string[] | undefined, inventory: string[]): string | null {
  if (names === undefined || names.length === 0) return "--limit names no box: give --limit=<box>[,<box>,...], or leave it out for every ready box";
  const unknown = names.filter((name) => !inventory.includes(name));
  return unknown.length ? `not boxes in the inventory: ${unknown.join(", ")}` : null;
}

/** A box as `fleet:status` reads it: its name and `stateOf` (`ready`, `busy`, `warming` or `unreachable`). */
export type BoxState = { name: string; state: string };

/**
 * THE BOXES A TRIAL DEPLOY GOES TO WHEN NO `--limit` NAMES THEM (A11-731): every box `fleet:status` reads as `ready`. A busy box is left out because `deploy.yml`
 * refuses a capturing box anyway; a warming or unreachable one cannot take the release. No ready box at all is a refusal naming each box's state.
 */
export function readyTrialBoxes(probes: BoxState[]): { boxes: string[]; leftOut: BoxState[] } | { refusal: string } {
  const boxes = probes.filter((probe) => probe.state === "ready").map((probe) => probe.name);
  const leftOut = probes.filter((probe) => probe.state !== "ready");
  if (boxes.length) return { boxes, leftOut };
  const states = leftOut.map((probe) => `${probe.name} ${probe.state}`).join(", ");
  return { refusal: `no box is ready, so a trial has nowhere to go${states ? ` (${states})` : ""}` };
}

/** The line a trial on a subset prints before the deploy starts: the boxes `--limit` left out of the ready ones, named. */
export function subsetWarning({ chosen, ready }: { chosen: string[]; ready: string[] }): string | null {
  const leftOut = ready.filter((name) => !chosen.includes(name));
  return leftOut.length ? `WARNING: trial on ${chosen.length} of ${ready.length} ready boxes; left out: ${leftOut.join(", ")}` : null;
}

/**
 * WHERE A TRIAL DEPLOY GOES (A11-732): the boxes `--limit` names (checked against the inventory, with the subset warning when they leave a ready box out), or, with no
 * `--limit`, every ready box. `probes` are every inventory box as `fleet:status` reads it.
 */
export function trialTargets({ limit, probes }: { limit: string[] | undefined; probes: BoxState[] }): { boxes: string[]; warning: string | null; leftOut: BoxState[] } | { refusal: string } {
  if (limit === undefined) {
    const ready = readyTrialBoxes(probes);
    return "refusal" in ready ? ready : { boxes: ready.boxes, warning: null, leftOut: ready.leftOut };
  }
  const refusal = trialBoxesRefusal(limit, probes.map((probe) => probe.name));
  if (refusal) return { refusal };
  const ready = probes.filter((probe) => probe.state === "ready").map((probe) => probe.name);
  return { boxes: limit, warning: subsetWarning({ chosen: limit, ready }), leftOut: probes.filter((probe) => !limit.includes(probe.name)) };
}

/** `--owner=A11-731`: the ticket key a trial is booked under, the shape of a fleet job's `--label` (`label.ts`). */
export function parseOwner(text: unknown): { owner: string } | { refusal: string } {
  if (typeof text !== "string" || !/^[A-Za-z][A-Za-z0-9]*-[0-9]+$/.test(text)) return { refusal: `--owner=${String(text ?? "")}: the owner is the ticket key the trial is for, e.g. A11-731` };
  return { owner: text };
}

/**
 * May a job of this trial use this box? `fields` are the manifest differences the drift record gives it (the record is hourly, so it may not yet
 * know a box that was deployed a minute ago), `code` and `nvda` are what the box's own `/health` says.
 *
 * Yes only when the box serves exactly the trial release's code AND the worker code is at most its one difference from the manifest, or the worker code and the
 * NVDA version the trial named. A box that differs in anything else is not measured: the trial would then say nothing about the release. A box serving any other
 * code is not on the trial, and neither is one whose `/health` names another NVDA than the trial's.
 */
export function trialBoxRefusal({ box, fields, code, nvda, trial }: { box: string; fields: string[]; code: unknown; nvda?: unknown; trial: Trial }): string | null {
  const allowed = trial.nvda === undefined ? [WORKER_CODE_FIELD] : [WORKER_CODE_FIELD, NVDA_FIELD];
  const others = fields.filter((field) => !allowed.includes(field));
  if (others.length) return `${box} differs from the manifest in more than the ${trial.nvda === undefined ? "worker code" : "worker code and NVDA"} (${others.join(", ")}), so a trial on it would measure the release and that difference together`;
  if (code !== trial.code) return `${box} serves worker code ${String(code ?? "unread")}, not the trial's ${trial.code} (${trial.package}@${trial.version})`;
  return trial.nvda === undefined || nvda === trial.nvda ? null : `${box} runs NVDA ${String(nvda ?? "unread")}, not the trial's ${trial.nvda}`;
}

/** What a request says of its trial, or null for a job without one: read from a file, so every field is checked. */
export function trialOf(value: unknown): Trial | null {
  if (typeof value !== "object" || value === null) return null;
  const { layer, package: pkg, version, code, nvda } = value as Record<string, unknown>;
  if (layer !== TRIAL_LAYER || typeof pkg !== "string" || typeof version !== "string" || typeof code !== "string" || !VERSION.test(version) || code === "") return null;
  if (nvda === undefined) return { layer, package: pkg, version, code };
  const named = parseTrialNvda(nvda);
  return "refusal" in named ? null : { layer, package: pkg, version, code, nvda: named.nvda };
}
