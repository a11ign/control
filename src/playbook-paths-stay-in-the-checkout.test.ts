/**
 * NO PLAYBOOK CLIMBS OUT OF THIS CHECKOUT (A11-1247). While control sat at `packages/control` in the core, `{{ playbook_dir }}/../../..` was the core's root;
 * from `/root/control/ansible` it is `/`. The same fault was found one file at a time (#5521, #5532, A11-1174), so every playbook is read here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const CHECKOUT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ANSIBLE = join(CHECKOUT, "ansible");

/** The literal path after `playbook_dir`, in both spellings: `{{ playbook_dir }}/..` and `playbook_dir ~ '/..`. */
const AFTER_PLAYBOOK_DIR = /playbook_dir(?:\s*\}\}|\s*~\s*['"])((?:\/[A-Za-z0-9._-]+)+)/g;

const climbs = (text: string): string[] => text.split("\n").filter((line) => !/^\s*#/.test(line))
  .flatMap((line) => [...line.matchAll(AFTER_PLAYBOOK_DIR)].map((match) => match[1]!))
  .filter((path) => path.split("/").includes(".."));

const leavesTheCheckout = (path: string): boolean => relative(CHECKOUT, resolve(ANSIBLE, `.${path}`)).split(sep)[0] === "..";

const playbooks = (): string[] => readdirSync(ANSIBLE, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".yml"));

test("positive control: the walk finds climbs in both spellings, and the old layout's is refused", () => {
  assert.deepEqual(climbs('root: "{{ playbook_dir }}/../../.."'), ["/../../.."]);
  assert.deepEqual(climbs("pins: \"{{ lookup('file', playbook_dir ~ '/../deploy-pins.json') }}\""), ["/../deploy-pins.json"]);
  assert.equal(leavesTheCheckout("/../../.."), true);
  assert.equal(leavesTheCheckout("/../../../runs/worker-logs/"), true);
  assert.equal(leavesTheCheckout("/../runs/worker-logs/"), false);
  assert.equal(leavesTheCheckout("/.."), false);
  assert.ok(playbooks().flatMap((file) => climbs(readFileSync(join(ANSIBLE, file), "utf8"))).length > 5, "the playbooks are read and their climbs found");
});

test("every playbook_dir path under ansible/ stays inside the checkout", () => {
  const outside = playbooks().flatMap((file) => climbs(readFileSync(join(ANSIBLE, file), "utf8")).filter(leavesTheCheckout).map((path) => `${file}: ${path}`));
  assert.deepEqual(outside, []);
});
