import { PrismaClient } from '@prisma/client'

/**
 * The shared Prisma client for the whole monorepo.
 * Standard global-singleton pattern: in dev (hot reload), `globalThis` keeps
 * one instance alive across reloads so the connection pool is not exhausted;
 * in production each process creates its own and discards the reference.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

export const prisma: PrismaClient = globalForPrisma.prisma ?? new PrismaClient()

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma
}
