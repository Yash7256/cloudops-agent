/**
 * BullMQ worker process — consumes `healthcheck` queue jobs.
 * Run with `pnpm worker:dev` (tsx watch) or `pnpm exec tsx packages/jobs/src/worker.ts`.
 */

import { Worker } from 'bullmq'
import { env } from '@cloudops/config'
import { HEALTHCHECK_JOB_NAME, HEALTHCHECK_QUEUE_NAME, redisConnectionOptions } from './index.js'

async function main(): Promise<void> {
  const worker = new Worker(
    HEALTHCHECK_QUEUE_NAME,
    async (job) => {
      if (job.name !== HEALTHCHECK_JOB_NAME) return
      const now = new Date().toISOString()
      console.log(`[healthcheck-job] #${String(job.id)} ran at ${now}`)
      await new Promise((r) => setTimeout(r, 0))
      return { ok: true, at: now }
    },
    { connection: redisConnectionOptions(env.REDIS_URL) },
  )

  worker.on('error', (err) => {
    console.error(`[worker] connection error: ${err.message}`)
  })
  worker.on('failed', (job, err) => {
    console.error(`[worker] job ${String(job?.id)} failed: ${err.message}`)
  })

  await worker.waitUntilReady()
  console.log(`[worker] listening on queue "${HEALTHCHECK_QUEUE_NAME}" (redis ${env.REDIS_URL})`)

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker] ${signal} received, closing gracefully...`)
    await worker.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err: unknown) => {
  console.error(`[worker] fatal: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
