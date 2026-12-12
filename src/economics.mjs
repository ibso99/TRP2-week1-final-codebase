export function countTokens(value) {
  return Math.ceil(Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value ?? "")) / 4)
}

function pricesForInput(prices, tokens) {
  return prices.longContext && tokens > prices.longContext.aboveInputTokens
    ? { ...prices, ...prices.longContext } : prices
}

export function usageCost(usage, prices) {
  if (!usage) return null
  const bill = usage.cost
  if (bill && [bill.input, bill.cacheRead, bill.cacheWrite, bill.output].every(Number.isFinite)) {
    return { uncachedInput: bill.input, cacheRead: bill.cacheRead, cacheWrite: bill.cacheWrite,
      output: bill.output, total: bill.input + bill.cacheRead + bill.cacheWrite + bill.output }
  }
  if (!prices) return null
  const rates = pricesForInput(prices, usage.input + usage.cacheRead + usage.cacheWrite)
  const uncachedInput = usage.input * rates.input / 1e6
  const cacheRead = usage.cacheRead * rates.cacheRead / 1e6
  const cacheWrite = usage.cacheWrite * (rates.cacheWrite ?? rates.input) / 1e6
  const output = usage.output * rates.output / 1e6
  return { uncachedInput, cacheRead, cacheWrite, output, total: uncachedInput + cacheRead + cacheWrite + output }
}

export function estimateCall({ model, effort, prices, tokens, warm, now, epoch, basis, outputTokens, coldReason }) {
  const ageMs = warm ? Math.max(0, now - warm.at) : null
  let reason = coldReason ?? "no_prior_request"
  let read = 0
  if (warm && warm.epoch !== epoch) reason = "context_reset"
  else if (warm && warm.model !== model) reason = "model_switch"
  else if (warm && warm.effort !== effort) reason = "effort_change_unverified"
  else if (warm && warm.basis !== basis) reason = "prompt_or_tools_changed"
  else if (warm && ageMs >= prices.cacheTtlSeconds * 1000) reason = "cache_expired"
  else if (warm && warm.tokens >= prices.minimumCacheTokens && tokens >= prices.minimumCacheTokens) {
    read = Math.min(tokens, warm.tokens)
    reason = "warm_prefix_estimate"
  }
  const rates = pricesForInput(prices, tokens)
  const write = rates.cacheWrite !== null && tokens >= prices.minimumCacheTokens ? tokens - read : 0
  const usage = { input: tokens - read - write, cacheRead: read, cacheWrite: write, output: outputTokens }
  return { model, effort, prefixTokens: tokens, cacheReason: reason, cacheAgeMs: ageMs,
    cacheTtlSeconds: prices.cacheTtlSeconds, usage, usd: usageCost(usage, prices), outputUsdPerMillion: rates.output }
}
