/**
 * Repeatable job scheduler: registers a BullMQ job scheduler that enqueues
 * `healthcheck-job` every 60 seconds, proving the scheduling mechanism.
 * Phase 2 replaces this with the real anomaly-polling job.
 *
 * Idempotent: `upsertJobScheduler` reuses the existing scheduler entry across
 * runs, so this script is safe to re-run during development.
 */

import {
  HEALTHCHECK_JOB_NAME,
  HEALTHCHECK_QUEUE_NAME,
  HEALTHCHECK_REPEAT_EVERY_MS,
  HEALTHCHECK_SCHEDULER_ID,
  createQueue,
} from './index.js'

async function main(): Promise<void> {
  const queue = createQueue()
  try {
    await queue.upsertJobScheduler(
      HEALTHCHECK_SCHEDULER_ID,
      { every: HEALTHCHECK_REPEAT_EVERY_MS },
      { name: HEALTHCHECK_JOB_NAME, data: {} },
    )
    console.log(
      `[scheduler] "${HEALTHCHECK_SCHEDULER_ID}" active on ${HEALTHCHECK_QUEUE_NAME}: ` +
        `"${HEALTHCHECK_JOB_NAME}" every ${String(HEALTHCHECK_REPEAT_EVERY_MS / 1000)}s`,
    )
  } finally {
    await queue.close()
  }
}

main().catch((err: unknown) => {
  console.error(`[scheduler] fatal: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
