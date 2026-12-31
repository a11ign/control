/**
 * WHICH BOXES THE LAYER-2 GATE ASKS ABOUT, AND WHAT IT SAYS OF A PARKED ONE (A11-1175). A deploy of named boxes leaves every other box as it is, on or
 * off, so their state says nothing about the write. A run over the whole fleet asks every box that is not parked (A11-1180).
 */
import { bookedBoxes } from "./box-run.ts";
import { parkedWords, type Parked } from "../fleet-parked.ts";

/**
 * The workers the gate asks about, and the ones it leaves alone. A `--limit` with any name that is not an inventory worker (a pattern, a group, a typo)
 * reaches boxes nobody here can name, so it asks them all.
 */
export function gateBoxes<T extends { name: string }>(chosen: string, limitFlag: string | undefined, workers: T[]): { asked: T[]; leftAlone: string[] } {
  const all = workers.map(({ name }) => name);
  const named = bookedBoxes(chosen, limitFlag);
  if (!named?.every((box) => all.includes(box))) return { asked: workers, leftAlone: [] };
  return { asked: workers.filter(({ name }) => named.includes(name)), leftAlone: all.filter((name) => !named.includes(name)) };
}

/** Whether there is a silent box somebody may be told to wake: a parked one is kept off on purpose. */
export const anyToWake = (held: string[], parked: Map<string, Parked>): boolean => held.some((box) => !parked.has(box));

/** One line for each parked box among `held`. It starts with neither list label of the refusal, which `end-idle.ts` parses. */
export const doNotWakeLines = (held: string[], parked: Map<string, Parked>): string[] =>
  held.flatMap((box) => (parked.has(box) ? [`  ${box} is ${parkedWords(parked.get(box)!)}; do not wake it`] : []));
