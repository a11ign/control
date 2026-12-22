---
"@a11ign/control": patch
---

`ansible/remove-upload-services.yml` (A11-829) removes the closed guest Samba share, its packages, the upload server and their test files from the control plane. It replaces `ansible/close-upload-services.yml`.
