/**
 * THE CLOSED WORDS OF AN ERROR LINE (A11-1061). A line and a figure hold these, box names and job IDs, and never a page address, page text, speech,
 * an error message, a box address or a ticket key: a message can quote a page, so none is ever copied. A `memory-low` line may also hold a program's image
 * name, and a `browser-crashed` line an exit code, a moment and what Edge's crash dump says of the fault (a module's base name, its version, an offset and
 * an exception code), which are no page content.
 */
export const READERS = ["guidepup", "own"] as const;
export type Reader = (typeof READERS)[number];
export type LineReader = Reader | "none";

/** The kinds a box itself tells in `recentErrors` of its `/health` answer (step 2 of the plan). */
export const BOX_KINDS = ["reader-crashed", "reader-start-failed", "browser-crashed", "edge-frozen", "browser-start-failed", "capture-server-crashed", "disk-low"] as const;

/**
 * The kinds that end a capture's browser: it crashed, or (A11-1161) it lives and its DevTools port is silent. The box's line for one is matched to the
 * capture on the box's clock.
 */
export const endsACapturesBrowser = (kind: string): boolean => kind === "browser-crashed" || kind === "edge-frozen";

/** Where a browser was when it was lost (A11-1151): made ready ahead with no capture yet, in a capture, or asked by the worker to close. */
export const BROWSER_MOMENTS = ["capture", "closing", "waiting"] as const;
export type BrowserMoment = (typeof BROWSER_MOMENTS)[number];
/** An exit code as the worker writes it: unsigned, 8 hex digits, lower case. */
export const EXIT_CODE = /^0x[0-9a-f]{8}$/;
/** What the worker made of Edge's crash dump (A11-1183): it read one, found none, or could not read the one it found. */
export const DUMP_READINGS = ["read", "none", "unreadable"] as const;
export type DumpReading = (typeof DUMP_READINGS)[number];
/** The shapes of what is read from a dump, the same as `collect-logs.yml` takes from Windows' own record. */
export const DUMP_SHAPES = {
  exceptionCode: EXIT_CODE,
  module: /^[\w.+-]{1,64}$/,
  moduleVersion: /^[0-9.]{1,40}$/,
  offset: /^0x[0-9a-f]{1,16}$/,
} as const;
export type DumpFact = keyof typeof DUMP_SHAPES;
/**
 * What a `browser-crashed` entry adds. `exitCode` is `null` where the process had not ended by itself, or gave no code; a worker older than A11-1151 says neither.
 * The dump's four facts are `null` where not known; a worker older than A11-1183 says neither them nor `dump`.
 */
export type BrowserExit = { exitCode?: string | null; during?: BrowserMoment; dump?: DumpReading } & { [fact in DumpFact]?: string | null };
