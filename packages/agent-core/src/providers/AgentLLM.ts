import type { ToolDef } from '../tools/ToolDef.js'

/**
 * A single tool call produced by the model.
 *
 * `input` is the *parsed* argument object (JSON-decoded from whatever wire
 * format the provider returned). The caller is responsible for running the
 * matching ToolDef.handler (or resolving the call externally for declaration-
 * only tools) and appending an AgentToolMessage with the same `id`.
 */
export interface AgentToolCall {
  /** Unique id returned by the provider; must be echoed back in the result. */
  id: string
  /** Name of the tool being invoked (matches ToolDef.name). */
  name: string
  /** Parsed JSON arguments the model produced for this invocation. */
  input: Record<string, unknown>
}

/**
 * A user-authored message: free-form text.
 */
export interface AgentUserMessage {
  role: 'user'
  content: string
}

/**
 * An assistant message: free-form text, tool calls, or both.
 *
 * At least one of `content` and `toolCalls` must be present at runtime
 * (providers reject empty replies). When toolCalls are present, the caller
 * must execute each one (in order; sequential execution is assumed for now).
 */
export interface AgentAssistantMessage {
  role: 'assistant'
  content?: string
  toolCalls?: AgentToolCall[]
}

/**
 * A tool result message, sent back to the model after the caller finished the
 * tool. `output` is the JSON-serialized handler result (or a structured
 * error string if the handler failed), because that is what every wire
 * protocol accepts.
 */
export interface AgentToolResultMessage {
  role: 'tool'
  /** Must match the id of the AgentToolCall this result answers. */
  toolCallId: string
  /** JSON-serialized result or `{"error": ...}` on handler failure. */
  output: string
}

/**
 * The single conversation-turn message type used everywhere in agent-core.
 * Multi-modal content is deliberately not modeled yet — every payload is
 * plain text/JSON — so providers can be added without content shims.
 */
export type AgentMessage = AgentUserMessage | AgentAssistantMessage | AgentToolResultMessage

/**
 * STOPREASON the provider reports alongside a completion.
 *  - 'end_turn': model finished naturally (normal answer).
 *  - 'tool_calls': the completion asks the caller to execute tool calls.
 *  - 'max_tokens': output hit the token cap — the turn is truncated and must
 *    usually be continued with a follow-up complete() call.
 */
export type AgentStopReason = 'end_turn' | 'tool_calls' | 'max_tokens'

/**
 * A completion that ended in natural text, with no pending tool calls.
 * `content` is final and should be surfaced to the user.
 */
export interface AgentTextCompletion {
  kind: 'text'
  content: string
  stopReason: 'end_turn' | 'max_tokens'
}

/**
 * A completion that asks the caller to execute one-or-more tools.
 *
 * The caller must execute every call in `toolCalls`, feed the results back as
 * AgentToolResultMessage entries, and call complete() again — repeating until
 * the model returns a 'text' completion. `content` is optionally carried along
 * by some providers; it is treated as informational, not final.
 */
export interface AgentToolCompletion {
  kind: 'tool_calls'
  toolCalls: AgentToolCall[]
  stopReason: 'tool_calls' | 'max_tokens'
  /** Optional commentary emitted alongside the calls (provider-dependent). */
  content?: string
}

/**
 * Discriminated union returned by AgentLLM.complete. Consumers should switch
 * on `kind`:
 * ```
 * if (result.kind === 'tool_calls') { /* execute + loop *\/ }
 * else { /* text turn finished *\/ }
 * ```
 */
export type AgentCompletionResult = AgentTextCompletion | AgentToolCompletion

/**
 * Parameters accepted by {@link AgentLLM.complete}. The adapter serializes
 * these into the provider's native request shape.
 */
export interface AgentCompleteParams {
  /** Full conversation history, including any prior tool-call/result turns. */
  messages: AgentMessage[]
  /**
   * Tools the model may call this turn. Tool results from earlier rounds are
   * rebuilt from ToolDefs (the raw provider responses already consumed them);
   * callers pass the same ToolDef array every turn.
   */
  tools?: ToolDef[]
  /** Optional system-level instructions prepended to the turn. */
  systemPrompt?: string
  /** Cap on tokens the model may generate for this call. */
  maxTokens?: number
}

/**
 * The neutral LLM contract every provider (Gemini, Grok, …) implements.
 *
 * This is deliberately provider-agnostic — the interface is only words about
 * messages, tools and results, with no SDK types leaking out. A provider
 * adapter:
 *
 *  1. translates messages/tools via the {@link ToolDef} translators into the
 *     wire format (Part 4/5),
 *  2. POSTs the request,
 *  3. normalizes the wire response into {@link AgentCompletionResult},
 *  4. returns it. Tool-call turns are handled entirely by the state-machine /
 *     agent loop, never inside the provider.
 */
export type AgentLLM = {
  /** Short stable provider identifier used for diagnostics and routing. */
  readonly providerId: string
  /** The single core method of the abstraction. */
  complete(params: AgentCompleteParams): Promise<AgentCompletionResult>
}
