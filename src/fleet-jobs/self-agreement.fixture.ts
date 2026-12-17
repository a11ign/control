import { CHANNELS } from "./self-agreement.ts";
import type { PassInput, PassLists } from "./self-agreement.ts";

/** Hand-built stop pairs that each show one cause; the dev-set records of 2026-12-17 were not available to the worker that wrote them. */
export const lists = (over: Partial<PassLists> = {}): PassLists =>
  Object.fromEntries(CHANNELS.map((c) => [c, over[c] ?? []])) as PassLists;
export const pass = (over: Partial<PassLists> = {}, walkStop: string | null = null): PassInput => ({ lists: lists(over), walkStop });

export const record = (over: Partial<PassLists> = {}, extra: Record<string, unknown> = {}, status = 200) => ({
  status,
  capture: { structure: Object.fromEntries(CHANNELS.filter((c) => c !== "focusOrder").map((c) => [c, over[c] ?? []])), interaction: { focusOrder: over.focusOrder ?? [] }, ...extra },
});
