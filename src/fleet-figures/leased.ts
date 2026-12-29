import { POWER_OFF_LEASE_LABEL } from "../fleet-leases/types.ts";
import type { Ledger } from "../fleet-leases/types.ts";

/** Under a `capture` or `maintain` lease, as `fleet lease list` shows it. A `read` lease shares the box and does not count. `ledger` is a live one. */
export const booksBox = (ledger: Ledger, box: string): boolean => ledger.leases.some((lease) => lease.kind !== "read" && lease.boxes.includes(box));

/** Under the lease the idle power-off holds while it switches the box off. `ledger` is a live one. */
export const shuttingDown = (ledger: Ledger, box: string): boolean => ledger.leases.some((lease) => lease.label === POWER_OFF_LEASE_LABEL && lease.boxes.includes(box));
