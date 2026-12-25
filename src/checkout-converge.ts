/**
 * MOVING A GUEST'S CORE CHECKOUT TO A NAMED COMMIT (A11-731). `deploy.yml` used to only `merge --ff-only`, which cannot go to a commit that is not
 * ahead of HEAD. Two shapes of box were therefore stuck: one DIVERGED from the target (A11-704's probe left boxes on its own build), and one AHEAD of it
 * (A11-724's put-back: the manifest's core is an ancestor of the trial core). The only way out was `reset-checkout.yml`, the one-time history-purge play.
 *
 * `convergeMove` is the pure decision, run on the control plane by `ansible/tasks/converge-checkout.yml` so the rule is tested without a Windows guest.
 * A converge goes only to a NAMED commit: the manifest's pin (`deploy-pins.json` `core.commit`) or the tip of a branch on the core's origin. And never
 * from a HEAD that exists nowhere else, which keeps `--ff-only`'s old guarantee that a guest somebody committed on fails loudly.
 *
 * Every allowed move forces the box's local `main` onto the target (A11-948), so a `main` holding commits that exist nowhere else refuses all three.
 */

export type ConvergeFacts = {
  box: string;
  head: string;
  target: string;
  /** The manifest's core commit. */
  pin: string;
  /** Branch name to tip, as `git ls-remote --heads <core remote>` says. */
  branchTips: Record<string, string>;
  /** HEAD is contained in some `origin/*` ref on the guest after its fetch. */
  headOnOrigin: boolean;
  /** `merge-base --is-ancestor HEAD target` on the guest. */
  targetDescendsFromHead: boolean;
  /** Every commit of the guest's local `main` is in the target or an `origin/*` ref; true when it has no local `main`. */
  mainHeld: boolean;
};

export type ConvergeMove =
  | { move: "stay" }
  | { move: "fast-forward" }
  | { move: "converge"; named: string }
  | { refusal: string };

/** What names `target` as a commit a box may be converged to: the manifest's pin, `branch tip <name>`, or null. */
export function namedCommit({ target, pin, branchTips }: Pick<ConvergeFacts, "target" | "pin" | "branchTips">): string | null {
  if (target === pin) return "manifest pin";
  const branch = Object.keys(branchTips).sort().find((name) => branchTips[name] === target);
  return branch === undefined ? null : `branch tip ${branch}`;
}

const short = (sha: string): string => sha.slice(0, 12);

export function convergeMove(facts: ConvergeFacts): ConvergeMove {
  const { box, head, target, headOnOrigin, targetDescendsFromHead, mainHeld } = facts;
  if (!mainHeld) {
    return { refusal: `${box}'s local main holds commits that exist nowhere else, so it is not moved to ${short(target)}. Look at \`git -C <checkout> log main --not --remotes=origin\` on it` };
  }
  if (head === target) return { move: "stay" };
  if (targetDescendsFromHead) return { move: "fast-forward" };
  const named = namedCommit(facts);
  if (named === null) {
    return { refusal: `${box} is on ${short(head)} and ${short(target)} is not ahead of it. A converge goes only to the manifest's pin or a branch tip on the core's origin, and ${short(target)} is neither` };
  }
  if (!headOnOrigin) {
    return { refusal: `${box} is on ${short(head)}, which is on no origin ref: the box holds commits that exist nowhere else, so it is not moved to ${short(target)}. Look at \`git -C <checkout> log origin/main..HEAD\` on it` };
  }
  return { move: "converge", named };
}

/** The line a converge prints for its box: `<box>: converging <old12> -> <new12> (<manifest pin | branch tip <name>>)`. */
export function convergeLine({ box, head, target, named }: { box: string; head: string; target: string; named: string }): string {
  return `${box}: converging ${short(head)} -> ${short(target)} (${named})`;
}

/** `git ls-remote --heads` output as branch to tip. */
export function parseLsRemoteHeads(text: string): Record<string, string> {
  const tips: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{40})\s+refs\/heads\/(\S+)$/.exec(line.trim());
    if (match) tips[match[2]!] = match[1]!;
  }
  return tips;
}

/**
 * A TRIAL CORE IS A NAMED COMMIT TOO: the refusal for a `--trial-core` that is neither the pin nor a branch tip, or null. Run at flag-check time, before any
 * box is touched, so the same rule `converge` would apply on a box refuses it first.
 */
export function trialCoreRefusal({ target, pin, lsRemote }: { target: string; pin: string; lsRemote: () => string }): string | null {
  let tips: Record<string, string>;
  try { tips = parseLsRemoteHeads(lsRemote()); } catch (error) {
    return `could not read the core's branch tips (${error instanceof Error ? error.message : String(error)}). Could not ask is not may proceed`;
  }
  return namedCommit({ target, pin, branchTips: tips }) === null
    ? `--trial-core=${target} is neither the manifest's pin (${short(pin)}) nor the tip of a branch on the core's origin: a trial core is a named commit`
    : null;
}

/** The entry `converge-checkout.yml` calls on the control plane: facts as JSON in, the decision as JSON out. */
export function decideFromJson(text: string, lsRemoteText: string, pin: string): string {
  const given = JSON.parse(text) as Omit<ConvergeFacts, "pin" | "branchTips">;
  const facts: ConvergeFacts = { ...given, pin, branchTips: parseLsRemoteHeads(lsRemoteText) };
  const decision = convergeMove(facts);
  const line = "move" in decision && decision.move === "converge" ? convergeLine({ box: facts.box, head: facts.head, target: facts.target, named: decision.named }) : "";
  return JSON.stringify({ ...decision, line });
}
