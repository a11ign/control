/**
 * THE CLOSED WORDS OF AN ERROR LINE (A11-1061). A line and a figure hold these, box names and job IDs, and never a page address, page text, speech,
 * an error message, a box address or a ticket key: a message can quote a page, so none is ever copied.
 */
export const READERS = ["guidepup", "own"] as const;
export type Reader = (typeof READERS)[number];
export type LineReader = Reader | "none";

/** The kinds a box itself tells in `recentErrors` of its `/health` answer (step 2 of the plan). */
export const BOX_KINDS = ["reader-crashed", "reader-start-failed", "browser-crashed", "browser-start-failed", "capture-server-crashed", "disk-low"] as const;

/** The kinds the control plane finds itself. A failed capture's kind can also be the worker's own `fault` code. */
export const PLANE_KINDS = ["capture-failed", "capture-no-answer", "capture-timed-out", "capture-refused", "foreign-window", "box-left-job", "box-unreachable",
  "update-failed", "capture-server-restarted", "reader-restarted", "memory-low"] as const;
