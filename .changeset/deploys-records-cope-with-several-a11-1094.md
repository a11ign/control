---
"@a11ign/control": patch
---

The records that fleet deploys share now cope with several deploys at once (nothing runs side by side yet): the fleet lock holds one claim per run, a write of the trial records lands only on the text it was worked out from, auto-off and the checkout follow count a deploy unit of any run id, and `--record-put-back` may stand beside `--limit=<boxes>`. With more than one finished put-back held, `--record-put-back` without `--limit` refuses and prints the command for each.
