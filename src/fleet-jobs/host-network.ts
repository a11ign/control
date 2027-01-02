/**
 * WHETHER THIS HOST IS LOSING CONNECTIONS, asked before a job whose pages it serves is made (A11-1241). While the host that served the pages lost connections, loads on the boxes did not end.
 * The check and its figures are those of foresay's `middleware/agreement/host_network.py` (A11-967), restated here: a repository uses another only through its published package (ADR 0045).
 * Healthy connections took 8 to 20 ms and faulty ones 1 to 5 s. It says nothing of a fault that begins after it.
 */
import { lookup } from "node:dns/promises";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";

const HOST = "github.com";
const PORT = 443;
export const TRIES = 20;
const LIMIT_MS = 5000;
const SLOW_MS = 1000;

export type HostNetwork = {
  /** One new TCP connection, closed once made; rejects where it is not made. */
  connect: () => Promise<void>;
  ownAddresses: () => string[];
  /** The addresses a host name stands for. */
  resolve: (name: string) => Promise<string[]>;
};

export function connectOnce(host: string = HOST, port: number = PORT, withinMs: number = LIMIT_MS): Promise<void> {
  return new Promise((done, failed) => {
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => socket.destroy(new Error(`no connection within ${withinMs} ms`)), withinMs);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); done(); });
    socket.once("error", (error) => { clearTimeout(timer); failed(error); });
  });
}

export const realHostNetwork = (): HostNetwork => ({
  connect: connectOnce,
  ownAddresses: () => Object.values(networkInterfaces()).flatMap((each) => (each ?? []).map(({ address }) => address)),
  resolve: async (name) => (await lookup(name, { all: true })).map(({ address }) => address),
});

const isLoopback = (address: string): boolean => address === "::1" || /^127\./.test(address);

/** The host a page is loaded from, without an IPv6 address's brackets; null for an address that is no URL. */
const hostOf = (page: string): string | null => {
  try { return new URL(page).hostname.replace(/^\[|\]$/g, ""); } catch { return null; }
};

async function isThisHost(host: string, network: HostNetwork): Promise<boolean> {
  const own = new Set(network.ownAddresses());
  // A name that does not resolve is no page of this host; `pagesRefusal` answers for a page nothing serves.
  const addresses = await network.resolve(host).catch(() => []);
  return [host, ...addresses].some((address) => isLoopback(address) || own.has(address));
}

/** The first host of `pages` that is this machine, or null. */
async function servedHere(pages: string[], network: HostNetwork): Promise<string | null> {
  for (const host of new Set(pages.map(hostOf))) if (host && await isThisHost(host, network)) return host;
  return null;
}

/** What the first connection that failed or was slow did, or null where all TRIES were quick. */
async function badConnection(network: HostNetwork, now: () => number): Promise<string | null> {
  for (let tried = 1; tried <= TRIES; tried += 1) {
    const start = now();
    try { await network.connect(); } catch (error) { return `connection ${tried} failed (${(error as Error).message})`; }
    const took = now() - start;
    if (took >= SLOW_MS) return `connection ${tried} took ${(took / 1000).toFixed(3)} s`;
  }
  return null;
}

/** Why no job should be made of `pages`, or null: none of them is served by this host, or its connections are quick. */
export async function hostNetworkRefusal(pages: string[], network: HostNetwork, now: () => number): Promise<string | null> {
  const host = await servedHere(pages, network);
  if (host === null) return null;
  const bad = await badConnection(network, now);
  if (bad === null) return null;
  return `this host serves the pages (${host}) and is losing network connections, so no job was made: of ${TRIES} new connections to ${HOST}:${PORT}, ${bad}; one that fails or takes ${SLOW_MS / 1000} s or more refuses`;
}
