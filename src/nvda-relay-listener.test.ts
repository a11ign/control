/**
 * NVDA'S RELAY LISTENS ON LOOPBACK ONLY, OR THE READ SAYS NOT (A11-813).
 *
 * The script is taken out of `ansible/nvda-relay-listener.yml` with `python3 -I` (this package has no dependencies, ADR 0012) and RUN under `pwsh` against a fake
 * `Get-NetTCPConnection`, as `control-owned/nvda-relay-firewall.test.ts` runs its read-back, so a box that must fail is shown to fail. Where `pwsh` is absent the
 * tests say so by name.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLAY_PATH = fileURLToPath(new URL("../ansible/nvda-relay-listener.yml", import.meta.url));
const NO_PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" }).status === 0
  ? false
  : "pwsh is not installed on this machine, so the read script cannot be run";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Play = Record<string, any>;
const PLAYS: Play[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", PLAY_PATH], { encoding: "utf8" }));
const SCRIPT = String(PLAYS.flatMap((play) => play.tasks).find((task) => task["ansible.windows.win_powershell"])?.["ansible.windows.win_powershell"].script ?? "");

/** The script against these listeners. The fake answers only the question the play must ask (a listener on 6837), so a script asking another reads nothing. */
function read(addresses: string[]): { passed: boolean; said: string } {
  const listeners = addresses.map((address) => `[pscustomobject]@{ LocalAddress = '${address}' }`).join(", ");
  const fake = "function Get-NetTCPConnection { [CmdletBinding()] param($State, $LocalPort) "
    + `if ($State -eq 'Listen' -and $LocalPort -eq 6837) { @(${listeners}) } else { Write-Error 'no matching connection' } }\n`
    + "$Ansible = [pscustomobject]@{ Changed = $true }\n";
  const run = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: `${fake}& {\n${SCRIPT}\n}\n\n`, encoding: "utf8" });
  const said = `${run.stdout}${run.stderr}`;
  return { passed: /listens on .* only/.test(run.stdout), said };
}

test("a relay on loopback alone passes, on either family", { skip: NO_PWSH }, () => {
  for (const addresses of [["127.0.0.1"], ["::1"], ["127.0.0.1", "::1"]]) {
    const result = read(addresses);
    assert.equal(result.passed, true, `${addresses.join(" ")}: ${result.said}`);
  }
});

test("a relay on any other address fails and names it, also beside a loopback listener", { skip: NO_PWSH }, () => {
  for (const addresses of [["0.0.0.0"], ["::"], ["192.168.1.20"], ["127.0.0.1", "0.0.0.0"]]) {
    const result = read(addresses);
    assert.equal(result.passed, false, addresses.join(" "));
    assert.match(result.said, /outside loopback/, addresses.join(" "));
  }
});

test("no listener is inconclusive, never a pass", { skip: NO_PWSH }, () => {
  const result = read([]);
  assert.equal(result.passed, false, result.said);
  assert.match(result.said, /INCONCLUSIVE/);
});

test("the play only reads: it targets the workers, reports no change and writes nothing", () => {
  assert.equal(PLAYS[1]!.hosts, "a11y_workers");
  assert.match(SCRIPT, /\$Ansible\.Changed = \$false/);
  assert.doesNotMatch(SCRIPT, /\b(Set|New|Remove|Stop|Start|Restart|Disable|Enable)-\w+/);
});
