# The compute server's figures in Grafana (A11-1261)

The page **The servers** (`grafana/the-servers.json`) shows `agents`, `ai-server` and `compute-server` side by side. The first two send their own figures. No collector runs on the compute server: a user timer on the agents host asks it every 30 seconds with `foresay-server figures`, which the server's gate answers over the key Foresay's passes use, and `src/compute-figures/push.ts` sends the answer to `tickets.monitoring.metrics` in the host file.

## What is sent

Numbers only, with `host="compute-server"` and the names the other hosts use: seconds of each processor by mode, the number of processors, load, pressure (the time work waited for processor, memory and disk), memory, the disk of `/` (and of `/home` when it is another one), the processor's temperature, and Foresay's passes that run and wait (`a11y_compute_passes`). A pass that has its turn counts as running, also while its copies wait in the cluster's queue. No name, path, address or text is sent.

A figure that cannot be read is missing, never 0.

## The two plays, in this order

```bash
ansible-playbook -i <the compute server's inventory> ansible/compute-server.yml               # the gate learns `figures`, and is read back
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/compute-figures-schedule.yml      # on the agents host
```

The second refuses while `~/.atomaut/fleet-cli` does not yet hold the program, or while the server does not answer with its figures. `-e compute_figures_timer=absent` takes the timer away.

```bash
cd ~/.atomaut/fleet-cli && node src/compute-figures/push.ts --print   # what would be sent now; sends and writes nothing
cat ~/.local/state/a11ign/compute-figures.json                        # the last attempt, the last send the store accepted, and the disk
```

## The alerts

Both are rules the monitoring already has.

- **A host sends no numbers.** No figure of `compute-server` for 10 minutes. The server, the way to it, or the sender is down.
- **A unit keeps failing**, naming `a11ign-compute-figures.service`. A disk of the compute server is over 80% full (the journal says `error=compute-disk-full`), or the store refuses the figures. The rule waits for an hour without a success, so it comes up to an hour after the disk passes 80%. A fetch that fails, or an answer that leaves a disk out, repeats that disk's last verdict, so a missed answer does not hide a full disk.
