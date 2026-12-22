// @ts-check
/**
 * Find every capture worker on the network, and reconcile it against the inventory.
 *
 *     npm run fleet:discover
 *     npm run fleet:discover -- --cidr=192.168.1 --json
 *
 * ## Why this is a reconciler and NOT the source of truth
 *
 * The tempting design is "discover the fleet each run and forget the inventory". It cannot work, for one
 * reason that is not going away: **Wake-on-LAN needs the MAC, and a sleeping box announces nothing.** A
 * fleet meant to be powered down between runs must therefore carry a static record per machine, so the
 * inventory stays canonical and this tells you where it has drifted.
 *
 * The drift is not hypothetical. The single bare-metal worker moved from .83 to .102 by DHCP, and a
 * probe of the old address returned nothing — which is indistinguishable from a powered-off machine.
 * That is the worst kind of staleness, because the fleet gets QUIETER as it happens rather than louder.
 *
 * ## Identity is the MAC, taken from ARP
 *
 * Matching on IP is what broke; matching on `/health` contents cannot distinguish two identical guests.
 * So after a worker answers, its MAC is read from the host's ARP table — no worker change needed, which
 * matters because a new `/health` field would change `codeVersion()` and mark the whole fleet stale.
 *
 * ## What it deliberately does not do
 *
 * By default it does not touch the inventory. A tool that REWRITES the file describing your fleet, based
 * on what happened to answer a broadcast, is a tool that quietly drops the machine that was asleep.
 *
 * ## `--enroll`, and why it does not contradict the paragraph above
 *
 * The danger named there is DELETION, not addition, and the two separate cleanly. Enrolment only ever
 * APPENDS a worker whose MAC this file has never seen; it never edits or removes an existing entry, and
 * it only ever looks at `unknown` findings. A sleeping box is `absent`, which enrolment does not read —
 * so the machine that was asleep cannot be dropped, because nothing here can drop anything.
 *
 * That is the whole safety argument, and it is why the tempting-but-wrong design and the useful one can
 * live in the same file: only one of them removes.
 *
 * It appends TEXT rather than round-tripping through a YAML library. Half the value of `inventory.yml` is
 * its comments — every one of them paid for by an incident — and a parse-and-dump deletes all of them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { networkInterfaces } from "node:os";

// MOVED here from packages/worker-fleet/src 2026-09-06 (architecture audit §3.2) -- see fleet-status.ts's
// header for why. The worker-fleet helpers it uses are CARRIED in worker-fleet-carried.ts rather than reached by
// relative path, so this module loads outside a core checkout (a11ign#5184, where the lab imports fleet-wake).
import { requestJson, WORKER_GROUP, groupPerLine, refuseUnknownFlags, flagValue } from "./worker-fleet-carried.ts";
import { parkedByName } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";

// #1684: shared with fleet-wake.ts (#1683) -- same "durable copy first" precedence ansible.cfg's own
// `inventory =` line states, for the READ half only. See main()'s own comment for why the WRITE half
// (`--enroll`) does not use this.
import { inventoryPathFor } from "./control-plane-fleet.ts";
import { exitWhenFlushed } from "./fleet-jobs/exit.ts";

import type { WorkerHealth } from "./fleet-status.ts";

type MacLookup = { mac: string | null; ran: boolean; missing: string[] };

/** The tool that reads the neighbour table: `execFileSync` in production, a fake in a test. */
type RunTool = (tool: string, args: string[], options: object) => unknown;

/** What `reconcile` says of one declared worker or one unexpected answer; `state` decides which other fields exist. */
export type Finding =
  | { state: "ok"; name: string; ip: string; health: WorkerHealth; macCompared: boolean; macNote: string | null }
  | { state: "moved"; name: string; ip: string; foundAt: string; health: WorkerHealth }
  | { state: "absent"; name: string; ip: string; mac: string | null; occupiedBy: string | null }
  | { state: "unknown"; name?: undefined; ip: string; mac: string | null; health: WorkerHealth; macLookup?: MacLookup };

/**
 * `--enroll` WRITES to inventory.yml; mistyped, it scans and quietly enrols nothing.
 *
 * An unrecognised flag is otherwise IGNORED, so it runs the default and reports success.
 */
refuseUnknownFlags(["--cidr=", "--port=", "--enroll", "--json"], { entry: import.meta.url, command: "npm run fleet:discover" });

const DEFAULT_PORT = 8765;
/**
 * How long one `/health` probe waits. It is the wall-clock of a whole `scan`, because `scan` probes all 254
 * addresses at once and any address that neither answers nor refuses (a powered-off or absent host drops the
 * SYN) holds its probe to this deadline.
 *
 * 6 s, from a reading rather than a guess: `/health` took 2.85-2.93 s on three healthy workers and 0.6-0.75 s
 * on twelve (`orchestrator`, #2664, 2026-09-26). The old 2 s called those three `ASLEEP?`, and that verdict
 * (and "not enrolled" under `--enroll`) is one people act on, so a slow answer must not read as an absence.
 * 6 s is about twice the slowest measured box; the price is a scan that can take 6 s instead of 2.
 */
export const PROBE_TIMEOUT_MS = 6_000;
const LAST_HOST_IN_SUBNET = 254;

/**
 * Every `ansible_host` / `mac` pair the inventory declares.
 *
 * A deliberately narrow reader, matching `fleet-env.mjs`: anything resembling a host entry that does not
 * parse is an error naming the line, because a fleet list that silently comes up short is invisible.
 *
 * The final filter guarantees every returned entry has an address, which the type states so callers do
 * not have to re-check what this function already decided.
 */
export function inventoryHosts(text: string): Array<{ name: string; host: string; mac: string | null; line: number; parked?: Parked; }> {
  const hosts: { name: string; host: string | null; mac: string | null; line: number; }[] = [];
  let current = null;
  // Group per line from `fleet-env.mjs`, not a second group parser here. Without it this returned the lab
  // container as a fifth worker, and `reconcile` reported it "ASLEEP?" -- probing :8765 on a box that has
  // no worker on it and never will.
  const groups = groupPerLine(text);
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trimStart().startsWith("#")) continue;
    if (groups[index] !== WORKER_GROUP) continue;
    const name = line.match(/^\s{8}([A-Za-z0-9][\w-]*):\s*$/);
    if (name) {
      // Declared, because `host` and `mac` are FILLED IN by the two lines below and inferred from this
      // literal they are `null` and nothing else -- so the parser's whole job reads as a type error.
      current = (
        { name: name[1], host: null, mac: null, line: index + 1 } as { name: string, host: string|null, mac: string|null, line: number });
      hosts.push(current);
      continue;
    }
    const host = line.match(/^\s*ansible_host\s*:\s*(\S+)\s*$/);
    if (host && current) current.host = host[1].replace(/^["']|["']$/g, "");
    // #2700: unlike `host` above, a `mac:` line may carry a same-line `# ...` comment (five workers
    // enrolled by #2654 are written that way) -- `(?:#.*)?` after the value tolerates it without
    // swallowing it into the captured MAC, so long as it is set off by whitespace as every comment in
    // this file is.
    const mac = line.match(/^\s*mac\s*:\s*(\S*)\s*(?:#.*)?$/);
    if (mac && current) current.mac = normaliseMac(mac[1].replace(/^["']|["']$/g, ""));
  }
  // The filter guarantees `host`, and a filter cannot narrow -- so the cast states what the line above
  // established rather than re-checking it. A host entry with no `ansible_host` is not a worker; that is
  // the whole point of the filter and it is why the declared return says `string`.
  const parked = parkedByName(text);
  return (hosts.filter((h) => h.host) as { name: string, host: string, mac: string|null, line: number }[]).map((h) => {
    const mark = parked.get(h.name);
    return mark ? { ...h, parked: mark } : h;
  });
}

/**
 * Lower-case, colon-separated, so `00-1A-2B` and `00:1a:2b` are the same machine.
 *
 * Accepts null/undefined and returns null: an inventory entry with no `mac:` is the normal state for a
 * box nobody has read the address off yet, and this is called on that value directly.
 */
export function normaliseMac(value: string | null | undefined): string | null {
  if (!value) return null;
  const hex = String(value).replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  if (hex.length !== 12) return null;
  // `?? []` because `String.match` is typed nullable, and the length check above already rules that
  // out -- a twelve-character hex string always yields six pairs. Stated so the guarantee is visible
  // rather than assumed at the one line that would throw if it ever stopped holding.
  return (hex.match(/.{2}/g) ?? []).join(":");
}

const LOOKUP_TIMEOUT_MS = 3000;

/**
 * One tool's answer to "what MAC is at this address?".
 *
 * `ran` is separate from `mac` because "the tool could not ask" and "the table has no entry" are different
 * facts (#2667): `arp` is absent on the control plane and on this host, and an absent tool used to read as
 * an empty table -- an unchecked MAC read OK, and an enrolment was written as "ARP had none" for a MAC the
 * table held. An error carrying a numeric exit `status` means the tool RAN; one without (ENOENT, a
 * timeout, EACCES) means it could not be asked.
 */
function askTool(tool: string, args: string[], run: RunTool): { ran: boolean; output: string; } {
  try {
    return { ran: true, output: String(run(tool, args, { encoding: "utf8", timeout: LOOKUP_TIMEOUT_MS })) };
  } catch (error) {
    const ranAndFailed = typeof ((error as { status?: unknown })?.status) === "number";
    return { ran: ranAndFailed, output: "" };
  }
}

/** `ip neigh show <ip>` prints `<ip> dev eth0 lladdr aa:bb:cc:dd:ee:ff REACHABLE`; a FAILED entry has no lladdr. */
function macFromIpNeigh(output: string) {
  return normaliseMac(output.match(/\blladdr\s+([0-9a-fA-F:]{11,17})/)?.[1]);
}

/** `arp -n <ip>`. macOS prints single-digit octets ("0:1a:..."), which normaliseMac would reject; pad them. */
function macFromArp(output: string) {
  const found = output.match(/([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5})/);
  return found ? normaliseMac(found[1].split(":").map((o) => o.padStart(2, "0")).join(":")) : null;
}

/**
 * Ask the host's neighbour table for an address's MAC: `ip neigh` first (every Linux host here has it, and
 * `arp` is in net-tools, which they do not), `arp -n` only where `ip` cannot be run (macOS). Populated by
 * having just talked to the address.
 *
 * `missing` names every tool that could not be run, so a caller can say which one and tell a null from
 * "the table has no entry" (`missing` empty, or a tool that ran) from "nobody could look" (`ran` false).
 *
 *
 * @param {Function} [run] injected for tests; defaults to `execFileSync`
 */
export function lookupMac(ip: string, run: RunTool = execFileSync): { mac: string | null; ran: boolean; missing: string[]; } {
  const missing: string[] = [];
  const viaIp = askTool("ip", ["neigh", "show", ip], run);
  if (viaIp.ran) return { mac: macFromIpNeigh(viaIp.output), ran: true, missing };
  missing.push("ip");
  const viaArp = askTool("arp", ["-n", ip], run);
  if (viaArp.ran) return { mac: macFromArp(viaArp.output), ran: true, missing };
  missing.push("arp");
  return { mac: null, ran: false, missing };
}

/** The MAC the host's neighbour table has for an address, or null. See `lookupMac` for why null is ambiguous. */
export function macOf(ip: string, run: RunTool = execFileSync) {
  return lookupMac(ip, run).mac;
}

/** Why a MAC could not be compared, in a sentence -- or null when there is nothing to say. */
export function macNote(lookup: { mac: string | null; ran: boolean; missing: string[]; } | undefined) {
  if (!lookup || lookup.mac) return null;
  return lookup.ran
    ? "the neighbour table has no entry for this address"
    : `neither ${lookup.missing.map((t) => `\`${t}\``).join(" nor ")} could be run on this host`;
}

/** The /24 this host is on, e.g. "192.168.1". Guessing a subnet is worse than being told. */
export function localSubnet() {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const a of addresses ?? []) {
      if (a.family === "IPv4" && !a.internal && a.netmask === "255.255.255.0") {
        return a.address.split(".").slice(0, 3).join(".");
      }
    }
  }
  return null;
}

async function probe(ip: string, port: number, timeoutMs: number) {
  try {
    const response = await requestJson(`http://${ip}:${port}/health`, { timeoutMs });
    if (!response.ok || !response.json) return null;
    const lookup = lookupMac(ip);
    return { ip, health: response.json, mac: lookup.mac, macLookup: lookup };
  } catch {
    return null;
  }
}

/** Everything answering /health on the subnet. `timeoutMs` is injectable so a test can bound a scan cheaply. */
export async function scan(subnet: string, port = DEFAULT_PORT, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const addresses = Array.from({ length: LAST_HOST_IN_SUBNET }, (_, i) => `${subnet}.${i + 1}`);
  const found = await Promise.all(addresses.map((ip) => probe(ip, port, timeoutMs)));
  // A cast rather than a predicate: `probe` answers null for an address that does not respond, and
  // the filter is what makes the declared return true. Stated once, where it is established.
  return found.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

/**
 * Do two MACs contradict each other?
 *
 * Absent on either side means UNKNOWN, not different: an inventory entry with no `mac:` is normal, and
 * `macOf` returns null whenever the neighbour table has no entry for an address it just talked to, or
 * the tool to read it could not be run. Treating either as a
 * mismatch would report every un-enrolled box absent.
 */
function macsAgree(declared: string | null | undefined, discovered: string | null | undefined) {
  if (!declared || !discovered) return true;
  return declared === discovered;
}

/**
 * Compare what answered against what the inventory claims.
 *
 * Pure, and separated from the scan so the interesting cases can be tested without a network — which
 * matters, because the interesting cases are the ones that only occur when something has gone wrong.
 */
export function reconcile(declared: Array<{ name: string; host: string; mac: string | null; }>, discovered: Array<{ ip: string; mac: string | null; health: WorkerHealth; macLookup?: MacLookup; }>) {
  const findings: Finding[] = [];
  const claimed = new Set();

  for (const entry of declared) {
    // AN ADDRESS MATCH IS NOT AN IDENTITY MATCH. This module's header says so -- "Identity is the MAC ...
    // Matching on IP is what broke" -- and this loop then matched on IP alone, so the one check the file
    // exists to perform was skipped whenever the address happened to line up.
    //
    // The reachable case is the documented one running twice. DHCP moved a worker from .83 to .102; if
    // the freed .83 is later leased to another worker while the first box is powered down, then:
    //
    //   w1 declared .10 (mac ..01), powered OFF     -> reported "ok", carrying w2's health
    //   w2 declared .20 (mac ..02), now at .10      -> reported "moved to .10"
    //
    // So a dead machine reads as healthy, and ONE physical box produces TWO findings -- which is the
    // exact fault the "a moved worker is not ALSO reported as unknown" test below was written against:
    // "otherwise one machine produces two findings and the count is a lie."
    //
    // Worse than the staleness this file was built for: that one made the fleet quieter, this makes it
    // falsely LOUDER, reporting a worker that is not there.
    //
    // Verified only when BOTH sides have a MAC. A declared entry with no `mac:` is the inventory's normal
    // state for a box nobody has read the address off, and ARP misses happen -- so an absent MAC must
    // mean "cannot check", never "does not match", or every un-enrolled box would read as absent.
    const atItsAddress = discovered.find((d) => d.ip === entry.host && macsAgree(entry.mac, d.mac));
    if (atItsAddress) {
      claimed.add(atItsAddress.ip);
      // `macCompared` is what makes a bare OK honest: macsAgree calls an absent MAC agreement, so without it
      // an OK from a host that could not read MACs looks the same as one that checked (#2667).
      const macCompared = Boolean(entry.mac && atItsAddress.mac);
      findings.push({ state: "ok", name: entry.name, ip: entry.host, health: atItsAddress.health, macCompared,
        macNote: entry.mac && !macCompared ? macNote(atItsAddress.macLookup) : null });
      continue;
    }
    // The case that cost us: nothing at the declared address, but a worker with this MAC elsewhere.
    const moved = entry.mac ? discovered.find((d) => d.mac && d.mac === entry.mac) : null;
    if (moved) {
      claimed.add(moved.ip);
      findings.push({ state: "moved", name: entry.name, ip: entry.host, foundAt: moved.ip, health: moved.health });
      continue;
    }
    // Absent is NOT a fault on a fleet that is meant to be powered down between runs.
    //
    // But "not answering" and "a DIFFERENT box is answering here" are different answers, and the MAC
    // check above turns the second into the first unless it is carried. An operator reading "ASLEEP?
    // one address not answering" beside a live worker at another address is being told something false about the
    // one address they are looking at -- the "diagnostic that cannot report itself" shape, introduced by
    // the very fix that made the state correct.
    const impostor = discovered.find((d) => d.ip === entry.host);
    findings.push({ state: "absent", name: entry.name, ip: entry.host, mac: entry.mac,
      occupiedBy: impostor ? impostor.mac : null });
  }

  for (const d of discovered) {
    if (claimed.has(d.ip)) continue;
    findings.push({ state: "unknown", ip: d.ip, mac: d.mac, health: d.health, macLookup: d.macLookup });
  }
  return findings;
}

/**
 * The next free `a11y-worker-N`.
 *
 * Numbers are never reused, even when a lower one has been retired: `wake.yml`, run summaries and this
 * project's own notes refer to boxes by that name for a long time, and handing a new machine a dead
 * machine's name makes every one of those references silently wrong.
 */
export function nextWorkerName(existingNames: string[]) {
  const used = existingNames
    // `flatMap` rather than map-filter-map: a filter cannot narrow away the null for the `match[1]`
    // two lines down, and matching then deciding in one place needs no narrowing to explain.
    .flatMap((name: string) => {
      const match = name.match(/^a11y-worker-(\d+)$/);
      return match ? [Number(match[1])] : [];
    });
  return `a11y-worker-${(used.length ? Math.max(...used) : 0) + 1}`;
}

/**
 * One inventory entry, as text.
 *
 * `today` is a parameter rather than read from the clock so this is pure and can be asserted on.
 *
 * A worker with no MAC is still enrolled. That looks wrong until you read `inventory.yml`'s own comment:
 * "A worker with no `mac` is skipped by wake.yml and NAMED, rather than silently not woken." The missing
 * fact is therefore already a LOUD state, so recording the box is strictly better than refusing to — the
 * alternative leaves a real machine in no file at all, which is the quiet failure.
 */
export function enrolmentBlock({ name, ip, mac, health, today, macLookup }: {
        name: string; ip: string; mac?: string | null; health?: WorkerHealth | null;
        today: string; macLookup?: { mac: string | null; ran: boolean; missing: string[]; };
    }) {
  const env = health?.environment ?? {};
  const identity = `${env.screenReaderVersion ? `NVDA ${env.screenReaderVersion}` : "no NVDA reported"}, `
    + `${env.windowsVersion ?? "unknown OS"}/${env.architecture ?? "?"}`;
  const lines = [
    "",
    `        ${name}:`,
    `          # Enrolled by \`fleet:discover --enroll\` on ${today}: ${identity}`,
    `          ansible_host: ${ip}`,
  ];
  if (mac) {
    lines.push(`          mac: "${mac}"`);
    return lines.join("\n");
  }
  // Two different sentences (#2667): a table with no entry is a fact about the box; a tool that could not
  // be run says nothing about it, and the MAC may well be sitting in the table.
  const why = macNote(macLookup) ?? "the neighbour table has no entry for this address";
  lines.push(`          # NO mac -- ${why}, so wake.yml will SKIP and NAME this box`);
  lines.push("          # rather than silently not wake it. Read it off the machine and add it here:");
  lines.push(`          #   ansible ${name} -m win_shell -a "(Get-NetAdapter -Physical | ? Status -eq Up).MacAddress"`);
  return lines.join("\n");
}

/**
 * Append an entry for every unknown worker. ADDITIVE ONLY -- see this module's header for why that is
 * what makes writing to the inventory safe at all.
 *
 * A discovered MAC the inventory already declares is skipped rather than added. `reconcile` calls that a
 * MOVE and it needs a human: the box changed address, and appending it would put the SAME machine in the
 * file twice under two names, which is worse than the drift it was trying to fix.
 *
 *
 *
 *
 * @param {Array<{name: string, mac: string|null}>} [alsoKnown] (#1684) hosts declared somewhere OTHER
 *        than `text` (the durable copy, when the write target `text` came from is the in-tree file and
 *        the two have drifted) -- folded into the duplicate check so a worker already enrolled there is
 *        never re-added under a second, colliding name.
 */
export function enrol(text: string, unknowns: Array<{ ip: string; mac: string | null; health: WorkerHealth; macLookup?: MacLookup; }>, today: string, alsoKnown: Array<{ name: string; mac: string | null; }> = []): { text: string; added: Array<{ name: string; ip: string; mac: string | null; }>; skipped: Array<{ ip: string; mac: string; }>; } {
  const declared = [...inventoryHosts(text), ...alsoKnown];
  const knownMacs = new Set(declared.map((host) => host.mac).filter(Boolean));
  const names = declared.map((host) => host.name);
  const added = [];
  const skipped = [];
  const blocks = [];

  for (const worker of unknowns) {
    if (worker.mac && knownMacs.has(worker.mac)) {
      skipped.push({ ip: worker.ip, mac: worker.mac });
      continue;
    }
    const name = nextWorkerName([...names, ...added.map((entry) => entry.name)]);
    blocks.push(enrolmentBlock({ name, ip: worker.ip, mac: worker.mac, health: worker.health, today,
      macLookup: worker.macLookup }));
    added.push({ name, ip: worker.ip, mac: worker.mac });
    if (worker.mac) knownMacs.add(worker.mac);
  }
  return { text: insertIntoWorkerGroup(text, blocks), added, skipped };
}

/**
 * Splice new host blocks into the END OF THE WORKER GROUP, not the end of the file.
 *
 * This appended to the end of the file until 2026-08-21, which was correct for exactly as long as
 * `a11y_workers` was the only group. `inventory.yml` now also declares the control plane, and appending
 * past it would have put a freshly enrolled capture worker inside `a11y_lab` -- where `fleet-env.mjs`
 * would then correctly refuse to see it. The box would be provisioned, updated, and never dispatched to:
 * the precise failure both modules carry a header about, reached by making one of them group-aware and
 * leaving the other appending blindly.
 *
 * The insertion point is the last line of the `a11y_workers` block, found by indentation: the group ends
 * at the first later line indented no deeper than the group key itself. Comments and blank lines at the
 * tail of the block are left BELOW the insertion, because a trailing comment there belongs to the group
 * rather than to the last host in it.
 */
const indentOf = (line: string) => line.length - line.trimStart().length;

function insertIntoWorkerGroup(text: string, blocks: string[]) {
  const body = text.endsWith("\n") ? text : `${text}\n`;
  if (!blocks.length) return body;

  const lines = body.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^(\\s*)${WORKER_GROUP}\\s*:\\s*$`).test(line));
  if (start === -1) {
    throw new Error(
      `inventory.yml declares no \`${WORKER_GROUP}:\` group, so there is nowhere to enrol a capture worker.\n`
      + "Refusing to append at the end of the file: that is how a worker lands in another group and stops "
      + "being dispatched to. Add the group, or fix the one that was renamed.");
  }
  const groupIndent = indentOf(lines[start]);
  let end = start + 1;
  let lastHost = start;
  while (end < lines.length) {
    const line = lines[end];
    const indent = indentOf(line);
    if (line.trim() && indent <= groupIndent) break;
    if (line.trim() && !line.trimStart().startsWith("#")) lastHost = end;
    end += 1;
  }
  lines.splice(lastHost + 1, 0, ...blocks);
  return lines.join("\n");
}

/** A worker's identity in one line, so two boxes can be told apart at a glance. */
function describe(health: WorkerHealth | null | undefined) {
  const e = health?.environment ?? {};
  if (!health?.code && !e.screenReaderVersion) {
    // The retired Proxmox VM answers exactly this. Saying so beats printing a row of dashes.
    return "pre-dates /health.code and /health.environment — NOT a current worker";
  }
  return `code=${health?.code ?? "?"} NVDA=${e.screenReaderVersion ?? "?"} `
    + `${e.browser ?? "?"} ${e.browserVersion ?? "?"} ${e.windowsVersion ?? "?"}/${e.architecture ?? "?"}`;
}

function render(findings: Finding[]) {
  const lines = [];
  for (const f of findings) {
    if (f.state === "ok") {
      lines.push(`  OK       ${f.name.padEnd(16)} ${f.ip.padEnd(15)} ${describe(f.health)}`);
      if (f.macNote) lines.push(`           MAC NOT COMPARED, matched on address only: ${f.macNote}`);
    } else if (f.state === "moved") {
      lines.push(`  MOVED    ${f.name.padEnd(16)} ${f.ip.padEnd(15)} -> now at ${f.foundAt}`);
      lines.push(`           ${" ".repeat(16)} ${" ".repeat(15)} ${describe(f.health)}`);
      lines.push(`           inventory.yml says ${f.ip}. Fix it, and give this box a DHCP RESERVATION —`);
      lines.push("           a drifting address is the one staleness that looks exactly like a dead machine.");
    } else if (f.state === "absent") {
      lines.push(`  ASLEEP?  ${f.name.padEnd(16)} ${f.ip.padEnd(15)} ${f.occupiedBy ? "A DIFFERENT BOX IS AT THIS ADDRESS" : "not answering"}`);
      if (f.occupiedBy) {
        lines.push(`           ${" ".repeat(32)} something answered at ${f.ip} with mac ${f.occupiedBy},`);
        lines.push(`           ${" ".repeat(32)} which is not ${f.name}'s. See the MOVED or UNKNOWN row for it.`);
        lines.push(`           ${" ".repeat(32)} DHCP has reissued this address; give both boxes reservations.`);
      }
      lines.push(f.mac
        ? `           ${" ".repeat(32)} wake it: ansible-playbook wake.yml -l ${f.name}`
        : `           ${" ".repeat(32)} and it has NO mac in inventory.yml, so it cannot be woken either`);
    } else {
      lines.push(`  UNKNOWN  ${" ".repeat(16)} ${f.ip.padEnd(15)} ${describe(f.health)}`);
      lines.push(`           not in inventory.yml. If it is a worker, add it:`);
      lines.push(`             a11y-worker-N:`);
      lines.push(`               ansible_host: ${f.ip}`);
      lines.push(`               mac: "${f.mac ?? "<unknown — read it from the box>"}"`);
    }
  }
  return lines;
}

/**
 * Write the enrolments and say what happened, including when nothing did.
 *
 * Reports rather than returns quietly: `--enroll` that adds nothing must be distinguishable from
 * `--enroll` that was never reached, which is this project's most expensive recurring shape.
 *
 *
 *
 * @param {Array<{name: string, mac: string|null}>} [alsoKnown] see `enrol`'s own param doc
 * @param [report] where it is said; `--json` passes stderr, so that stdout stays one JSON document
 */
export function writeEnrolments(inventoryPath: string, unknowns: Array<{ ip: string; mac: string | null; health: WorkerHealth; }>, alsoKnown: Array<{ name: string; mac: string | null; }> = [], report: NodeJS.WritableStream = process.stdout) {
  const today = new Date().toISOString().slice(0, 10);
  let before;
  try {
    before = readFileSync(inventoryPath, "utf8");
  } catch (error) {
    // #1684: `--enroll` writes to the IN-TREE path deliberately (see main()'s comment) -- a machine that
    // can still READ the fleet (the durable copy exists) but has never had this checkout path either can
    // reconcile but cannot enrol, and that is a different, actionable state from "nothing answered".
    report.write(`\n  COULD NOT ENROL: ${inventoryPath} could not be read `
      + `(${(error as Error).message}). --enroll writes a local draft at the in-tree checkout `
      + "path for a human to review, per #1684 -- create the file (or copy it from a machine that has "
      + "one), or drop --enroll to just see what was found.\n");
    return { added: [], skipped: [] };
  }
  const { text, added, skipped } = enrol(before, unknowns, today, alsoKnown);

  if (added.length) writeFileSync(inventoryPath, text, "utf8");

  const lines = added.map((e) => `  ENROLLED ${e.name.padEnd(16)} ${e.ip.padEnd(15)} mac ${e.mac ?? "MISSING — see the comment written beside it"}`);
  for (const s of skipped) {
    lines.push(`  SKIPPED  ${" ".repeat(16)} ${s.ip.padEnd(15)} its mac is already declared — this is a MOVE, fix the address by hand`);
  }
  if (!added.length && !skipped.length) lines.push("  nothing to enrol — every worker that answered is already declared");
  if (added.length) lines.push(`  wrote ${inventoryPath} — review and commit it, then: ansible-playbook provision-role.yml -l ${added.map((e) => e.name).join(",")}`);
  report.write(`\n${lines.join("\n")}\n`);
  return { added, skipped };
}

async function main() {
  // audit §9 "argv parsing": this was `.split("=")[1]`, which truncates a value at its OWN "=" -- fine for
  // `--cidr=`/`--port=`, which can never contain one, but a live discrepancy from the other fourteen
  // hand-rolled copies of this idiom the day this helper is asked for anything else. `flagValue` preserves
  // a value whole.
  const arg = (name: string) => flagValue(process.argv, name);
  const subnet = arg("cidr") || localSubnet();
  if (!subnet) {
    process.stderr.write("Could not work out which /24 to scan. Pass --cidr=192.168.1\n");
    process.exit(2);
  }
  const port = Number(arg("port") || DEFAULT_PORT);

  const inventoryPath = fileURLToPath(new URL("../ansible/inventory.yml", import.meta.url));
  // #1684: THE DURABLE COPY FIRST for the READ half, the same precedence #1683 gave fleet-wake.ts -- a
  // machine with no in-tree inventory.yml (the lab, measured 2026-09-18: ABSENT) still finds declared
  // hosts, MAC included. `readControlPlaneFleet` (#1356) cannot serve this file: it resolves {name, url}
  // pairs over ssh and drops the MAC entirely, which Wake-on-LAN and `reconcile`'s move-detection need.
  //
  // The WRITE half (`--enroll`, in `writeEnrolments` below) stays pointed at the IN-TREE path,
  // unconditionally -- ceo's own candidate list on #1684 named "write a local draft (as today) for a
  // human to review" as the option needing no new capability, and it is the one this takes. Writing
  // instead to whatever `inventoryPathFor()` resolves for READING would, on a machine like the lab, land
  // in a durable copy that is LOCAL TO THAT MACHINE and not the one the control plane's own playbooks
  // read -- a write nothing would ever apply, which is worse than today's draft-then-review path.
  const readPath = inventoryPathFor({ inTree: inventoryPath });
  let declaredText;
  try {
    declaredText = readFileSync(readPath, "utf8");
  } catch (error) {
    process.stderr.write(`No fleet to reconcile against: inventory could not be read from ${readPath} `
      + `(${(error as Error).message}). Restore it from the secrets store, or add a host.\n`);
    process.exit(2);
  }
  const declared = inventoryHosts(declaredText);

  process.stderr.write(`scanning ${subnet}.1-${LAST_HOST_IN_SUBNET} on :${port} ...\n`);
  const discovered = await scan(subnet, port);
  const findings = reconcile(declared, discovered);

  const json = process.argv.includes("--json");
  if (json) {
    process.stdout.write(`${JSON.stringify({ subnet, port, findings }, null, 2)}\n`);
  } else {
    process.stdout.write(`\n${render(findings).join("\n")}\n\n`);
    const counts = findings.reduce((acc: Record<string, number>, f: Finding) =>
    ({ ...acc, [f.state]: (acc[f.state] ?? 0) + 1 }), {});
    process.stdout.write(`  ${declared.length} declared, ${discovered.length} answering — `
      + `${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}\n`);
    const blind = discovered.find((d) => d.macLookup && !d.macLookup.ran);
    if (blind) {
      process.stdout.write(`  MACs NOT COMPARED: ${macNote(blind.macLookup)}, so every match above is on address only\n`);
    }
  }
  const enrolled = process.argv.includes("--enroll")
    ? writeEnrolments(inventoryPath, findings.filter((f): f is Extract<Finding, { state: "unknown" }> => f.state === "unknown"), declared, json ? process.stderr : process.stdout)
    : { added: [], skipped: [] };

  // Exit 1 only on a MISMATCH — a moved or unknown worker is something to act on. An absent one is not:
  // this fleet is meant to be off between runs, which doctor already refuses to treat as a fault.
  // An unknown worker that has just been ENROLLED is no longer something to act on, so it stops counting.
  const outstanding = findings.filter((f) => f.state === "unknown").length - enrolled.added.length;
  const mismatched = findings.some((f) => f.state === "moved") || outstanding > 0;
  await exitWhenFlushed(mismatched ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // A throw after the report (an inventory `--enroll` cannot write into) would end the process as abruptly as `process.exit` does.
  await main().catch((error: unknown) => {
    console.error(error);
    return exitWhenFlushed(1);
  });
}
