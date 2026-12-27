The agents host's `fleet` command moves by version folders and a switched link, with no wait for jobs (A11-1068, step 1 of 3). `ansible/fleet-cli-agents-install.yml` builds each commit in `~/.atomaut/fleet-cli-versions/versions/<commit>`, proves it, renames a link over `~/.atomaut/fleet-cli`, and switches back if the command then fails. `src/checkout-follow/cli-copy.ts` runs it every 5 minutes and removes versions replaced more than 25 hours ago. See `docs/control-copies.md`.

The first block runs the real play with `ansible-playbook` over a local connection in a temporary home (about 4 minutes). The second covers the updater and old-version removal.

Acceptance:

```bash
node --test src/fleet-cli-agents-install-play.test.ts src/fleet-cli-agents-install.test.ts
node --test 'src/checkout-follow/*.test.ts' src/control-owned/no-scheduled-install.test.ts
```
