import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderError } from '../src/errors.js'
import {
  GROK_DEFAULT_BASE_URL,
  GROK_DEFAULT_MODEL,
  GrokProvider,
} from '../src/providers/GrokProvider.js'
import type { ToolDef } from '../src/tools/ToolDef.js'

/**
 * The OpenAI SDK is mocked at the module level: `new OpenAI(...)` becomes a
 * stub that remembers its constructor options and hands back a chat client
 * whose `completions.create` is a controllable mock. No network call is ever
 * made.
 */
const mocks = vi.hoisted(() => {
  const createMock = vi.fn<(request: unknown) => Promise<unknown>>()
  const clientOptions: Array<{ apiKey: string; baseURL: string }> = []
  return { createMock, clientOptions }
})

vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: mocks.createMock } }

    constructor(options: { apiKey: string; baseURL: string }) {
      mocks.clientOptions.push(options)
    }
  },
}))

type WireToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type WireMessage = { role: string; content: string | null; tool_calls?: WireToolCall[] }

function reply(
  finishReason: string,
  message: WireMessage,
): { choices: Array<{ index: number; finish_reason: string; message: WireMessage }> } {
  return { choices: [{ index: 0, finish_reason: finishReason, message }] }
}

const cpuTool: ToolDef = {
  name: 'getCpuUtilization',
  description: 'CPU usage of a service over a window',
  parameters: {
    type: 'object',
    required: ['serviceId'],
    properties: { serviceId: { type: 'string' } },
  },
}

function makeProvider(): GrokProvider {
  return new GrokProvider({ apiKey: 'test-api-key' })
}

beforeEach(() => {
  mocks.createMock.mockReset()
  mocks.clientOptions.length = 0
})

describe('GrokProvider.complete', () => {
  it('returns a text completion for a plain user turn', async () => {
    mocks.createMock.mockResolvedValue(reply('stop', { role: 'assistant', content: 'Hello there' }))

    const result = await makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] })

    expect(result).toEqual({ kind: 'text', content: 'Hello there', stopReason: 'end_turn' })
    expect(mocks.createMock.mock.calls[0]?.[0]).toMatchObject({
      model: GROK_DEFAULT_MODEL,
      messages: [{ role: 'user', content: 'Hi' }],
    })
    const request = mocks.createMock.mock.calls[0]?.[0] as { tools?: unknown }
    expect(request.tools).toBeUndefined()
  })

  it('maps length to a truncated text completion', async () => {
    mocks.createMock.mockResolvedValue(reply('length', { role: 'assistant', content: 'partial' }))

    const result = await makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] })

    expect(result).toEqual({ kind: 'text', content: 'partial', stopReason: 'max_tokens' })
  })

  it('passes systemPrompt and maxTokens to the request', async () => {
    mocks.createMock.mockResolvedValue(reply('stop', { role: 'assistant', content: 'ok' }))

    await makeProvider().complete({
      messages: [{ role: 'user', content: 'Hi' }],
      systemPrompt: 'Be concise.',
      maxTokens: 512,
    })

    const request = mocks.createMock.mock.calls[0]?.[0] as {
      messages: Array<{ role: string }>
      max_tokens?: number
    }
    expect(request.messages[0]).toEqual({ role: 'system', content: 'Be concise.' })
    expect(request.max_tokens).toBe(512)
  })

  it('returns tool calls parsed out of the response, with tools in the request', async () => {
    mocks.createMock.mockResolvedValue(
      reply('tool_calls', {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_abc',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"api"}' },
          },
        ],
      }),
    )

    const result = await makeProvider().complete({
      messages: [{ role: 'user', content: 'What is the CPU usage of api?' }],
      tools: [cpuTool],
    })

    expect(result).toEqual({
      kind: 'tool_calls',
      toolCalls: [{ id: 'call_abc', name: 'getCpuUtilization', input: { serviceId: 'api' } }],
      stopReason: 'tool_calls',
    })
    const request = mocks.createMock.mock.calls[0]?.[0] as { tools?: unknown[] }
    expect(request.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'getCpuUtilization',
          description: 'CPU usage of a service over a window',
          parameters: {
            type: 'object',
            required: ['serviceId'],
            properties: { serviceId: { type: 'string' } },
          },
        },
      },
    ])
  })

  it('threads multiple tool-call rounds into the exact OpenAI message shape', async () => {
    mocks.createMock.mockResolvedValue(
      reply('tool_calls', {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_d',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"web"}' },
          },
          {
            id: 'call_e',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"db"}' },
          },
        ],
      }),
    )

    const messages = [
      { role: 'user' as const, content: 'What is the CPU usage of api?' },
      {
        role: 'assistant' as const,
        toolCalls: [{ id: 'call_a', name: 'getCpuUtilization', input: { serviceId: 'api' } }],
      },
      { role: 'tool' as const, toolCallId: 'call_a', output: '{"cpu":12.5}' },
      { role: 'user' as const, content: 'Now check web and db.' },
      {
        role: 'assistant' as const,
        toolCalls: [
          { id: 'call_b', name: 'getCpuUtilization', input: { serviceId: 'web' } },
          { id: 'call_c', name: 'getCpuUtilization', input: { serviceId: 'db' } },
        ],
      },
      { role: 'tool' as const, toolCallId: 'call_b', output: '{"cpu":3.5}' },
      { role: 'tool' as const, toolCallId: 'call_c', output: '{"cpu":9.1}' },
    ]

    await makeProvider().complete({ messages })

    const request = mocks.createMock.mock.calls[0]?.[0] as { messages: unknown[] }
    expect(request.messages).toEqual([
      // Fresh user turn.
      { role: 'user', content: 'What is the CPU usage of api?' },
      // Assistant round 1: tool call with null content and JSON-string args.
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_a',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"api"}' },
          },
        ],
      },
      // Round 1 result, echoed back under the exact call id.
      { role: 'tool', tool_call_id: 'call_a', content: '{"cpu":12.5}' },
      { role: 'user', content: 'Now check web and db.' },
      // Round 2: two calls on one assistant message...
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_b',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"web"}' },
          },
          {
            id: 'call_c',
            type: 'function',
            function: { name: 'getCpuUtilization', arguments: '{"serviceId":"db"}' },
          },
        ],
      },
      // ...answered by one separate tool message per id (never batched).
      { role: 'tool', tool_call_id: 'call_b', content: '{"cpu":3.5}' },
      { role: 'tool', tool_call_id: 'call_c', content: '{"cpu":9.1}' },
    ])
  })

  it('rejects a malformed ToolDef before calling the SDK', async () => {
    const provider = makeProvider()
    await expect(
      provider.complete({
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [{ ...cpuTool, name: 'get.cpu' }],
      }),
    ).rejects.toBeInstanceOf(ProviderError)

    expect(mocks.createMock).not.toHaveBeenCalled()
  })

  it('rejects a tool result whose call id was never issued by an assistant turn', async () => {
    const provider = makeProvider()
    await expect(
      provider.complete({
        messages: [{ role: 'tool', toolCallId: 'call_ghost', output: '{"x":1}' }],
      }),
    ).rejects.toBeInstanceOf(ProviderError)
    expect(mocks.createMock).not.toHaveBeenCalled()
  })

  it('rejects tool call arguments that are not valid JSON', async () => {
    mocks.createMock.mockResolvedValue(
      reply('tool_calls', {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_x', type: 'function', function: { name: 'broken', arguments: 'not-json' } },
        ],
      }),
    )

    await expect(
      makeProvider().complete({ messages: [{ role: 'user', content: 'Go' }] }),
    ).rejects.toMatchObject({ name: 'ProviderError', providerId: 'grok' })
  })

  it('wraps SDK failures in a ProviderError with cause', async () => {
    mocks.createMock.mockRejectedValue(new Error('rate limited'))

    await expect(
      makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      providerId: 'grok',
      cause: new Error('rate limited'),
    })
  })

  it('rejects content-filtered responses with a ProviderError', async () => {
    mocks.createMock.mockResolvedValue(
      reply('content_filter', { role: 'assistant', content: null }),
    )

    await expect(
      makeProvider().complete({ messages: [{ role: 'user', content: 'Hi' }] }),
    ).rejects.toMatchObject({
      name: 'ProviderError',
      providerId: 'grok',
    })
  })

  it('points the OpenAI client at Grok by default, honoring baseURL overrides', async () => {
    mocks.createMock.mockResolvedValue(reply('stop', { role: 'assistant', content: 'ok' }))

    await new GrokProvider({ apiKey: 'k1' }).complete({
      messages: [{ role: 'user', content: 'Hi' }],
    })
    await new GrokProvider({ apiKey: 'k2', baseURL: 'https://eu-west-1.api.x.ai/v1' }).complete({
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(mocks.clientOptions).toEqual([
      { apiKey: 'k1', baseURL: GROK_DEFAULT_BASE_URL },
      { apiKey: 'k2', baseURL: 'https://eu-west-1.api.x.ai/v1' },
    ])
  })

  it('uses the configured model', async () => {
    mocks.createMock.mockResolvedValue(reply('stop', { role: 'assistant', content: 'ok' }))

    await new GrokProvider({ apiKey: 'k', model: 'grok-4.3' }).complete({
      messages: [{ role: 'user', content: 'Hi' }],
    })

    const request = mocks.createMock.mock.calls[0]?.[0] as { model?: string }
    expect(request.model).toBe('grok-4.3')
  })

  it('rejects an apiKey-less construction', () => {
    expect(() => new GrokProvider({ apiKey: '' })).toThrow(ProviderError)
  })
})
