# Held-out SWE-rebench results

Copperroute `0.1.3`. Policy SHA-256 `9088a7339c990c654f1d85c576d2c72a2029405e296ed8a407ed273467fbeedf`. Best engine `rules`.

| Configuration | Passed | Paid total | Paid per pass | Paid reads per pass | Paid input + writes per pass | Paid output per pass | Reference per pass | Reference reads per pass | Reference input + writes per pass | Reference output per pass | Cache hit rate | Median LLM call | Median wall time | Parent switches | Calls without priced usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 0/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | N/A | N/A | N/A | N/A | 64.7% | 5.11s | 104.2s | 0 | 8 |
| B | 0/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | N/A | N/A | N/A | N/A | 6.9% | 0.66s | 69.4s | 0 | 5 |
| Best | 0/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | N/A | N/A | N/A | N/A | N/A | 0.63s | 78.2s | 0 | 5 |

Tasks passed by A and failed by Best: none.

No parent decisions with both forecast and usage-priced cost.

Per-task verifier outcomes and wall time are in [traces/trials.jsonl](traces/trials.jsonl).

Reference spend uses reported usage and the model catalog's standard token rates on passed and failed tasks. Failed attempts without reported usage are counted separately and excluded from reference spend and cache hit rate. Cache hit rate is read tokens divided by total reported input tokens. Uncached input includes cache writes at their catalog rates.
