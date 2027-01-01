# A deploy is kept apart by its boxes' leases, and all deploys share one checkout

---
Status: proposed (A11-1094, written by an unattended planning run and not yet agreed by a person)
---

Deploys of different boxes waited for each other, because every deploy was one systemd unit. A deploy that names its boxes now has a unit of its own, and only the lease on each box (ADR 0003) keeps two of them apart. The fleet lock holds one claim per run. It decides only whether a run over the whole fleet (a whole-fleet deploy, provision, patch, recover) may start beside them.

All deploys still run from the one checkout on the control machine. It is not moved while a play runs. A deploy from another commit starts beside a running play only when every file a play reads is the same in both commits. Otherwise it waits or is refused.

## Considered options

- **A checkout per run.** No deploy would ever wait for another's commit. But each copy needs its own packages, inventory and cleaning up, on the machine that holds the fleet key, to avoid a wait that is short and rare.
- **Leases for whole-fleet runs too, and no lock.** The lock also keeps boxes powered on between two attempts of a failed run, which a released lease does not.

## Consequences

- Every deploy of named boxes takes a lease, a put-back included. A program that holds a lease and then runs a deploy passes it on with `--lease=<id>`.
- Whatever looks for a running deploy must look for `a11y-fleet-deploy` and for `a11y-fleet-deploy-<run id>`.
- A new file that a play reads from the checkout belongs on the list of files a play reads. A test holds that.
- The checkout's follower (`follow.ts`) takes the checkout step's lock and reads its record of passed runs, so it does not move the checkout under a run either (A11-1246).
