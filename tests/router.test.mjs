import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { estimateCall, usageCost } from "../src/economics.mjs"
import { decide } from "../src/policy.mjs"
import { engines } from "../src/engines.mjs"
import { failureKind, payloadContext, sensitiveTarget, snapshot, updateSignals } from "../src/observe.mjs"

const configured = JSON.parse(readFileSync(new URL("../policy.json", import.meta.url), "utf8"))
const { baseline, economy } = configured
const policy = { ...configured, models: {
  [baseline]: { ...configured.models[baseline], input: 4, cacheRead: 0.2, cacheWrite: 5,
    output: 20, cacheTtlSeconds: 300, minimumCacheTokens: 512 },
  [economy]: { ...configured.models[economy], input: 1, cacheRead: 0.05, cacheWrite: 1.25, output: 5 },
} }
const active = { model: baseline, effort: "medium" }
const warm = { ...active, tokens: 60000, at: 0, epoch: 0, basis: "same" }
const features = { phase: "parent", turn: 5, cleanTurns: 3, sinceSwitch: 3,
  sensitive: false, shellRequired: false, failedTests: 0, failedCommands: 0, repeatedEdits: 0 }
const estimate = (model, effort, overrides = {}) => estimateCall({ model, effort, prices: policy.models[model],
  tokens: 60000, warm, epoch: 0, basis: "same", now: 10000, outputTokens: 1200, ...overrides })
const route = (extra = {}, input = {}) => decide({ policy, features: { ...features, ...extra }, active,
  advice: { model: economy, effort: "low" }, estimate, spent: 0, ...input })

test("a warmer frontier prefix costs less than a cold economy prefix", () => {
  const result = route()
  assert.equal(result.rule, "keep_warm_cache")
  assert.equal(result.model, baseline)
  assert.equal(result.stay.usage.cacheRead, 60000)
  assert.equal(result.stay.usd.total, 0.036000000000000004)
  assert.equal(result.switch.usage.cacheWrite, 60000)
  assert.equal(result.switch.usd.total, 0.081)
})

test("compaction, TTL, and effort changes reset the estimated prefix", () => {
  assert.equal(estimate(baseline, "medium", { epoch: 1 }).cacheReason, "context_reset")
  assert.equal(estimate(baseline, "medium", { now: 300000 }).cacheReason, "cache_expired")
  assert.equal(estimate(baseline, "high").cacheReason, "effort_change_unverified")
  assert.equal(route({}, { estimate: (model, effort) => estimate(model, effort, { epoch: 1 }) }).model, economy)
})

test("the fallback usage price uses the long-context rates when reported tokens cross the threshold", () => {
  const prices = { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5,
    longContext: { aboveInputTokens: 100, input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 7.5 } }
  const usage = { input: 80, cacheRead: 15, cacheWrite: 5, output: 20 }
  assert.equal(usageCost(usage, prices).output, 20 * 5 / 1e6)
  assert.equal(usageCost({ ...usage, input: 81 }, prices).output, 20 * 7.5 / 1e6)
})

test("provider observations keep counts and failure categories", () => {
  assert.deepEqual(payloadContext({ input: [{ type: "reasoning", summary: "private" }, { type: "function_call" }] }),
    { format: "responses", items: 2, thinking: 1, toolCalls: 1 })
  assert.deepEqual(payloadContext({ contents: [{ parts: [{ thought: true }, { functionCall: {}, thoughtSignature: "private" }] }] }),
    { format: "gemini", items: 2, thinking: 1, toolCalls: 1, signedToolCalls: 1 })
  assert.deepEqual(payloadContext({ messages: [{ reasoning_content: "private", tool_calls: [{}] }] }),
    { format: "messages", items: 1, thinking: 1, toolCalls: 1 })
  assert.equal(payloadContext({ prompt: "private" }), null)
  assert.equal(failureKind("429: request exceeds tokens per minute"), "rate_limit")
  assert.equal(failureKind("tool call validation failed: parameters for tool read did not match schema"), "tool_schema")
})

test("floors override both engines and the spend ceiling stops a projected overrun", () => {
  for (const suggest of Object.values(engines)) {
    const result = route({ sensitive: true }, { advice: suggest(features, policy) })
    assert.equal(result.model, baseline)
    assert.equal(result.rule, "sensitive_path_floor")
  }
  assert.equal(route({ failedTests: 1 }).effort, "high")
  assert.equal(route({ repeatedEdits: 2 }).effort, "high")
  assert.equal(route({ failedCommands: 1 }).rule, "run_signal_step_up")
  assert.equal(route({ cleanTurns: 1 }).rule, "wait_for_clean_turns")
  assert.equal(route({ sinceSwitch: 1 }).rule, "switch_cooldown")
  assert.equal(route({}, { spent: policy.taskCostCeilingUsd }).stop, true)
})

test("edit and test observations produce independent signals", () => {
  const task = { cwd: "/", edits: new Map(), cleanTurns: 1, repeatedEditThreshold: 2 }
  const edit = { toolName: "edit", input: { path: "main.py" }, isError: false }
  updateSignals(task, [edit], "completed")
  assert.equal(task.cleanTurns, 2)
  updateSignals(task, [edit, { toolName: "bash", input: { command: "pytest" }, isError: true }], "completed")
  assert.equal(task.cleanTurns, 0)
  assert.equal(task.failedTests, 1)
  assert.equal(task.repeatedEdits, 2)
})

test("provider errors break the clean streak and failover respects policy floors", () => {
  const task = { cwd: "/", edits: new Map(), cleanTurns: 1, repeatedEditThreshold: 2, failedTests: 1 }
  updateSignals(task, [], "error")
  assert.equal(task.cleanTurns, 0)
  assert.equal(task.failedTests, 1)
  assert.equal(route({ cleanTurns: task.cleanTurns }).rule, "wait_for_clean_turns")
  const failed = { retryableModel: baseline, cleanTurns: 0, sinceSwitch: 0 }
  assert.equal(route(failed).rule, "provider_failover")
  assert.equal(route(failed).model, economy)
  assert.equal(route({ ...failed, sensitive: true }).rule, "sensitive_path_floor")
  assert.equal(route({ ...failed, shellRequired: true }).rule, "shell_floor")
  assert.equal(route(failed, { spent: policy.taskCostCeilingUsd }).rule, "task_cost_ceiling")
})

test("Gemini routing checks tool calls since the last user message", () => {
  const google = "google/gemini-4-hydrogen"
  const groq = "groq/openai/gpt-oss-120b"
  const toolCall = { type: "message", message: {
    role: "assistant", provider: "groq", model: "openai/gpt-oss-120b",
    content: [{ type: "toolCall", name: "bash" }],
  } }
  const entries = [{ type: "message", message: { role: "user", content: "Read files" } }, toolCall]
  const ctx = { sessionManager: { getBranch: () => entries }, getSystemPrompt: () => "", getContextUsage: () => null }
  const toolCallModels = snapshot(ctx, [], 0).toolCallModels
  assert.deepEqual(toolCallModels, [groq])
  const googlePolicy = { ...policy, baseline: google, economy: groq,
    models: { [google]: policy.models[baseline], [groq]: policy.models[economy] } }
  const input = {
    policy: googlePolicy, features: { ...features, toolCallModels },
    advice: { model: google, effort: "medium" }, active: { model: groq, effort: "low" }, spent: 0,
    estimate: (model, effort) => estimate(model === google ? baseline : economy, effort),
  }
  const stay = decide(input)
  assert.equal(stay.model, groq)
  assert.equal(stay.rule, "tool_history_guard")
  const blocked = decide({ ...input, features: { ...input.features, shellRequired: true } })
  assert.equal(blocked.stop, true)
  assert.equal(blocked.rule, "tool_history_blocked")
  assert.equal(blocked.candidateRule, "shell_floor")
  entries.push({ type: "message", message: { role: "user", content: "Continue from the files" } })
  assert.deepEqual(snapshot(ctx, [], 0).toolCallModels, [])
  assert.equal(decide({ ...input, features: { ...input.features, toolCallModels: [] } }).model, google)
})

test("a symlink into a protected path or outside the workspace meets the floor", () => {
  const root = mkdtempSync(join(tmpdir(), "copperroute-scope-"))
  try {
    mkdirSync(join(root, "auth"))
    symlinkSync(join(root, "auth"), join(root, "alias"))
    assert.equal(sensitiveTarget("alias/new.txt", root, policy.sensitivePaths), true)
    assert.equal(sensitiveTarget("../outside", root, policy.sensitivePaths), true)
    assert.equal(sensitiveTarget("ordinary.txt", root, policy.sensitivePaths), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
