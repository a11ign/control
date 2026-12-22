/**
 * A PARKED BOX (A11-825): out of the fleet until a person checks its power and cable, and still in the inventory.
 *
 *     a11y_parked: "2026-12-22: no answer to Wake on LAN, needs a physical check"
 *
 * A host var on a worker. The date and the reason are one value, so neither is ever stored without the other. `ansible/park.yml` is the only writer.
 * A parked box is still read and still deployed to; it is not woken by anything that was not asked for it by name, is not chosen for work, and is not
 * an alert. A value that does not parse, or the key anywhere but on a worker host, throws: read as "not parked" it would put a dead box back in the pool.
 *
 * Imports `node:` built-ins and the carried group reader only: the control plane has no `node_modules`.
 */
import { WORKER_GROUP, groupPerLine } from "./worker-fleet-carried.ts";

export type Parked = { since: string; reason: string };

const HOST_HEADER = /^\s{8}([A-Za-z0-9][\w-]*):\s*(?:#.*)?$/;
const HOST_VAR_INDENT = 10;
const DECLARATION = /^\s*a11y_parked\s*:/;
const VALUE = /^\s*a11y_parked\s*:\s*"(\d{4}-\d{2}-\d{2}): ([^"]*[^"\s])"\s*(?:#.*)?$/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Every parked worker by its inventory name. */
export function parkedByName(text: string): Map<string, Parked> {
  const parked = new Map<string, Parked>();
  const groups = groupPerLine(text);
  let host: string | null = null;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (indentOf(line) < HOST_VAR_INDENT) host = HOST_HEADER.exec(line)?.[1] ?? null;
    if (!DECLARATION.test(line)) continue;
    const where = `inventory line ${index + 1}`;
    if (host === null || groups[index] !== WORKER_GROUP) throw new Error(`${where}: a11y_parked belongs to a host under ${WORKER_GROUP}.hosts`);
    const value = VALUE.exec(line);
    if (!value) throw new Error(`${where}: a11y_parked of ${host} must be "<YYYY-MM-DD>: <reason>" in double quotes`);
    parked.set(host, { since: value[1], reason: value[2] });
  }
  return parked;
}

/** How every surface words it, so the log, the refusal and the status line cannot drift apart. */
export const parkedWords = (parked: Parked): string => `parked since ${parked.since}: ${parked.reason}`;

/** A parked box in a fleet reading; `answering` means it serves /health again and waits for a person to return it. */
export type ParkedBox = Parked & { box: string; answering: boolean };

/** One line per parked box. One that answers says what is left to do: it is behind the manifest until it is patched. */
export function parkedLines(parked: ParkedBox[]): string[] {
  return parked.map((box) => `${box.box}  ${parkedWords(box)}`
    + (box.answering ? `. It answers /health: run \`npm run fleet:patch -- --apply --limit=${box.box}\`, then unpark it (ansible/park.yml -e state=ready)` : ""));
}

/** `boxes` split into those that may be used and a line naming each one left out because it is parked. */
export function leaveOutParked<T extends { name: string; parked?: Parked }>(boxes: T[]): { usable: T[]; skipped: string[] } {
  return {
    usable: boxes.filter((box) => !box.parked),
    skipped: boxes.flatMap((box) => (box.parked ? [`${box.name}  ${parkedWords(box.parked)}`] : [])),
  };
}
