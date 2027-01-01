The control machine installs the two layers' runtime packages only (A11-1247, step 1 of 2): the layer repair and the remedies run `pnpm install --frozen-lockfile --ignore-scripts --prod`, an override removes the fleet layer's dependency on the toolchain, and four playbook paths stay inside the checkout. `reset-checkout.yml` refuses to point the control machine's checkout at another repository.

Acceptance:
```bash
node --test src/control-has-no-dependencies.test.ts src/playbook-paths-stay-in-the-checkout.test.ts src/reset-checkout-control-plane.test.ts scripts/runs-is-ignored.test.ts
node --test src/fleet-playbook.test.ts
```
