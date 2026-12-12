export const engines = {
  rules(features, policy) {
    if (features.phase === "parent" && features.turn === 0) {
      return { model: policy.baseline, effort: "medium", confidence: 0.75, reason: "initial repository diagnosis" }
    }
    return { model: policy.economy, effort: "low", confidence: 0.7, reason: "routine work" }
  },

  score(features, policy) {
    const score = (features.phase === "parent" && features.turn === 0 ? 2 : 0)
      + (features.taskCharacters > 2400 ? 1 : 0)
      + (features.prefixTokens > 22000 ? 1 : 0)
      + (features.failedCommands > 0 ? 1 : 0)
      + (features.failedTests > 0 ? 2 : 0)
      + (features.repeatedEdits > 0 ? 1 : 0)
    return score >= 2
      ? { model: policy.baseline, effort: "medium", confidence: Math.min(0.9, 0.55 + 0.07 * score), reason: "structural workload score", score }
      : { model: policy.economy, effort: "low", confidence: 0.7, reason: "structural workload score", score }
  },
}
