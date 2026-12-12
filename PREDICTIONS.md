# Week 1 failure predictions

Status: proposed probabilities for review before the interim commit. They refer to actual CopperRoute runs after the interim, not injected Sim Hours faults. Freeze this file when committing the interim and evaluate it against FAILURES.md; do not revise predictions after seeing outcomes.

| Scenario | Probability | Definition of occurrence in my own runs | Reason |
|---|---:|---|---|
| cr01-policy-floor | 0.20 | At least one protected review/plan task is dispatched below its configured model floor because a missing or mismatched policy field was interpreted as a cheaper tier. | The plugin separates advice from policy and is designed to validate the policy contract and fail closed. However, the complete integration has not yet been tested; a missing or renamed field may bypass enforcement if parsing is too permissive. [SW01, O1] |
| cr02-provider-throttle | 0.30 | At least one run encounters confirmed provider request-rate rejection caused by concurrent Pi processes collectively exceeding their shared provider allowance. | Concurrent sub-task execution and one account-level budget create an aggregation risk. A shared limiter is planned, and we have not stress-tested several real runners together. The observed OpenAI HTTP 429 was credit_balance_exhausted, not a rate-limit rejection and does not count. [SW01, SW02, O2] |
| cr03-usage-format | 0.40 | At least one provider usage response has missing or incompatible cached-token metadata that CopperRoute incorrectly interprets as zero (rather than unknown or a correctly normalized value), affecting its cost/route estimate. | All three successful Gemini probe responses lacked a reported cache count in our normalized output. The probe retained null, but the production router's normalization and model-switch cost logic remain untested. [SW02, SW03, O2] |

Probabilities are subjective engineering judgments, not measurements. Count each defined event at most once (1 if observed, 0 if not observed in the actual evaluation runs); disclose exposure, missing evidence and untestable paths. Preserve the observation window and raw traces. A credit exhaustion error is distinct from a confirmed request-rate error, and a missing cache counter does not establish a cache miss.

Brier score for the three committed predictions is the mean of (p - outcome)^2, using the outcome definitions above. Lower is better.
