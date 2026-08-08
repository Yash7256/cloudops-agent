/**
 * Phase 0 exit-criteria script: exercises the real GeminiProvider and
 * GrokProvider against live APIs (keys from the validated @cloudops/config
 * `env` object) with a full getTime tool-call round trip.
 *
 * Run from the repo root via: pnpm test:providers
 * Exits 0 only when both providers succeed (CI-runnable).
 */

import { env } from '@cloudops/config'
import { performance } from 'node:perf_hooks'
import { bold, dim, green, red } from 'picocolors'
import { GeminiProvider, GrokProvider, type AgentLLM, type ToolDef } from '@cloudops/agent-core'

const SYSTEM_PROMPT = 'You are a helpful assistant with access to tools. Use them when relevant.'
const QUESTION = 'What time is it right now in Tokyo?'

/** Loose sanity check: the final answer must reference a clock time. */
const TIME_OF_DAY_PATTERN = /([01]?\d|2[0-3]):[0-5]\d|[ap]\.?m\.?/i

function requestedTimezone(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const tz = (input as Record<string, unknown>)['timezone']
  return typeof tz === 'string' && tz.trim() !== '' ? tz.trim() : undefined
}

/** Loose validation: mentions Tokyo, or is a syntactically valid IANA zone. */
function isPlausibleTokyoTimezone(value: string): boolean {
  if (value.toLowerCase().includes('tokyo')) return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function currentTimeIso(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date())
  const field = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  return `${field('year')}-${field('month')}-${field('day')}T${field('hour')}:${field('minute')}:${field('second')}`
}

/** Real local handler: current time in the requested zone (default UTC). */
const getTimeTool: ToolDef = {
  name: 'getTime',
  description:
    'Returns the current date and time in a given IANA time zone as an ISO 8601 string. Defaults to UTC when no time zone is given.',
  parameters: {
    type: 'object',
    properties: {
      timezone: {
        type: 'string',
        description: 'IANA time zone name, e.g. "Asia/Tokyo", "Europe/Paris" or "UTC"',
      },
    },
  },
  handler: (input: unknown) => {
    const zone = requestedTimezone(input) ?? 'UTC'
    try {
      return Promise.resolve(currentTimeIso(zone))
    } catch {
      return Promise.resolve({ error: `unknown IANA time zone "${zone}"` })
    }
  },
}

function describeToolCalls(calls: { name: string; input: Record<string, unknown> }[]): string {
  return calls
    .map((c) => {
      const args = Object.entries(c.input)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join(', ')
      return `${c.name}(${args})`
    })
    .join(', ')
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? ` — ${err.cause.message}` : ''
    return `${err.message}${cause}`
  }
  return String(err)
}

async function runRoundTrip(label: string, provider: AgentLLM): Promise<boolean> {
  const started = performance.now()
  try {
    const first = await provider.complete({
      messages: [{ role: 'user', content: QUESTION }],
      systemPrompt: SYSTEM_PROMPT,
      tools: [getTimeTool],
    })

    if (first.kind !== 'tool_calls') {
      throw new Error(
        `expected tool_calls but got kind=${first.kind} (stopReason=${first.stopReason})`,
      )
    }
    const call = first.toolCalls.find((c) => c.name === getTimeTool.name)
    if (call === undefined) {
      throw new Error(
        `model called [${describeToolCalls(first.toolCalls)}] instead of ${getTimeTool.name}`,
      )
    }
    const zone = requestedTimezone(call.input)
    if (zone === undefined) {
      throw new Error(`${getTimeTool.name} was called without a timezone argument`)
    }
    if (!isPlausibleTokyoTimezone(zone)) {
      throw new Error(`timezone "${zone}" is neither Tokyo nor a valid IANA time zone`)
    }

    const handler = getTimeTool.handler
    if (handler === undefined) {
      throw new Error(`${getTimeTool.name} has no handler`)
    }
    const output = JSON.stringify(await handler(call.input))

    const second = await provider.complete({
      messages: [
        { role: 'user', content: QUESTION },
        { role: 'assistant', toolCalls: first.toolCalls, content: first.content },
        { role: 'tool', toolCallId: call.id, output },
      ],
      systemPrompt: SYSTEM_PROMPT,
      tools: [getTimeTool],
    })

    if (second.kind !== 'text') {
      throw new Error(`expected a final text answer but got kind=${second.kind}`)
    }
    if (!TIME_OF_DAY_PATTERN.test(second.content)) {
      throw new Error(`answer contains no time-of-day reference: "${second.content.slice(0, 200)}"`)
    }

    const elapsed = ((performance.now() - started) / 1000).toFixed(1)
    console.log(green(`✓ ${label}: tool call round trip succeeded (${elapsed}s)`))
    console.log(dim(`    tool call → getTime(timezone: "${zone}")`))
    console.log(dim(`    answer    → ${second.content.replace(/\s+/g, ' ').slice(0, 140)}`))
    return true
  } catch (err) {
    const elapsed = ((performance.now() - started) / 1000).toFixed(1)
    console.log(red(`✗ ${label}: FAILED after ${elapsed}s — ${describeError(err)}`))
    return false
  }
}

async function main(): Promise<void> {
  console.log(bold('test:providers — live round-trip tool calling (Gemini + Grok)'))
  const results: [string, boolean][] = []
  for (const [label, provider] of [
    ['GeminiProvider', new GeminiProvider({ apiKey: env.GEMINI_API_KEY })],
    ['GrokProvider', new GrokProvider({ apiKey: env.GROK_API_KEY })],
  ] as const) {
    results.push([label, await runRoundTrip(label, provider)])
  }

  const passed = results.filter(([, ok]) => ok).length
  const summary = `Results: ${String(passed)}/${String(results.length)} providers passed`
  console.log()
  console.log(passed === results.length ? green(bold(summary)) : red(bold(summary)))
  process.exitCode = passed === results.length ? 0 : 1
}

main().catch((err: unknown) => {
  console.error(red(`Fatal: ${describeError(err)}`))
  process.exitCode = 1
})
