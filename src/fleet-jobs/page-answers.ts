/** EACH PAGE ASKED ONCE BEFORE A JOB IS MADE (A11-1160): an address that answers with an error, or not at all, can only make captures that fail. */

const ANSWER_WITHIN_MS = 5_000;
const ASKED_AT_ONCE = 16;

/** Why a page cannot be captured, or null. */
export type AskPage = (url: string) => Promise<string | null>;

export async function askPage(url: string, withinMs: number = ANSWER_WITHIN_MS): Promise<string | null> {
  try {
    const answer = await fetch(url, { signal: AbortSignal.timeout(withinMs) });
    await answer.body?.cancel();
    return answer.status >= 400 ? `answered ${answer.status}` : null;
  } catch (error) {
    if ((error as Error).name === "TimeoutError") return `did not answer within ${withinMs / 1000} s`;
    const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
    return `did not answer (${cause?.code ?? cause?.message ?? message})`;
  }
}

/** The refusal naming every page that cannot be captured, or null. */
export async function pagesRefusal(pages: readonly string[], ask: AskPage): Promise<string | null> {
  const left = [...pages.entries()];
  const bad: [number, string][] = [];
  const asker = async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const why = await ask(next[1]);
      if (why) bad.push([next[0], `  ${next[1]} ${why}`]);
    }
  };
  await Promise.all(Array.from({ length: ASKED_AT_ONCE }, asker));
  if (bad.length === 0) return null;
  const lines = bad.sort((a, b) => a[0] - b[0]).map(([, line]) => line).join("\n");
  return `${bad.length} of ${pages.length} pages cannot be captured, so no job was made:\n${lines}\n--allow-unreachable submits them anyway, for a page that is meant to fail`;
}
