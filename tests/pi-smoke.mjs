import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const base = resolve(import.meta.dirname, "..")
const pi = resolve(base, "node_modules/.bin/pi")
const workspace = mkdtempSync(join(tmpdir(), "copperroute-pi-"))
const logs = join(workspace, "logs")
const fixture = JSON.parse(readFileSync(join(base, "policy.json"), "utf8"))
const scenario = process.argv.includes("--gemini-replay") ? "gemini-replay"
  : process.argv.includes("--outage") ? "outage"
  : process.argv.includes("--groq-null-read") ? "groq-null-read"
  : process.argv.includes("--groq-shell-recovery") ? "groq-shell-recovery"
  : process.argv.includes("--repeated-edits") ? "repeated-edits" : "standard"
const [provider, model] = scenario === "gemini-replay" ? ["google", "gemini-4-fixture"]
  : scenario === "groq-shell-recovery" ? ["google", "gemini-3.5-flash-lite"] : ["mock-frontier", "frontier"]
const baseline = `${provider}/${model}`
const economy = ["groq-null-read", "groq-shell-recovery"].includes(scenario)
  ? "groq/openai/gpt-oss-120b" : "mock-economy/economy"
const policy = {
  ...fixture, baseline, economy,
  models: {
    [baseline]: fixture.models[fixture.baseline],
    [economy]: fixture.models[fixture.economy],
  },
}
const jsonl = file => readFileSync(join(logs, file), "utf8").trim().split("\n").map(line => JSON.parse(line))
try {
  writeFileSync(join(workspace, "policy.json"), JSON.stringify(policy))
  writeFileSync(join(workspace, "fixture.txt"), "Copperroute smoke fixture.\nSecond line.\n")
  const result = spawnSync(pi, [
    "--print", "--mode", "json", "--no-session", "--no-extensions", "--no-skills", "--no-context-files",
    "--provider", provider, "--model", model, "--thinking", "medium",
    "--extension", join(base, "tests/mock-provider.mjs"), "--extension", join(base, "extension.mjs"),
    "Work with the fixture.",
  ], {
    cwd: workspace, encoding: "utf8", timeout: 25000,
    env: { PATH: process.env.PATH, HOME: workspace, PI_CODING_AGENT_DIR: join(workspace, "pi"),
      COPPERROUTE_SMOKE: scenario,
      COPPERROUTE_MODE: "Best", COPPERROUTE_LOG_DIR: logs, COPPERROUTE_POLICY: join(workspace, "policy.json") },
  })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  assert.doesNotMatch(result.stderr + result.stdout, /Cannot read properties of undefined|\[Copperroute\].*TypeError/i)
  const records = jsonl("decisions.jsonl")
  const parent = records.filter(row => row.phase === "parent")
  const child = records.filter(row => row.phase === "subtask")
  const receipt = jsonl("receipts.jsonl")[0]
  const events = jsonl("events.jsonl")
  const actual = parent.map(row => row.effectiveModel)
  if (scenario === "gemini-replay") {
    assert.deepEqual(actual, [baseline, "mock-economy/economy", null])
    assert.match(result.stdout, /Shell commands require the frontier model/)
    assert.equal(parent[2].decision.rule, "tool_history_blocked")
    assert.equal(parent[2].decision.candidateRule, "shell_floor")
    assert.equal(parent[2].requestAttempts, 0)
    assert.ok(events.some(event => event.type === "tool_blocked" && event.tool === "bash" && event.rule === "shell_floor"))
    assert.equal(receipt.outcome, "tool_history_stop")
  } else if (scenario === "outage") {
    assert.deepEqual(actual, ["mock-frontier/frontier", "mock-economy/economy"])
    assert.equal(parent[0].callOutcome, "error")
    assert.equal(parent[0].actual.failure, "provider_unavailable")
    assert.equal(parent[1].features.cleanTurns, 0)
    assert.equal(parent[1].decision.rule, "provider_failover")
    assert.equal(receipt.modelSwitches, 1)
    assert.equal(receipt.callsWithMissingUsage, 1)
  } else if (scenario === "groq-null-read") {
    assert.deepEqual(actual, [baseline, baseline, economy, economy, economy])
    assert.deepEqual(parent.map(row => row.callOutcome), ["toolUse", "toolUse", "toolUse", "toolUse", "stop"])
    assert.equal(receipt.modelSwitches, 1)
  } else if (scenario === "groq-shell-recovery") {
    assert.deepEqual(actual, [baseline, economy, baseline, baseline])
    assert.deepEqual(parent.map(row => row.callOutcome), ["error", "error", "toolUse", "stop"])
    assert.equal(parent[1].decision.rule, "provider_failover")
    assert.equal(parent[1].actual.failure, "tool_schema")
    assert.equal(parent[2].decision.rule, "shell_floor")
    assert.equal(receipt.modelSwitches, 2)
    assert.equal(events.filter(event => event.type === "shell_schema_retry").length, 1)
    const toolRuns = result.stdout.trim().split("\n").filter(line => line.startsWith("{"))
      .map(line => JSON.parse(line)).filter(event => event.type === "tool_execution_end")
    assert.equal(toolRuns.length, 1)
    assert.equal(toolRuns[0].toolName, "bash")
    assert.equal(toolRuns[0].isError, false)
  } else if (scenario === "repeated-edits") {
    assert.deepEqual(actual, [baseline, baseline, baseline])
    assert.equal(parent[1].features.repeatedEdits, 1)
    assert.equal(parent[1].observedSignals.repeatedEdits, 2)
    assert.equal(parent[2].features.repeatedEdits, 2)
    assert.equal(parent[2].decision.rule, "run_signal_step_up")
    assert.equal(parent[2].effectiveEffort, "high")
    assert.equal(readFileSync(join(workspace, "ordinary.txt"), "utf8"), "second")
  } else {
    assert.match(result.stdout, /Sensitive or unscoped path requires the frontier model/)
    assert.deepEqual(actual.slice(0, 5), [
      "mock-frontier/frontier", "mock-frontier/frontier", "mock-economy/economy",
      "mock-economy/economy", "mock-frontier/frontier",
    ], JSON.stringify(records))
    assert.equal(parent[2].effectiveEffort, "low")
    assert.equal(parent[2].contextObservation.priorThinkingByModel[baseline], 2)
    assert.equal(parent[2].contextObservation.encoded.thinking, 0)
    assert.equal(parent[2].contextObservation.encoded.toolCalls, 2)
    assert.equal(parent[4].decision.rule, "sensitive_path_floor")
    assert.equal(parent[4].effectiveEffort, "medium")
    assert.equal(child.length, 1)
    assert.equal(child[0].effectiveModel, "mock-economy/economy")
    assert.equal(child[0].decision.selected.cacheReason, "fresh_subtask")
    assert.equal(readFileSync(join(workspace, "auth", "guard.txt"), "utf8"), "frontier only")
    assert.equal(receipt.modelSwitches, 2)
    assert.equal(receipt.callsWithMissingUsage, 0)
  }
  if (scenario !== "gemini-replay") assert.equal(receipt.outcome, "agent_finished")
  const version = spawnSync(pi, ["--version"], { encoding: "utf8" }).stdout.trim()
  assert.equal(version, "1.9.0")
  console.log(JSON.stringify({ fixture: "Scripted local providers with synthetic token usage", scenario, pi: version,
    events: events.filter(event => event.type !== "usage"), records, receipt }, null, 2))
} finally {
  rmSync(workspace, { recursive: true, force: true })
}
