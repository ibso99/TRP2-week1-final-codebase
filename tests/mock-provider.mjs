import assert from "node:assert/strict"
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai"
import { transformMessages } from "../node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js"

export default function mock(pi) {
  let parentCalls = 0
  function streamSimple(model, context, options) {
    const stream = createAssistantMessageEventStream()
    const user = context.messages.filter(message => message.role === "user").at(-1)
    const fresh = typeof user?.content === "string" && user.content.startsWith('{"objective"')
      || Array.isArray(user?.content) && user.content.some(block => block.text?.startsWith('{"objective"'))
    if (fresh) {
      assert.equal(context.messages.filter(message => message.role === "user").length, 1)
      assert.equal(getCurrentTools(context.messages).length, 0)
    }
    const call = fresh ? 0 : ++parentCalls
    const scenario = process.env.COPPERROUTE_SMOKE
    const outage = scenario === "outage" || scenario === "gemini-replay"
    const edits = {
      1: ["write", { path: "ordinary.txt", content: "first" }],
      2: ["write", { path: "ordinary.txt", content: "second" }],
    }
    const standardTools = {
      1: ["read", { path: "fixture.txt" }],
      2: ["read", { path: "fixture.txt" }],
      3: ["route_subtask", { objective: "Review the fixture", paths: ["fixture.txt"], evidence: "fixture is plain text", deliverable: "one line" }],
      4: ["write", { path: "auth/guard.txt", content: "frontier only" }],
      5: ["write", { path: "auth/guard.txt", content: "frontier only" }],
    }
    const tool = scenario === "gemini-replay" && call === 2 ? ["bash", { command: "ls -1" }]
      : outage ? null : scenario === "repeated-edits" ? edits[call] : standardTools[call]
    const stopReason = outage && call === 1 ? "error" : tool ? "toolUse" : "stop"
    const response = {
      role: "assistant", api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
      usage: {
        input: fresh ? 450 : 1500, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: fresh ? 530 : 1580,
        cost: { input: fresh ? 0.00009 : 0.001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: fresh ? 0.00029 : 0.0012 },
      },
      stopReason,
      content: [tool ? { type: "toolCall", id: "call_" + call, name: tool[0], arguments: tool[1] }
        : { type: "text", text: fresh ? "The fixture contains plain text." : "Done." }],
    }
    if (scenario === "standard" && call <= 2 && !fresh) {
      response.content.unshift({ type: "thinking", thinking: "Fixture analysis." })
    }
    if (stopReason === "error") {
      response.content = []
      response.errorMessage = "503 Service Unavailable"
      response.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
    }
    Promise.resolve().then(async () => {
      const messages = transformMessages(context.messages, model).map(message => ({
        role: message.role,
        content: typeof message.content === "string" ? message.content : message.content?.map(block =>
          block.type === "toolCall" ? { type: "tool_use" } : block),
      }))
      await options?.onPayload?.({ model: model.id, reasoning: options.reasoning, messages, mock: true })
      if (stopReason === "error") {
        stream.push({ type: "error", reason: "error", error: response })
      } else {
        stream.push({ type: "start", partial: response })
        stream.push({ type: "done", reason: stopReason, message: response })
      }
      stream.end()
    }).catch(error => stream.end({ ...response, stopReason: "error", errorMessage: String(error) }))
    return stream
  }
  const frontier = process.env.COPPERROUTE_SMOKE === "gemini-replay"
    ? ["google", "gemini-4-fixture"] : ["mock-frontier", "frontier"]
  for (const [provider, id] of [frontier, ["mock-economy", "economy"]]) {
    pi.registerProvider(provider, {
      baseUrl: "http://127.0.0.1:1", apiKey: "fixture-key", api: "mock-test-" + id, streamSimple,
      models: [{ id, name: id, reasoning: true, input: ["text"], contextWindow: 100000, maxTokens: 4096,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 } }],
    })
  }
}
