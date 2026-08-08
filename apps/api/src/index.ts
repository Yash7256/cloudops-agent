import { prisma } from '@cloudops/db'
import { agentCoreVersion } from '@cloudops/agent-core'

/**
 * @cloudops/api – Fastify backend (scaffolding stub).
 * The HTTP server, WebSocket stream and BullMQ jobs land here in future iterations.
 */
export const apiStub = {
  name: '@cloudops/api',
  db: isPrismaReady(prisma),
  agentCoreVersion,
}

function isPrismaReady(client: unknown): boolean {
  return typeof client === 'object' && client !== null
}
