/**
 * HOW THIS HOST REACHES A REMOTE HALF ON THE CONTROL PLANE, and nothing else: apart from `cli.ts` so that a program which only asks one, such as the
 * figures sender (A11-1061), can reach no other command of the CLI's.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { controlPlaneInvocation } from "../control-plane-fleet.ts";
import type { Invocation } from "../control-plane-fleet.ts";
import { CONTROL_TSX_LOADER, SERVICE_CHECKOUT } from "./paths.ts";

/** How the remote half is started. The default is the control plane's own route; a test hands over a local process. */
export type Transport = (remoteArgs: string[]) => Invocation;

const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** A remote half on the control plane, run from a checkout there: the service's own for jobs (`src/fleet-jobs/remote.ts`) and facts (`src/fleet-facts/remote.ts`), `/root/control` for status. */
export const controlPlaneTransportFor = (remote: string, checkout: string = SERVICE_CHECKOUT): Transport => (args) => controlPlaneInvocation(
  `cd ${checkout} && /usr/bin/node --import ${CONTROL_TSX_LOADER} ${remote} ${args.map(shellQuote).join(" ")}`);

export const controlPlaneTransport: Transport = controlPlaneTransportFor("src/fleet-jobs/remote.ts");

/** The names `loadFleetEnv` takes from `~/.config/a11ign/fleet.env`: how this host reaches the control plane, and nothing else. */
const FLEET_ENV_NAMES = ["A11Y_PVE_KEY", "A11Y_CONTROL_HOST", "A11Y_CONTROL_HOST_FILE"];

/** `NAME=value` lines (an `export ` before the name, and quotes around the value, are allowed) for the names above. The file is read, never run. */
export function parseFleetEnv(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*?)\s*$/.exec(line);
    if (match && FLEET_ENV_NAMES.includes(match[1]!)) found[match[1]!] = match[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return found;
}

/** Fill in how to reach the control plane from `~/.config/a11ign/fleet.env` where the environment does not already say. */
export function loadFleetEnv(env: NodeJS.ProcessEnv = process.env, read: (path: string) => string = (path) => readFileSync(path, "utf8")): void {
  let text: string;
  try { text = read(join(env.HOME ?? "", ".config/a11ign/fleet.env")); } catch { return; }
  for (const [name, value] of Object.entries(parseFleetEnv(text))) env[name] ??= value;
}
