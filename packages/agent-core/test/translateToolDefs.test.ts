import { describe, expect, it } from 'vitest'
import { ProviderError } from '../src/errors.js'
import { toGeminiFunctionDeclarations, toGrokTools } from '../src/providers/translateToolDefs.js'
import type { ToolDef } from '../src/tools/ToolDef.js'

function tool(name: string, parameters?: ToolDef['parameters']): ToolDef {
  return {
    name,
    description: `Description of ${name}`,
    ...(parameters !== undefined ? { parameters } : {}),
  }
}

describe('toGeminiFunctionDeclarations', () => {
  it('carries name and description, and omits parameters for argument-less tools', () => {
    const [decl] = toGeminiFunctionDeclarations([tool('getCpuUtilization')])
    expect(decl).toMatchObject({
      name: 'getCpuUtilization',
      description: 'Description of getCpuUtilization',
    })
    expect(decl?.parameters).toBeUndefined()
  })

  it('maps a full object schema with nested types and required lists', () => {
    const [decl] = toGeminiFunctionDeclarations([
      tool('getCpuUtilization', {
        type: 'object',
        required: ['serviceId'],
        properties: {
          serviceId: { type: 'string', description: 'The ECS service to inspect' },
          duration: { type: 'integer', description: 'Window, in seconds' },
          tags: { type: 'array', items: { type: 'string' } },
          region: { type: 'string', enum: ['us-east-1', 'us-west-2'] },
          config: {
            type: 'object',
            required: ['limit'],
            properties: { limit: { type: 'number', format: 'double', nullable: true } },
          },
        },
      }),
    ])
    expect(decl?.parameters).toEqual({
      type: 'object',
      required: ['serviceId'],
      properties: {
        serviceId: { type: 'string', description: 'The ECS service to inspect' },
        duration: { type: 'integer', description: 'Window, in seconds' },
        tags: { type: 'array', items: { type: 'string' } },
        region: { type: 'string', format: 'enum', enum: ['us-east-1', 'us-west-2'] },
        config: {
          type: 'object',
          required: ['limit'],
          properties: { limit: { type: 'number', format: 'double', nullable: true } },
        },
      },
    })
  })

  it('rejects tool names that violate the Gemini naming pattern', () => {
    expect(() => toGeminiFunctionDeclarations([tool('get-cpu-utilization')])).toThrow(ProviderError)
    expect(() => toGeminiFunctionDeclarations([tool('1getCpu')])).toThrow(ProviderError)
    expect(() => toGeminiFunctionDeclarations([tool('a'.repeat(65))])).toThrow(ProviderError)
    expect(() => toGeminiFunctionDeclarations([tool('get_cpu_2')])).not.toThrow(ProviderError)
  })

  it('rejects a non-object top-level parameters schema', () => {
    expect(() =>
      toGeminiFunctionDeclarations([tool('getCpuUtilization', { type: 'string' })]),
    ).toThrow(/must be an object schema/)
  })

  it('rejects an object schema without any properties', () => {
    expect(() =>
      toGeminiFunctionDeclarations([tool('getCpuUtilization', { type: 'object' })]),
    ).toThrow(ProviderError)
  })

  it('rejects tuple items (an array of element schemas)', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('addNumbers', {
          type: 'object',
          properties: { values: { type: 'array', items: [{ type: 'number' }] } },
        }),
      ]),
    ).toThrow(ProviderError)
  })

  it('rejects array schemas without items', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('listThings', { type: 'object', properties: { things: { type: 'array' } } }),
      ]),
    ).toThrow(ProviderError)
  })

  it('rejects non-string enum literals', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('setLevel', {
          type: 'object',
          properties: { level: { type: 'string', enum: [1, 2] } },
        }),
      ]),
    ).toThrow(ProviderError)
  })

  it('rejects ignored JSON Schema keywords instead of dropping them', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('getCpu', {
          type: 'object',
          properties: { serviceId: { type: 'string', example: 'web' } },
        }),
      ]),
    ).toThrow(ProviderError)
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('getCpu', {
          type: 'object',
          properties: { serviceId: { type: 'string', pattern: '^[a-z]+$' } },
        }),
      ]),
    ).toThrow(ProviderError)
  })

  it('passes through valid per-type formats', () => {
    const [decl] = toGeminiFunctionDeclarations([
      tool('formatting', {
        type: 'object',
        properties: {
          at: { type: 'string', format: 'date-time' },
          ratio: { type: 'number', format: 'float' },
          count: { type: 'integer', format: 'int64' },
        },
      }),
    ])
    expect(decl?.parameters?.properties).toMatchObject({
      at: { type: 'string', format: 'date-time' },
      ratio: { type: 'number', format: 'float' },
      count: { type: 'integer', format: 'int64' },
    })
  })

  it('rejects formats the target type cannot express', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('bad', {
          type: 'object',
          properties: { flag: { type: 'boolean', format: 'date-time' } },
        }),
      ]),
    ).toThrow(ProviderError)
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('bad', { type: 'object', properties: { n: { type: 'number', format: 'int32' } } }),
      ]),
    ).toThrow(ProviderError)
  })

  it('rejects keywords attached to the wrong type', () => {
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('bad', { type: 'object', properties: { s: { type: 'string', required: ['x'] } } }),
      ]),
    ).toThrow(ProviderError)
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('bad', {
          type: 'object',
          properties: { s: { type: 'string', items: { type: 'string' } } },
        }),
      ]),
    ).toThrow(ProviderError)
    expect(() =>
      toGeminiFunctionDeclarations([
        tool('bad', { type: 'object', properties: { s: { type: 'boolean', minItems: 1 } } }),
      ]),
    ).toThrow(ProviderError)
  })
})

describe('toGrokTools', () => {
  it('carries name and description, and omits parameters for argument-less tools', () => {
    const [decl] = toGrokTools([tool('getCpuUtilization')])
    expect(decl).toEqual({
      type: 'function',
      function: { name: 'getCpuUtilization', description: 'Description of getCpuUtilization' },
    })
  })

  it('passes ToolDef.parameters through verbatim, including constructs Gemini rejects', () => {
    const parameters: ToolDef['parameters'] = {
      type: 'object',
      properties: {
        values: { type: 'array', items: [{ type: 'number' }, { type: 'string' }] },
        level: { type: 'string', enum: [1, 'high'] },
        anything: { type: 'object' },
      },
    }
    const [decl] = toGrokTools([tool('passthrough', parameters)])
    expect(decl?.function.parameters).toEqual(parameters)
  })

  it('allows dashes in tool names (unlike Gemini)', () => {
    expect(() => toGrokTools([tool('get-cpu-utilization')])).not.toThrow(ProviderError)
    expect(() => toGrokTools([tool('get_cpu_utl')])).not.toThrow(ProviderError)
  })

  it('rejects tool names outside the OpenAI pattern', () => {
    expect(() => toGrokTools([tool('get.cpu')])).toThrow(ProviderError)
    expect(() => toGrokTools([tool('a'.repeat(65))])).toThrow(ProviderError)
    expect(() => toGrokTools([tool('')])).toThrow(ProviderError)
  })

  it('rejects duplicate tool names', () => {
    expect(() => toGrokTools([tool('dup'), tool('other'), tool('dup')])).toThrow(ProviderError)
  })

  it('rejects parameters that violate the JSON Schema fragment', () => {
    const malformedOne = { type: 'blob' } as unknown as ToolDef['parameters']
    const malformedTwo = { type: 'object', properties: 'nope' } as unknown as ToolDef['parameters']
    expect(() => toGrokTools([tool('getCpu', malformedOne)])).toThrow(ProviderError)
    expect(() => toGrokTools([tool('getCpu', malformedTwo)])).toThrow(ProviderError)
  })
})
