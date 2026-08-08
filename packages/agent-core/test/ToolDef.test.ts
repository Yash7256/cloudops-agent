import { describe, expect, it } from 'vitest'
import { jsonSchemaSchema, toolDefSchema } from '../src/tools/ToolDef.js'

const asyncHandler = (input: unknown): Promise<unknown> => Promise.resolve(input)

describe('jsonSchemaSchema (parameters fragment)', () => {
  it('accepts a minimal schema fragment', () => {
    const result = jsonSchemaSchema.safeParse({ type: 'object' })
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.type).toBe('object')
  })

  it('accepts deeply nested object parameters', () => {
    const schema = {
      type: 'object',
      required: ['serviceId'],
      properties: {
        serviceId: { type: 'string', description: 'The ECS service to inspect' },
        since: { type: 'number' },
        tags: {
          type: 'array',
          items: { type: 'string', enum: ['prod', 'staging'] },
        },
      },
    }
    const result = jsonSchemaSchema.safeParse(schema)
    expect(result.success).toBe(true)

    if (result.success) {
      expect(result.data.required?.[0]).toBe('serviceId')
      expect(result.data.properties?.tags).toMatchObject({
        type: 'array',
        items: { type: 'string', enum: ['prod', 'staging'] },
      })
    }
  })

  it('accepts a tuple of item schemas for arrays', () => {
    const result = jsonSchemaSchema.safeParse({
      type: 'array',
      items: [{ type: 'string' }, { type: 'number' }],
    })
    expect(result.success).toBe(true)
  })

  it('rejects an unknown type keyword', () => {
    const result = jsonSchemaSchema.safeParse({ type: 'float' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message.toLowerCase()).toContain('invalid enum')
    }
  })

  it('rejects an empty enum array', () => {
    const result = jsonSchemaSchema.safeParse({ type: 'string', enum: [] })
    expect(result.success).toBe(false)
  })

  it('rejects a non-object properties map', () => {
    const result = jsonSchemaSchema.safeParse({ type: 'object', properties: 'nope' })
    expect(result.success).toBe(false)
  })
})

describe('toolDefSchema', () => {
  it('accepts a fully-specified tool with a handler', () => {
    const result = toolDefSchema.safeParse({
      name: 'getCpuUtilization',
      description: 'CPU usage of a service over a window',
      parameters: {
        type: 'object',
        required: ['serviceId'],
        properties: { serviceId: { type: 'string' } },
      },
      handler: asyncHandler,
    })
    expect(result.success).toBe(true)
  })

  it('accepts a declaration-only tool (no handler, no parameters)', () => {
    const result = toolDefSchema.safeParse({
      name: 'getCpuUtilization',
      description: 'CPU usage of a service',
    })
    expect(result.success).toBe(true)
  })

  it('rejects a tool missing name', () => {
    const result = toolDefSchema.safeParse({ description: 'no name here' })
    expect(result.success).toBe(false)
    if (!result.success) {
      const flat = result.error.flatten().fieldErrors
      expect(flat.name).toBeDefined()
    }
  })

  it('rejects a tool with an empty/blank description', () => {
    const result = toolDefSchema.safeParse({ name: 'x', description: '' })
    expect(result.success).toBe(false)
  })

  it('rejects a handler that is not a function', () => {
    const result = toolDefSchema.safeParse({
      name: 'x',
      description: 'y',
      handler: 'not-a-function',
    })
    expect(result.success).toBe(false)
  })

  it('rejects parameters that violate the JSON Schema fragment', () => {
    const result = toolDefSchema.safeParse({
      name: 'x',
      description: 'y',
      parameters: { type: 'blob' },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.join('.') === 'parameters.type')).toBe(true)
    }
  })

  it('infers handler type as (input: unknown) => Promise<unknown>', async () => {
    const parsed = toolDefSchema.parse({
      name: 'echo',
      description: 'echo input',
      handler: asyncHandler,
    })
    const out = await parsed.handler?.('anything')
    expect(out).toBe('anything')
  })
})
