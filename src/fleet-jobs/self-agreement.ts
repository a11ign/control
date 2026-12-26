/**
 * SELF-AGREEMENT (A11-668): do two passes of one page, captured by the same fleet, hear the same thing?
 *
 * The metric is the owner's: per channel, the units are `max(len(pass 1), len(pass 2))` and the agreed units are the length of the longest
 * order-preserving matching of the two lists (an LCS over exact strings), the way announcement-emulator's `middleware/agreement/measure.py`
 * `matching` counts it. Each differing unit is given exactly one cause, by pattern, from the most to the least specific, so the causes add up
 * to the differing units. Everything here is PURE: records in, numbers out.
 */

export const CHANNELS = ["headings", "landmarks", "formFields", "graphics", "links", "lists", "focusOrder"] as const;
export type Channel = (typeof CHANNELS)[number];

/** The most stops the Tab walk takes before it gives up; a list this long was cut, not finished. */
export const FOCUS_WALK_CAP = 150;

export const CAUSES = ["browser-ui", "cap-walk", "empty-walk", "state-words", "numbers", "order-only", "other"] as const;
export type Cause = (typeof CAUSES)[number];

/** The words NVDA adds to a stop that the page did not change. */
export const STATE_WORDS = ["visited", "off screen", "selected"] as const;
export type StateWord = (typeof STATE_WORDS)[number];

/**
 * The closed list of Edge's own controls, which a Tab walk reaches when focus leaves the page. Ported from `measure.py` `BROWSER_UI`
 * (control cannot import Python, ADR 0045; the list is as committed in announcement-emulator on 2026-12-17, read from Edge 156.0.4314.42); `self-agreement.test.ts` pins each pattern.
 */
export const BROWSER_UI: readonly RegExp[] = [
  /^Search tabs, button, focused, collapsed$/,
  /^.+ - Memory usage - [\d.]+ [KMG]B, tab, /,
  /^New Tab, button, focused, New tab \(Ctrl plus T\)/,
  /^Back, button, focused, Press to go back \(Alt plus Left arrow\)/,
  /^Refresh, button, focused, (collapsed, )?Refresh (\(Ctrl plus R\)|this page, hold to see more options)/,
  /^View site information, button, focused, /,
  /^Address and search bar, search landmark, focused, /,
  /^App available\. Install .+, button, /,
  /^Enter Reading mode \(F 9\), button, /,
  /^Add this page to favourites \(Ctrl plus D\), button, /,
  /^Control your music, videos and more, button, /,
  /^Favourites, button, focused, Favourites \(Ctrl plus Shift plus O\)/,
  /^Profile \d+ Profile, button, /,
  /^Settings and more \(Alt plus F\), button, /,
  /^Chat, button, focused, Copilot \(Ctrl plus Shift plus \.\)/,
  /^Copilot menu, button, focused$/,
];
export const isBrowserUi = (phrase: string): boolean => BROWSER_UI.some((pattern) => pattern.test(phrase));

export type Rate = { agreed: number; units: number; rate: number | null };
export type CauseCount = { cause: Cause; channel: Channel; units: number; word?: StateWord };
export type DiffRow = { pass1: string | null; pass2: string | null; cause: Cause };
export type PassLists = Record<Channel, string[]>;
/** What a pass says about its own Tab walk: `stop` is the focusOrder mark's reason for ending. */
export type PassInput = { lists: PassLists; walkStop: string | null; incomplete: Channel[] };

export type PageAgreement = { page: string; overall: Rate; channels: Record<Channel, Rate>; incomplete: Channel[] };
/** The rows an incomplete sweep (a deadline hit in either pass) did not reach: not compared, and counted here instead. */
export type IncompleteReport = {
  units: number;
  share: number | null;
  channels: Record<Channel, { units: number; pages: number }>;
  pages: { page: string; channels: Channel[]; units: number }[];
};
export type SelfAgreement = {
  overall: Rate;
  channels: Record<Channel, Rate>;
  causes: CauseCount[];
  pagesCompared: number;
  notCompared: { page: string; reason: string }[];
  pages: PageAgreement[];
  incomplete: IncompleteReport;
};

const rateOf = (agreed: number, units: number): Rate => ({ agreed, units, rate: units === 0 ? null : agreed / units });

/** The indices (into `a`, into `b`) of one longest order-preserving matching of exact strings. */
export function matching(a: readonly string[], b: readonly string[]): [number, number][] {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; }
    else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** The stretches between matched items: `a`'s unmatched items and `b`'s, which sit in the same place between two matches. */
function gapsOf(a: readonly string[], b: readonly string[], pairs: [number, number][]): { a: string[]; b: string[] }[] {
  const gaps: { a: string[]; b: string[] }[] = [];
  let [pi, pj] = [-1, -1];
  for (const [i, j] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (i - pi > 1 || j - pj > 1) gaps.push({ a: a.slice(pi + 1, i), b: b.slice(pj + 1, j) });
    [pi, pj] = [i, j];
  }
  return gaps;
}

const STATE_PATTERN = new RegExp(`\\b(${STATE_WORDS.join("|")})\\b`, "gi");
const withoutStateWords = (phrase: string): string => phrase.replace(STATE_PATTERN, " ").replace(/\s+/g, " ").replace(/[\s,]+$/, "").replace(/\s+,/g, ",").trim();
const stateWordsOf = (phrase: string): StateWord[] => STATE_WORDS.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(phrase));
const withoutNumbers = (phrase: string): string => phrase.replace(/\d+/g, "#");

type Pool = Map<string, number>;
const poolOf = (items: readonly string[]): Pool => items.reduce((pool, item) => pool.set(item, (pool.get(item) ?? 0) + 1), new Map<string, number>());
const takeFrom = (pool: Pool, item: string | null, consume: boolean): boolean => {
  const left = item === null ? 0 : pool.get(item) ?? 0;
  if (left > 0 && consume) pool.set(item!, left - 1);
  return left > 0;
};

type Context = { browserOk: boolean; capped: boolean; oneEmpty: boolean };

/** The one cause of a differing unit: `x` from one pass, `y` the item the other pass has in the same place (or null). */
function causeOf(x: string | null, y: string | null, ctx: Context, inOther: (item: string | null) => boolean): { cause: Cause; word?: StateWord } {
  const present = [x, y].filter((item): item is string => item !== null);
  if (ctx.browserOk && present.some(isBrowserUi)) return { cause: "browser-ui" };
  if (ctx.capped) return { cause: "cap-walk" };
  if (ctx.oneEmpty) return { cause: "empty-walk" };
  if (x !== null && y !== null && x !== y) {
    if (withoutStateWords(x) === withoutStateWords(y)) {
      const [a, b] = [stateWordsOf(x), stateWordsOf(y)];
      const word = [...a.filter((w) => !b.includes(w)), ...b.filter((w) => !a.includes(w))][0];
      if (word !== undefined) return { cause: "state-words", word };
    }
    if (withoutNumbers(x) === withoutNumbers(y)) return { cause: "numbers" };
  }
  if (inOther(x)) return { cause: "order-only" };
  return { cause: "other" };
}

const contextOf = (channel: Channel, a: PassInput, b: PassInput): Context => ({
  // Edge's own controls are reached only by Tab; a structure channel is read from the page's own tree.
  browserOk: channel === "focusOrder",
  capped: channel === "focusOrder" && [a, b].some((pass) => pass.walkStop === "cap" || pass.lists.focusOrder.length >= FOCUS_WALK_CAP),
  oneEmpty: (a.lists[channel].length === 0) !== (b.lists[channel].length === 0),
});

export type ChannelComparison = { agreed: number; units: number; causes: CauseCount[]; rows: DiffRow[] };

/**
 * One channel of one page. `causes` classifies each unmatched item of the longer pass (pass 1 on a tie), paired by place with the other pass's
 * item between the same two matches, so they add up to `units - agreed`. `rows` is for `fleet job diff`: every stretch between matches laid
 * side by side.
 */
export function compareChannel(channel: Channel, a: PassInput, b: PassInput): ChannelComparison {
  const [la, lb] = [a.lists[channel], b.lists[channel]];
  const pairs = matching(la, lb);
  const gaps = gapsOf(la, lb, pairs);
  const ctx = contextOf(channel, a, b);
  const units = Math.max(la.length, lb.length);

  const leftA = poolOf(gaps.flatMap((g) => g.a));
  const leftB = poolOf(gaps.flatMap((g) => g.b));
  const longerIsA = la.length >= lb.length;
  const other = longerIsA ? leftB : leftA;
  const counts = new Map<string, CauseCount>();
  for (const gap of gaps) {
    const [own, partner] = longerIsA ? [gap.a, gap.b] : [gap.b, gap.a];
    own.forEach((x, index) => {
      const { cause, word } = causeOf(x, partner[index] ?? null, ctx, (item) => takeFrom(other, item, true));
      const key = `${cause}|${word ?? ""}`;
      const seen = counts.get(key);
      if (seen) seen.units += 1;
      else counts.set(key, { cause, channel, units: 1, ...(word ? { word } : {}) });
    });
  }

  const rows: DiffRow[] = gaps.flatMap((gap) => Array.from({ length: Math.max(gap.a.length, gap.b.length) }, (_, index): DiffRow => {
    const [pass1, pass2] = [gap.a[index] ?? null, gap.b[index] ?? null];
    const { cause } = causeOf(pass1, pass2, ctx, (item) => takeFrom(pass1 === item ? leftB : leftA, item, false));
    return { pass1, pass2, cause };
  }));
  return { agreed: pairs.length, units, causes: [...counts.values()], rows };
}

/** The channels whose sweep did not finish in either of a page's two compared passes. */
export const incompleteInEither = (a: PassInput, b: PassInput): Channel[] => CHANNELS.filter((channel) => a.incomplete.includes(channel) || b.incomplete.includes(channel));

type ComparedPage = { page: string; result: Record<Channel, ChannelComparison>; incomplete: Channel[]; unreached: Partial<Record<Channel, number>> };

/** The two passes with each incomplete channel cut to the rows both reached (the shorter list's length). */
function reachedPair(a: PassInput, b: PassInput, incomplete: Channel[]): [PassInput, PassInput] {
  const cut = (pass: PassInput): PassInput => ({
    ...pass,
    lists: { ...pass.lists, ...Object.fromEntries(incomplete.map((channel) => [channel, pass.lists[channel].slice(0, Math.min(a.lists[channel].length, b.lists[channel].length))])) },
  });
  return [cut(a), cut(b)];
}

/** One page: every channel compared. */
export const comparePage = (a: PassInput, b: PassInput): Record<Channel, ChannelComparison> =>
  Object.fromEntries(CHANNELS.map((channel) => [channel, compareChannel(channel, a, b)])) as Record<Channel, ChannelComparison>;

/** Removes U+FFFC (the object replacement character) with one adjacent comma separator, so `x, edit, \uFFFC` reads `x, edit`. An item that is only U+FFFC becomes "" and stays an item. */
export const normaliseItem = (item: string): string => item.includes("\uFFFC") ? item.replace(/\s*,\s*\uFFFC|\uFFFC\s*,\s*|\uFFFC/g, "").trim() : item;

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
const objectOf = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** What a record needs to be compared: it was served (200), has a structure, and carries no capture error. Otherwise the reason it is not. */
export function passOf(record: { status: number; capture: unknown } | null): PassInput | string {
  if (!record) return "no record";
  if (record.status !== 200) return `HTTP ${record.status}`;
  const capture = objectOf(record.capture);
  const structure = objectOf(capture?.structure);
  if (!capture || !structure) return "no structure";
  if (capture.error) return "capture error";
  const channelValue = (channel: Channel): unknown => channel === "focusOrder" ? objectOf(capture.interaction)?.focusOrder : structure[channel];
  const unreadable = CHANNELS.find((channel) => !isStringList(channelValue(channel)));
  if (unreadable) return `unreadable ${unreadable}`;
  const lists = Object.fromEntries(CHANNELS.map((channel) => [channel, (channelValue(channel) as string[]).map(normaliseItem)])) as PassLists;
  return { lists, walkStop: walkStopOf(capture), incomplete: incompleteChannelsOf(capture) };
}

/** The channels whose sweep the worker says did not finish (`observed.<channel>.complete === false`); a missing `observed`, entry or `complete` reads as complete. */
function incompleteChannelsOf(capture: Record<string, unknown>): Channel[] {
  const observed = objectOf(capture.observed);
  return CHANNELS.filter((channel) => objectOf(observed?.[channel])?.complete === false);
}

/** The focusOrder mark's `stop`, wherever the worker put its marks. */
function walkStopOf(capture: Record<string, unknown>): string | null {
  const marks = [capture.marks, objectOf(capture.diagnostics)?.marks].find(Array.isArray) as unknown[] | undefined;
  const mark = marks?.map(objectOf).find((m) => m?.event === "focusOrder");
  return typeof mark?.stop === "string" ? mark.stop : null;
}

/** The same cause in the same channel (and word), added across pages. */
function mergeCauses(counts: CauseCount[]): Map<string, CauseCount> {
  const merged = new Map<string, CauseCount>();
  for (const count of counts) {
    const key = `${count.cause}|${count.channel}|${count.word ?? ""}`;
    const seen = merged.get(key);
    if (seen) seen.units += count.units; else merged.set(key, { ...count });
  }
  return merged;
}

const sum = (rates: { agreed: number; units: number }[]): Rate => rateOf(rates.reduce((n, r) => n + r.agreed, 0), rates.reduce((n, r) => n + r.units, 0));

/** The report for a job: each page given as the passes that could be compared, or the reason it could not be. PURE. */
export function selfAgreementOf(pages: { page: string; passes: (PassInput | string)[] }[]): SelfAgreement {
  const compared: ComparedPage[] = [];
  const notCompared: SelfAgreement["notCompared"] = [];
  for (const { page, passes } of pages) {
    const usable = passes.filter((pass): pass is PassInput => typeof pass !== "string");
    if (usable.length < 2) {
      const why = passes.filter((pass): pass is string => typeof pass === "string");
      notCompared.push({ page, reason: `${usable.length} of ${passes.length} passes usable${why.length ? ` (${[...new Set(why)].join(", ")})` : ""}` });
    } else {
      const [a, b] = [usable[0]!, usable[1]!];
      const incomplete = incompleteInEither(a, b);
      const [reachedA, reachedB] = reachedPair(a, b, incomplete);
      compared.push({ page, result: comparePage(reachedA, reachedB), incomplete, unreached: Object.fromEntries(incomplete.map((channel) => [channel, unreachedRows(a.lists[channel], b.lists[channel]).rows.length])) });
    }
  }
  const rate = (channel: Channel): Rate => sum(compared.map(({ result }) => result[channel]));
  const channels = Object.fromEntries(CHANNELS.map((channel) => [channel, rate(channel)])) as Record<Channel, Rate>;
  const merged = mergeCauses(compared.flatMap(({ result }) => CHANNELS.flatMap((channel) => result[channel].causes)));
  const overall = sum(Object.values(channels));
  return {
    overall,
    channels,
    causes: [...merged.values()].sort((x, y) => y.units - x.units || CAUSES.indexOf(x.cause) - CAUSES.indexOf(y.cause) || x.channel.localeCompare(y.channel)),
    pagesCompared: compared.length,
    notCompared,
    pages: compared.map(({ page, result, incomplete }) => {
      const perChannel = Object.fromEntries(CHANNELS.map((channel) => [channel, rateOf(result[channel].agreed, result[channel].units)])) as Record<Channel, Rate>;
      return { page, overall: sum(Object.values(perChannel)), channels: perChannel, incomplete };
    }),
    incomplete: incompleteReportOf(compared, overall.units),
  };
}

/** The rows an incomplete sweep did not reach: the difference in length between the two passes of an incomplete channel, which are not compared. */
function incompleteReportOf(compared: ComparedPage[], countedUnits: number): IncompleteReport {
  const channels = Object.fromEntries(CHANNELS.map((channel) => [channel, { units: 0, pages: 0 }])) as IncompleteReport["channels"];
  const pages: IncompleteReport["pages"] = [];
  for (const { page, incomplete, unreached } of compared) {
    if (!incomplete.length) continue;
    for (const channel of incomplete) { channels[channel].units += unreached[channel] ?? 0; channels[channel].pages += 1; }
    pages.push({ page, channels: incomplete, units: incomplete.reduce((n, channel) => n + (unreached[channel] ?? 0), 0) });
  }
  const units = pages.reduce((n, p) => n + p.units, 0);
  return { units, share: units + countedUnits === 0 ? null : units / (units + countedUnits), channels, pages: pages.sort((x, y) => y.units - x.units) };
}

/** A page's passes in pass order, as `selfAgreementOf` takes them, read through `readRecord`. null for a job that has no pages to compare. */
export function passesOfJob(
  request: { pages: string[]; passes: number; cases?: unknown; kind?: string; eachBox?: boolean },
  captures: { page: string; pass: number; file: string; status: string }[],
  readRecord: (file: string) => { status: number; capture: unknown } | null,
): { page: string; passes: (PassInput | string)[] }[] | string {
  if (request.cases !== undefined) return "a case job has no passes of one page to compare";
  if (request.kind === "facts") return "a facts job captures no pages";
  // An each-box job's passes are its boxes: its request says one, so the passes its captures have are counted.
  const passes = request.eachBox ? new Set(captures.map((c) => c.pass)).size : request.passes;
  if (passes < 2) return "the job has one pass, so there is nothing to compare";
  return request.pages.map((page) => ({
    page,
    passes: captures.filter((c) => c.page === page).sort((x, y) => x.pass - y.pass)
      .map((c) => c.status === "done" ? passOf(readRecord(c.file)) : `capture ${c.status}`),
  }));
}

/** The first two passes ({@link passOf}) of one page, for `fleet job diff`: the page's rows per channel, or why it cannot be shown. */
export function diffOfPage(passes: (PassInput | string)[]): { channels: Record<Channel, ChannelComparison>; unreached: Partial<Record<Channel, UnreachedRows>> } | string {
  const usable = passes.filter((pass): pass is PassInput => typeof pass !== "string");
  if (usable.length < 2) return `${usable.length} of ${passes.length} passes usable`;
  const [a, b] = [usable[0]!, usable[1]!];
  const incomplete = incompleteInEither(a, b);
  const [reachedA, reachedB] = reachedPair(a, b, incomplete);
  return { channels: comparePage(reachedA, reachedB), unreached: Object.fromEntries(incomplete.map((channel) => [channel, unreachedRows(a.lists[channel], b.lists[channel])])) };
}

/** The rows only the longer of two passes has, and which pass (1 or 2) that is. */
export type UnreachedRows = { pass: 1 | 2; rows: string[] };
const unreachedRows = (a: readonly string[], b: readonly string[]): UnreachedRows => a.length >= b.length ? { pass: 1, rows: a.slice(b.length) } : { pass: 2, rows: b.slice(a.length) };
