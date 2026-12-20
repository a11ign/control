The job service on the control plane is deployed at `main` (`fleet:jobs-install`), so `fleet job status` of a done job over 16 KiB answers whole. This change adds the test for an over-64 KiB `remote.ts status` answer and documents which play moves the service.

Acceptance:

```bash
node --test src/fleet-jobs/remote-status-flush.test.ts
fleet job status fj-20261220T151906Z-19be76 --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);if(v.state!=="done"||Buffer.byteLength(s)<=16384)process.exit(1);console.log(v.state,v.service.commit,Buffer.byteLength(s))})'
fleet job status fj-20261220T151906Z-19be76 >/dev/null
```
