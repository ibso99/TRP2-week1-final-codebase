# Copperroute design

## Decisions and context

Two local engines implement `suggest(features, policy)` as synchronous functions that return a model, effort, confidence and reason. The rules engine recommends a frontier model for initial parent diagnosis and the economy model for routine work. The score engine combines workload size and run signals. Confidence values express engine preferences and have no empirical calibration.

The parent runs in a normal Pi session. At `turn_start`, the extension prices both options and checkpoints the plan before calling `pi.setModel()` and `pi.setThinkingLevel()`. The provider-request hook observes encoded item counts without changing the request. Pi projects tools and removes incompatible thinking blocks. The trace records thinking-block counts by source model and, for recognized payloads, encoded thinking and tool-call counts. Pi replaces old history with a summary during compaction. Copperroute increments the cache epoch after compaction or branch changes, and flags an epoch change during a call.

Pi classifies transient provider errors and schedules its own retries. Copperroute resets the clean-turn streak on a failed turn and can change models when the retry starts. One explicit provider failover is allowed per task, subject to the same sensitive path, shell, escalation and budget rules. The trace records the reason as `provider_failover`. Parent model switches count attempted dispatches, including a failed request followed by a retry on a different model.

The router checks the source model of tool calls made since the latest user message. Google Gemini 3 and later require native thought signatures for tool calls within that turn. With foreign tool history, an elective switch to Gemini is deferred. A required incompatible route stops before dispatch and gives the user a way to continue in a new turn. [Google thought signature validation](https://aistudio.google.com/docs/thought-signatures?generate-content=true#function-calling)

The `route_subtask` tool sends an objective, target paths, evidence and deliverable to one separate Pi model-registry call. Its only context is the written spec plus a short tool-free system prompt. It has no parent history and no tools. The parent gets the resulting text, and the child’s usage counts against the same task budget.

## Cost estimate and trace

Prompt size comes from a byte-based estimate and Pi’s context usage. For an unchanged prompt and tool list, an unchanged model and effort, and an unexpired cache, the estimator treats up to the last reported cache read plus write tokens as reusable. A new model starts cold. The estimate weights uncached input, cache reads, cache writes and forecast output by the model’s configured rates. In the Gemini/Groq policy, misses use the ordinary input rate and the estimated cache windows are five minutes for Gemini and two hours for Groq. Subtask estimates assume a cold, single-use context.

Reports use Pi’s normalized provider token counts and catalog-derived costs. Parent decisions split the forecast error into input and output cost and report token differences. Where Pi exposes transport responses, traces record HTTP status. Failure summaries store a category without the original error body. A pending journal preserves planned decisions if Pi stops abruptly. At task settlement, each JSONL decision records the effective model, effort, usage and Pi’s outcome. The Harbor report adds the independent verifier outcome. The receipt's pinned estimate reprices observed parent calls using A's model and observed output length. The independent A run can take a different path.

## Platform check

The [standard smoke trace](verification/pi-smoke.json) shows Pi 1.9.0 applying the economy model and low effort on the third call. Pi's pinned transformer removes two frontier thinking blocks and preserves the two prior tool calls in the scripted payload. The child request sees a fresh spec and zero tools. A later economy write to `auth/` is blocked and the next call uses the frontier. The [repeat-edit smoke](verification/pi-repeated-edits.json) checks that two successive writes to one file cause high effort on the third call.

The [historical live Harbor pilot](verification/harbor-pilot.json) used Harbor 0.28.0 and the Gemini/Groq policy. Best's third call priced staying at $0.01192 and switching at $0.00149. Reported Groq usage priced to $0.00064. All four forecasts assumed 1,200 output tokens and the call reported 246, which explains part of the cost error. The pilot reported zero cache reads and exercised a cold switch.
