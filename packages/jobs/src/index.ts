import { Queue } from 'bullmq'
import type { ConnectionOptions } from 'bullmq'
import { env } from '@cloudops/config'

/**
 * @cloudops/jobs – BullMQ orchestration layer.
 *
 * Kept as its own workspace package (rather than living inside agent-core)
 * on purpose: agent-core is the provider-agnostic LLM contract (messages,
 * tools, completions), while queues/workers/schedulers are *infrastructure
 * concerns* — they consume agent-core services but define no LLM semantics.
 * Phase 2 real jobs (anomaly polling) will import agents/tools from
 * agent-core here, keeping the two layers independently testable.
 */

/** Queue holding all health/observability plumbing for now. */
export const HEALTHCHECK_QUEUE_NAME = 'healthcheck'

/** Placeholder job: proves producer/consumer round trip; logs and resolves. */
export const HEALTHCHECK_JOB_NAME = 'healthcheck-job'

/** How often the scheduler enqueues the healthcheck job (ms). */
export const HEALTHCHECK_REPEAT_EVERY_MS = 60_000

/** Id of the repeatable scheduler entry (idempotent across re-runs). */
export const HEALTHCHECK_SCHEDULER_ID = 'healthcheck-scheduler'

/**
 * Parses a `redis://`-style URL into the connection shape BullMQ/ioredis
 * expects (host/port/username/password) — keeps our single validated
 * REDIS_URL env var as the one source of truth.
 */
export function redisConnectionOptions(url: string): ConnectionOptions {
  const parsed = new URL(url)
  const options: ConnectionOptions = {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
  }
  if (parsed.username) options.username = decodeURIComponent(parsed.username)
  if (parsed.password) options.password = decodeURIComponent(parsed.password)
  return options
}

/** Queue instance bound to the validated REDIS_URL from @cloudops/config. */
export function createQueue(): Queue {
  return new Queue(HEALTHCHECK_QUEUE_NAME, { connection: redisConnectionOptions(env.REDIS_URL) })
}

export type { Queue } from 'bullmq'
export type { Worker } from 'bullmq'
