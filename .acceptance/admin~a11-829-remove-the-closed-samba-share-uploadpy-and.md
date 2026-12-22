A11-829 (https://linear.app/a11ign/issue/A11-829/remove-the-closed-samba-share-uploadpy-and-their-test-files-from-the). Permanent removal of the guest Samba share and the upload server that A11-826 closed on the control plane.

What the change does: `ansible/remove-upload-services.yml` refuses unless only the approved files, directories and packages would go, removes them, and reads back. It replaces `ansible/close-upload-services.yml`. It has already been run.

Acceptance:

```bash
set -euo pipefail
node --test src/remove-upload-services.test.ts
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook -i ansible/inventory.example.yml --syntax-check ansible/remove-upload-services.yml
# Connects only; does not run the play, so nothing is deleted. Prints no address.
host=$(tr -d '[:space:]' < ~/.config/a11ign/control-host); host=${host##*@}
for port in 139 445 8100; do
  if timeout 5 bash -c "</dev/tcp/$host/$port" 2>/dev/null; then echo "$port open"; exit 1; else echo "$port closed"; fi
done
curl --silent --fail --noproxy '*' --max-time 10 --output /dev/null "http://$host:8099/" && echo "8099 HTTP 200"
```

**What the block shows:** the tests run the whole play against a fake control plane, so each reason to refuse is shown to change nothing. The probe shows the ports are closed and 8099 answers. It does not show the deletion: A11-826 had already closed those ports. The deletion is shown by the reads before and after the run, in the pull request.
