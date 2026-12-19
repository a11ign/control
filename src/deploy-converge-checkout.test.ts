/** A11-732: `deploy.yml` moves a guest's core checkout through one converge step, and `reset-checkout.yml` stays the purge-only play. Read from the files, no guest. */
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(`../ansible/${relative}`, import.meta.url)), "utf8");
const code = (text: string): string => text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");

test("deploy.yml includes tasks/converge-checkout.yml and has no inline merge --ff-only", () => {
  const deploy = code(read("deploy.yml"));
  assert.match(deploy, /tasks\/converge-checkout\.yml/);
  assert.doesNotMatch(deploy, /merge --ff-only/);
});

test("the converge task detaches, then forces the branch, then checks the branch out, and keeps the fast-forward for the ordinary move", () => {
  const task = code(read("tasks/converge-checkout.yml"));
  const detach = task.indexOf("checkout --quiet --detach");
  const force = task.indexOf("branch --force");
  const back = task.indexOf('Run "checkout" checkout --quiet {{ a11y_git_ref');
  assert.ok(detach > 0 && force > detach && back > force, "checkout --detach, then branch --force, then checkout <ref>");
  assert.match(task, /merge --ff-only --quiet/);
  assert.match(task, /rev-parse HEAD/, "HEAD is read back");
});

test("deploy.yml still asserts the guest is on the commit it was told to be on, after the move", () => {
  assert.match(read("deploy.yml"), /The guest is ON the commit it was told to be on/);
});

test("reset-checkout.yml is the only play that sets origin's URL, and the converge task never does", () => {
  assert.match(read("reset-checkout.yml"), /remote set-url|set-url/);
  assert.doesNotMatch(read("tasks/converge-checkout.yml"), /set-url/);
  assert.doesNotMatch(read("deploy.yml"), /set-url/);
});
