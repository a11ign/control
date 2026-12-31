A pass handed to the compute server is scored against the captures in `~foresay/fleet-records.tar.gz` where the owner has put some there. They take the place of the repository's in that pass's own copy of it, and the set's `host-records.json` goes, which would bring older ones back. With no such file a pass is scored as before.

Acceptance:

```bash
node --test src/compute-server-gate.test.ts
```
