# The copies of control that follow `main`

Control runs from checkouts on two machines, and each follows `main` by itself (A11-839). This page is the layout of the ones that keep a folder for each version (A11-1068).

| copy | path everything uses | moved by | waits for jobs |
|---|---|---|---|
| `fleet` command, agents host | `~/.atomaut/fleet-cli`, a link | `fleet-cli-agents-install.yml`, every 5 minutes | no |
| job service, control machine | `/root/fleet-jobs`, a checkout | `fleet-jobs-install.yml`, every 15 minutes | yes, until none is queued or running |
| `/root/control`, control machine | a checkout | `follow.ts`, before each unit that reads it | no, only for a running play |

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
