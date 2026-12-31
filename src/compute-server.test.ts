/**
 * THE COMPUTE SERVER'S PLAYBOOK REACHES THAT SERVER ALONE, and takes nothing it has not named the hash of. Whether it sets a machine up is shown by running it, and the
 * playbook itself reads the one setting that could be lost without a word back from the running kubelet.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const read = (file: string) => parse(readFileSync(resolve(ANSIBLE, file), "utf8"));
type Download = { url: string; checksum?: string };
type Play = { hosts: string; vars: Record<string, string>; tasks: { name: string; "ansible.builtin.get_url"?: Download }[] };
const plays = read("compute-server.yml") as Play[];

test("the playbook names the compute group alone, and the boxes' inventory has no such group", () => {
  assert.deepEqual(plays.map((play) => play.hosts), ["a11y_compute"]);
  assert.deepEqual(Object.keys(read("compute/inventory.example.yml").all.children), ["a11y_compute"]);
  const boxes = Object.keys(read("inventory.example.yml").all.children);
  assert.ok(boxes.includes("a11y_workers"), "positive control: the boxes' inventory was read");
  assert.ok(!boxes.includes("a11y_compute"));
});

test("every download is checked against a sha256 the playbook holds", () => {
  const [play] = plays as [Play];
  const downloads = play.tasks.flatMap((task) => task["ansible.builtin.get_url"] ?? []);
  assert.equal(downloads.length, 3, "K3s, its installer and Kueue");
  for (const { url, checksum } of downloads) {
    const name = /^sha256:\{\{ (\w+) \}\}$/.exec(checksum ?? "")?.[1];
    assert.ok(name, `${url} has no checksum`);
    assert.match(play.vars[name] ?? "", /^[0-9a-f]{64}$/, name);
  }
});
