import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * A11-793, Owner decision 13:25 on control#195: the gate bar for page 18135 is that the feed's
 * article stops read `of 30` in both passes (the A11-782 fix). The `afterReload` vs `atLoad`
 * difference is page state and not a criterion. The evidence is the stops the gate job captured.
 */
const report = JSON.parse(readFileSync(new URL("./0.23.11.json", import.meta.url), "utf8")) as {
  page18135: { stops: Record<"pass1" | "pass2", string[]>; setSize: string };
};
const SET_SIZE = /, (\d+) of (\d+), /;

for (const pass of ["pass1", "pass2"] as const) {
  test(`18135 reads \`of 30\` on every one of its 11 article stops in ${pass}`, () => {
    const stops = report.page18135.stops[pass];
    assert.equal(stops.length, 11);
    stops.forEach((stop, index) => {
      const read = SET_SIZE.exec(stop);
      assert.ok(read, `stop ${index + 1} carries no set size: ${stop}`);
      assert.equal(`${read[1]} of ${read[2]}`, `${index + 1} of 30`);
    });
  });
}

test("the report records the set size as `of 30`", () => assert.equal(report.page18135.setSize, "of 30"));
