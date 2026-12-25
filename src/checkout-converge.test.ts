/** A11-731: the decision that moves a guest's core checkout to a named commit. One case per answer. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { convergeLine, convergeMove, decideFromJson, parseLsRemoteHeads, trialCoreRefusal } from "./checkout-converge.ts";
import type { ConvergeFacts } from "./checkout-converge.ts";

const sha = (c: string) => c.repeat(40);
const PIN = sha("1");
const TIP = sha("a");
const BASE: ConvergeFacts = { box: "w12", head: sha("b"), target: TIP, pin: PIN, branchTips: { main: TIP }, headOnOrigin: true, targetDescendsFromHead: true, mainHeld: true };

test("a target that descends from HEAD is a fast-forward, and nothing named is needed for it", () => {
  assert.deepEqual(convergeMove({ ...BASE, target: sha("c"), branchTips: {} }), { move: "fast-forward" });
});

test("A11-724: the pin is an ANCESTOR of the trial core the box is on, so the put-back converges to the pin", () => {
  const ahead = { ...BASE, head: sha("d"), target: PIN, targetDescendsFromHead: false };
  assert.deepEqual(convergeMove(ahead), { move: "converge", named: "manifest pin" });
});

test("A11-704: a box diverged from the target converges to a branch tip", () => {
  const diverged = { ...BASE, head: sha("e"), targetDescendsFromHead: false, branchTips: { "feature/x": sha("9"), main: TIP } };
  assert.deepEqual(convergeMove(diverged), { move: "converge", named: "branch tip main" });
});

test("a box already on the target stays", () => {
  assert.deepEqual(convergeMove({ ...BASE, head: TIP }), { move: "stay" });
});

test("an arbitrary commit is refused, naming the box, HEAD and the target", () => {
  const out = convergeMove({ ...BASE, head: sha("e"), target: sha("f"), targetDescendsFromHead: false });
  assert.ok("refusal" in out);
  assert.match(out.refusal, /w12 is on bbbbbbbbbbbb|w12 is on eeeeeeeeeeee/);
  assert.match(out.refusal, /ffffffffffff is neither/);
});

test("a HEAD on no origin ref is refused, since the box holds commits that exist nowhere else", () => {
  const out = convergeMove({ ...BASE, targetDescendsFromHead: false, headOnOrigin: false });
  assert.ok("refusal" in out);
  assert.match(out.refusal, /w12 .*on no origin ref/);
});

test("a fast-forward does not need HEAD on origin: that is the ordinary deploy, unchanged", () => {
  assert.deepEqual(convergeMove({ ...BASE, headOnOrigin: false }), { move: "fast-forward" });
});

test("A11-948: a local main holding commits found nowhere else is refused, whichever move it would have been", () => {
  const moves: [string, ConvergeFacts][] = [
    ["stay", { ...BASE, head: TIP }],
    ["fast-forward", BASE],
    ["converge", { ...BASE, target: PIN, targetDescendsFromHead: false }],
  ];
  for (const [move, facts] of moves) {
    const allowed = convergeMove(facts);
    assert.equal("move" in allowed && allowed.move, move, "control: with main held this is that move");
    const out = convergeMove({ ...facts, mainHeld: false });
    assert.ok("refusal" in out, move);
    assert.match(out.refusal, /w12's local main holds commits that exist nowhere else/);
  }
});

test("the converge line names the move and what names the target", () => {
  assert.equal(convergeLine({ box: "w12", head: sha("b"), target: PIN, named: "manifest pin" }), "w12: converging bbbbbbbbbbbb -> 111111111111 (manifest pin)");
});

test("ls-remote output is read as branch to tip, and the JSON entry decides with it", () => {
  const text = `${TIP}\trefs/heads/main\n${sha("9")}\trefs/heads/feature/x\n${sha("8")}\trefs/tags/v1\n`;
  assert.deepEqual(parseLsRemoteHeads(text), { main: TIP, "feature/x": sha("9") });
  const out = JSON.parse(decideFromJson(JSON.stringify({ box: "w12", head: sha("e"), target: PIN, headOnOrigin: true, targetDescendsFromHead: false, mainHeld: true }), text, PIN));
  assert.equal(out.move, "converge");
  assert.equal(out.line, "w12: converging eeeeeeeeeeee -> 111111111111 (manifest pin)");
});

test("a --trial-core that is neither the pin nor a branch tip is refused, with an injected ls-remote", () => {
  const lsRemote = () => `${TIP}\trefs/heads/main\n`;
  assert.equal(trialCoreRefusal({ target: TIP, pin: PIN, lsRemote }), null);
  assert.equal(trialCoreRefusal({ target: PIN, pin: PIN, lsRemote }), null);
  assert.match(trialCoreRefusal({ target: sha("f"), pin: PIN, lsRemote }) ?? "", /neither the manifest's pin .* nor the tip of a branch/);
  assert.match(trialCoreRefusal({ target: TIP, pin: PIN, lsRemote: () => { throw new Error("offline"); } }) ?? "", /could not read the core's branch tips \(offline\)/);
});
