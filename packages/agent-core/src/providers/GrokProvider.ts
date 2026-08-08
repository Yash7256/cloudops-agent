import OpenAI from 'openai'
import { ProviderError } from '../errors.js'
import type {
  AgentCompleteParams,
  AgentCompletionResult,
  AgentLLM,
  AgentStopReason,
  AgentToolCall,
} from './AgentLLM.js'
import type { AgentAssistantMessage, AgentMessage } from './AgentLLM.js'
import { toGrokTools } from './translateToolDefs.js'

/**
 * Grok model used when no `model` is passed to {@link GrokProvider}.
 * `grok-4.5` is xAI's current stable frontier model (GA July 2026).
 */
export const GROK_DEFAULT_MODEL = 'grok-4.5'

/**
 * Grok's OpenAI-compatible endpoint. The OpenAI SDK is pointed at this
 * base URL; every chat.completions route exists verbatim on Grok.
 */
export const GROK_DEFAULT_BASE_URL = 'https://api.x.ai/v1'

export interface GrokProviderConfig {
  /** xAI API key (XAI_API_KEY). */
  apiKey: string
  /** Grok model name; defaults to {@link GROK_DEFAULT_MODEL}. */
  model?: string
  /** Base URL of the OpenAI-compatible endpoint; defaults to {@link GROK_DEFAULT_BASE_URL}. */
  baseURL?: string
}

/**
 * {@link AgentLLM} adapter for Grok, via the OpenAI SDK (`openai` npm
 * package) pointed at xAI's OpenAI-compatible chat.completions endpoint.
 *
 * Wire mapping notes:
 *  - `AgentUserMessage` → `{ role: 'user', content }`; `AgentAssistantMessage`
 *    → `{ role: 'assistant', content (null when absent), tool_calls }` with
 *    `function.arguments` JSON-stringified; `AgentToolResultMessage` → a
 *    `{ role: 'tool', tool_call_id, content }` message, one per result — the
 *    OpenAI-style API requires each tool result to answer exactly one
 *    assistant `tool_calls` entry by id, so results are never batched.
 *  - Tool-call ids pass through verbatim (OpenAI/Grok issue real ids; unlike
 *    Gemini they do not need synthesis) and are echoed back by the caller in
 *    the following tool-result message.
 *  - `arguments` comes back as a JSON string on the wire and is parsed into
 *    the contract's `AgentToolCall.input` object.
 *  - Finish reasons map to the contract: `stop` → `end_turn`, `length` →
 *    `max_tokens`, `tool_calls` → `tool_calls`. `content_filter` (blocked
 *    output) raises a {@link ProviderError} (there is no "blocked" state in
 *    the contract).
 */
export class GrokProvider implements AgentLLM {
  readonly providerId = 'grok'

  private readonly modelName: string
  private readonly client: OpenAI

  constructor(config: GrokProviderConfig) {
    if (!config.apiKey) {
      throw new ProviderError('grok', 'GrokProvider requires an apiKey')
    }
    this.modelName = config.model ?? GROK_DEFAULT_MODEL
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL ?? GROK_DEFAULT_BASE_URL,
    })
  }

  async complete(params: AgentCompleteParams): Promise<AgentCompletionResult> {
    const request: OpenAI.ChatCompletionCreateParamsNonStreaming = {
      model: this.modelName,
      messages: toOpenAIMessages(params.messages, params.systemPrompt),
      ...(params.tools !== undefined && params.tools.length > 0
        ? { tools: toGrokTools(params.tools) }
        : {}),
      ...(params.maxTokens !== undefined ? { max_tokens: params.maxTokens } : {}),
    }

    let completion: OpenAI.ChatCompletion
    try {
      completion = await this.client.chat.completions.create(request)
    } catch (err) {
      throw new ProviderError('grok', 'Grok chat.completions create failed', { cause: err })
    }

    return normalizeCompletion(completion)
  }
}

/**
 * Translates the neutral message history into OpenAI-style
 * `ChatCompletionMessageParam`s, one contract message per wire message.
 *
 * The tricky requirement of OpenAI-style APIs: an `assistant` message with
 * `tool_calls` must be followed by one `{ role: 'tool', tool_call_id }`
 * message per call, each echoing the exact id. Tool results are emitted as
 * individual messages (never merged), and a result whose `toolCallId` was not
 * issued by an earlier assistant turn is rejected as a caller bug.
 */

type ChatCompletionMessageParam = OpenAI.ChatCompletionMessageParam

export function toOpenAIMessages(
  messages: AgentMessage[],
  systemPrompt?: string,
): ChatCompletionMessageParam[] {
  if (messages.length === 0) {
    throw new ProviderError('grok', 'messages must not be empty')
  }

  const result: ChatCompletionMessageParam[] = []
  if (systemPrompt !== undefined && systemPrompt.length > 0) {
    result.push({ role: 'system', content: systemPrompt })
  }

  // Tool results only carry the call id; the id is minted by the assistant
  // turn that issued the call, so index every id seen so far.
  const issuedCallIds = new Set<string>()
  for (const message of messages) {
    if (message.role === 'user') {
      result.push({ role: 'user', content: message.content })
      continue
    }
    if (message.role === 'tool') {
      if (!issuedCallIds.has(message.toolCallId)) {
        throw new ProviderError('grok', `Tool result for unknown call id "${message.toolCallId}"`)
      }
      result.push({ role: 'tool', tool_call_id: message.toolCallId, content: message.output })
      continue
    }
    result.push(toOpenAIAssistantMessage(message))
    for (const call of message.toolCalls ?? []) {
      issuedCallIds.add(call.id)
    }
  }
  return result
}

function toOpenAIAssistantMessage(message: AgentAssistantMessage): ChatCompletionMessageParam {
  const calls = message.toolCalls ?? []
  if (message.content === undefined && calls.length === 0) {
    throw new ProviderError('grok', 'assistant messages must carry content and/or tool calls')
  }
  return {
    role: 'assistant',
    content: message.content ?? null,
    ...(calls.length > 0
      ? {
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: JSON.stringify(call.input) },
          })),
        }
      : {}),
  }
}

/**
 * Normalizes a chat.completions response into the contract's discriminated
 * union. Tool-call arguments arrive as JSON strings and are parsed here;
 * malformed arguments raise {@link ProviderError} — an unparseable function
 * call cannot be executed safely.
 */
export function normalizeCompletion(completion: OpenAI.ChatCompletion): AgentCompletionResult {
  const choice = completion.choices[0]
  if (choice === undefined) {
    throw new ProviderError('grok', 'Grok returned no choices')
  }

  const content = choice.message.content ?? ''
  const toolCalls = choice.message.tool_calls ?? []

  if (toolCalls.length > 0) {
    const normalized: AgentToolCall[] = []
    for (const call of toolCalls) {
      if (call.type !== 'function') {
        throw new ProviderError('grok', `Unsupported tool call type "${call.type}"`)
      }
      normalized.push({
        id: call.id,
        name: call.function.name,
        input: parseArguments(call.function.name, call.function.arguments),
      })
    }
    const stopReason: AgentStopReason =
      choice.finish_reason === 'length' ? 'max_tokens' : 'tool_calls'
    return {
      kind: 'tool_calls',
      toolCalls: normalized,
      stopReason,
      ...(content.length > 0 ? { content } : {}),
    }
  }

  if (choice.finish_reason === 'stop') {
    return { kind: 'text', content, stopReason: 'end_turn' }
  }
  if (choice.finish_reason === 'length') {
    return { kind: 'text', content, stopReason: 'max_tokens' }
  }
  if (choice.finish_reason === 'content_filter') {
    throw new ProviderError('grok', 'Grok response was blocked by content filters')
  }
  throw new ProviderError(
    'grok',
    `Grok finished with an unhandled reason "${choice.finish_reason}"`,
  )
}

function parseArguments(name: string, raw: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new ProviderError('grok', `Tool call "${name}" returned invalid JSON arguments`, {
      cause: err,
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProviderError('grok', `Tool call "${name}" arguments must be a JSON object`)
  }
  return parsed as Record<string, unknown>
}
