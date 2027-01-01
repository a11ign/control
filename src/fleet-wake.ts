// @ts-check
/**
 * Wake the fleet, from the LAB, without holding any credential.
 *
 *     npm run fleet:wake                  # every worker in the inventory
 *     npm run fleet:wake -- a11y-worker-2 # one
 *
 * Where there is no inventory it needs the control plane, and runs itself there (A11-1163).
 *
 * ## Why this exists next to `wake.yml`, which does the same thing
 *
 * It is not duplication of the interesting kind, and the reason is the whole point of ADR 0012.
 *
 * A magic packet is an unauthenticated UDP broadcast. Waking a machine needs **no secret at all** —
 * which is what lets the lab container start the workers a run needs while holding none of the fleet's
 * SSH key. Shutting one down, provisioning it, or deploying to it all need that key, so they stay in the
 * control container. The privilege split therefore falls out of the physics rather than out of policy:
 * the lab can turn machines ON, and cannot turn them off or reconfigure them.
 *
 * `wake.yml` remains the operator's tool on the control plane, where Ansible already is. This is the
 * same packet, sent by the process that actually wants the worker.
 *
 * ## No dependencies, deliberately
 *
 * `node:dgram` and nothing else. The lab has a 100 MB dependency tree, but a run should not be unable to
 * start its own workers because of an install problem in something unrelated.
 */
import { spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pathToFileURL } from "node:url";

// MOVED here from packages/worker-fleet/src 2026-09-06 (architecture audit §3.2) -- see fleet-status.ts's
// header for why. `fleet-discover.ts` moved alongside it, so that import stays local; the HTTP read and
// the flag refusal are this file's own (below), so nothing here reaches into worker-fleet.
import { inventoryHosts } from "./fleet-discover.ts";
import { leaveOutParked } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";
// #1683/#1684: SHARED, not restated -- both this file and fleet-discover.ts need "the durable copy
// first, the in-tree checkout second", and defining it here would make fleet-discover.ts (which this
// file already imports `inventoryHosts` from) import back FROM here, a cycle. `control-plane-fleet.ts`
// is neither's dependent, so it is the shared home.
import { controlPlaneInvocation, inventoryPathFor, onTheControlPlane, sshToControlPlane } from "./control-plane-fleet.ts";
import { CONTROL_TSX_LOADER } from "./fleet-jobs/paths.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { LOCK_GRACE_MS, takeFleetLock } from "./fleet-lock.ts";
// #3401: where a silent worker is by MAC is asked the way the lab jobs ask it (two reads that agree, then
// `/health`), never restated here.
import { resolveMovedByMacLive } from "./fleet-status.ts";
import { locateByMac } from "./with-control-plane-fleet.ts";

/**
 * takes no flags: it wakes every box in the inventory.
 *
 * An unrecognised flag is otherwise IGNORED, so it runs the default and reports success.
 */
refuseAnyFlag({ entry: import.meta.url, command: "npm run fleet:wake", argv: wakeArguments(process.argv.slice(2)) });

/** What the command line says, without the one leading `--` that `pnpm run` passes on, as the other fleet commands take it. */
export function wakeArguments(argv: string[]): string[] {
  return argv[0] === "--" ? argv.slice(1) : argv;
}

/**
 * `/health` is the only thing this file asks a worker, so it carries its own GET rather than importing
 * `worker-fleet`'s `requestJson`: a path into the core's `packages/worker-fleet` resolves only while control
 * is laid beside it, and the package name is refused by `control-has-no-dependencies.test.ts` (ADR 0012,
 * ADR 0045 rule 2: a consumer never reads another's source). The deadline is a TOTAL one, because
 * node:http's `timeout` measures socket inactivity and a worker that accepts and then stalls never trips it.
 */
type JsonResponse = { status: number, ok: boolean, text: string, json?: unknown };
/** The slice of a worker's `/health` body this file reads; the wire is untyped, so it is named where it is read. */
type HealthBody = { busy?: boolean, ready?: boolean, reason?: string };
type RequestJson = (url: string, options?: { timeoutMs?: number }) => Promise<JsonResponse>;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const requestJson: RequestJson = (url, { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) => {
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(target, { method: "GET", headers: { accept: "application/json" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { text += chunk; });
      res.on("error", fail);
      res.on("end", () => {
        clearTimeout(deadline);
        const status = res.statusCode ?? 0;
        resolve({ status, ok: status >= 200 && status < 300, text, json: parseJson(text) });
      });
    });
    // The code is attached because recovery here is keyed on CODES, never on message text.
    const deadline = setTimeout(() => {
      const error = new Error(`Request to ${url} timed out after ${timeoutMs} ms`) as NodeJS.ErrnoException;
      error.code = "ETIMEDOUT";
      req.destroy(error);
    }, timeoutMs);
    function fail(error: unknown) { clearTimeout(deadline); reject(error); }
    req.on("error", fail);
    req.end();
  });
};

/** A worker's error page is not a parse failure worth throwing over. */
function parseJson(text: string) {
  try { return JSON.parse(text); } catch { return undefined; }
}

/**
 * Refuse any flag, when this module IS the command and only then: the call sits at module top level, so
 * it runs on IMPORT and would otherwise judge the IMPORTING process's argv (the lab's captures import this).
 * `argv[1]` is realpath'd so an npm `.bin` symlink still matches `entry`.
 */
function refuseAnyFlag({ entry, command, argv = process.argv.slice(2) }: { entry: string, command: string, argv?: string[] }) {
  let invoked;
  try {
    invoked = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : "";
  } catch {
    invoked = pathToFileURL(process.argv[1] ?? "").href;
  }
  if (entry !== invoked) return;
  const flags = argv.filter((argument) => argument.startsWith("-"));
  if (flags.length === 0) return;
  for (const flag of flags) console.error(`  ${command}: unknown flag ${flag}`);
  console.error("  It takes no flags at all.");
  console.error("  Refusing rather than ignoring it: an ignored flag runs the default and reports success.");
  process.exit(2);
}

/** Port 9 (discard) by convention; nothing listens, the NIC's firmware matches the frame. */
const WOL_PORT = 9;
/** UDP is unacknowledged, so the only mitigation for a dropped frame is another frame. */
const PACKETS = 3;
/**
 * THE PER-PROBE TIMEOUT, WITH ITS READING (#2655 done-when 5.1). A probe that outlives it is UNKNOWN,
 * never "down", so this number decides how much slowness a healthy box is allowed.
 *
 * What it is sized against, all READ by others on the real fleet and none measured by this row (the
 * resource ban bars an engineer from probing it):
 *   - the slowest HEALTHY box: 2.80 to 3.09 s on a11y-worker-13, -14 and -16, twelve others 0.53 to 0.76 s
 *     (`orchestrator`, #2671, from the control plane and from a laptop alike);
 *   - and that is the FIRST answer after the box has been quiet more than 5 s, because the worker
 *     rebuilds its environment block with two synchronous `powershell.exe` calls when it is older than
 *     that. A wake probe is more than 5 s after the last by construction, so it is ALWAYS the slow case;
 *   - a LOADED box (one that has just stopped a capture) can take up to about 10 s: each of the two calls is
 *     bounded at 5 s and they stop the worker's event loop for the whole time (#2671).
 * 12 s is that loaded ceiling plus 2 s, and 3.9x the slowest healthy reading. The old 4 s left 0.9 s over
 * the 3.09 s box and none over a loaded one. #2672 and #2673 bring the healthy readings down and move
 * nothing upward, so this stays correct after them. Cost of the generosity: a box that is really off costs
 * one 12 s probe, in parallel with its peers, before its wake starts.
 * `fleet:discover`'s 2 s (#2666) is NOT this number: it read those three healthy boxes as asleep.
 */
export const HEALTH_TIMEOUT_MS = 12_000;
const POLL_MS = 5_000;
/**
 * HOW OFTEN A BOX THAT HAS SAID NOTHING IS SENT ANOTHER PACKET (A11-834). A packet that reaches a box which is still shutting down is lost (the likely cause
 * of job fj-20261222T125659Z-0c5a3d). A repeat goes out at the first silent probe this long after the last send, so with the 5 s poll and a probe of up to
 * 12 s the packets are about 20 to 37 s apart.
 */
export const WAKE_REPEAT_MS = 20_000;
/**
 * THE OVERALL BOUNDED WAIT, a separate number from the probe timeout and with a weaker reading: 300 s is
 * INHERITED from `wake.yml` (30 retries x 10 s), which waits on the same boot for the same reason. It is not
 * a boot time measured on bare metal (the only figure in the repo, 15 to 42 s, is the deprecated UTM guest,
 * `docs/fleet-capacity-history.md`); the fleet-gated measurement row reads first-answer times per box and
 * checks this. A probe that times out INSIDE the wait keeps waiting; only this deadline ends it, and then in
 * the "packet sent and nothing answered" wording, never "down". A probe is not cut short by the deadline, so
 * the worst case is the deadline plus one probe timeout.
 */
export const WAKE_DEADLINE_MS = 300_000;

/**
 * The wake-proof ledger's ONE address (#3269): the control plane's checkout, absolute, because `fleet:auto-off`'s
 * timer reads it THERE. It used to be `runs/fleet-wake-proof.json` relative to the cwd, so a wake from the agents
 * host, a laptop or a `role-*` tree wrote a ledger in its own checkout that no timer ever read, and the box stayed
 * on with no error (#3255: worker 15 `woken`, auto-off still `keep wake-unproven`). Both the writer here and the
 * reader in `fleet-auto-off.ts` take THIS constant, and reach it through `sshToControlPlane`.
 */
export const DEFAULT_PROOF_PATH = `${CONTROL_PLANE_CHECKOUT_PATH}/runs/fleet-wake-proof.json`;
const MS_PER_DAY = 86_400_000;
/**
 * HOW LONG A PROOF STAYS TRUE, WITH ITS READING (#3227 done-when 3). A proof says "this box came up on
 * its reserved address from our packets, under the configuration it had THEN". It stops being true when
 * that configuration changes without anyone watching a wake, so the window is bounded by how often that
 * happens and not chosen for looking reasonable.
 *
 * What changes whether a box wakes, and how often (measured from the repo 2026-10-03 unless said):
 *   - OUR provisioning: the worker role and its modules changed on 16 of the 27 days from 2026-09-04 to
 *     2026-10-01, longest gap 5 days (`git log`), so a box is usually re-provisioned inside any week. The
 *     NIC power module itself (`a11y_nic_power`, which sets Wake-on-LAN) has not changed since the package
 *     was extracted on 2026-08-29, so none of those changes is known to have moved the NIC.
 *   - A Windows servicing update resetting the NIC's power setting: monthly (Patch Tuesday), so under 31
 *     days between two. INFERRED from Microsoft's published cadence, not read on this fleet.
 *   - A BIOS or NIC setting changed by hand (worker 4's "Allow this device to wake the computer" was found
 *     unticked on 2026-10-03), and a lease or reservation moving (worker 6 woke at another address on both
 *     2026-09-28 and 2026-10-03). Both are persistent, not intermittent: neither flipped by itself in the
 *     five days between the two readings, and neither has a cadence at all.
 * So the unobserved changes that DO have a cadence recur at most monthly, which puts the ceiling under 31
 * days; the cost side picks the value below it. A proof that has lapsed costs a box that stays on (the
 * direction auto-off may always err in), and a proof that outlived a change costs a box nobody can restore,
 * so lapsing early is cheap and lapsing late is not. A week is about a quarter of the ceiling, long enough that
 * the proof an operator earns by one deliberate `fleet:sleep` then `fleet:wake` (or a lab job's own wake)
 * is not a daily chore, and short enough that a proof lapses about four times between two monthly changes.
 * The ceiling is derived; the choice of a week below it is a judgment, and the row says so.
 */
export const PROOF_WINDOW_MS = 7 * MS_PER_DAY;

/**
 * The 102-byte magic packet: six 0xFF bytes, then the target MAC sixteen times.
 *
 * Built here rather than pulled from a package because it is six lines and a dependency in the wake path
 * is a dependency that can stop a run from starting.
 */
export function magicPacket(mac: string): Buffer {
  const bytes = String(mac).replace(/[^0-9a-fA-F]/g, "");
  if (bytes.length !== 12) throw new Error(`not a MAC address: ${mac}`);
  const target = Buffer.from(bytes, "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(target)]);
}

export function sendMagicPacket(mac: string, broadcast: string = "255.255.255.255") {
  const packet = magicPacket(mac);
  return new Promise<number>((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", (error) => { socket.close(); reject(error); });
    socket.bind(() => {
      socket.setBroadcast(true);
      let sent = 0;
      const send = () => socket.send(packet, 0, packet.length, WOL_PORT, broadcast, (error) => {
        if (error) { socket.close(); reject(error); return; }
        sent += 1;
        if (sent < PACKETS) return send();
        socket.close();
        resolve(sent);
      });
      send();
    });
  });
}

export type Probe = { outcome: "ready" } | { outcome: "busy" } | { outcome: "not-ready", reason: string } | { outcome: "refused", message: string } | { outcome: "no-answer", message: string };
/**
 * WHAT ONE `/health` PROBE CAN SAY, and the two words that must never be confused (#2655 done-when 5.2):
 *
 *   KNOWN     ready       the box's own report: `ready: true`
 *             busy        the box's own report: `busy: true`, a capture is running. Up, not free, and
 *                         NOT to be woken or waited on
 *             not-ready   it answered, and its own `ready:false` says why (`reason`), or it answered with a
 *                         non-2xx status. Up, and to be waited on
 *             refused     the connection was refused: something answered the TCP handshake with a reset,
 *                         so the BOX IS UP and the worker is not listening yet
 *   UNKNOWN   no-answer   nothing came back inside the timeout, or the transport failed some other way
 *                         (unreachable, reset). One silent probe cannot separate "off" from "slow" from
 *                         "the path dropped it", so it is never called down. It carries the error's own
 *                         message.
 *
 * Until #2655 this was `answering()`, which returned `false` for a timeout, a refusal, a non-OK status and
 * any thrown error alike, and swallowed the error, so nothing downstream could tell slow from down.
 */

/** @param {string} url the worker's base URL */
export async function probeWorker(url: string, { timeoutMs = HEALTH_TIMEOUT_MS, request = requestJson }: { timeoutMs?: number; request?: RequestJson; } = {}): Promise<Probe> {
  let response;
  try {
    response = await request(`${url}/health`, { timeoutMs });
  } catch (error) {
    const { code, message } = (error as NodeJS.ErrnoException);
    return code === "ECONNREFUSED"
      ? { outcome: "refused", message }
      : { outcome: "no-answer", message: `${code ? `${code}: ` : ""}${message}` };
  }
  if (!response.ok) return { outcome: "not-ready", reason: `/health answered HTTP ${response.status}` };
  const health = response.json as HealthBody | undefined;
  if (health?.busy === true) return { outcome: "busy" };
  if (health?.ready === true) return { outcome: "ready" };
  return { outcome: "not-ready",
    reason: health?.reason ?? "/health answered without `ready: true` and without a reason" };
}

export type WakeTarget = { name: string, host: string, mac?: string | null };
export type WakeOptions = { port?: number, broadcast?: string, deadlineMs?: number, pollMs?: number, probeTimeoutMs?: number, log?: (line: string) => void, send?: (mac: string, broadcast?: string) => Promise<number>, request?: RequestJson, sleep?: (ms: number) => Promise<void>, now?: () => number, macRead?: typeof resolveMovedByMacLive, proofPath?: string | null, proofTransport?: ProofTransport };
export type WakeConfig = Required<Omit<WakeOptions, "broadcast">> & { broadcast?: string };
/** `proofUnwritten`: this outcome changes the proof ledger, and no try could write it. */
export type WakeResult = WakeTarget & { state: string, packets: number, detail?: string, proofUnwritten?: true };

/**
 * The states a worker can end in, each a different remedy. The last four are the NAMED errors of #2655
 * done-when 3, and only the second and third say "packet sent" or "answered", because that is all that was
 * observed:
 *
 *   already-up  answered ready, sent nothing         busy       up mid-capture, sent nothing, waited on nothing
 *   woken       our packets, then ready              came-up    ready without a packet (it was up, still starting)
 *   no-mac      silent and no `mac` in inventory     -> add it to inventory.yml
 *   no-answer   packets sent, nothing ever answered  -> Wake-on-LAN, the broadcast path, or the box is off
 *   moved       silent at its pin, up at another     -> fix inventory.yml and the DHCP reservation; no packet (#3401)
 *   never-ready answered, `ready` never true         -> its own `reason` says why
 *   not-listening  refused throughout, no packet     -> the box is up and the worker is not: `fleet:recover`
 */

/**
 * ONE worker: probe, wake it if it is silent, wait for `ready`.
 *
 * WHO IS SENT A PACKET. A box up on the first probe (ready, busy, refused or not-ready) is sent nothing. A silent one is sent a packet (three frames, one
 * `send`), and another every `WAKE_REPEAT_MS` for as long as it has said nothing at all (A11-834, replacing the one-packet rule of #2655 5.3): one silence
 * cannot separate off from slow, and a frame to a box that is already running changes nothing on it (ADR 0012). The first answer of any kind ends the sends.
 * A first send that fails throws; a repeat that fails is said and the wait goes on.
 */
async function wakeOne(w: WakeTarget, cfg: WakeConfig): Promise<WakeResult> {
  const url = `http://${w.host}:${cfg.port}`;
  const probe = () => probeWorker(url, { timeoutMs: cfg.probeTimeoutMs, request: cfg.request });
  const first = await probe();
  if (first.outcome === "ready") return { ...w, state: "already-up", packets: 0 };
  if (first.outcome === "busy") return { ...w, state: "busy", packets: 0 };

  let packets = 0;
  let sentAt = 0;
  if (first.outcome === "no-answer") {
    if (!w.mac) return { ...w, state: "no-mac", packets, detail: first.message };
    const movedTo = await whereByMac({ ...w, mac: w.mac }, cfg);
    if (movedTo) return { ...w, state: "moved", packets, detail: movedTo };
    await cfg.send(w.mac, cfg.broadcast);
    packets = 1;
    sentAt = cfg.now();
    cfg.log(`  ${w.name}: magic packet sent to ${w.mac} (first probe: ${first.message})`);
  }

  return waitForReady(w, cfg, { first, packets, sentAt });
}

/** What a wake knows when it starts to wait: what the first probe said, and the packet it sent for that, if any. */
type Sent = { first: Probe; packets: number; sentAt: number };

/** Probe until the box is ready or busy or the deadline passes, sending a box that has said nothing at all another packet every `WAKE_REPEAT_MS`. */
async function waitForReady(w: WakeTarget, cfg: WakeConfig, { first, packets: sentFirst, sentAt: firstSentAt }: Sent): Promise<WakeResult> {
  const probe = () => probeWorker(`http://${w.host}:${cfg.port}`, { timeoutMs: cfg.probeTimeoutMs, request: cfg.request });
  let packets = sentFirst;
  let sentAt = firstSentAt;
  // Waiting for the CONDITION, not sleeping a guess. A cold boot has to POST, start Windows, auto-log-on,
  // fire the at-logon task and warm NVDA up; a deadline that expires early turns "still coming up" into
  // "did not wake", and those have completely different remedies.
  const deadline = cfg.now() + cfg.deadlineMs;
  let last: Probe = first;
  /** the last KNOWN answer: what the box said before the deadline, which the timeout must not overwrite */
  let lastKnown: Probe | null = first.outcome === "no-answer" ? null : first;
  while (cfg.now() < deadline) {
    await cfg.sleep(cfg.pollMs);
    last = await probe();
    if (last.outcome === "ready") return { ...w, state: packets ? "woken" : "came-up", packets };
    if (last.outcome === "busy") return { ...w, state: "busy", packets };
    if (last.outcome !== "no-answer") lastKnown = last;
    const silentSinceSent = packets > 0 && lastKnown === null && cfg.now() - sentAt >= WAKE_REPEAT_MS;
    if (silentSinceSent && cfg.now() < deadline) {
      sentAt = cfg.now();
      if (await sentAgain({ ...w, mac: w.mac! }, cfg)) packets += 1;
    }
  }
  return { ...w, packets, ...verdictAtDeadline(lastKnown, last) };
}

/** One more packet to a box already sent one. False when it did not go out, which is said and does not end the wait. */
async function sentAgain(w: WakeTarget & { mac: string; }, cfg: WakeConfig): Promise<boolean> {
  try {
    await cfg.send(w.mac, cfg.broadcast);
    return true;
  } catch (cause) {
    cfg.log(`  ${w.name}: a repeat magic packet was not sent: ${cause instanceof Error ? cause.message : String(cause)}`);
    return false;
  }
}

/**
 * #3401: WHERE A SILENT WORKER IS, asked BEFORE the packet. A box already up at another address (a lease from a
 * second DHCP server while the inventory pins the reservation) is not off, so a packet changes nothing on it and
 * the wait is five minutes spent on a question `fleet:status` answers with `MOVED`. Only an address that two MAC
 * reads agree on and that then answers `/health` counts (`locateByMac`); anything less is "not found", and the
 * wake goes on exactly as it did. Answering is not proof (`wakeProofDelta`): the ledger is about waking a box AT
 * ITS RESERVATION.
 *
 *
 *
 * @returns {Promise<string | null>} the address it answers at, or null when it was not found
 */
async function whereByMac(w: WakeTarget & { mac: string; }, cfg: WakeConfig): Promise<string | null> {
  const answers = async (candidate: string) =>
    ["ready", "busy", "not-ready"].includes((await probeWorker(candidate, { timeoutMs: cfg.probeTimeoutMs, request: cfg.request })).outcome);
  const { found } = await locateByMac([{ name: w.name, url: `http://${w.host}:${cfg.port}`, mac: w.mac }],
    { macRead: cfg.macRead, probe: answers });
  const url = found.get(w.name);
  return url ? new URL(url).hostname : null;
}

/**
 * The state a wait that ran out ends in, from what the box last SAID. A silent probe after an answer does
 * not erase the answer, and silence throughout is `no-answer`, never "down".
 */
function verdictAtDeadline(lastKnown: Probe | null, last: Probe) {
  if (lastKnown?.outcome === "not-ready") return { state: "never-ready", detail: lastKnown.reason };
  if (lastKnown?.outcome === "refused") return { state: "not-listening", detail: lastKnown.message };
  return { state: "no-answer", detail: last.outcome === "no-answer" ? last.message : "" };
}

/**
 * Wake the named workers and wait until they are READY, sending a silent one a packet every `WAKE_REPEAT_MS` until it says something.
 *
 * Returns per-worker outcomes rather than throwing on the first failure: a fleet where one box has a
 * flat firmware setting should still bring the other eleven up, and the report should name which.
 *
 * Only the workers passed in are touched: a job that needs three passes three, and a worker that is up
 * (ready or busy) is sent nothing (#2655 done-when 2). The socket, the health read, the clock and the sleep
 * are all injectable, so a test reads no network and waits no time.
 */
export async function wakeFleet(workers: WakeTarget[], options: WakeOptions = {}): Promise<WakeResult[]> {
  const cfg: WakeConfig = {
    port: 8765, deadlineMs: WAKE_DEADLINE_MS, pollMs: POLL_MS, probeTimeoutMs: HEALTH_TIMEOUT_MS,
    log: () => {}, send: sendMagicPacket, request: requestJson,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now,
    // A test double for the socket means no real wake, so it earns no proof and reaches no machine, unless the
    // test also hands over the transport the proof would travel by.
    proofPath: options.send && !options.proofTransport ? null : DEFAULT_PROOF_PATH, proofTransport: sshToControlPlane,
    // The same stand-in for the MAC read: it runs over ssh, so a test that does not hand one over finds nothing.
    macRead: options.send ? () => new Map() : resolveMovedByMacLive,
    ...options,
  };
  const results = await Promise.all(workers.map((w) => wakeOne(w, cfg)));
  if (cfg.proofPath === null || await recordWakeProofWithRetries(results, cfg.proofPath, cfg)) return results;
  return results.map((r) => changesProof(r) ? { ...r, proofUnwritten: true as const } : r);
}

/** An ssh connection that drops, or a disk fault that passes, is gone a few seconds later. */
const PROOF_WRITE_TRIES = 3;

/** `recordWakeProof`, tried again while it fails; false when no try wrote. Every try sends the same delta, so one that landed unheard does no harm. */
async function recordWakeProofWithRetries(results: WakeResult[], path: string, cfg: WakeConfig): Promise<boolean> {
  const at = cfg.now();
  for (let tried = 1; ; tried += 1) {
    if (recordWakeProof(results, { path, at, transport: cfg.proofTransport, log: cfg.log })) return true;
    if (tried === PROOF_WRITE_TRIES) return false;
    await cfg.sleep(cfg.pollMs);
  }
}

/** worker name -> epoch ms of its last proving wake */
export type WakeProof = Record<string, number>;
export type ProofTransport = (command: string, options?: { capture?: boolean }) => string;
/**
 * THE PROOF LEDGER (#3227): per worker, when it last came up from silence on its own address after our
 * packets. `fleet-auto-off.ts` powers a box off only while this is recent, because a box that cannot be
 * brought back must never be the one auto-off removes. Missing, corrupt or unreadable reads as EMPTY, which
 * is no proof for anyone: every box is kept on, the direction auto-off may always err in.
 *
 * The file is on the control plane (#3269), so it is reached by `sshToControlPlane`, which runs the command
 * in place when this process IS the control plane and over ssh otherwise. A transport that FAILS reads as
 * empty too, but is said aloud through `log`, because a ledger nobody can read keeps every box on.
 */
export function readWakeProof(path: string, transport: ProofTransport = sshToControlPlane, log: (line: string) => void = () => {}): WakeProof {
  let text;
  try {
    text = transport(proofReadCommand(path), { capture: true });
  } catch (cause) {
    log(`  the wake-proof ledger could not be read (${path}): ${cause instanceof Error ? cause.message : String(cause)}`);
    return {};
  }
  return parseWakeProof(text);
}

function parseWakeProof(text: string): WakeProof {
  try {
    const provenAt = JSON.parse(text)?.provenAt;
    if (!provenAt || typeof provenAt !== "object" || Array.isArray(provenAt)) return {};
    return Object.fromEntries(Object.entries(provenAt).filter(([, at]) => Number.isFinite(at))) as WakeProof;
  } catch {
    return {};
  }
}

// The path goes into a remote shell, so it is refused unless it is a plain path (as `inventorySources` does).
const PROOF_PATH_SHAPE = /^\/[\w./-]+$/;

function shellPath(path: string) {
  if (!PROOF_PATH_SHAPE.test(path)) throw new Error(`the wake-proof ledger path is not a plain absolute path: ${path}`);
  return `'${path}'`;
}

/**
 * A MISSING file prints nothing and succeeds, so it reads as an empty ledger; a transport that fails throws.
 * The two must not share a value (an absent ledger is an answer, an unreachable one is not).
 */
export const proofReadCommand = (path: string) => `if [ -f ${shellPath(path)} ]; then cat ${shellPath(path)}; fi`;

/**
 * What the remote step does with a delta, in the words of `advanceWakeProof` and `parseWakeProof` (a test runs
 * this and compares). It is INLINE and not `import`ed from the control plane's checkout because that checkout is
 * not moved when `main` moves (#3271): a writer that needed new code there would fail on exactly the host that
 * needs it. No single quote may appear in it, since it travels inside one.
 */
const REMOTE_ADVANCE = [
  'const fs = require("fs");',
  'const [path, encoded] = process.argv.slice(1);',
  'const delta = JSON.parse(Buffer.from(encoded, "base64").toString());',
  'let held = {};',
  'try { const read = JSON.parse(fs.readFileSync(path, "utf8")).provenAt;',
  '  if (read && typeof read === "object" && !Array.isArray(read)) held = read; } catch (e) {}',
  'const next = {};',
  'for (const [name, at] of Object.entries(held)) if (Number.isFinite(at)) next[name] = at;',
  'Object.assign(next, delta.set);',
  'for (const name of delta.drop) delete next[name];',
  'fs.writeFileSync(path + ".tmp", JSON.stringify({ provenAt: next }, null, 2) + "\\n");',
  'fs.renameSync(path + ".tmp", path);',
].join(" ");

/**
 * ONE remote step: read, advance and write the ledger under a lock, so two wakes finishing together leave
 * both proofs (#3269 done-when 4). What travels is the DELTA (who proved, who failed), never a ledger read
 * here and written back: that is the read-modify-write that loses a peer's worker. Rename-over keeps a reader
 * from ever seeing half a file.
 */
export function proofWriteCommand(path: string, delta: { set: WakeProof; drop: string[]; }) {
  const encoded = Buffer.from(JSON.stringify(delta)).toString("base64");
  const file = shellPath(path);
  const lock = shellPath(`${path}.lock`);
  return `mkdir -p "$(dirname ${file})" && flock ${lock} node -e '${REMOTE_ADVANCE}' ${file} ${encoded}`;
}

/**
 * What a set of wakes changes in the ledger. ONLY `woken` writes: the worker was silent, our packets went
 * out, and it then answered ready at the inventory's own address. `already-up`, `busy` and `came-up` saw no
 * silence to wake from, so they prove nothing (and change nothing); a worker that answered at another
 * address reads as `no-answer`, because the wake only ever probes the inventory's. A wake that FAILED drops
 * the proof that worker held.
 */
export function wakeProofDelta(results: { name: string; state: string; }[], at: number): { set: WakeProof; drop: string[]; } {
  const set: WakeProof = {};
  const drop: string[] = [];
  for (const r of results) {
    if (r.state === "woken") set[r.name] = at;
    else if (wakeFailed(r)) drop.push(r.name);
  }
  return { set, drop };
}

/** The ledger after one set of wakes. Every other worker's entry is carried over untouched. */
export function advanceWakeProof(results: { name: string; state: string; }[], previous: WakeProof, at: number): WakeProof {
  const { set, drop } = wakeProofDelta(results, at);
  const next = { ...previous, ...set };
  for (const name of drop) delete next[name];
  return next;
}

/**
 * Fold a wake's outcomes into the control plane's ledger. Bookkeeping never takes a wake down: a ledger that
 * cannot be reached or written (an unreachable control plane, a refused ssh, an unwritable file) is reported
 * through `log`, and the worker is simply not proven, which keeps it on. A wake that changes nothing sends
 * nothing. False only when there was a change and it was not written.
 */
export function recordWakeProof(results: { name: string; state: string; }[], { path, at, transport = sshToControlPlane, log = () => {} }: { path: string; at: number; transport?: ProofTransport; log?: (line: string) => void; }): boolean {
  try {
    const delta = wakeProofDelta(results, at);
    if (!Object.keys(delta.set).length && !delta.drop.length) return true;
    transport(proofWriteCommand(path, delta), { capture: true });
    return true;
  } catch (cause) {
    log(`  the wake-proof ledger was not updated (${path}): ${cause instanceof Error ? cause.message : String(cause)}`);
    return false;
  }
}

/**
 * One line per worker, in the words of what was OBSERVED: "did not answer" and "is down" are different
 * claims and this file only ever makes the first (#2655 done-when 5.2). `answered` is a fact about the box,
 * `nothing answered` a fact about the wait.
 */
export function wakeReportLine(r: ReportedWake) {
  return `  ${r.name.padEnd(16)} ${r.host.padEnd(15)} ${wakeOutcomeWords(r)}`;
}

type ReportedWake = { name: string; host: string; state: string; packets?: number; detail?: string; proofUnwritten?: true; };

/** What was observed of one worker's wake, and what it does to the proof: the report line without the columns that name the worker and its address. */
export function wakeOutcomeWords(r: Omit<ReportedWake, "name">) {
  const said = r.detail ? ` (${r.detail})` : "";
  const sent = r.packets !== undefined && r.packets > 1 ? `${r.packets} packets` : "one packet";
  const detail = ({
    "already-up": "already up and ready, no packet sent",
    busy: "up and busy with a capture: not woken, not waited on",
    woken: `${sent} sent, then ready`,
    "came-up": "was up but not ready, no packet sent; now ready",
    "no-mac": `did not answer and has no mac in inventory.yml, so it cannot be woken${said}`,
    "no-answer": `${sent} sent and NOTHING ANSWERED within the deadline${said} — Wake-on-LAN and Deep Sleep in its `
      + "firmware, or the broadcast not reaching it from here. Not known to be down",
    moved: `answers at ${r.detail} while inventory.yml pins ${r.host}: no packet sent, and it is not down -- `
      + "fix inventory.yml and ask for a DHCP reservation",
    "never-ready": `answered but never became ready: ${r.detail}`,
    "not-listening": `the box refuses connections (it is up) and the worker never started listening${said} `
      + "— `fleet:recover`",
  } as Record<string, string>)[r.state] ?? r.state;
  return `${detail}${proofClause(r)}`;
}

/**
 * What the outcome does to the worker's wake proof (#3227), so a box that stops waking is named as one
 * auto-off will now keep on, in the wake's own output and not only in auto-off's.
 */
function proofClause(r: { state: string; proofUnwritten?: true; }) {
  if (!changesProof(r)) return "";
  if (r.state === "woken") {
    return r.proofUnwritten ? " -- its wake proof could NOT be written: auto-off does not count this wake" : " -- wake proved: auto-off may power it off again";
  }
  return r.proofUnwritten
    ? " -- its wake proof could NOT be dropped (the ledger was not written): it can read asleep until the next sweep"
    : " -- wake proof dropped: auto-off keeps it on until a wake proves it";
}

/** The outcomes `wakeProofDelta` writes something for. */
const changesProof = (r: { state: string; }) => r.state === "woken" || wakeFailed(r);

/**
 * THE FLEET LOCK A WAKE TAKES (a11ign#5030, #4405 item 2), under this name. `fleet-playbook.ts`'s `lockTakeStep` reads it:
 * a fresh lock of this operation is a KEEP and not a claim, so `fleet:deploy`, `fleet:provision` and `fleet:patch` take it
 * over where they would refuse a different operation's.
 */
export const WAKE_LOCK_OPERATION = "wake";

/** Ended ready, so auto-off's idle clock is the next thing to reach it (`busy` is up and taken, and was not woken for us). */
const wakeReady = (r: { state: string; }) => ["already-up", "woken", "came-up"].includes(r.state);

/**
 * Keep the boxes this wake left ready awake for `LOCK_GRACE_MS`, by taking the fleet lock `fleet-auto-off.ts` reads
 * (`fleet-lock.ts`). Without it the auto-off timer, which runs every 10 s, powers an idle box off within a minute of the
 * wake, before the provision or patch typed next has started: five of eight attempts of a11ign#4948.
 *
 * ONLY THE COMMAND LINE TAKES IT, and `wakeFleet` does not: `lab:job` and the scripted run call that, from inside an
 * operation that already holds the lock. No box ready, no lock. Like the proof ledger, it is bookkeeping that never
 * takes a wake down, so a control plane that cannot be asked, or a lock another operation holds, is said and not thrown.
 */
export function keepWokenBoxes(results: { name: string; state: string; }[], { now, take = takeFleetLock, log = () => {} }: {
  now: number; take?: typeof takeFleetLock; log?: (line: string) => void;
}): void {
  if (!results.some(wakeReady)) return;
  try {
    const outcome = take({ operation: WAKE_LOCK_OPERATION, longestRunMs: LOCK_GRACE_MS, now });
    log(outcome.taken
      ? `  fleet lock taken for the boxes woken: auto-off keeps every box until ${new Date(outcome.lock.expiresAt).toISOString()}`
      : `  fleet lock not taken: ${outcome.held.operation} holds it, and that operation keeps the boxes`);
  } catch (cause) {
    log(`  the fleet lock was not taken, so auto-off may power a woken box off again: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** Did this worker end somewhere a capture cannot use? (`busy` is a worker that is fine and taken.) */
export const wakeFailed = (r: { state: string; }) =>
  !["already-up", "busy", "woken", "came-up"].includes(r.state);

/** The workers a command line wakes. A box named is woken even when parked (that is how it is tested after the physical check); the whole fleet skips parked ones. */
export function wakeSelection<T extends { name: string; parked?: Parked }>(declared: T[], wanted: string[]): { workers: T[]; skipped: string[] } {
  if (wanted.length) return { workers: declared.filter((w) => wanted.includes(w.name)), skipped: [] };
  const { usable, skipped } = leaveOutParked(declared);
  return { workers: usable, skipped };
}

const BOX_WORD = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
/** ssh's own exit for a connection it could not make. */
const SSH_FAILED = 255;

export type ForwardDeps = {
  onPlane?: () => boolean;
  invocation?: typeof controlPlaneInvocation;
  run?: (file: string, args: string[]) => number | null;
  say?: (line: string) => void;
};

/**
 * A11-1163: a checkout with no inventory has no box to send a packet to, and the control plane does. Run the same command there and answer its exit status;
 * null on the control plane itself, where there is nowhere else to go.
 */
export function wakeOnControlPlane(names: string[], { onPlane = onTheControlPlane, invocation = controlPlaneInvocation,
  run = (file, args) => spawnSync(file, args, { stdio: "inherit" }).status, say = (line) => process.stderr.write(line) }: ForwardDeps = {}): number | null {
  const unsafe = names.filter((name) => !BOX_WORD.test(name));
  if (unsafe.length) {
    say(`  fleet:wake: not a box name: ${unsafe.join(" ")}\n`);
    return 2;
  }
  const elsewhere = (why: string) => {
    say(`  fleet:wake needs the control plane, which has the inventory, and it cannot be reached from here (${why}). Run it there, in ${CONTROL_PLANE_CHECKOUT_PATH}.\n`);
    return 2;
  };
  let there;
  try {
    if (onPlane()) return null;
    there = invocation([`cd ${CONTROL_PLANE_CHECKOUT_PATH} && /usr/bin/node --import ${CONTROL_TSX_LOADER} src/fleet-wake.ts`, ...names].join(" "));
  } catch (error) {
    return elsewhere((error as Error).message);
  }
  say("  no inventory.yml here: fleet:wake needs the control plane, so it runs there.\n");
  const status = run(there.file, there.args);
  return status === null || status === SSH_FAILED ? elsewhere(`ssh ended with ${status ?? "a signal"}`) : status;
}

async function main() {
  const wanted = wakeArguments(process.argv.slice(2));
  const inventory = inventoryPathFor();
  if (!existsSync(inventory)) {
    const status = wakeOnControlPlane(wanted);
    if (status !== null) process.exit(status);
  }
  // `inventory.yml` is gitignored (real addresses, restored from the secrets store at bring-up) --
  // absence is now a state a fresh clone hits routinely, not an edge case, so it gets a named error
  // rather than an uncaught ENOENT stack. Same message shape as `fleet-status.ts`'s `fleetToProbe()`.
  let declared;
  try {
    declared = inventoryHosts(readFileSync(inventory, "utf8"));
  } catch (error) {
    process.stderr.write("No fleet to wake: inventory.yml could not be read "
      + `(${(error as Error).message}). Restore it from the secrets store, or add a host.\n`);
    process.exit(2);
  }
  const { workers, skipped } = wakeSelection(declared, wanted);
  for (const line of skipped) process.stdout.write(`not woken: ${line}\n`);

  if (!workers.length && skipped.length) process.exit(0);
  if (!workers.length) {
    process.stderr.write(wanted.length
      ? `No worker named ${wanted.join(", ")} in inventory.yml\n`
      : "No workers in inventory.yml\n");
    process.exit(2);
  }

  const results = await wakeFleet(workers, { log: (l) => process.stdout.write(`${l}\n`) });
  process.stdout.write("\n");
  for (const r of results) process.stdout.write(`${wakeReportLine(r)}\n`);
  keepWokenBoxes(results, { now: Date.now(), log: (l) => process.stdout.write(`${l}\n`) });
  // Non-zero only when a worker we were ASKED to wake did not come back. Nothing here can shut a box
  // down, so the worst case is a run that finds fewer workers than it hoped -- which the dispatcher
  // already handles by using the ones that answered.
  process.exit(results.some(wakeFailed) ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
