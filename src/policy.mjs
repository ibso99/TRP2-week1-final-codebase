const effortRank = { off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 }

export function meetsFloor(model, effort, policy) {
  return model === policy.baseline && effortRank[effort] >= effortRank[policy.models[policy.baseline].effort]
}

function requiresForeignToolSignatures(model) {
  return Number(/^google\/gemini-(\d+)\b/.exec(model)?.[1]) >= 3
}

export function decide({ policy, features, advice, active, estimate, spent }) {
  const frontier = policy.baseline
  const economy = policy.economy
  const known = Object.hasOwn(policy.models, advice.model)
  const requested = known ? advice.model : frontier
  const requestedEffort = Object.hasOwn(effortRank, advice.effort) ? advice.effort : null
  const options = policy.models[requested]
  const effort = requestedEffort && effortRank[requestedEffort] >= effortRank[options.effort]
    && effortRank[requestedEffort] <= effortRank[options.escalatedEffort] ? requestedEffort : options.effort
  let model = requested
  let level = effort
  let rule = known ? "engine_advice" : "model_allowlist"
  const hold = (name) => {
    model = active.model
    level = active.effort
    rule = name
  }
  const requireFrontier = features.sensitive || features.shellRequired
  const escalation = features.failedCommands >= policy.failedCommandsToEscalate
    || features.failedTests >= policy.failedTestsToEscalate
    || features.repeatedEdits >= policy.repeatedEditsToEscalate
  if (requireFrontier || escalation) {
    model = frontier
    level = escalation ? policy.models[frontier].escalatedEffort : policy.models[frontier].effort
    rule = features.sensitive ? "sensitive_path_floor" : features.shellRequired ? "shell_floor" : "run_signal_step_up"
  } else if (features.phase === "parent" && active && policy.models[active.model]) {
    const isStepDown = active.model === frontier && model === economy
      || active.model === model && effortRank[level] < effortRank[active.effort]
    if (features.retryableModel === active.model) {
      model = active.model === frontier ? economy : frontier
      level = policy.models[model].effort
      rule = "provider_failover"
    } else if (isStepDown && features.cleanTurns < policy.stepDownAfterCleanTurns) {
      hold("wait_for_clean_turns")
    } else if (model !== active.model && features.sinceSwitch < policy.minStableTurnsAfterSwitch) {
      hold("switch_cooldown")
    } else if (model === economy && model !== active.model) {
      const stay = estimate(active.model, active.effort)
      const change = estimate(model, level)
      if (stay.usage.cacheRead && change.usd.total - stay.usd.total > policy.maxWarmSwitchPremiumUsd) {
        hold("keep_warm_cache")
      }
    } else if (model === frontier && model !== active.model
      && (features.lastLatencyMs ?? 0) > policy.targetCallLatencyMs
      && policy.models[frontier].expectedLatencyMs > policy.models[economy].expectedLatencyMs) {
      hold("latency_target")
    }
  }

  const history = features.phase === "parent" ? features.toolCallModels ?? [] : []
  const incompatible = name => requiresForeignToolSignatures(name) && history.some(source => source !== name)
  const replayBlocked = incompatible(model) && (requireFrontier || escalation || !active
    || !Object.hasOwn(policy.models, active.model) || incompatible(active.model))
  const requestedRule = rule
  if (incompatible(model) && !replayBlocked) hold("tool_history_guard")
  const selected = estimate(model, level)
  const stay = active && Object.hasOwn(policy.models, active.model) ? estimate(active.model, active.effort) : null
  const alternate = model === frontier ? economy : frontier
  const swap = model !== active?.model ? selected : estimate(alternate, policy.models[alternate].effort)
  const budgetBlocked = spent + selected.usd.total > policy.taskCostCeilingUsd
  if (replayBlocked) rule = "tool_history_blocked"
  else if (budgetBlocked) rule = "task_cost_ceiling"
  return {
    model, effort: level, rule, candidateRule: requestedRule,
    stop: replayBlocked || budgetBlocked, stay, switch: swap, selected
  }
}
