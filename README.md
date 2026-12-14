# Copperroute

Copperroute selects the model and reasoning effort for each Pi call. It can also route a bounded analysis subtask in a fresh context. It records the policy rule, expected cost and provider usage behind each decision.

The saved [Harbor pilot](verification/harbor-pilot.json) confirms that Pi loaded Copperroute in A, B and Best. Each configuration passed the same local verifier. Best switched from Gemini to Groq on its third model call. The [held-out results](RESULTS.md) and [benchmark notes](BENCHMARK_NOTES.md) record the Flash-Lite/Groq comparison and the earlier Hydrogen/Groq run.

## Project contributions

Copperroute was developed for the TRP2 Routed Harness challenge with AI-assisted development. The project work includes the Pi extension, the two routing engines, policy enforcement, the cache-aware cost estimator, decision traces, and the Harbor evaluation and reporting code.

| Part | Copperroute contribution | Upstream dependency |
|---|---|---|
| Routing | [Extension](extension.mjs) and [routing modules](src), including model and effort selection, policy checks, and trace receipts | Pi supplies the agent loop, extension events, tool validation, model calls, and context management. |
| Evaluation | [Copperroute adapter](eval/harbor_adapter.py), [runner](eval/run.py), and [report generator](eval/report.py) | The adapter subclasses Harbor's Pi agent and uses Harbor's installation, CLI execution, and trajectory parser. Harbor runs the benchmark's independent verifier. |
| Verification | [Router tests](tests/router.test.mjs), [scripted Pi tests](tests/pi-smoke.mjs), and [pilot evidence](verification/harbor-pilot.json) | Tests run on Node and the pinned Pi version. The scripted providers use synthetic usage. |

## Versions and installation

Pi is pinned to `@earendil-works/pi-coding-agent@1.9.0`. The benchmark uses Harbor `0.28.0` and `eval.harbor_adapter:CopperroutePi`.

Install Pi and package the extension in a container from this checkout.

```sh
docker build -t copperroute .
```

Run Pi with only the project mounted. Supply dedicated provider keys as environment variables.

```sh
docker run --rm -it -e ANTHROPIC_API_KEY -e OPENAI_API_KEY \
  -v "$PWD:/work" copperroute --provider anthropic --model claude-opus-5-5
```

Use `/route` to see recent decisions or `/route-off` to select and pin the baseline model. The default local log directory is `.copperroute/`. Set `COPPERROUTE_ENGINE=score` to use the second decision engine with the same policy. Set `COPPERROUTE_POLICY` to load a different policy.

To use the Gemini/Groq policy, put `policy-free-tier.json` in this directory and set `GEMINI_API_KEY` and `GROQ_API_KEY` in a local `.env` file.

```sh
docker run --rm -it --env-file ./.env \
  -e COPPERROUTE_POLICY=/work/policy-free-tier.json \
  -v "$PWD:/work" copperroute --provider google --model gemini-4-hydrogen
```

For a file-reading test, append `--tools read` to limit the agent to Pi’s read tool.

An [OpenAI/Groq policy](policy-openai-groq.json) is available for interactive Pi. Its baseline is `openai/gpt-6.2-sol`. The following command uses API keys from your environment file. For an interactive ChatGPT subscription, use `/login` in Pi. Harbor's runner requires provider API keys.

```sh
docker run --rm -it --env-file ./.env \
  -e COPPERROUTE_POLICY=/work/policy-openai-groq.json \
  -v "$PWD:/work" copperroute --provider openai --model gpt-6.2-sol
```

### OpenAI subscription routing test

The [OpenAI/Groq policy](policy-openai-groq.json) was tested in interactive Pi 1.9.0. OpenAI calls used a ChatGPT subscription through Pi's `/login`, and Groq calls used a Groq API key.

1. **Groq → Sol.** With Groq GPT-OSS 120B selected, send \`This task is about the auth area. Reply only with ROUTING_OK. Use no tools.\` Run \`/route\` separately. The trace showed GPT-6.2 Sol at medium effort under the sensitive-path rule. Pi's footer showed \`(sub)\`.
2. **Sol → Groq.** In a new task, ask Pi to read the first six lines of \`package.json\`, \`Dockerfile\`, and \`README.md\` in order, one read call at a time, then give a one-sentence summary. The trace showed Sol for the first two reads and Groq for the third read and final response. Copperroute stepped down after two clean turns.

These checks verified both switch directions in interactive Pi. The Harbor runner requires provider API keys. The [published held-out comparison](RESULTS.md) used Flash-Lite and Groq.


## Verification

```sh
npm ci --ignore-scripts
npm test
bash scripts/smoke-isolated.sh
bash scripts/smoke-isolated.sh --outage
bash scripts/smoke-isolated.sh --gemini-replay
bash scripts/smoke-isolated.sh --repeated-edits
```

The smoke script uses Linux `unshare` and `bwrap` to isolate Pi and remove provider credentials. The scripted traces cover ordinary routing, a 503 followed by failover, a blocked Gemini replay, and high-effort escalation after two edits to the same file. The ordinary switch also exercises Pi's pinned history transformer. Smoke usage is synthetic. The live pilot is a separate evidence file.

## Harbor evaluation

Install Harbor with `python -m pip install harbor==0.28.0` using Python 3.12 or later. Start Docker Desktop and use the same free-plan Gemini and Groq keys that passed the interactive smoke tests.

Run the short coding pilot first. It checks that Harbor starts Pi, mounts the selected policy, records provider usage and runs a verifier. Pilot outputs go in `.tuning/`.

```sh
python -m eval.run B eval/pilot/ids.md --local-dataset eval/pilot \
  --policy policy-flash-lite.json --env-file .env --tuning
```

Use `A` and `Best` in place of `B` to check all three modes. Before the graded runs, commit the [five official IDs](HELDOUT.md) and the [original predictions](PREDICTIONS.md). The benchmark pins the trainer-named SWE-rebench leaderboard dataset to Harbor revision 2, published as version 1.0.1. [Harbor dataset release](https://hub.harborframework.com/orgs/swe-rebench/datasets/swe-rebench-leaderboard/2)

```sh
(
  set -e
  for mode in A B Best; do
    python -m eval.run "$mode" HELDOUT.md \
      --dataset 'swe-rebench/swe-rebench-leaderboard@2' \
      --policy policy-flash-lite.json --engine rules --env-file .env
  done
  python -m eval.report
)
```

The command runs the five tasks in three configurations, one trial at a time. The report checks the policy hash, task digest, expected starting models, and verifier results. Keep the raw Harbor outputs in `runs/` and the generated verifier outcomes and decisions in `traces/`.

For paid runs, pass `--billing-json PATH` with a `source` description and a `configurations` object keyed by `A`, `B`, and `Best`. Each configuration contains the reconciled USD totals `cacheRead`, `uncachedInputAndWrites`, and `output`, including failed tasks. Use `--confirmed-zero-spend` only when billing records confirm zero charges for these exact runs. Without billing evidence, the paid fields stay pending. Reference costs come from usage and are shown separately.

| Configuration | Starting model | Behavior |
|---|---|---|
| A | Gemini 4 Hydrogen | Pi default reasoning effort and passive measurement |
| B | GPT-OSS 120B via Groq | Pi default reasoning effort and passive measurement |
| Best | Gemini 4 Hydrogen | The provisional `rules` engine and the full policy |

For tuning, use a separate task list and add `--tuning`. Tuning runs go under `.tuning/`. To compare engines across independent tuning jobs, preserve each existing run before starting another. Use any result-based engine choice before the held-out runs.

[Pi extension documentation](https://docs.pi.dev/latest/extensions) · [Harbor Pi adapter documentation](https://docs.harborframework.com/agents/pre-integrated-agents)
