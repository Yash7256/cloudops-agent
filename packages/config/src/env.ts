import { config as loadDotenv } from 'dotenv'
import { z } from 'zod'

/**
 * Load .env only outside of production. In production the environment is
 * expected to be injected by the runtime (Docker/K8s/CI) instead.
 */
const rawNodeEnv = process.env.NODE_ENV
if (rawNodeEnv !== 'production') {
  loadDotenv()
}

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required'),
  GROK_API_KEY: z.string().min(1, 'GROK_API_KEY is required'),
  SLACK_BOT_TOKEN: z.string().optional(),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
})

export type Env = z.infer<typeof envSchema>

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const missing: string[] = []
  const invalid: string[] = []

  for (const issue of parsed.error.issues) {
    const varName = issue.path.join('.')

    const isMissing =
      issue.code === 'invalid_type' &&
      (issue.message === 'Required' || issue.received === 'undefined')

    if (isMissing) {
      missing.push(varName)
    } else {
      invalid.push(`${varName} (${issue.message})`.trim())
    }
  }

  const lines: string[] = ['Environment validation failed:']
  if (missing.length > 0) {
    lines.push(`  Missing required variable(s): ${missing.join(', ')}`)
  }
  if (invalid.length > 0) {
    lines.push(`  Invalid variable(s): ${invalid.join(', ')}`)
  }
  lines.push(
    '  Fix by copying .env.example to .env (or exporting the variables in your shell), then restart.',
  )

  throw new Error(lines.join('\n'))
}

/** Typed, validated environment. Import this instead of touching process.env. */
export const env: Env = parsed.data
export { envSchema }
