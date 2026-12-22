A11-826 (https://linear.app/a11ign/issue/A11-826/the-control-plane-which-holds-the-fleet-ssh-key-serves-a-guest). The control plane, which holds the fleet SSH key, served a guest-writable Samba share as root and an upload server on 8100.

What the change does: `ansible/close-upload-services.yml` stops and disables `smbd`, `nmbd` and `samba-ad-dc`, sends SIGTERM to `/root/upload.py`, deletes nothing, leaves 8099 running and reads all of it back. It has already been run.

Acceptance:

```bash
set -euo pipefail
node --test src/close-upload-services.test.ts
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook -i ansible/inventory.example.yml --syntax-check ansible/close-upload-services.yml
# Connects only; does not run the play. Prints no address.
host=$(tr -d '[:space:]' < ~/.config/a11ign/control-host); host=${host##*@}
for port in 139 445 8100; do
  if timeout 5 bash -c "</dev/tcp/$host/$port" 2>/dev/null; then echo "$port open"; exit 1; else echo "$port closed"; fi
done
timeout 5 bash -c "</dev/tcp/$host/8099" 2>/dev/null
curl --silent --fail --noproxy '*' --max-time 10 --output /dev/null "http://$host:8099/" && echo "8099 HTTP 200"
```

**What the block shows:** the tests run the play's own scripts and its final verdict against fakes, so a foreign program on 8100 and each single difference in the read-back are shown to fail. The probe fails on the state before the run, when 139, 445 and 8100 accepted a connection.
