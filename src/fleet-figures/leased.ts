import type { Ledger } from "../fleet-leases/types.ts";

/** Under a `capture` or `maintain` lease, as `fleet lease list` shows it. A `read` lease shares the box and does not count. `ledger` is a live one. */
export const booksBox = (ledger: Ledger, box: string): boolean => ledger.leases.some((lease) => lease.kind !== "read" && lease.boxes.includes(box));
