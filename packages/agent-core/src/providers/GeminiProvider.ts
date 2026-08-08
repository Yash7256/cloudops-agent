import { FinishReason, GoogleGenerativeAI } from '@google/generative-ai'
import type {
  Content,
  FunctionResponse,
  GenerateContentRequest,
  GenerateContentResult,
  GenerativeModel,
  Part,
} from '@google/generative-ai'
import { ProviderError } from '../errors.js'
import type {
  AgentCompleteParams,
  AgentCompletionResult,
  AgentLLM,
  AgentAssistantMessage,
  AgentMessage,
  AgentStopReason,
  AgentToolCall,
} from './AgentLLM.js'
import { toGeminiFunctionDeclarations } from './translateToolDefs.js'

/**
 * Gemini model used when no `model` is passed to {@link GeminiProvider}.
 * `gemini-3.6-flash` is the current stable workhorse model (GA July 2026).
 */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.6-flash'

export interface GeminiProviderConfig {
  /** Google AI Studio API key (GEMINI_API_KEY). */
  apiKey: string
  /** Gemini model name; defaults to {@link GEMINI_DEFAULT_MODEL}. */
  model?: string
}

/**
 * {@link AgentLLM} adapter for the Gemini API (via `@google/generative-ai`).
 *
 * Wire mapping notes:
 *  - `AgentUserMessage` → a `user` content turn; `AgentAssistantMessage` →
 *    a `model` turn (Gemini's name for the assistant role). Tool results
 *    (`AgentToolResultMessage`) become `functionResponse` parts, and runs of
 *    consecutive tool results are batched into a single `user` turn because
 *    Gemini forbids consecutive turns of the same role.
 *  - Gemini's `functionCall` parts carry no per-call id; agent-side tool call
 *    ids are synthesized as `${functionName}:${index}` and the caller echoes
 *    them back in the following tool-result message.
 *  - Tool result `output` is a JSON string in the contract but an object on
 *    the Gemini wire, so it is parsed before sending.
 *  - Finish reasons map to the contract: STOP → `end_turn`, MAX_TOKENS →
 *    `max_tokens`, and any function call answer → `tool_calls`. Blocked or
 *    malformed generations raise a {@link ProviderError} (there is no
 *    "blocked" state in the contract).
 */
export class GeminiProvider implements AgentLLM {
  readonly providerId = 'gemini'

  private readonly genAI: GoogleGenerativeAI
  private readonly model: GenerativeModel

  constructor(config: GeminiProviderConfig) {
    if (!config.apiKey) {
      throw new ProviderError('gemini', 'GeminiProvider requires an apiKey')
    }
    this.genAI = new GoogleGenerativeAI(config.apiKey)
    this.model = this.genAI.getGenerativeModel({ model: config.model ?? GEMINI_DEFAULT_MODEL })
  }

  async complete(params: AgentCompleteParams): Promise<AgentCompletionResult> {
    const request: GenerateContentRequest = {
      contents: toGeminiContents(params.messages),
      ...(params.tools !== undefined && params.tools.length > 0
        ? { tools: [{ functionDeclarations: toGeminiFunctionDeclarations(params.tools) }] }
        : {}),
      ...(params.systemPrompt !== undefined && params.systemPrompt.length > 0
        ? { systemInstruction: { text: params.systemPrompt } }
        : {}),
      ...(params.maxTokens !== undefined
        ? { generationConfig: { maxOutputTokens: params.maxTokens } }
        : {}),
    }

    let result: GenerateContentResult
    try {
      result = await this.model.generateContent(request)
    } catch (err) {
      throw new ProviderError('gemini', 'Gemini generateContent failed', { cause: err })
    }

    return normalizeCompletion(result)
  }
}

/**
 * Translates the neutral message history into Gemini `Content` turns.
 *
 * `AgentToolResultMessage` entries are collected and flushed as a single
 * `user` turn of `functionResponse` parts (Gemini requires the response to
 * follow the `model` turn that issued the calls). Adjacent same-role turns
 * are merged into one Content so alternating-role is preserved.
 */
export function toGeminiContents(messages: AgentMessage[]): Content[] {
  if (messages.length === 0) {
    throw new ProviderError('gemini', 'messages must not be empty')
  }

  // Tool results only carry the call id; the function name lives on the
  // assistant turn that issued the call, so build the id → name index first.
  const callNames = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        callNames.set(call.id, call.name)
      }
    }
  }

  const contents: Content[] = []
  let pendingResults: FunctionResponse[] = []

  const flushResults = (): void => {
    if (pendingResults.length === 0) return
    contents.push({
      role: 'user',
      parts: pendingResults.map((response) => ({ functionResponse: response })),
    })
    pendingResults = []
  }

  for (const message of messages) {
    if (message.role === 'tool') {
      const name = callNames.get(message.toolCallId)
      if (name === undefined) {
        throw new ProviderError('gemini', `Tool result for unknown call id "${message.toolCallId}"`)
      }
      pendingResults.push({ name, response: parseToolOutput(message.output, message.toolCallId) })
      continue
    }

    flushResults()

    const turn: Content =
      message.role === 'user'
        ? { role: 'user', parts: [{ text: message.content }] }
        : { role: 'model', parts: toModelParts(message) }

    const last = contents[contents.length - 1]
    if (last !== undefined && last.role === turn.role) {
      last.parts.push(...turn.parts)
    } else {
      contents.push(turn)
    }
  }

  flushResults()
  return contents
}

function toModelParts(message: AgentAssistantMessage): Part[] {
  const parts: Part[] = []
  if (message.content !== undefined && message.content.length > 0) {
    parts.push({ text: message.content })
  }
  if (message.toolCalls !== undefined) {
    for (const call of message.toolCalls) {
      parts.push({ functionCall: { name: call.name, args: call.input } })
    }
  }
  if (parts.length === 0) {
    throw new ProviderError('gemini', 'assistant messages must carry content and/or tool calls')
  }
  return parts
}

function parseToolOutput(output: string, toolCallId: string): object {
  try {
    return JSON.parse(output) as object
  } catch {
    throw new ProviderError('gemini', `Tool result for call "${toolCallId}" is not valid JSON`)
  }
}

/**
 * Normalizes a `GenerateContentResult` into the contract's discriminated
 * union. Text and function-call parts are read from the first candidate
 * directly (the SDK's `response.text()` helper throws on blocked replies,
 * which we prefer to surface as {@link ProviderError}s with the reason).
 */
export function normalizeCompletion(result: GenerateContentResult): AgentCompletionResult {
  const candidate = result.response.candidates?.[0]
  if (candidate === undefined) {
    throw new ProviderError('gemini', 'Gemini returned no candidates')
  }

  const parts = candidate.content.parts
  const textParts: string[] = []
  const functionCalls: AgentToolCall[] = []

  for (const part of parts) {
    if (part.functionCall !== undefined) {
      functionCalls.push({
        id: `${part.functionCall.name}:${String(functionCalls.length)}`,
        name: part.functionCall.name,
        input: part.functionCall.args as Record<string, unknown>,
      })
      continue
    }
    if (part.text !== undefined) {
      textParts.push(part.text)
      continue
    }
    throw new ProviderError(
      'gemini',
      `Gemini returned an unsupported content part (${Object.keys(part).join(', ')})`,
    )
  }

  const finishReason = candidate.finishReason
  if (functionCalls.length > 0) {
    const stopReason: AgentStopReason =
      finishReason === FinishReason.MAX_TOKENS ? 'max_tokens' : 'tool_calls'
    return {
      kind: 'tool_calls',
      toolCalls: functionCalls,
      stopReason,
      ...(textParts.length > 0 ? { content: textParts.join('') } : {}),
    }
  }

  const content = textParts.join('')
  if (finishReason === FinishReason.MAX_TOKENS) {
    return { kind: 'text', content, stopReason: 'max_tokens' }
  }
  if (finishReason === FinishReason.STOP || finishReason === undefined) {
    return { kind: 'text', content, stopReason: 'end_turn' }
  }
  throw new ProviderError('gemini', `Gemini finished with an unhandled reason "${finishReason}"`)
}
