// @ts-check
// command: the ONE inventory -- the control plane's own, read over ssh, never a checkout's inventory.yml
//
// #1356: `guardProtocolChange` used to read THIS CHECKOUT's `packages/control/ansible/inventory.yml`
// through `inventoryWorkerUrls()` -- gitignored, and absent on the operator host that actually drives the
// fleet, so it silently asked zero workers and `protocolVerdict` refused with "no worker answered /health",
// a message that reads like the fleet went silent when the truth is this machine never had an address to
// try. #1343's `linkGateFor`/`gateFleet` already got this right for the layer-2 gate: the control plane's
// OWN inventory, read live over the same ssh every other command here uses, merged across every source
// `ansible.cfg` lists (the durable install first, the in-tree file as a migration fallback). This file
// pulls that shape out of `fleet-playbook.ts` so every OTHER reader on the operator host -- `fleet:status`,
// `fleet:wake`, `fleet:discover`, `lab:job` -- can ask the same way instead of restating it, or reading a
// file that is not there.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";
import { requireControlPlaneHost, requireControlPlaneKey } from "./control-plane-host.ts";
import { parkedByName } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { WORKER_GROUP, groupPerLine, workersFromInventory, workerNamesFromInventory, portFromGroupVars }
  from "./worker-fleet-carried.ts";

const ANSIBLE_DIR = resolve(import.meta.dirname, "../ansible");
const DEFAULT_SSH_TIMEOUT_MS = 60_000;
const INVENTORY_HEADER = "==> ";
// Entries only, never `..` or an absolute escape -- `ansible.cfg`'s `inventory =` line is parsed here and
// then handed to a remote shell, so a malformed entry must be refused before it becomes a command.
const INVENTORY_PATH_SHAPE = /^[\w./-]+$/;

/**
 * Is THIS machine the control plane? ssh to yourself needs a key you should not have to install to talk
 * to your own filesystem, so `sshToControlPlane` shells out locally instead when this is true.
 *
 * @param {Record<string, {address?: string}[] | undefined>} [interfaces] injectable, so this is testable
 *        off the control plane — the alternative is a function whose only test is running it there
 */
export function onTheControlPlane(interfaces: Record<string, { address?: string; }[] | undefined> = networkInterfaces(), host: string = requireControlPlaneHost()): boolean {
  return Object.values(interfaces).flat().some((iface) => iface?.address === host);
}

/** A process to start: what `sshToControlPlane` runs, and what a caller that wants to stream or feed it runs itself. */
export type Invocation = { file: string; args: string[]; };

/**
 * How to run one command on the control plane -- locally if this machine IS the control plane, over ssh otherwise.
 * Split from `sshToControlPlane` for the callers that need more than its string answer (a binary stream, a bounded
 * wait that must not block): they start this themselves and keep the one route to the machine.
 */
export function controlPlaneInvocation(command: string): Invocation {
  if (onTheControlPlane()) return { file: "sh", args: ["-c", `cd /root && ${command}`] };
  return { file: "ssh", args: ["-i", requireControlPlaneKey(), "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=20", `root@${requireControlPlaneHost()}`, command] };
}

/**
 * One command on the control plane -- locally if this machine IS the control plane, over ssh otherwise.
 * Synchronous, matching every other read in this file: `readControlPlaneFleet` below is called from
 * ordinary top-level command flows that were never async, and a network round trip to a machine on the
 * same rack does not need to be.
 */
export function sshToControlPlane(command: string, { capture = false, showStderr = false, timeoutMs = DEFAULT_SSH_TIMEOUT_MS, ownGroup = false }:
  { capture?: boolean; showStderr?: boolean; timeoutMs?: number;
    /** A11-1163: in its own process group, so that a Ctrl-C does not cut the command short and leave unknown what it did. */ ownGroup?: boolean; } = {}): string {
  const { file, args } = controlPlaneInvocation(command);
  const options = {
    encoding: "utf8" as const, stdio: capture ? ["pipe" as const, "pipe" as const, showStderr ? "inherit" as const : "pipe" as const] : ["ignore" as const, "inherit" as const, "inherit" as const],
    timeout: timeoutMs, detached: ownGroup,
  };
  return execFileSync(file, args, options);
}

/**
 * #1343 REVIEW: WHERE THE PLAYBOOK'S INVENTORY LIVES, read from `ansible.cfg` rather than restated.
 *
 * The control plane runs with `ANSIBLE_CONFIG=ansible.cfg`, whose `inventory =` line lists the installed
 * file first and the in-tree file as the migration fallback, and Ansible MERGES every listed source that
 * exists. A relative entry is relative to `ansible.cfg`'s OWN directory on the control plane -- this
 * checkout's copy of the same file names the same directory, since both are the same tracked source.
 *
 * @returns {string[]} paths on the control plane, in the config's order
 */
export function inventorySources(ansibleCfgText: string): string[] {
  const listed = /^\s*inventory\s*=\s*(.+?)\s*$/m.exec(ansibleCfgText)?.[1];
  if (!listed) throw new Error("ansible.cfg declares no `inventory =` line, so there is no inventory to read");
  return listed.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    if (!INVENTORY_PATH_SHAPE.test(entry) || entry.split("/").includes("..")) {
      throw new Error(`ansible.cfg inventory entry is not a plain path: ${entry}`);
    }
    return entry.startsWith("/") ? entry : `${CONTROL_PLANE_CHECKOUT_PATH}/ansible/${entry}`;
  });
}

/**
 * One remote read of every source that exists, each under its own header -- the paths have passed
 * `inventorySources`' shape check, because this string is parsed by a remote shell.
 */
export function inventoryReadScript(paths: string[]): string {
  return paths.map((path) => `if [ -f ${path} ]; then echo '${INVENTORY_HEADER}${path}'; cat ${path}; fi`).join("; ");
}

/**
 * @param {string} stdout what `inventoryReadScript` printed
 * @returns {{ path: string, text: string }[]} one entry per source that existed
 */
export function parseInventoryReads(stdout: string): { path: string; text: string; }[] {
  const reads: { path: string; text: string; }[] = [];
  for (const line of stdout.split("\n")) {
    if (line.startsWith(INVENTORY_HEADER)) reads.push({ path: line.slice(INVENTORY_HEADER.length), text: "" });
    else if (reads.length) reads[reads.length - 1].text += `${line}\n`;
  }
  return reads;
}

/**
 * Every worker's declared `mac`, keyed by `ansible_host` (#2655: the one thing a WAKE needs that a dispatch
 * does not, so it rides on the read the fleet already makes rather than costing a second ssh).
 *
 * A NARROW READER THAT RESTATES `fleet-discover.ts`'s `inventoryHosts`, and says why: that module imports
 * `inventoryPathFor` FROM this one, so importing it back would be a cycle. `control-plane-fleet.test.ts`
 * pins the two equal on one fixture, since a fact stated twice is one whose copies drift. An entry with no
 * `mac:` is absent from the map: "the inventory declares none" is a state, not an error.
 */
export function macsByHost(text: string): Map<string, string> {
  const macs: Map<string, string> = new Map();
  const groups = groupPerLine(text);
  let current: { host?: string; mac?: string; } | null = null;
  const flush = () => { if (current?.host && current.mac) macs.set(current.host, current.mac); };
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trimStart().startsWith("#") || groups[index] !== WORKER_GROUP) continue;
    if (/^\s{8}[A-Za-z0-9][\w-]*:\s*$/.test(line)) { flush(); current = {}; continue; }
    const host = line.match(/^\s*ansible_host\s*:\s*(\S+)\s*$/);
    if (host && current) current.host = host[1].replace(/^["']|["']$/g, "");
    // #3918: a same-line `# ...` comment follows the value on workers 12 to 16 (`fleet:discover --enroll`
    // writes it), exactly as `inventoryHosts` tolerates since #2700. Without `(?:#.*)?` the whole line
    // failed to match and the worker read as MAC-less, so `lab:job` and `fleet:wake` refused to wake it.
    const mac = line.match(/^\s*mac\s*:\s*(\S*)\s*(?:#.*)?$/);
    const hex = mac?.[1].replace(/^["']|["']$/g, "").replace(/[^0-9a-fA-F]/g, "").toLowerCase();
    if (hex?.length === 12 && current) current.mac = (hex.match(/.{2}/g) ?? []).join(":");
  }
  flush();
  return macs;
}

/** Sources are merged and the FIRST to declare a value wins: the durable copy is listed first. */
function mergeFirstWins<T>(into: Map<string, T>, from: Map<string, T>) {
  for (const [key, value] of from) if (!into.has(key)) into.set(key, value);
}

/** A worker as the inventory declares it. `mac` and `parked` are absent, not empty, when it declares none. */
export type FleetWorker = { name: string; url: string; mac?: string; parked?: Parked; };

/**
 * THE FLEET THE CONTROL PLANE'S OWN INVENTORY DECLARES, pure given the reads -- THREE CAUSES, THREE
 * WORDINGS, all a refusal: no source existed, a source did not parse, or the parsed source names no
 * worker. None of the three may read as "the fleet is empty", which is why this never returns `{workers:
 * [], refusal: null}` for any of them -- could not ask is not may proceed.
 *
 * `gateFleet` (`fleet-playbook.ts`) wraps this with the layer-2 gate's own wording; every other reader
 * on the operator host wraps it with its own, per #1356's done-when 2 ("each in its own words").
 */
export function controlPlaneFleet({ reads, sources, groupVarsText }: { reads: { path: string; text: string; }[]; sources: string[]; groupVarsText: string; }): { workers: FleetWorker[]; refusal: string | null; } {
  const refuse = (why: string) => ({ workers: [], refusal: why });
  if (!reads.length) return refuse(`no inventory exists at ${sources.join(" or ")} on the control plane`);
  const port = portFromGroupVars(groupVarsText);
  const byUrl: Map<string, string> = new Map();
  const macs: Map<string, string> = new Map();
  const parked: Map<string, Parked> = new Map();
  for (const { path, text } of reads) {
    try {
      // FIRST: the carried reader refuses a bad mark too (A11-856), and calls a misplaced one a bad value of its parent key.
      mergeFirstWins(parked, parkedByName(text));
      const urls = workersFromInventory(text, { port });
      const names = workerNamesFromInventory(text, { port });
      for (const url of urls) byUrl.set(url, names[url] ?? url.replace(/^https?:\/\//, ""));
      mergeFirstWins(macs, macsByHost(text));
    } catch (error) {
      // THE PARSER'S OWN WORDS, never a label of mine: it throws for a malformed host line AND for an
      // empty worker group, and calling both "does not parse" was the wrong errand for the second.
      return refuse(`${path} was refused by the inventory parser: ${String((error as Error).message).split("\n")[0]}`);
    }
  }
  if (!byUrl.size) {
    return refuse(`${reads.map(({ path }) => path).join(" and ")} ${reads.length === 1 ? "lists" : "list"} no ${WORKER_GROUP} hosts`);
  }
  return { workers: [...byUrl].map(([url, name]) => {
    const mac = macs.get(new URL(url).hostname);
    const mark = parked.get(name);
    return { name, url, ...(mac ? { mac } : {}), ...(mark ? { parked: mark } : {}) };
  }), refusal: null };
}

/**
 * THE REAL, END-TO-END READ -- the one function #1356 asks every operator-host reader to call INSTEAD of
 * a checkout's own `inventory.yml`. Reads `ansible.cfg` and `group_vars/a11y_workers.yml` from THIS
 * checkout (tracked, not gitignored -- only the inventory data itself is), asks the control plane over
 * ssh for every source `ansible.cfg` names, and resolves them exactly as `gateFleet` already does.
 *
 * Every dependency is injectable so a test can drive this without a real control plane; the defaults are
 * the real reads, which is what every actual caller gets.
 */
export function readControlPlaneFleet({
  ansibleCfgText = readFileSync(resolve(ANSIBLE_DIR, "ansible.cfg"), "utf8"),
  groupVarsText = readFileSync(resolve(ANSIBLE_DIR, "group_vars/a11y_workers.yml"), "utf8"),
  readInventories = (sources) => parseInventoryReads(sshToControlPlane(inventoryReadScript(sources), { capture: true })),
}: {
        ansibleCfgText?: string; groupVarsText?: string;
        readInventories?: (sources: string[]) => { path: string; text: string; }[];
    } = {}): { workers: FleetWorker[]; refusal: string | null; } {
  let sources;
  try {
    sources = inventorySources(ansibleCfgText);
  } catch (error) {
    return { workers: [], refusal: `the control plane's inventory could not be read (${(error as Error).message})` };
  }
  let reads;
  try {
    reads = readInventories(sources);
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim().split("\n").pop();
    return { workers: [], refusal: `the control plane could not be reached (${stderr || (error as Error).message})` };
  }
  return controlPlaneFleet({ reads, sources, groupVarsText });
}

/**
 * #3239: THE ONE SOURCE, AND HOW A COPY OF IT IS CAUGHT DIFFERING.
 *
 * Two inventories described one fleet and disagreed about its size: the control plane's installed copy
 * named workers 2 to 16 while the agents host's hand-placed one named 2 to 11, so `fleet:wake` there said
 * "No worker named a11y-worker-12" for a box auto-off on the control plane could power down. THE CONTROL
 * PLANE'S `/etc/a11ign/inventory.yml` IS THE SOURCE: it is what dispatch, deploy, auto-off and `lab:job`
 * act on, and the one copy a `git pull` cannot take. Every other host's file is DERIVED from it by
 * `fleet:inventory-install`, which calls this to say what the copy was missing before it overwrites it.
 *
 * Compared on what a reader of the copy acts on, name by name -- address and MAC included, because a worker
 * the copy names with the wrong MAC is a wake that sends its packet to somebody else. A copy can be AHEAD
 * too (a hand edit the source never got), and that is reported rather than lost: overwriting it silently
 * is the same surprise as a stale one.
 *
 * @param {{ source: string, copy: string, groupVarsText?: string }} input the two inventories' TEXT
 *
 *          `report` is null only when the two name the same workers the same way
 */
export function inventoryDrift({
  source, copy, groupVarsText = readFileSync(resolve(ANSIBLE_DIR, "group_vars/a11y_workers.yml"), "utf8"),
}: { source: string; copy: string; groupVarsText?: string; }): { missing: string[]; extra: string[]; changed: string[]; report: string | null; } {
  const sourceFleet = fleetByName(source, groupVarsText);
  let copyFleet;
  let unreadable = "";
  try {
    copyFleet = fleetByName(copy, groupVarsText);
  } catch (error) {
    // A copy that does not parse is the worst drift there is, and the one this must still be able to repair.
    copyFleet = new Map();
    unreadable = `this copy could not be read (${(error as Error).message}); `;
  }
  const missing = [...sourceFleet.keys()].filter((name) => !copyFleet.has(name));
  const extra = [...copyFleet.keys()].filter((name) => !sourceFleet.has(name));
  const changed = [...sourceFleet].filter(([name, worker]) => {
    const theirs = copyFleet.get(name);
    return theirs && (theirs.url !== worker.url || theirs.mac !== worker.mac);
  }).map(([name]) => name);
  const parts = [
    missing.length && `in the source, not in this copy: ${shortNames(missing)}`,
    extra.length && `in this copy, not in the source: ${shortNames(extra)}`,
    changed.length && `named with another address or MAC in this copy: ${shortNames(changed)}`,
  ].filter(Boolean);
  return { missing, extra, changed, report: parts.length ? `${unreadable}the worker set differs: ${parts.join("; ")}` : null };
}

/**
 * @param {string} text one inventory
 *
 * @returns {Map<string, { name: string, url: string, mac?: string }>} worker name -> what it declares
 */
function fleetByName(text: string, groupVarsText: string): Map<string, { name: string; url: string; mac?: string; }> {
  const { workers, refusal } = controlPlaneFleet({ reads: [{ path: "inventory", text }], sources: [], groupVarsText });
  if (refusal) throw new Error(refusal);
  return new Map(workers.map((worker) => [worker.name, worker]));
}

/** `a11y-worker-12 a11y-worker-3` as `3 12`: the fleet's own prefix is noise in a list of fifteen. */
const shortNames = (names: string[]) => names
  .map((name) => name.replace(/^a11y-worker-/, ""))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(" ");

/**
 * #1683/#1684: THE DURABLE COPY FIRST, exactly the precedence `ansible.cfg`'s own `inventory =` line
 * states (`/etc/a11ign/inventory.yml,inventory.yml`) -- a plain LOCAL file read either way, never ssh,
 * never a credential. This is what lets a zero-credential reader (`fleet-wake.ts`) or one with no
 * stated credential restriction of its own (`fleet-discover.ts`) find a fleet on a machine, like the
 * lab, that carries no in-tree checkout copy -- without either file gaining ssh/control-plane knowledge
 * the way `readControlPlaneFleet` above needs. Falls back to the in-tree checkout path unchanged, so a
 * laptop checkout with nothing installed at `/etc/a11ign` behaves exactly as it always has.
 */
export function inventoryPathFor({
  installed = "/etc/a11ign/inventory.yml",
  inTree = fileURLToPath(new URL("../ansible/inventory.yml", import.meta.url)),
  exists = existsSync,
}: { installed?: string; inTree?: string; exists?: (p: string) => boolean; } = {}): string {
  return exists(installed) ? installed : inTree;
}
