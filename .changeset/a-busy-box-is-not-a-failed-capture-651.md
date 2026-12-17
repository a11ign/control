---
"@a11ign/control": patch
---

A busy box is not a failed capture (A11-651). The fleet job service no longer writes a worker's `429` ("a capture is already in progress") as a failed capture: the page goes back to the queue, to another box in a page job, with the refusal kept in the manifest as `bounces`. A capture that times out before the client's hard deadline is re-queued once the box reports idle. A box that refuses or times out twice in a row leaves the job, named in `fleet job status` with its `/health` reason, and every box that leaves a job (refusals, three 5xx faults, drift) now hands its pending pages on to the boxes that are left, instead of failing them.
