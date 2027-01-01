/**
 * WHAT BRINGS BACK AND PINS THE IMAGE OF A COPY (`foresay-copy-image`, A11-1266), run over stand-ins for `k3s` and `podman` that keep what they hold. That the kubelet leaves a pinned image where it is,
 * and that a real `podman save` goes into K3s, is shown on the server.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { askedOf, programTemplate, standInImages, writeStandIn, type Held } from "./compute-server-image.fixture.ts";

const [play] = parse(readFileSync(resolve(import.meta.dirname, "../ansible/compute-server.yml"), "utf8")) as [{ vars: Record<string, string> }];
const IMAGE = play.vars["copy_image"]!;
const skip = spawnSync("flock", ["--version"]).status !== 0 && "flock is not installed";

type Server = { held: Held[]; words?: string[]; late?: number; lockedElsewhere?: boolean };

function ask({ held, words = [], late, lockedElsewhere }: Server) {
  const home = mkdtempSync(join(tmpdir(), "foresay-copy-image-"));
  try {
    standInImages(home, IMAGE, held);
    writeStandIn(home, "sleep", "");
    if (late !== undefined) writeFileSync(join(home, "late"), String(late));
    const program = join(home, "foresay-copy-image");
    writeFileSync(program, programTemplate(home).replace("{{ copy_image }}", IMAGE), { mode: 0o755 });
    const command = lockedElsewhere ? ["flock", join(home, "lock"), "timeout", "1", program] : [program, ...words];
    const ran = spawnSync(command[0]!, command.slice(1), { encoding: "utf8", env: { HOME: join(home, "foresays"), PATH: "/usr/bin:/bin" } });
    const asked = askedOf(home);
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, asked, pinned: existsSync(join(home, "pinned")) };
  } finally {
    rmSync(home, { recursive: true });
  }
}

const LOOK = "k3s crictl images -o json";
const LABEL = `k3s ctr images label ${IMAGE} io.cri-containerd.pinned=pinned`;
const oneLine = (reason: RegExp) => new RegExp(`^foresay-copy-image: ${IMAGE}: ${reason.source}; play compute-server\\.yml\n$`);

test("an image that is there and pinned is left alone, without a word", { skip }, () => {
  const { status, stdout, stderr, asked } = ask({ held: ["in-k3s", "pinned", "in-podman"] });
  assert.deepEqual([status, stdout, stderr, asked], [0, "", "", [LOOK]]);
});

test("an image without the pin gets it, and one line says so", { skip }, () => {
  const { status, stdout, stderr, asked } = ask({ held: ["in-k3s"] });
  assert.deepEqual([status, stdout, stderr], [0, `foresay-copy-image: ${IMAGE} was not pinned; it is now\n`, ""]);
  assert.deepEqual(asked, [LOOK, LABEL, LOOK]);
});

test("a missing image is brought back from podman's store, pinned and read back, and never built", { skip }, () => {
  const { status, stdout, stderr, asked, pinned } = ask({ held: ["in-podman"] });
  assert.deepEqual([status, stdout, stderr], [0, `foresay-copy-image: ${IMAGE} was missing; it is back from podman's store, and pinned\n`, ""]);
  assert.ok(pinned);
  assert.deepEqual(asked.filter((line) => line.startsWith("podman ")), [`podman image exists ${IMAGE}`, `podman save ${IMAGE}`]);
  assert.ok(asked.indexOf("imported the-image") < asked.indexOf(LABEL), asked.join("\n"));
  assert.equal(asked.at(-1), LOOK);
});

test("a pin that reads back late is waited for, for 10 seconds and no longer", { skip }, () => {
  const inTime = ask({ held: ["in-k3s"], late: 10 });
  assert.equal(inTime.status, 0);
  assert.equal(inTime.asked.filter((line) => line === "sleep 1").length, 10);
  const tooLate = ask({ held: ["in-k3s"], late: 11 });
  assert.equal(tooLate.status, 1);
  assert.match(tooLate.stderr, oneLine(/the pin does not read back/));
});

for (const [what, held, reason] of [
  ["podman has no image", [], /it is gone from K3s, and podman's store does not hold it/],
  ["podman cannot read its store", ["in-podman", "broken-store"], /it is gone from K3s, and podman's store cannot be read \(database is corrupt\)/],
  ["podman cannot save it", ["in-podman", "cannot-save"], /it is gone from K3s, and could not be brought back \(layer is damaged\)/],
  ["K3s does not import it", ["in-podman", "cannot-import"], /it is gone from K3s, and could not be brought back \(no space left\)/],
  ["the label is refused", ["in-k3s", "cannot-label"], /it could not be pinned \(label refused\)/],
  ["the pin does not take", ["in-k3s", "label-lost"], /the pin does not read back/],
  ["K3s cannot list its images", ["in-k3s", "cannot-list"], /the images of K3s cannot be listed \(no containerd\)/],
] as [string, Held[], RegExp][]) {
  test(`where ${what}, one line names the image, the reason and the cure, and nothing is built`, { skip }, () => {
    const { status, stdout, stderr, asked } = ask({ held });
    assert.deepEqual([status, stdout], [1, ""]);
    assert.match(stderr, oneLine(reason));
    assert.ok(!asked.some((line) => line.startsWith("podman build")));
  });
}

test("it takes no argument, and does nothing when given one", { skip }, () => {
  const { status, stderr, asked } = ask({ held: ["in-podman"], words: ["localhost/other:1"] });
  assert.equal(status, 1);
  assert.match(stderr, oneLine(/it takes no argument/));
  assert.deepEqual(asked, []);
});

test("while another one works it waits", { skip }, () => {
  assert.deepEqual(ask({ held: ["in-podman"], lockedElsewhere: true }).asked, []);
});

// It runs as root for foresay, who writes the folder it is started in and its home: a setting or a Python module from either would run as root.
test("it takes nothing from its caller's home or folder", () => {
  const program = programTemplate("/x");
  for (const line of ["export HOME=/root", "unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_RUNTIME_DIR", "cd /"]) assert.match(program, new RegExp(`^${line}$`, "m"));
  assert.match(program, /python3 -I /);
});
