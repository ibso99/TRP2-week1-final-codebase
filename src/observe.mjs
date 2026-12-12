import { createHash } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { countTokens, usageCost } from "./economics.mjs"

export function snapshot(ctx, activeTools, extraTokens) {
  const entries = ctx.sessionManager.getBranch()
  const i = entries.findLastIndex(entry => entry.type === "compaction")
  const firstKept = i < 0 ? -1 : entries.findIndex(entry => entry.id === entries[i].firstKeptEntryId)
  const projected = i < 0 ? entries : [
    { type: "summary", text: entries[i].summary },
    ...entries.slice(firstKept < 0 ? i + 1 : firstKept)
      .filter(entry => entry.type !== "compaction"),
  ]
  const history = projected.flatMap(entry => {
    if (entry.type === "message") return [entry.message.content]
    if (entry.type === "custom_message") return [entry.content]
    if (entry.type === "summary" || entry.type === "branch_summary") return [entry.text ?? entry.summary]
    return []
  })
  const lastUser = projected.findLastIndex(entry => entry.type === "message" && entry.message.role === "user")
  const toolCallModels = [...new Set(projected.slice(lastUser + 1).flatMap(entry => {
    const message = entry.type === "message" ? entry.message : null
    if (message?.role !== "assistant" || !message.content.some(block => block.type === "toolCall")) return []
    return [`${message.provider}/${message.model}`]
  }))]
  const thinkingByModel = {}
  for (const entry of projected) {
    const message = entry.type === "message" ? entry.message : null
    if (message?.role !== "assistant") continue
    const count = message.content.filter(block => block.type === "thinking").length
    const model = `${message.provider}/${message.model}`
    if (count) thinkingByModel[model] = (thinkingByModel[model] ?? 0) + count
  }
  const system = ctx.getSystemPrompt()
  const basis = createHash("sha256").update(JSON.stringify([system, activeTools])).digest("hex").slice(0, 16)
  const heuristic = countTokens(system) + countTokens(history) + (activeTools.length ? 900 : 0)
  return { basis, tokens: Math.max(1, heuristic, (ctx.getContextUsage()?.tokens ?? 0) + extraTokens),
    toolCallModels, thinkingByModel, compacted: i >= 0 }
}

export function payloadContext(payload) {
  if (Array.isArray(payload?.input)) {
    return { format: "responses", items: payload.input.length,
      thinking: payload.input.filter(item => item?.type === "reasoning").length,
      toolCalls: payload.input.filter(item => item?.type === "function_call").length }
  }
  if (Array.isArray(payload?.contents)) {
    const parts = payload.contents.flatMap(item => Array.isArray(item?.parts) ? item.parts : [])
    return { format: "gemini", items: parts.length,
      thinking: parts.filter(part => part?.thought === true).length,
      toolCalls: parts.filter(part => part?.functionCall).length,
      signedToolCalls: parts.filter(part => part?.functionCall && part.thoughtSignature).length }
  }
  if (Array.isArray(payload?.messages)) {
    const messages = payload.messages
    const blocks = messages.flatMap(message => Array.isArray(message?.content) ? message.content : [])
    return { format: "messages", items: messages.length,
      thinking: messages.filter(message => message?.reasoning_content || message?.reasoning).length
        + blocks.filter(block => ["thinking", "redacted_thinking"].includes(block?.type)).length,
      toolCalls: messages.reduce((sum, message) => sum + (Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0), 0)
        + blocks.filter(block => block?.type === "tool_use").length }
  }
  return null
}

export function failureKind(message) {
  const detail = String(message ?? "")
  if (/tool call validation|did not match schema/i.test(detail)) return "tool_schema"
  if (/thought_signature|thought signature/i.test(detail)) return "tool_history_signature"
  if (/\b429\b|rate.limit|resource_exhausted/i.test(detail)) return "rate_limit"
  if (/\b401\b|invalid_api_key|api_key_invalid/i.test(detail)) return "authentication"
  if (/\b50[0234]\b|service unavailable/i.test(detail)) return "provider_unavailable"
  if (/timed? ?out|timeout/i.test(detail)) return "timeout"
  return "other"
}

export function sensitiveText(text, paths) {
  const segments = String(text).toLowerCase().split(/[^\w.-]+/)
  return paths.some(path => segments.includes(path.toLowerCase()))
}

function physicalTarget(path) {
  if (existsSync(path)) return realpathSync(path)
  const parent = dirname(path)
  return parent === path ? path : join(physicalTarget(parent), basename(path))
}

export function sensitiveTarget(path, cwd, paths) {
  if (typeof path !== "string" || !path || path.startsWith("~") || path.startsWith("file:")) return true
  const target = resolve(cwd, path)
  try {
    const physicalPath = realpathSync(cwd)
    const locations = [relative(cwd, target), relative(physicalPath, physicalTarget(target))]
    return locations.some(location => location === ".." || location.startsWith(".." + sep)
      || isAbsolute(location) || sensitiveText(location, paths))
  } catch {
    return true
  }
}

export function reportedUsage(message, prices) {
  const usage = message?.usage
  if (!usage || ![usage.input, usage.output, usage.cacheRead, usage.cacheWrite].every(Number.isFinite)
    || usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) return null
  return { input: usage.input, output: usage.output, cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite, cacheWrite1h: usage.cacheWrite1h ?? null,
    reasoning: usage.reasoning ?? null, usd: usageCost(usage, prices) }
}

export function updateSignals(task, results, outcome) {
  if (outcome !== "completed") {
    task.cleanTurns = 0
    return
  }
  let failedCommands = 0
  let failedTests = 0
  let repeatedEdits = 0
  for (const event of results) {
    if (["bash", "powershell"].includes(event.toolName) && event.isError) {
      failedCommands += 1
      if (/\b(test|pytest|jest|vitest|unittest|ctest|rspec|go test|cargo test)\b/i.test(event.input.command ?? "")) {
        failedTests += 1
      }
    }
    if (["edit", "write"].includes(event.toolName) && !event.isError) {
      const key = resolve(task.cwd, event.input.path ?? "")
      const count = (task.edits.get(key) ?? 0) + 1
      task.edits.set(key, count)
      repeatedEdits = Math.max(repeatedEdits, count)
    }
  }
  Object.assign(task, { failedCommands, failedTests, repeatedEdits })
  const clean = results.every(event => !event.isError)
    && repeatedEdits < task.repeatedEditThreshold
  task.cleanTurns = clean ? task.cleanTurns + 1 : 0
}
