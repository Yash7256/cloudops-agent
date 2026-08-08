import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerateContentRequest } from '@google/generative-ai'
import { ProviderError } from '../src/errors.js'
import { GEMINI_DEFAULT_MODEL, GeminiProvider } from '../src/providers/GeminiProvider.js'
import type { ToolDef } from '../src/tools/ToolDef.js'

/**
 * The SDK is mocked at the module level: `GoogleGenerativeAI` becomes a stub
 * whose `getGenerativeModel` returns a fixed model handle around a controllable
 * `generateContent` mock. No network call is ever made.
 */
const mocks = vi.hoisted(() => {
  const generateContentMock = vi.fn<(request: GenerateContentRequest) => Promise<unknown>>()
  const getGenerativeModelMock =
    vi.fn<(params: unknown) => { generateContent: typeof generateContentMock }>()
  return { generateContentMock, getGenerativeModelMock }
})

vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel = mocks.getGenerativeModelMock
  },
  FinishReason: { STOP: 'STOP', MAX_TOKENS: 'MAX_TOKENS' },
  SchemaType: {
    STRING: 'string',
    NUMBER: 'number',
    INTEGER: 'integer',
    BOOLEAN: 'boolean',
    ARRAY: 'array',
    OBJECT: 'object',
  },
}))

const cpuTool: ToolDef = {
  name: 'getCpuUtilization',
  description: 'CPU usage of a service over a window',
  parameters: {
    type: 'object',
    required: ['serviceId'],
    properties: { serviceId: { type: 'string' } },
  },
}

function reply(finishReason: string, parts: Array<Record<string, unknown>>): { response: unknown } {
  return {
    response: { candidates: [{ index: 0, finishReason, content: { role: 'model', parts } }] },
  }
}

function makeProvider(): GeminiProvider {
  return new GeminiProvider({ apiKey: 'test-api-key' })
}

beforeEach(() => {
  mocks.generateContentMock.mockReset()
  mocks.getGenerativeModelMock
    .mockReset()
    .mockReturnValue({ generateContent: mocks.generateContentMock })
})

describe('GeminiProvider.complete', () => {
  it('returns a text completion for a plain user turn', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('STOP', [{ text: 'Hello there' }]))

    const result = await makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] })

    expect(result).toEqual({ kind: 'text', content: 'Hello there', stopReason: 'end_turn' })
    expect(mocks.generateContentMock.mock.calls[0]?.[0]).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
    })
    const request = mocks.generateContentMock.mock.calls[0]?.[0] as GenerateContentRequest
    expect(request.tools).toBeUndefined()
  })

  it('maps MAX_TOKENS to a truncated text completion', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('MAX_TOKENS', [{ text: 'partial' }]))

    const result = await makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] })

    expect(result).toEqual({ kind: 'text', content: 'partial', stopReason: 'max_tokens' })
  })

  it('returns tool calls with synthesized ids and maps the round trip', async () => {
    mocks.generateContentMock.mockResolvedValue(
      reply('STOP', [{ functionCall: { name: 'getCpuUtilization', args: { serviceId: 'api' } } }]),
    )

    const messages = [
      { role: 'user' as const, content: 'What is the CPU usage of api?' },
      {
        role: 'assistant' as const,
        toolCalls: [
          { id: 'getCpuUtilization:0', name: 'getCpuUtilization', input: { serviceId: 'api' } },
        ],
      },
      { role: 'tool' as const, toolCallId: 'getCpuUtilization:0', output: '{"cpu":12.5}' },
    ]

    const result = await makeProvider().complete({ messages, tools: [cpuTool] })

    expect(result).toEqual({
      kind: 'tool_calls',
      toolCalls: [
        { id: 'getCpuUtilization:0', name: 'getCpuUtilization', input: { serviceId: 'api' } },
      ],
      stopReason: 'tool_calls',
    })

    const request = mocks.generateContentMock.mock.calls[0]?.[0] as GenerateContentRequest
    expect(request.contents).toEqual([
      { role: 'user', parts: [{ text: 'What is the CPU usage of api?' }] },
      {
        role: 'model',
        parts: [{ functionCall: { name: 'getCpuUtilization', args: { serviceId: 'api' } } }],
      },
      {
        role: 'user',
        parts: [{ functionResponse: { name: 'getCpuUtilization', response: { cpu: 12.5 } } }],
      },
    ])
    expect(request.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'getCpuUtilization',
            description: 'CPU usage of a service over a window',
            parameters: {
              type: 'object',
              required: ['serviceId'],
              properties: { serviceId: { type: 'string' } },
            },
          },
        ],
      },
    ])
  })

  it('batches consecutive tool results into a single user turn', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('STOP', [{ text: 'done' }]))

    const messages = [
      { role: 'user' as const, content: 'check two services' },
      {
        role: 'assistant' as const,
        toolCalls: [
          { id: 'getCpuUtilization:0', name: 'getCpuUtilization', input: { serviceId: 'api' } },
          { id: 'getCpuUtilization:1', name: 'getCpuUtilization', input: { serviceId: 'web' } },
        ],
      },
      { role: 'tool' as const, toolCallId: 'getCpuUtilization:0', output: '{"cpu":1}' },
      { role: 'tool' as const, toolCallId: 'getCpuUtilization:1', output: '{"cpu":2}' },
    ]

    await makeProvider().complete({ messages })

    const request = mocks.generateContentMock.mock.calls[0]?.[0] as GenerateContentRequest
    expect(request.contents).toEqual([
      { role: 'user', parts: [{ text: 'check two services' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { name: 'getCpuUtilization', args: { serviceId: 'api' } } },
          { functionCall: { name: 'getCpuUtilization', args: { serviceId: 'web' } } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { name: 'getCpuUtilization', response: { cpu: 1 } } },
          { functionResponse: { name: 'getCpuUtilization', response: { cpu: 2 } } },
        ],
      },
    ])
  })

  it('passes through systemPrompt and maxTokens to the request', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('STOP', [{ text: 'ok' }]))

    await makeProvider().complete({
      messages: [{ role: 'user', content: 'Hi' }],
      systemPrompt: 'Be concise.',
      maxTokens: 512,
    })

    const request = mocks.generateContentMock.mock.calls[0]?.[0] as GenerateContentRequest
    expect(request.systemInstruction).toEqual({ text: 'Be concise.' })
    expect(request.generationConfig).toEqual({ maxOutputTokens: 512 })
  })

  it('uses the configured model, defaulting to the current stable model', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('STOP', [{ text: 'ok' }]))

    await makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] })
    await new GeminiProvider({ apiKey: 'test-api-key', model: 'gemini-2.5-flash' }).complete({
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(mocks.getGenerativeModelMock.mock.calls.map((c) => c[0])).toEqual([
      { model: GEMINI_DEFAULT_MODEL },
      { model: 'gemini-2.5-flash' },
    ])
  })

  it('rejects a malformed ToolDef before calling the SDK', async () => {
    const provider = makeProvider()
    await expect(
      provider.complete({
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [{ ...cpuTool, name: 'bad-name' }],
      }),
    ).rejects.toBeInstanceOf(ProviderError)

    expect(mocks.generateContentMock).not.toHaveBeenCalled()
  })

  it('rejects a tool result whose call id has no matching assistant call', async () => {
    const provider = makeProvider()
    await expect(
      provider.complete({
        messages: [{ role: 'tool', toolCallId: 'unknown:0', output: '{"x":1}' }],
      }),
    ).rejects.toBeInstanceOf(ProviderError)
    expect(mocks.generateContentMock).not.toHaveBeenCalled()
  })

  it('wraps SDK failures in a ProviderError with cause', async () => {
    mocks.generateContentMock.mockRejectedValue(new Error('socket hang up'))

    const provider = makeProvider()
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'Hi' }] }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      providerId: 'gemini',
      cause: new Error('socket hang up'),
    })
  })

  it('rejects a reply without candidates', async () => {
    mocks.generateContentMock.mockResolvedValue({ response: { candidates: undefined } })

    await expect(
      makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] }),
    ).rejects.toMatchObject({
      providerId: 'gemini',
    })
  })

  it('rejects blocked generations (safety etc.) with a ProviderError', async () => {
    mocks.generateContentMock.mockResolvedValue(reply('SAFETY', []))

    await expect(
      makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      providerId: 'gemini',
    })
  })

  it('rejects an empty message history', async () => {
    await expect(makeProvider().complete({ messages: [] })).rejects.toBeInstanceOf(ProviderError)
  })

  it('rejects an apiKey-less construction', () => {
    expect(() => new GeminiProvider({ apiKey: '' })).toThrow(ProviderError)
  })
})
