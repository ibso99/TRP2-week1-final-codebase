# Week 1 benchmark follow-up

Both runs used the five frozen tasks in [HELDOUT.md](HELDOUT.md), Harbor 0.28.0, Pi 1.9.0, the rules engine for Best, and SWE-rebench leaderboard revision 2. Each configuration ran its five trials serially.

| Run | A · pinned Gemini | B · pinned Groq | Best · automatic routing | Evidence |
|---|---:|---:|---:|---|
| Hydrogen/Groq | 0/5 | 0/5 | 0/5 | [Report and traces](verification/hydrogen-heldout/RESULTS.md) |
| Flash-Lite/Groq with the read schema fix | 1/5 | 0/5 | 0/5 | [Report and traces](RESULTS.md) |

The Hydrogen run hit Gemini's daily free-tier allowance. In the Flash-Lite run, pinned Gemini passed FuseSoC despite a final provider error. On the same task in Best, a Gemini 503 triggered a switch to Groq. Groq rejected a `bash` call that omitted the required `command` argument. Best did not pass that task.

The [Flash-Lite pilot](verification/harbor-flash-lite-pilot.json) passed and recorded successful calls to both providers after the fix for null optional read arguments. Reference cost uses catalog rates and reported usage. Actual paid totals are pending verification. Cost per pass is undefined for configurations with zero passes.

The [original predictions](PREDICTIONS.md) were preserved. A 429 by itself does not establish overlapping Pi processes, and normalized usage alone cannot show whether the provider omitted a cache field. The three prediction outcomes require a separate audit.

## Shell recovery after the benchmark

The follow-up patch gives the frontier model one continuation after the specific Groq missing-command error, subject to the existing shell, budget, and tool-history rules. It was verified in a scripted Pi 1.9.0 regression on the Mac. The held-out scores above were recorded before this patch. Live held-out performance with the patch has not been measured.

```bash
node tests/pi-smoke.mjs --groq-shell-recovery
```
