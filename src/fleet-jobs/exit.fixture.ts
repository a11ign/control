/**
 * Writes the A11-766 fixture to stdout `--times N` times (default 1, as a JSON array when more) and exits: through `exitWhenFlushed` by default, or
 * through a bare `process.exit(0)` with `--raw`, which is the fault the first mode fixes. Test support only.
 */
import { readFileSync } from "node:fs";
import { exitWhenFlushed } from "./exit.ts";

const FIXTURE = new URL("./fixtures/a11-766-done-job-status.json", import.meta.url);

const at = process.argv.indexOf("--times");
const times = at < 0 ? 1 : Number(process.argv[at + 1]);
const answer = readFileSync(FIXTURE, "utf8");
process.stdout.write(times === 1 ? answer : `[${Array.from({ length: times }, () => answer.trim()).join(",")}]\n`);
if (process.argv.includes("--raw")) process.exit(0);
await exitWhenFlushed(0);
