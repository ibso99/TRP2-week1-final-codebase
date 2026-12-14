# Claims

| Claim | Confidence | Evidence |
|---|---|---|
| Pi 1.9.0 applies a mid-run model and effort selection on the next provider call. | High for the two scripted models | `verification/pi-smoke.json`, parent decisions 2 and 3 |
| Harbor 0.28.0 loaded Copperroute in all three modes. Best switched from Gemini to Groq on call three. | High for the one historical pilot | [Live pilot](verification/harbor-pilot.json), plugin-load records and Best's third decision |
| Two successful writes to one file trigger high effort on the following parent call in 0.1.3. | High for the scripted Pi regression test | [Repeat-edit smoke](verification/pi-repeated-edits.json), parent decisions 2 and 3 |
| Pi's pinned message transformer drops foreign thinking and retains tool calls at the tested switch. | High for the scripted transcript and pinned transformer | [Standard smoke](verification/pi-smoke.json), third parent decision's context counters |
| Cheap-tier direct writes to a protected path are blocked and the next call uses the frontier model. | High for the tested path | `tests/pi-smoke.mjs` and its trace |
| A delegated analysis receives a fresh spec and its usage appears in the receipt. | High for the local test | `tests/mock-provider.mjs` and the subtask record in the smoke trace |
| A scripted 503 breaks the clean-turn streak and Pi’s next retry can switch providers. | High for the local test | `verification/pi-provider-failover.json` |
| The router stops before dispatch when a blocked shell request leaves foreign tool history that the required Gemini route cannot replay. | High for the scripted Pi test | `verification/pi-gemini-tool-history.json` |
| A longer warm prefix can make the frontier call cheaper than switching. | High for the stated forecast inputs | `tests/router.test.mjs` and `policy.json` |
| Harbor 0.28.0 resolves the adapter, model and exact task filter. | High for configuration resolution | `verification/harbor-config.json` |

The historical pilot supports integration and a cold switch. Its reference costs use catalog rates and its verifier measures one local task. The [held-out results](RESULTS.md) give observed pass counts and forecast errors for these runs. Actual paid spend and general savings remain unverified.
