/** Where the monitoring takes figures, as this host's own file says. Shared by the senders of the fleet's and of the compute server's figures. */
import { readFileSync } from "node:fs";

/** Only the one setting of the host file is read, and no other part of it is kept or printed. */
export function metricsAddress(hostFile: string): string | null {
  const parsed = JSON.parse(readFileSync(hostFile, "utf8")) as { tickets?: { monitoring?: { metrics?: unknown } } };
  const address = parsed.tickets?.monitoring?.metrics;
  return typeof address === "string" && address ? address.replace(/\/+$/, "") : null;
}
