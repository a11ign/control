/**
 * Does the install server on the control plane serve what `main` holds? -- A11-827.
 *
 * A new box fetches four files from port 8099 at first logon. Found 2026-12-22: the server had not restarted since 2026-08-16, so it served the script
 * of that day and no `deploy-pins.json` at all, and a box installed from current media stopped with "no pinned Node version". Nothing said so.
 * `ansible/install-server.yml` lays the server; this is the reading that says it went stale anyway.
 *
 * IT ASKS THE PORT AND GITHUB, NEVER THE PLANE'S FILES: a reading of the server's checkout would call a stopped or stale server clean.
 *
 *     node src/install-server-drift.ts     # exit 0 clean, 1 a finding, 2 could not tell
 *
 * ## Findings, and the state that is not one
 *
 *   - `differs`          the served bytes are not `main`'s (`first-boot.cmd` is compared with line endings normalised: the server writes CRLF)
 *   - `missing`          the server answered something other than 200
 *   - `not-serving`      the connection was refused, and still was after outlasting a planned restart
 *   - `not-a-public-key` `operator-key.pub`, which has no expected value here, is not an SSH public key
 *   - `CANNOT_TELL`      `main` could not be read, or the port failed some other way. NEVER `CLEAN`.
 *
 * A merge inside the unit's ten-minute refresh can read `differs` once; the next reading clears it.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { requireControlPlaneHost } from "./control-plane-host.ts";
import { VERDICT, exitCodeFor } from "./control-unit-drift.ts";

export const INSTALL_SERVER_PORT = 8099;
const HTTP_OK = 200;
const READ_TIMEOUT_MS = 10_000;
const GH_TIMEOUT_MS = 30_000;
/** Together longer than the unit's planned restart: `RestartSec` plus the 60 s its fetch of `main` may take. */
const RESTART_RETRIES = 5;
const RESTART_RETRY_MS = 15_000;

export const KIND = { DIFFERS: "differs", MISSING: "missing", NOT_SERVING: "not-serving", NOT_A_PUBLIC_KEY: "not-a-public-key" };

type Source = { repo: string; path: string; crlf?: boolean };
/** The four files the install media fetches. `source` absent: the file is the plane's own, and there is no `main` copy to hold it against. */
export const SERVED_FILES: ReadonlyArray<{ file: string; source?: Source }> = [
  { file: "deploy-pins.json", source: { repo: "control", path: "deploy-pins.json" } },
  { file: "bootstrap-windows-worker.ps1", source: { repo: "screenreader-fleet", path: "src/provisioning/bootstrap-windows-worker.ps1" } },
  { file: "first-boot.cmd", source: { repo: "screenreader-fleet", path: "src/local-worker/first-boot.cmd", crlf: true } },
  { file: "operator-key.pub" },
];

export type Served = { status: number; body: Buffer };
/** Both readers THROW when they could not look. */
export type Readers = { served: (file: string) => Promise<Served>; fromMain: (source: Source) => Buffer; wait: (ms: number) => Promise<unknown> };
export type Finding = { file: string; kind: string };
export type InstallServerReading = { verdict: string; findings: Finding[]; reason?: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const causeOf = (error: unknown) => (error as { cause?: { code?: string } } | null)?.cause;
const wasRefused = (error: unknown) => causeOf(error)?.code === "ECONNREFUSED";

const withLf = (bytes: Buffer) => Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");

function sameAsMain(served: Buffer, expected: Buffer, { crlf }: Source): boolean {
  return crlf ? withLf(served).equals(withLf(expected)) : served.equals(expected);
}

function isPublicKey(bytes: Buffer): boolean {
  const text = bytes.toString("utf8");
  return /^(ssh-|ecdsa-)/.test(text) && !text.includes("PRIVATE KEY");
}

/** The unit restarts every ten minutes, so a refused connection is asked again before it counts. One allowance for the reading, so a dead server costs it once. */
function acrossRestarts({ served, wait }: Readers): Readers["served"] {
  let retries = RESTART_RETRIES;
  return async function ask(file) {
    try {
      return await served(file);
    } catch (error) {
      if (!wasRefused(error) || retries === 0) throw error;
      retries -= 1;
      await wait(RESTART_RETRY_MS);
      return ask(file);
    }
  };
}

/** The kind of finding one served file is, or `null` when it is as it should be. Throws when it could not look. */
async function judge({ file, source }: (typeof SERVED_FILES)[number], { served, fromMain }: Readers): Promise<string | null> {
  let answer: Served;
  try {
    answer = await served(file);
  } catch (error) {
    if (wasRefused(error)) return KIND.NOT_SERVING;
    throw new Error(`port ${INSTALL_SERVER_PORT} could not be read: ${errorText(error)}`, { cause: error });
  }
  if (answer.status !== HTTP_OK) return KIND.MISSING;
  if (!source) return isPublicKey(answer.body) ? null : KIND.NOT_A_PUBLIC_KEY;
  return sameAsMain(answer.body, fromMain(source), source) ? null : KIND.DIFFERS;
}

/** A finding that was made stays made when another file could not be read, and `reason` still says which. */
export async function installServerDrift(readers: Readers): Promise<InstallServerReading> {
  const findings: Finding[] = [];
  const unread: string[] = [];
  const patient = { ...readers, served: acrossRestarts(readers) };
  for (const entry of SERVED_FILES) {
    try {
      const kind = await judge(entry, patient);
      if (kind !== null) findings.push({ file: entry.file, kind });
    } catch (error) {
      unread.push(`${entry.file}: ${errorText(error)}`);
    }
  }
  const reason = unread.length ? unread.join("; ") : undefined;
  if (findings.length) return { verdict: VERDICT.DRIFT, findings, reason };
  return { verdict: reason ? VERDICT.CANNOT_TELL : VERDICT.CLEAN, findings, reason };
}

export const liveReaders: Readers = {
  wait: (ms) => setTimeout(ms),
  served: async (file) => {
    const response = await fetch(`http://${requireControlPlaneHost()}:${INSTALL_SERVER_PORT}/${file}`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
  },
  fromMain: ({ repo, path }) => execFileSync("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/a11ign/${repo}/contents/${path}?ref=main`],
    { timeout: GH_TIMEOUT_MS }),
};

export function report({ verdict, findings, reason }: InstallServerReading): string {
  if (verdict === VERDICT.CLEAN) return "CLEAN: the install server serves what `main` holds\n";
  const lines = findings.map(({ file, kind }) => `  ${kind} ${file}`);
  if (reason) lines.push(`CANNOT_TELL: ${reason}`);
  return `${findings.length ? `DRIFT: ${findings.length} file(s)\n` : ""}${lines.join("\n")}\n`;
}

async function main() {
  const reading = await installServerDrift(liveReaders);
  process.stdout.write(report(reading));
  process.exitCode = exitCodeFor(reading);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
