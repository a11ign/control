`src/own-nvda-play.test.ts` now says why a play failed (A11-1067, step 1 of 2). The play's result is asserted with its output, the busy box first, and each process the play should end is waited for by its `exit` event. The PowerShell the test starts writes no errors or warnings of its own to the journal.

The block runs the new small tests and the test that failed in run 52153690667, which runs the real play with `ansible-playbook` (a few minutes). It needs `ansible-playbook` and `pwsh`; without them the play tests are reported as skipped, which is not a pass.

Acceptance:

```bash
node --test --test-name-pattern='only just ended|never ends fails|setup play that fails|before it holds|writes no errors or warnings|a box that fails before its reboot' src/own-nvda-play.test.ts
```
