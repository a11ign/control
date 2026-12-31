`ansible/compute-server.yml` sets up the compute server and reaches no other machine; every download is checked against a sha256 it holds.

Acceptance:

```bash
node --test src/compute-server.test.ts
```
