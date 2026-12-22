---
"@a11ign/control": patch
---

`ansible/close-upload-services.yml` (A11-826) stops and disables Samba and the upload server on the control plane, deletes nothing, leaves 8099 running and reads all of it back.
