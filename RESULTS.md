# Held-out SWE-rebench results

Copperroute `0.1.3`. Policy SHA-256 `917c178e6cd0cd6e87cb7788ec1a9b0e98f727d50d79bc5ecbf7d435886e208b`. Best engine `rules`.

| Configuration | Passed | Paid total | Paid per pass | Paid reads per pass | Paid input + writes per pass | Paid output per pass | Reference per pass | Reference reads per pass | Reference input + writes per pass | Reference output per pass | Cache hit rate | Median LLM call | Median wall time | Parent switches | Calls without priced usage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 1/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | $0.1909 | $0.0212 | $0.1031 | $0.0666 | 67.3% | 1.29s | 153.6s | 0 | 20 |
| B | 0/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | N/A | N/A | N/A | N/A | 8.1% | 0.64s | 77.7s | 0 | 5 |
| Best | 0/5 | Pending verification | Pending verification | Pending verification | Pending verification | Pending verification | N/A | N/A | N/A | N/A | 1.4% | 1.13s | 82.5s | 5 | 5 |

Tasks passed by A and failed by Best: olofk__fusesoc-776_interface.

Best forecast check on 14 parent calls. 0 predicted cache reads and 1 had reported cache reads. Mean usage-priced cost minus forecast was $-0.002108 per call. Mean absolute error was $0.002108 per call.

Per-task verifier outcomes and wall time are in [traces/trials.jsonl](traces/trials.jsonl).

Reference spend uses reported usage and the model catalog's standard token rates on passed and failed tasks. Failed attempts without reported usage are counted separately and excluded from reference spend and cache hit rate. Cache hit rate is read tokens divided by total reported input tokens. Uncached input includes cache writes at their catalog rates.
