/**
 * THE IMAGE OF A COPY ON A STAND-IN SERVER: `k3s` and `podman` that keep what they hold as files of a test's folder, so that a read-back sees what an import or a label did, and the program that brings the
 * image back (`foresay-copy-image`), filled in to find them.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TEMPLATE = resolve(import.meta.dirname, "../ansible/compute/files/foresay-copy-image.sh.j2");

/** What the stand-ins hold or do, each a file of the folder: where the image is, whether it is pinned, and what fails. */
export type Held = "in-k3s" | "pinned" | "in-podman" | "cannot-save" | "cannot-list" | "broken-store" | "cannot-import" | "cannot-label" | "label-lost";

export function writeStandIn(home: string, name: string, does: string) {
  writeFileSync(join(home, "bin", name), `#!/bin/sh\necho "${name} $*" >> "${home}/asked"\n${does}\n`, { mode: 0o755 });
}

export function standInImages(home: string, image: string, held: Held[]) {
  mkdirSync(join(home, "bin"), { recursive: true });
  for (const each of held) writeFileSync(join(home, each), "");
  // `late` holds how many looks at K3s still miss a pin that was set.
  writeStandIn(home, "k3s", `cd "${home}"
case "$*" in
  "crictl images -o json")
    [ ! -e cannot-list ] || { echo "time=now level=warning" >&2; echo "no containerd" >&2; exit 1; }
    pinned=false
    if [ -e pinned ]; then
      late=$(cat late 2>/dev/null || echo 0)
      if [ "$late" -gt 0 ]; then echo $((late - 1)) > late; else pinned=true; fi
    fi
    if [ -e in-k3s ]; then printf '{"images":[{"repoTags":null},{"repoTags":["${image}"],"pinned":%s}]}\\n' "$pinned"
    else printf '{"images":[{"repoTags":["docker.io/other:1"],"pinned":true}]}\\n'; fi ;;
  "ctr images ls -q") [ ! -e in-k3s ] || echo "${image}" ;;
  "ctr images import -")
    echo "imported $(cat)" >> asked
    [ ! -e cannot-import ] || { echo "no space left" >&2; exit 1; }
    echo "unpacking"; touch in-k3s; rm -f pinned ;;
  "ctr images label ${image} io.cri-containerd.pinned=pinned")
    [ ! -e cannot-label ] || { echo "label refused" >&2; exit 1; }
    echo "io.cri-containerd.pinned=pinned"; [ -e label-lost ] || touch pinned ;;
  "ctr images export - ${image}") echo the-image-of-k3s ;;
  *) echo "no such command" >&2; exit 64 ;;
esac`);
  writeStandIn(home, "podman", `cd "${home}"
case "$*" in
  "build "*) touch in-podman ;;
  "image exists ${image}")
    [ ! -e broken-store ] || { echo "database is corrupt" >&2; exit 125; }
    [ -e in-podman ] ;;
  "save ${image}")
    [ -e in-podman ] || { echo "image not known" >&2; exit 125; }
    echo the-image
    [ ! -e cannot-save ] || { echo "layer is damaged" >&2; exit 1; } ;;
  "load -q") echo "loaded $(cat)" >> asked; echo "Loaded image: localhost/3:latest" ;;
  "tag localhost/3:latest ${image}") touch in-podman ;;
  *) echo "no such command" >&2; exit 64 ;;
esac`);
}

/** The program as the play writes it, but finding the folder's stand-ins first and locking in the folder. */
export function programTemplate(home: string) {
  const text = readFileSync(TEMPLATE, "utf8");
  for (const replaced of ["export PATH=", "/run/foresay-copy-image.lock"]) assert.ok(text.includes(replaced), replaced);
  return text.replace("export PATH=", `export PATH=${home}/bin:`).replace("/run/foresay-copy-image.lock", join(home, "lock"));
}

export const askedOf = (home: string) => (existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n") : []);
