/**
 * ONE SHARE OF THE PACKAGE'S TESTS (A11-1085). CI's `suite` job is a matrix, and each of its runners takes the files this gives its number.
 *
 * The split is by the seconds in `slow-tests.ts` and not rstest's `--shard`, which cuts the list into equal counts in the order of a hash of each path.
 * It is a pure function of the files and the weights, so every runner computes the same one and each file is run exactly once. A wrong weight costs
 * balance only.
 */
export interface Shard {
  index: number;
  total: number;
}

/** What a file that `slow-tests.ts` does not name is taken to weigh, in seconds. */
const UNLISTED_SECONDS = 2;
const SLOWEST_NAMED = 10;

export function parseShard(value: string): Shard {
  const [index, total, ...more] = value.split("/").map((text) => (/^[1-9]\d*$/.test(text) ? Number(text) : NaN));
  if (more.length > 0 || !(index <= total)) throw new Error(`--shard takes <i>/<n> with 1 <= i <= n, not "${value}"`);
  return { index, total };
}

/** Longest first, each to the lightest shard so far; files of one weight go by path. */
export function filesOfShard(files: readonly string[], weights: Readonly<Record<string, number>>, { index, total }: Shard): string[] {
  const weight = (file: string): number => weights[file] ?? UNLISTED_SECONDS;
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: [] as string[] }));
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1))) {
    const lightest = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best));
    lightest.seconds += weight(file);
    lightest.files.push(file);
  }
  return shards[index - 1].files.sort();
}

/** The part of rstest's JSON report that is read here. */
interface Report {
  summary: { testFiles: number; passedTests: number; skippedTests: number };
  files: { testPath: string; results: { duration?: number }[] }[];
}

export interface ShardVerdict {
  passed: boolean;
  notes: string[];
}

function slowest(report: Report): string[] {
  return report.files
    .map(({ testPath, results }) => ({ testPath, ms: results.reduce((sum, { duration = 0 }) => sum + duration, 0) }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, SLOWEST_NAMED)
    .map(({ testPath, ms }) => `  ${Math.round(ms / 1000)} s ${testPath}`);
}

/**
 * What a shard's report says, whatever rstest's exit code was. A shard that ran no test fails, and so does one that ran another number of files than it
 * was given: an `--include` that matches nothing is not an error to rstest.
 */
export function judgeShard(reportText: string | undefined, assigned: number): ShardVerdict {
  if (!reportText) return { passed: false, notes: ["rstest wrote no summary, so nothing shows what ran"] };
  const report = JSON.parse(reportText) as Report;
  const { testFiles, passedTests, skippedTests } = report.summary;
  const faults = [
    ...(passedTests > 0 ? [] : ["no test passed: a shard that ran no test is not a pass"]),
    ...(testFiles === assigned ? [] : [`${testFiles} files were run, and ${assigned} were assigned`]),
  ];
  const counts = `${testFiles} files, ${passedTests} tests passed, ${skippedTests} skipped`;
  return { passed: faults.length === 0, notes: [...faults, counts, "slowest files:", ...slowest(report)] };
}
