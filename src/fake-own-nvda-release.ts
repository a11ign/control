/**
 * A worker release on a fake box, as far as `ansible/tasks/ask-own-nvda.yml` reads one (A11-1060): its `package.json` and a stand-in for
 * `dist/own-nvda-build.mjs`, which answers what the test gives it and notes how it was asked.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What the real checker (`screenreader-worker` step 1) printed for the pinned build and for the one that says everything needed. */
export const OLDER_BUILD = { installed: true, accepted: false, found: "run 51221135139 (commit 3611bdd2)", needed: "run 51856297007 (commit 51651825)", lacks: ["bufferChanges", "focusCommand"] };
export const RIGHT_BUILD = { installed: true, accepted: true, found: "run 51856297007 (commit 51651825)", needed: "run 51856297007 (commit 51651825)", lacks: [] };
export const NOT_INSTALLED = { installed: false, accepted: null, found: null, needed: "run 51856297007 (commit 51651825)", lacks: null };

export const RELEASE = "0.31.0";

/** The stand-in writes a line on stderr first, as node does for a warning, so that an answer is read from stdout alone. */
const CHECKER = `import { appendFileSync, readFileSync } from "node:fs";
const answer = JSON.parse(readFileSync(new URL("../answer.json", import.meta.url), "utf8"));
const asked = { args: process.argv.slice(2), stdin: process.argv.includes("--list") ? readFileSync(0, "utf8") : null };
appendFileSync(new URL("../asked.log", import.meta.url), JSON.stringify(asked) + "\\n");
process.stderr.write("(node) a warning\\n");
if (answer.cannot) {
  // A line on stdout too: the exit status is what says there is no answer.
  process.stdout.write("{}\\n");
  process.stderr.write("own-nvda-build: " + answer.cannot + "\\n");
  process.exit(1);
}
process.stdout.write(JSON.stringify(answer) + "\\n");
`;

const packageOf = (repo: string) => join(repo, "node_modules/@a11ign/screenreader-worker");

/** Lays the release in the box's checkout at `repo`. `answer: null` is a release from before the checker. */
export function layRelease(repo: string, answer: object | null) {
  const home = packageOf(repo);
  mkdirSync(join(home, "dist"), { recursive: true });
  writeFileSync(join(home, "package.json"), JSON.stringify({ version: RELEASE }));
  const checker = join(home, "dist/own-nvda-build.mjs");
  if (answer === null) return rmSync(checker, { force: true });
  writeFileSync(join(home, "answer.json"), JSON.stringify(answer));
  writeFileSync(checker, CHECKER);
}

/** How the box's checker was asked, oldest first. */
export function askedOf(repo: string): { args: string[]; stdin: string | null }[] {
  const log = join(packageOf(repo), "asked.log");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}
