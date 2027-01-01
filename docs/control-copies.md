# The copies of control that follow `main`

Control runs from checkouts on two machines, and each follows `main` by itself (A11-839). This page is the layout of the two that keep a folder for each version (A11-1068).

| copy | path everything uses | moved by | waits for jobs |
|---|---|---|---|
| `fleet` command, agents host | `~/.atomaut/fleet-cli`, a link | `fleet-cli-agents-install.yml`, every 5 minutes | no |
| job service, control machine | `/root/fleet-jobs`, a link | `fleet-jobs-install.yml`, every 5 minutes | no |
| `/root/control`, control machine | a checkout | `follow.ts`, before each unit that reads it | no, only for a running play or a run about to start one |

A command that puts a trial on a box or takes it off does not move `/root/control`: it runs from the commit that checkout is on ([which commit](fleet-jobs.md#the-commit-a-trial-command-runs-from-a11-1154)).

## `/root/control`

`follow.ts` leaves the checkout alone while something reads it: a running play, or a run that has passed the checkout step and may not have started its play (`runs/checkout-passed.json`: until its claim in the fleet lock ends, or, for a run with no claim, for two minutes). It moves the tree and the packages under the step's lock (`runs/checkout-step.lock`), so no run passes the step during a move. A run that crashed holds the follower until its claim expires.

A deploy with `--ref=<branch>` puts the checkout on that branch and records the commit (`runs/checkout-deployed.json`). When the run has ended, and no `a11y-pipeline-*` unit runs, the follower returns the checkout to `main` with `main`'s packages. It takes back only the recorded commit or an ancestor of it: any other commit of the checkout's own is left for a person, and a local `main` holding a commit that no branch of origin has is not reset. A checkout or a branch from before A11-1246 has no record or no such follower, and needs a deploy with `--ref=main`.

## The `fleet` command

```
~/.atomaut/fleet-cli                -> fleet-cli-versions/versions/<commit>
~/.atomaut/fleet-cli-versions/
    repo.git                        bare; every version is a worktree of it
    versions/<commit>/              one version, with its own node_modules
    versions/<commit>/.a11y-ready   written last: a folder without it was cut short, and is built again
    versions/<name>.left            when the folder was first seen unused
```

`~/.local/bin/fleet` runs `~/.atomaut/fleet-cli/src/fleet-jobs/cli.ts`. Node follows the link when it starts, so a command keeps the version it started with for as long as it runs.

### A move

1. Fetch `main` and build the commit in its own folder (`ansible/tasks/build-version.yml`). Nothing in use is touched.
2. Read the new folder's CLI back: `job agreement`, `lease list --json`, `status --json`.
3. Rename a new link over the old one (`ansible/tasks/switch-version.yml`).
4. Write the wrapper and run `fleet job agreement` through it.

### When it fails

- A build or a read-back that fails before step 3 removes the folder it built. The link has not moved.
- A wrapper that fails after step 3 switches the link back to the folder before. When the play is a rerun on the commit the link already names, there is no folder before: the link stays.
- The updater does not try a commit whose play failed again for 60 minutes, whatever in the play failed. A newer commit on `main` is tried at the next firing, and so is the updater's own fetch when that is what failed. When the link is already on the commit (the play was cut short after the switch), the play is run again at the next firing.
- To go back by hand: `ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-cli-agents-install.yml -e fleet_cli_ref=<ref>`. The updater leaves a commit that is not on `main` alone.

### The first move

A host whose `~/.atomaut/fleet-cli` is still a real checkout has it renamed to `versions/before-<commit>`, and the link put in its place. For the few milliseconds between the two, a new `fleet` command can fail once. The updater from before this layout runs the play from inside that checkout; the play then runs a copy of itself from outside it, because Ansible starts every command in the play's own folder.

### When old versions go

At the end of each firing, `src/checkout-follow/old-versions.ts` marks each folder the link does not name, and removes one marked for more than 25 hours. No command can outlive that: `fleet job wait` accepts no timeout above 24 hours. A folder that is linked again loses its mark.

## The job service

```
/root/fleet-jobs                 -> fleet-jobs-versions/versions/<commit>
/root/fleet-jobs-versions/       repo.git and versions/, as above
```

The unit, the lab's forced command and the `fleet` command's route all name `/root/fleet-jobs`. Node follows the link when the service starts, so a running service keeps its version until it is restarted.

### A move

1. Build the commit in its own folder, with production packages only. Nothing in use is touched.
2. Ask that folder's `service.ts --check` whether it reads every unfinished job in the store. It writes nothing and sends nothing. A version with no `--check` is refused, and is never run to find out: it would start as a second service on the same store.
3. Unless the running service says in its heartbeat that it drains (`drains`), go on only when no job is queued or running (`src/fleet-jobs/stop-gate.ts`). The updater asks the same before it runs the play, and waits.
4. Write down the folder the link is moved from in `/root/fleet-jobs-versions/unproven`, then rename the link.
5. Install the unit file, and restart the unit when the service runs another commit than the link names, the unit text changed, the unit is not running, or this was the first move. It is one restart, never a stop and then a start: the old service drains and the new one resumes the jobs ([`fleet-jobs.md`](fleet-jobs.md), "A restart").
6. Read back `SubState=running` and a fresh heartbeat of that commit from a process started since.

### When it fails

- A build or a `--check` that fails leaves the link and the service as they were.
- A service that does not come up after the restart is switched back from: the link and the unit file of the version before are put back, the service is restarted on it, and the play fails naming both commits. The version to go back to is the last one that came up, not whatever the link names: `unproven` keeps it until the new one has been read back, so a rerun after a play that was killed at any moment still has it. A record left by a run that was killed before it moved the link names the folder still in use, or one that is not there and is written over. A version writes its heartbeat before it first looks at the jobs, so one that never gave a heartbeat has written no job.
- The updater holds a commit whose play failed for 60 minutes, so a version that does not start cannot drain the fleet every 5 minutes.
- To go back by hand: `pnpm run fleet:jobs-install -- -e fleet_jobs_ref=<ref>`. A ref from before A11-1068 has no `--check` and is refused.

### The first move, and old versions

**The first move waits for a gap.** A service from before A11-1068 does not keep its boxes booked while it drains, and does not say it drains, so it is moved only when no job is queued or running, as the updater did before. Every move after it happens with jobs running.

The first move is as the command's: the checkout becomes `versions/before-<commit>`, and a play started inside it runs a copy of itself from outside. Old versions go by the same 25 hours, at the end of each firing; the version the service's heartbeat names is kept whatever the link says.
