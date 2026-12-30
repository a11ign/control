/**
 * THE CLOSED WORDS OF AN ERROR LINE (A11-1061). A line and a figure hold these, box names and job IDs, and never a page address, page text, speech,
 * an error message, a box address or a ticket key: a message can quote a page, so none is ever copied. A `memory-low` line may also hold a program's image
 * name, and a `browser-crashed` line an exit code and a moment, which are no page content.
 */
export const READERS = ["guidepup", "own"] as const;
export type Reader = (typeof READERS)[number];
export type LineReader = Reader | "none";

/** The kinds a box itself tells in `recentErrors` of its `/health` answer (step 2 of the plan). */
export const BOX_KINDS = ["reader-crashed", "reader-start-failed", "browser-crashed", "browser-start-failed", "capture-server-crashed", "disk-low"] as const;

/** Where a browser was when it was lost (A11-1151): made ready ahead with no capture yet, in a capture, or asked by the worker to close. */
export const BROWSER_MOMENTS = ["capture", "closing", "waiting"] as const;
export type BrowserMoment = (typeof BROWSER_MOMENTS)[number];
/** An exit code as the worker writes it: unsigned, 8 hex digits, lower case. */
export const EXIT_CODE = /^0x[0-9a-f]{8}$/;
/** What a `browser-crashed` entry adds. `exitCode` is `null` where the process had not ended by itself, or gave no code; a worker older than A11-1151 says neither. */
export type BrowserExit = { exitCode?: string | null; during?: BrowserMoment };
