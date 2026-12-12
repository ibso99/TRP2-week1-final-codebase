# Routing policy

The loaded JSON policy supplies the version, model IDs, rates and thresholds. Pi uses `policy.json` by default and reads the path in `COPPERROUTE_POLICY` when set. Both engines make suggestions under the same rules.

| Decision | Rule |
|---|---|
| Allowed models | The policy’s `baseline` is the frontier model and its `economy` is the cheaper model. The Gemini/Groq policy uses Gemini 4 Hydrogen and GPT-OSS 120B via Groq. The OpenAI/Groq policy uses GPT-6.2 Sol as its frontier. The frontier starts at medium effort and can rise to high. The economy tier starts at low and can rise to medium. |
| Sensitive work | Work that mentions or targets a path segment named `payments` or `auth` runs on the frontier model at medium effort or above. The first protected tool request from a lower tier is blocked. The floor then applies to subsequent calls in that task. |
| Tools with broad access | Shell and unrecognized tool calls run at the frontier tier. Built-in file tools on the economy tier may use paths inside the checkout, subject to the sensitive path floor. |
| When to step up | A failed command, failed test or second successful edit to the same file raises the next parent call to the frontier model at high effort. |
| When to step down | Wait for two clean turns before lowering a model or effort. Failed or aborted turns reset the streak. Wait at least two completed turns after an observed model switch before making another elective model switch. |
| When to stay | Keep the current model if its prefix is warm and an economy switch would cost more for the next call. Required escalations take precedence. After a call above the 20-second latency target, an elective upgrade from the economy model waits when the frontier model is expected to be slower. |
| Provider failure | On Pi’s next retry after a transient provider error, allow one switch per task to the other model. Sensitive paths, shell access, required step-ups and the task ceiling still apply. A failed call can also end a task if Pi does not schedule another retry. |
| Gemini tool history | Gemini 3 and newer require signatures for current-turn tool calls. If another model made a tool call since the most recent user message, keep the current model for an elective switch. If a floor requires the incompatible Gemini route, stop and ask the user to send a new message. |
| Task ceiling | Stop dispatch when recorded spend plus the projected cost of the next call exceeds USD 8. The calculation uses a forecast of 1,200 output tokens for a parent call. Live calls can exceed the forecast. |
| Subtasks | Permit up to three fresh analysis calls per task with a 12,000-character written spec and a 1,600-token output setting. The policy applies the same sensitive path floor and spend check. |

The policy prices calls using standard rates per million tokens. Provider-reported token counts and catalog rates determine the estimated costs in the receipt. Use provider billing records to account for credits or free-tier usage.

[Gemini pricing](https://aistudio.google.com/docs/pricing) · [Groq GPT-OSS 120B pricing](https://console.groq.com/docs/model/openai/gpt-oss-120b) · [OpenAI GPT-6.2 Sol pricing](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
