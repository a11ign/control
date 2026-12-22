// @ts-check
/**
 * The fleet-hold rows read from GitHub WITHOUT a credential, for a host where `gh` has none (A11-831).
 *
 * The control plane keeps no GitHub credential, so none can expire there. The rows are a public repository's open issues,
 * which the REST API answers unauthenticated, at 60 requests an hour for each public address; this is one request per check.
 *
 * FAILS CLOSED: every way the list can be missing or short is a throw that names its cause, never an empty list.
 */
export const HOLD_READ_TIMEOUT_MS = 20_000;

/** GitHub's largest page. A list longer than this is refused rather than paged: a cut list could hide a hold. */
const PAGE_SIZE = 100;
const MS_PER_SECOND = 1_000;

export type GatedRow = { number: number; body: string; };

/** The open `fleet-gated` issues of `repo`, shaped as `gh issue list --json number,body` gives them. */
export async function readFleetGatedIssuesWithoutCredential(repo: string, { fetchImpl = fetch }: { fetchImpl?: typeof fetch; } = {}): Promise<GatedRow[]> {
  const url = `https://api.github.com/repos/${repo}/issues?state=open&labels=fleet-gated&per_page=${PAGE_SIZE}`;
  const response = await answered(() => fetchImpl(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "a11ign-control", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(HOLD_READ_TIMEOUT_MS),
  }));
  if (!response.ok) throw unread(refusedStatus(response));
  if (/rel="next"/.test(response.headers.get("link") ?? "")) throw unread(`there are more than ${PAGE_SIZE} fleet-gated rows, and a cut list could hide a hold`);
  return rowsFrom(await answered(() => response.json()));
}

function unread(cause: string, options?: { cause: unknown; }): Error {
  return new Error(`unauthenticated read of the fleet-gated rows: ${cause}`, options);
}

/** A request or a body that never arrived: a timeout, no network, or text that is not JSON. */
async function answered<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const { name, message, cause } = error as Error & { cause?: { code?: string } };
    if (name === "TimeoutError") throw unread(`GitHub did not answer inside ${HOLD_READ_TIMEOUT_MS / MS_PER_SECOND} s`, { cause: error });
    throw unread(cause?.code ? `${message} (${cause.code})` : message.split("\n")[0], { cause: error });
  }
}

function refusedStatus(response: Response): string {
  const status = `GitHub answered HTTP ${response.status}`;
  if (response.headers.get("x-ratelimit-remaining") !== "0") return status;
  const resetSeconds = Number(response.headers.get("x-ratelimit-reset"));
  if (!resetSeconds) return `${status}: the unauthenticated rate limit of this address is used up`;
  return `${status}: the unauthenticated rate limit of this address is used up until ${new Date(resetSeconds * MS_PER_SECOND).toISOString()}`;
}

/** The REST list holds pull requests too, which `gh issue list` leaves out; an empty issue body is `null` there and `""` from `gh`. */
function rowsFrom(list: unknown): GatedRow[] {
  if (!Array.isArray(list)) throw unread("the answer is not a list");
  return list.filter((item) => !item?.pull_request).map((item) => {
    if (typeof item?.number !== "number") throw unread("the list holds an entry that is not an issue");
    return { number: item.number, body: item.body ?? "" };
  });
}
