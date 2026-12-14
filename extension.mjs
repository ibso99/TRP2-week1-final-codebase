import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai/compat"
import { Type } from "typebox"
import { countTokens, estimateCall } from "./src/economics.mjs"
import { engines } from "./src/engines.mjs"
import { failureKind, payloadContext, reportedUsage, sensitiveTarget, sensitiveText, snapshot, updateSignals } from "./src/observe.mjs"
import { decide, meetsFloor } from "./src/policy.mjs"

const modelName = model => model ? `${model.provider}/${model.id}` : null
const inputTokens = usage => usage.input + usage.cacheRead + usage.cacheWrite
const specSchema = Type.Object({
  objective: Type.String({ minLength: 1 }),
  paths: Type.Array(Type.String(), { minItems: 1 }),
  evidence: Type.String({ minLength: 1 }),
  deliverable: Type.String({ minLength: 1 }),
})

function allowNullReadRange(payload) {
  if (!Array.isArray(payload?.tools)) return payload
  const index = payload.tools.findIndex(tool => tool.type === "function" && tool.function?.name === "read")
  if (index < 0) return payload
  const read = payload.tools[index]
  const parameters = read.function.parameters
  const properties = { ...parameters?.properties }
  let changed = false
  for (const field of ["offset", "limit"]) {
    if (properties[field]?.type === "number" && !parameters.required?.includes(field)) {
      properties[field] = { ...properties[field], type: ["number", "null"] }
      changed = true
    }
  }
  if (!changed) return payload
  const tools = [...payload.tools]
  tools[index] = { ...read, function: { ...read.function, parameters: { ...parameters, properties } } }
  return { ...payload, tools }
}

export default function copperroute(pi) {
  const policyText = readFileSync(process.env.COPPERROUTE_POLICY ?? new URL("./policy.json", import.meta.url), "utf8")
  const policy = JSON.parse(policyText)
  const policyHash = createHash("sha256").update(policyText).digest("hex")
  const mode = process.env.COPPERROUTE_MODE ?? "Best"
  const engine = process.env.COPPERROUTE_ENGINE ?? "rules"
  const directory = resolve(process.env.COPPERROUTE_LOG_DIR ?? ".copperroute")
  if (!["A", "B", "Best"].includes(mode) || !Object.hasOwn(engines, engine)) throw new Error("Invalid Copperroute mode or engine")
  if (!policy.models[policy.baseline] || !policy.models[policy.economy]) throw new Error("Policy requires both routing models")

  let task
  let recent = []
  let cache = null
  let baselineCache = null
  let epoch = 0
  let tracingReady = false
  let enabled = mode === "Best"
  let baselineDefaultEffort
  let compactionStart
  let announce = () => {}

  const record = (file, item) => appendFileSync(resolve(directory, file), JSON.stringify(item) + "\n", { mode: 0o600 })
  const system = item => record("events.jsonl", { timestamp: Date.now(), mode, ...item })
  const pendingPath = () => resolve(directory, `${task.id}.pending.json`)
  function checkpoint() {
    writeFileSync(pendingPath() + ".tmp", JSON.stringify(task.rows) + "\n", { mode: 0o600 })
    renameSync(pendingPath() + ".tmp", pendingPath())
  }

  function start(ctx, prompt = "") {
    task = {
      id: randomUUID(), started: Date.now(), cwd: ctx.cwd, initialModel: modelName(ctx.model),
      promptCharacters: prompt.length, sensitive: sensitiveText(prompt, policy.sensitivePaths),
      shellRequired: false, failedCommands: 0, failedTests: 0, repeatedEdits: 0,
      repeatedEditThreshold: policy.repeatedEditsToEscalate, cleanTurns: 0, sinceSwitch: Infinity,
      turns: 0, extraTokens: countTokens(prompt), childCalls: 0, spent: 0, baselineUsd: 0,
      rows: [], usage: [], current: null, results: [], edits: new Map(), error: null, lastLatencyMs: null,
      lastAttemptedModel: null, switches: 0, retryableModel: null, failoverUsed: false,
      rejectedShellTool: null, shellSchemaRetryUsed: false,
      newUserPrompt: false,
    }
    baselineCache = null
  }

  function makeEstimate(ctxEstimate, now, phase) {
    return (model, effort, assumedCache = phase === "parent" ? cache : null) => estimateCall({
      model, effort, prices: phase === "subtask" ? { ...policy.models[model], cacheWrite: null } : policy.models[model], tokens: ctxEstimate.tokens, warm: assumedCache,
      epoch, basis: ctxEstimate.basis, now, coldReason: phase === "subtask" ? "fresh_subtask" : undefined,
      outputTokens: phase === "subtask" ? policy.subtask.maxOutputTokens : policy.forecastOutputTokens,
    })
  }

  function plan(phase, context, sensitive, active, now) {
    const estimate = makeEstimate(context, now, phase)
    const features = {
      phase, turn: task.turns, taskCharacters: phase === "parent" ? task.promptCharacters : context.tokens * 4,
      prefixTokens: context.tokens, sensitive, shellRequired: phase === "parent" && task.shellRequired,
      failedCommands: phase === "parent" ? task.failedCommands : 0,
      failedTests: phase === "parent" ? task.failedTests : 0,
      repeatedEdits: phase === "parent" ? task.repeatedEdits : 0,
      cleanTurns: task.cleanTurns, sinceSwitch: Number.isFinite(task.sinceSwitch) ? task.sinceSwitch : null,
      lastLatencyMs: task.lastLatencyMs,
      retryableModel: phase === "parent" && !task.failoverUsed ? task.retryableModel : null,
      toolCallModels: phase === "parent" ? context.toolCallModels : [],
    }
    const advice = engines[engine](features, policy)
    const decision = decide({ policy, features: { ...features, sinceSwitch: task.sinceSwitch }, active,
      advice, estimate, spent: task.spent })
    const row = {
      id: `${task.id}:${task.rows.length + 1}`, taskId: task.id, phase, mode, timestamp: now,
      policyVersion: policy.version, policyHash, engine, features, advice, active, decision,
      context: phase === "parent" ? "Pi-managed session history" : "written spec in a fresh, tool-free context",
      switchContextLoss: phase === "parent" && active?.model !== decision.model
        ? "Pi projects prior tools for destination provider and omits incompatible thinking blocks" : null,
      contextObservation: phase === "parent" ? {
        cacheEpoch: epoch, compacted: context.compacted,
        priorThinkingByModel: context.thinkingByModel,
      } : null,
      effectiveModel: null, effectiveEffort: null, actual: null, requestAttempts: 0, callOutcome: "planned",
    }
    if (phase === "parent") {
      const effort = baselineDefaultEffort ?? policy.models[policy.baseline].effort
      row.pinnedEstimate = estimate(policy.baseline, effort, baselineCache)
    }
    task.rows.push(row)
    checkpoint()
    return row
  }

  function usage(message, phase, elapsedMs, row = null) {
    const model = phase === "compaction" ? message.routeModel : modelName({ provider: message.provider, id: message.model })
    const report = reportedUsage(message, policy.models[model])
    const failure = message.stopReason === "error" ? failureKind(message.errorMessage) : null
    const event = { type: "usage", taskId: task.id, mode, phase, decisionId: row?.id ?? null,
      model, elapsedMs, stopReason: message.stopReason ?? null, failure, usage: report }
    if (row) row.actual = event
    if (report) task.spent += report.usd?.total ?? 0
    task.usage.push(event)
    system(event)
    return report
  }

  function complete(outcome) {
    if (!task) return
    const finalOutcome = task.error ?? outcome
    if (task.rows.length) {
      const rows = task.rows.map(row => ({ ...row, taskOutcome: finalOutcome }))
      appendFileSync(resolve(directory, "decisions.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n", { mode: 0o600 })
      rmSync(pendingPath(), { force: true })
      recent = rows.slice(-6)
    }
    const totals = task.usage.reduce((total, event) => {
      if (event.model && event.phase !== "compaction") total.modelMix[event.model] = (total.modelMix[event.model] ?? 0) + 1
      if (!event.usage) total.callsWithMissingUsage += 1
      else {
        total.cachedInputTokens += event.usage.cacheRead
        total.inputTokens += inputTokens(event.usage)
      }
      return total
    }, { modelMix: {}, cachedInputTokens: 0, inputTokens: 0, callsWithMissingUsage: 0 })
    const receipt = {
      taskId: task.id, mode, outcome: finalOutcome, ...totals, modelSwitches: task.switches,
      usd: task.spent, elapsedMs: Date.now() - task.started,
      cacheHitRate: totals.inputTokens ? totals.cachedInputTokens / totals.inputTokens : null,
      pinnedEstimateUsd: mode === "Best" ? task.baselineUsd : null,
      pinnedEstimateScope: "Observed parent calls repriced on baseline model. Child and compaction calls excluded.",
    }
    record("receipts.jsonl", receipt)
    if (mode === "Best") {
      const hit = receipt.cacheHitRate === null ? "unknown" : `${(100 * receipt.cacheHitRate).toFixed(1)}%`
      const models = Object.entries(receipt.modelMix).map(([model, calls]) => `${model} (${calls})`).join(", ") || "none"
      announce(`Copperroute · ${finalOutcome}\nModels ${models}\nEstimated cost from reported usage $${receipt.usd.toFixed(4)} · cache hit rate ${hit} · pinned estimate $${task.baselineUsd.toFixed(4)}`)
    }
    task = null
  }

  async function pin(ctx, name, effort) {
    const [provider, ...id] = name.split("/")
    const model = ctx.modelRegistry.find(provider, id.join("/"))
    if (!model) throw new Error(`Configured Pi model is unavailable: ${name}`)
    if (modelName(ctx.model) !== name && !await pi.setModel(model)) throw new Error(`Cannot select ${name}`)
    if (effort) {
      pi.setThinkingLevel(effort)
      if (pi.getThinkingLevel() !== effort) throw new Error(`Pi rejected effort ${effort} for ${name}`)
    }
    return model
  }

  pi.on("session_start", (_event, ctx) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    tracingReady = true
    if (modelName(ctx.model) === policy.baseline) baselineDefaultEffort = pi.getThinkingLevel()
    announce = message => {
      if (ctx.hasUI) ctx.ui.notify(message, "info")
    }
    system({ type: "plugin_loaded", version: "0.1.3", policyVersion: policy.version, policyHash, engine, initialModel: modelName(ctx.model) })
  })

  pi.on("before_agent_start", (event, ctx) => {
    if (task) complete("interrupted")
    start(ctx, event.messageType === "user" ? event.prompt : "")
    task.newUserPrompt = event.messageType === "user"
  })

  pi.on("turn_start", async (_event, ctx) => {
    if (!tracingReady) return
    if (!task) start(ctx)
    const now = Date.now()
    const active = { model: modelName(ctx.model), effort: pi.getThinkingLevel() }
    const context = snapshot(ctx, pi.getActiveTools(), task.extraTokens)
    // Pi records the new user message after the first turn_start.
    if (task.newUserPrompt) context.toolCallModels = []
    task.newUserPrompt = false
    task.extraTokens = 0
    const turn = { plannedAt: now, requestAt: null, attempts: 0, context, row: null, epoch }
    task.current = turn
    task.results = []
    if (!enabled) return
    const row = plan("parent", context, task.sensitive, active, now)
    turn.row = row
    if (row.decision.stop) {
      const blockedByHistory = row.decision.rule === "tool_history_blocked"
      row.callOutcome = blockedByHistory ? "blocked_by_tool_history" : "blocked_by_budget"
      task.error = blockedByHistory ? "tool_history_stop" : "budget_stop"
      if (blockedByHistory) {
        announce("Gemini cannot replay another model’s tool call from this turn. Send a new message to continue.")
      }
      checkpoint()
      ctx.abort()
      return
    }
    try {
      await pin(ctx, row.decision.model, row.decision.effort)
      row.callOutcome = "selected"
      if (row.decision.rule === "provider_failover") task.failoverUsed = true
    } catch {
      row.callOutcome = "model_or_effort_unavailable"
      task.error = "routing_error"
      ctx.abort()
    }
    checkpoint()
  })

  pi.on("before_provider_request", (event, ctx) => {
    // Pi already treats null as omitted for these optional arguments.
    const payload = ctx.model?.provider === "groq" ? allowNullReadRange(event.payload) : event.payload
    if (task?.current && compactionStart === undefined) {
      const turn = task.current
      turn.requestAt ??= Date.now()
      turn.attempts += 1
      if (turn.row) {
        turn.row.requestAttempts = turn.attempts
        turn.row.encodedPayloadTokensApprox = countTokens(payload)
        turn.row.contextObservation.encoded = payloadContext(payload)
      }
    }
    if (payload !== event.payload) return payload
  })

  pi.on("after_provider_response", event => {
    const turn = task?.current
    if (!turn || compactionStart !== undefined || !Number.isInteger(event.status)) return
    const row = turn.row
    if (row) (row.httpStatuses ??= []).push(event.status)
    if (event.status >= 400) system({ type: "provider_http_error", taskId: task.id, decisionId: row?.id ?? null, status: event.status })
  })

  function blockTool(tool, rule, reason) {
    system({ type: "tool_blocked", taskId: task.id, decisionId: task.current?.row?.id ?? null, tool, rule })
    return { block: true, reason }
  }

  pi.on("tool_call", (event, ctx) => {
    if (!enabled || !task) return
    const name = event.toolName
    const floorMet = meetsFloor(modelName(ctx.model), pi.getThinkingLevel(), policy)
    if (["read", "edit", "write", "grep", "find", "ls"].includes(name)) {
      if (!sensitiveTarget(event.input.path, ctx.cwd, policy.sensitivePaths)) return
      task.sensitive = true
      if (!floorMet) return blockTool(name, "sensitive_path_floor", "Sensitive or unscoped path requires the frontier model. Retry on the next turn.")
    } else if (["bash", "powershell"].includes(name)) {
      if (sensitiveText(event.input.command, policy.sensitivePaths)) task.sensitive = true
      if (!floorMet) {
        task.shellRequired = true
        return blockTool(name, "shell_floor", "Shell commands require the frontier model. Retry on the next turn.")
      }
    } else if (name !== "route_subtask" && !floorMet) {
      task.shellRequired = true
      return blockTool(name, "shell_floor", "This tool requires the frontier model. Retry on the next turn.")
    }
  })

  pi.on("tool_result", event => {
    if (task && !event.parentToolCallId) task.results.push(event)
  })

  pi.on("turn_end", (event, ctx) => {
    if (!task?.current || event.message.role !== "assistant") return
    const turn = task.current
    const message = event.message
    const model = modelName({ provider: message.provider, id: message.model })
    const row = turn.row
    const elapsed = turn.requestAt === null ? null : Math.max(0, (turn.messageEndedAt ?? Date.now()) - turn.requestAt)
    const report = turn.requestAt === null && message.usage?.totalTokens === 0 ? null : usage(message, "parent", elapsed, row)
    if (turn.requestAt !== null || report) {
      if (task.lastAttemptedModel && model !== task.lastAttemptedModel) {
        task.switches += 1
        task.sinceSwitch = 0
      } else if (event.outcome === "completed") {
        task.sinceSwitch += 1
      }
      task.lastAttemptedModel = model
    }
    if (row) {
      row.effectiveModel = turn.requestAt !== null ? model : null
      row.effectiveEffort = turn.requestAt !== null ? turn.effort ?? null : null
      if (turn.requestAt !== null || row.callOutcome === "selected") row.callOutcome = message.stopReason ?? event.outcome
      if (turn.epoch !== epoch) row.cacheChangedAfterDecision = true
      if (report?.usd) {
        row.estimateDelta = {
          inputTokens: inputTokens(report) - row.decision.selected.prefixTokens,
          cacheReadTokens: report.cacheRead - row.decision.selected.usage.cacheRead,
          cacheWriteTokens: report.cacheWrite - row.decision.selected.usage.cacheWrite,
          outputTokens: report.output - row.decision.selected.usage.output,
          inputUsd: report.usd.total - report.usd.output
            - (row.decision.selected.usd.total - row.decision.selected.usd.output),
          outputUsd: report.usd.output - row.decision.selected.usd.output,
          usd: report.usd.total - row.decision.selected.usd.total,
        }
      }
      if (report && row.pinnedEstimate) {
        const estimate = row.pinnedEstimate
        task.baselineUsd += estimate.usd.total
          + (report.output - estimate.usage.output) * estimate.outputUsdPerMillion / 1e6
        baselineCache = { model: policy.baseline, effort: estimate.effort, at: turn.messageEndedAt ?? Date.now(), epoch,
          tokens: estimate.prefixTokens, basis: turn.context.basis }
      }
    }
    if (report) {
      cache = { model, effort: turn.effort, at: turn.messageEndedAt ?? Date.now(), epoch,
        tokens: report.cacheRead + report.cacheWrite, basis: turn.context.basis }
      task.lastLatencyMs = elapsed
    } else if (turn.requestAt !== null) {
      cache = null
    }
    if (event.outcome === "error") task.error = task.error ?? "provider_error"
    else if (event.outcome === "completed" && task.error === "provider_error") task.error = null
    if (event.outcome === "completed" && row?.features.shellRequired) task.shellRequired = false
    task.retryableModel = event.outcome === "error" && !isContextOverflow(message, ctx.model?.contextWindow ?? 0)
      && isRetryableAssistantError(message) ? model : null
    task.rejectedShellTool = enabled && !task.shellSchemaRetryUsed && event.outcome === "error"
      && model === policy.economy && message.provider === "groq"
      ? /parameters for tool (bash|powershell) did not match schema: errors: \[missing properties: ['"]command['"]\]/i
        .exec(message.errorMessage ?? "")?.[1] ?? null
      : null
    updateSignals(task, task.results, event.outcome)
    if (row) row.observedSignals = { cleanTurns: task.cleanTurns, failedCommands: task.failedCommands,
      failedTests: task.failedTests, repeatedEdits: task.repeatedEdits }
    task.extraTokens = countTokens(event.toolResults.map(result => result.content))
    task.turns += 1
    task.current = null
    if (row) checkpoint()
  })

  pi.on("message_end", (event, ctx) => {
    if (task?.current && event.message.role === "assistant") {
      task.current.messageEndedAt = Date.now()
      task.current.effort = ctx.thinkingLevel ?? pi.getThinkingLevel()
    }
  })

  pi.on("agent_before_settle", event => {
    const tool = task?.rejectedShellTool
    if (!enabled || !tool || event.outcome !== "error") return
    task.rejectedShellTool = null
    task.shellSchemaRetryUsed = true
    task.shellRequired = true
    system({ type: "shell_schema_retry", taskId: task.id, decisionId: task.rows.at(-1)?.id ?? null, tool })
    return {
      entries: [...event.entries, {
        type: "custom_message", customType: "copperroute-shell-retry", display: false,
        content: "The shell tool rejected the previous call because it was missing the command argument. Continue the original task and provide the command argument if a shell call is needed.",
      }],
      continue: true,
    }
  })

  pi.on("agent_settled", event => complete(event.aborted ? "aborted" : "agent_finished"))
  pi.on("session_shutdown", () => complete("session_shutdown"))

  function resetCache(reason) {
    epoch += 1
    system({ type: "cache_reset", reason, epoch })
  }
  pi.on("session_tree", () => resetCache("branch_changed"))
  pi.on("session_before_compact", () => { compactionStart = Date.now() })
  pi.on("session_compact_failed", () => { compactionStart = undefined })
  pi.on("session_compact", (event, ctx) => {
    if (task && event.compactionEntry.usage) {
      usage({ usage: event.compactionEntry.usage, routeModel: modelName(ctx.model), stopReason: "stop" },
        "compaction", compactionStart === undefined ? null : Date.now() - compactionStart)
    }
    compactionStart = undefined
    resetCache(event.reason)
  })
  pi.on("cache_warming_decision", () => ({ action: "stop" }))

  pi.registerCommand("route", {
    description: "Explain the latest routing decisions",
    handler: async (_args, ctx) => {
      const rows = task?.rows.slice(-6) ?? recent
      const explanation = {
        sensitive_path_floor: "The work touches a sensitive or unscoped path.",
        shell_floor: "Shell or another unrestricted tool needs the frontier model.",
        run_signal_step_up: "A failed command, failed test, or repeated edit called for a stronger model.",
        provider_failover: "The previous provider returned a retryable error, so Pi retried on the other model.",
        tool_history_guard: "Staying on the current model because Gemini cannot replay the other model’s tool calls in this turn.",
        tool_history_blocked: "The required Gemini model cannot replay this turn’s tool calls. Send a new message to continue.",
        wait_for_clean_turns: `Waiting for ${policy.stepDownAfterCleanTurns} clean turns before stepping down.`,
        switch_cooldown: "Waiting before changing providers again.",
        keep_warm_cache: "Staying was cheaper because its prompt cache was still warm.",
        latency_target: "Keeping the faster model after a slow call.",
        model_allowlist: "The suggested model was outside the allowlist.",
        engine_advice: "The model and effort matched the engine’s advice and the policy.",
        task_cost_ceiling: "The next call would put the task above its estimated cost ceiling.",
      }
      const lines = rows.map(({ decision: d, callOutcome, effectiveModel, actual }) => {
        const stay = d.stay ? ` Estimated stay $${d.stay.usd.total.toFixed(4)}.` : ""
        const measured = actual?.usage?.usd ? ` Usage-priced $${actual.usage.usd.total.toFixed(4)}.` : ""
        const failure = actual?.failure ? ` Failure: ${actual.failure}.` : ""
        return `${effectiveModel ?? d.model} at ${d.effort} effort (${callOutcome}). ${explanation[d.rule]}${stay} Estimated change $${d.switch.usd.total.toFixed(4)}.${measured}${failure}`
      })
      ctx.ui.notify([enabled ? "Routing is on." : "Routing is off.", ...lines].join("\n"), "info")
    },
  })

  pi.registerCommand("route-off", {
    description: "Turn routing off and pin the baseline model",
    handler: async (_args, ctx) => {
      await ctx.waitForIdle()
      await pin(ctx, policy.baseline, baselineDefaultEffort ?? policy.models[policy.baseline].effort)
      enabled = false
      system({ type: "routing_disabled", model: policy.baseline })
      ctx.ui.notify(`Routing is off. Pi is pinned to ${policy.baseline}.`, "info")
    },
  })

  if (mode !== "Best") return
  pi.registerTool({
    name: "route_subtask", label: "Route subtask",
    description: "Ask a fresh, read-only model for a bounded analysis. Include all relevant evidence in the written spec.",
    parameters: specSchema, executionMode: "sequential",
    async execute(_id, spec, signal, _update, ctx) {
      const reply = text => ({ content: [{ type: "text", text }], details: {} })
      if (!enabled || !task) return reply("Subtask routing is off.")
      const written = JSON.stringify(spec)
      if (written.length > policy.subtask.maxSpecCharacters || task.childCalls >= policy.subtask.maxCallsPerTask) {
        return reply("Subtask exceeds the per-spec or per-task limit.")
      }
      const sensitive = task.sensitive || spec.paths.some(path => sensitiveTarget(path, ctx.cwd, policy.sensitivePaths))
        || sensitiveText(written, policy.sensitivePaths)
      const instructions = "Analyze the written spec. Use the supplied evidence only. Give findings and uncertainties. You have no tools."
      const context = { tokens: countTokens(instructions) + countTokens(written) + 24, basis: "fresh_spec" }
      const row = plan("subtask", context, sensitive, null, Date.now())
      if (row.decision.stop) {
        row.callOutcome = "blocked_by_budget"
        checkpoint()
        return reply("Subtask exceeds the remaining estimated task budget.")
      }
      const [provider, ...id] = row.decision.model.split("/")
      const model = ctx.modelRegistry.find(provider, id.join("/"))
      if (!model) {
        row.callOutcome = "model_unavailable"
        checkpoint()
        return reply("Configured subtask model is unavailable.")
      }
      task.childCalls += 1
      const started = Date.now()
      try {
        const response = await ctx.modelRegistry.streamSimple(model, {
          systemPrompt: instructions,
          messages: [{ role: "user", content: written, timestamp: started }],
        }, {
          signal, reasoning: row.decision.effort, maxTokens: policy.subtask.maxOutputTokens,
          cacheRetention: "none",
          onPayload: () => { row.requestAttempts += 1 },
        }).result()
        row.effectiveModel = modelName({ provider: response.provider, id: response.model })
        row.effectiveEffort = row.decision.effort
        row.callOutcome = response.stopReason
        const report = usage(response, "subtask", Date.now() - started, row)
        if (report) pi.appendUsage({ kind: "subagent", provider: response.provider, model: response.model,
          usage: response.usage, note: "Copperroute fresh analysis" })
        if (["error", "aborted"].includes(response.stopReason)) return reply("Subtask provider did not complete the request.")
        return reply(response.content.filter(block => block.type === "text").map(block => block.text).join("\n"))
      } catch {
        row.callOutcome = "provider_error"
        return reply("Subtask provider did not complete the request.")
      } finally {
        checkpoint()
      }
    },
  })
}
