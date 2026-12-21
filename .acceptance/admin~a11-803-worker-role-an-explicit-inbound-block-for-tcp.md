A11-803 (https://linear.app/a11ign/issue/A11-803/worker-role-an-explicit-inbound-block-for-tcp-6837-nvdas-relay-after). Nothing of ours noticed if a firewall profile was switched off, the default inbound action changed, or an allow rule for NVDA appeared, and guidepup 0.31.0's NVDA relay (TCP 6837) listens on all interfaces.

What the change does: the worker role's last firewall task (`firewall_readback`) reads the effective firewall state and fails, naming each fault and saying nothing was changed, when a profile is off, a profile's effective default inbound action is not Block, an enabled inbound allow rule admits TCP 6837 or is for NVDA's program (any port), or the read is incomplete. It only reads. No block rule is laid (one broke capture on a box, reason not known).

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/control-owned/nvda-relay-firewall.test.ts src/control-owned/edge-updater-firewall.test.ts src/control-owned/provision-stamp-inputs.test.ts
pnpm typecheck
# The live reading, read-only, per box (control plane): the read-back passes with changed=0.
#   ansible-playbook ... --tags firewall_readback   (see the ticket for the per-box results)
```

**After merge:** none; the per-box read-backs and the smoke capture ran before the pull request and are recorded on the ticket.

Closes A11-803
