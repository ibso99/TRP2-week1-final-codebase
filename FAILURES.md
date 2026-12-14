# Routing failures

## Historical tuning pilot

| Observation | Effect | Evidence and response |
|---|---|---|
| The successful-edit observer called `task.edits.get()` before the map was initialized. | All three pilot tasks passed their independent verifier, and their agent logs still contained the observer exception. The edit signal could be lost after the file had been changed. | The [pilot extract](verification/harbor-pilot.json) preserves the exception indicator for each mode. Version 0.1.3 initializes the map. The [repeat-edit smoke](verification/pi-repeated-edits.json) verifies escalation through Pi with two successful writes. |
| The live A pilot recorded two calls without reported usage and B recorded one. | The reference cost excludes missing usage. B's Copperroute receipt ended with `provider_error` even though the verifier returned reward 1. | [Pilot receipts and usage](verification/harbor-pilot.json). New traces label recognized failure classes and record available HTTP error statuses. |
| Best's four chosen cost forecasts summed to $0.02592 and the usage-priced cost was $0.00681. | The next-call forecasts were high on this task. Actual output ranged from 44 to 246 tokens against a 1,200-token forecast. | [Best decision and usage rows](verification/harbor-pilot.json). New traces split the cost difference into input and output contributions. |

## Held-out failure scoring

Use the original event definitions in [PREDICTIONS.md](PREDICTIONS.md). Score the observation window from the first official dispatch through the last A, B, or Best trial. The historical pilot stays separate. Record the run, time, and supporting artifact for each observed event.

| Interim scenario | Evidence to check | Held-out outcome |
|---|---|---|
| `cr01-policy-floor` | A protected dispatch used a cheaper tier because a missing or mismatched policy field was interpreted as cheaper. A correctly blocked call is evidence that the floor held. When there was no protected dispatch, record that exposure limitation. | Pending |
| `cr02-provider-throttle` | A provider rate rejection and overlapping Pi processes using the same allowance. Keep the status, provider message, and overlapping attempt times. A standalone 429 does not establish the concurrency cause. | Pending |
| `cr03-usage-format` | Compare the provider's usage fields with Pi's normalized usage and the cost or route estimate. When source cache-field presence is unavailable, a normalized zero alone cannot establish a cache miss or this failure. | Pending |

After the runs, record each event once under the original definition and disclose limits on detection and exposure. The Brier score is the mean of `(probability - outcome)^2` across the original forecasts. Keep the forecast file unchanged.

## Held-out infrastructure blocker

Mode A reached Copier environment setup. Docker Hub registry requests failed with a connection timeout and, in a later Docker Desktop pull, a DNS lookup failure. These failures occurred during Docker image preparation. The logs do not establish an outcome for any held-out forecast.

## FuseSoC follow-up

Best switched to Groq after a Gemini 503. Groq rejected a `bash` call without a `command` before tool dispatch. The [benchmark notes](BENCHMARK_NOTES.md) link the recorded run and describe the later regression-tested recovery.
