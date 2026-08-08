/**
 * Smoke test for @cloudops/db: writes and reads back a single HealthCheck row
 * through the exported singleton Prisma client, proving the full stack
 * (docker postgres -> prisma migrate -> generated client) works end to end.
 */

import { prisma } from '../index.js'

async function main(): Promise<void> {
  const created = await prisma.healthCheck.create({ data: {} })
  const fetched = await prisma.healthCheck.findUnique({ where: { id: created.id } })

  if (fetched === null) {
    throw new Error(`HealthCheck row ${String(created.id)} was not found after insert`)
  }
  if (fetched.createdAt.getTime() !== created.createdAt.getTime()) {
    throw new Error('createdAt mismatch between insert and read-back')
  }

  console.log(
    `\u2713 smoke: HealthCheck#${String(fetched.id)} created and read back ` +
      `(createdAt=${fetched.createdAt.toISOString()})`,
  )
}

main().catch((err: unknown) => {
  console.error(`\u2717 smoke: FAILED \u2014 ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
