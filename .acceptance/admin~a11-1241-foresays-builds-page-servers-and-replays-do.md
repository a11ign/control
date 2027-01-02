# A11-1241: a submit checks the network of a host that serves the pages

Stand-in connections and addresses: no connection to the internet.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-jobs/submit-refuses.test.ts
```
