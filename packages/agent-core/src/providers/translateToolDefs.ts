import { SchemaType } from '@google/generative-ai'
import type { FunctionDeclaration, FunctionDeclarationSchema, Schema } from '@google/generative-ai'
import type OpenAI from 'openai'
import { ProviderError } from '../errors.js'
import { jsonSchemaSchema } from '../tools/ToolDef.js'
import type { ToolDef, JsonSchema } from '../tools/ToolDef.js'

/**
 * Gemini function declaration shape. This adapter-layer file is the only
 * place that translates {@link ToolDef} into the Google SDK's wire types;
 * the neutral contract in `AgentLLM.ts` deliberately stays SDK-free.
 */
export type GeminiFunctionDeclaration = FunctionDeclaration

/**
 * OpenAI-compatible function tool wire shape (what Grok's chat.completions
 * endpoint accepts). Also adapter-layer: the neutral contract in `AgentLLM.ts`
 * stays SDK-free.
 */
export type GrokFunctionTool = OpenAI.ChatCompletionFunctionTool

/**
 * Gemini's `Schema` only understands a closed subset of JSON Schema. These
 * are the keywords {@link toGeminiSchema} accepts; anything else on a
 * ToolDef parameter (e.g. `example`, `title`, `additionalProperties`) is
 * rejected with a {@link ProviderError} rather than silently dropped.
 */
const GEMINI_SCHEMA_KEYWORDS = new Set([
  'type',
  'description',
  'enum',
  'required',
  'properties',
  'items',
  'format',
  'nullable',
  'minItems',
  'maxItems',
])

/**
 * Gemini function names must match `[a-zA-Z_][a-zA-Z0-9_]{0,63}` (start with
 * a letter or underscore, alphanumerics/underscores only, max 64 chars).
 */
const GEMINI_FUNCTION_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/

const NUMBER_FORMATS = new Set(['float', 'double'])
const INTEGER_FORMATS = new Set(['int32', 'int64'])

/**
 * Translates a list of {@link ToolDef} into Gemini `functionDeclarations`.
 *
 * Mapping rules (Gemini is a *restricted* JSON Schema dialect; anything it
 * cannot represent raises a {@link ProviderError} so no tool silently loses
 * constraints):
 *  - Declarations only carry `name`, `description` and `parameters`; handlers
 *    are stripped (they never leave the process).
 *  - `parameters` must be an object schema and must declare at least one
 *    property; argument-less tools simply omit `parameters` (an empty
 *    properties object is rejected by the API).
 *  - `enum` is a string enum on string schemas (Gemini encodes it as
 *    `format: "enum"`); non-string literals are unsupported.
 *  - Tuple `items` (positional arrays) are unsupported — Gemini arrays carry
 *    one element schema.
 *  - `items` is required on array schemas and `properties` on object schemas
 *    (the API rejects both when missing/empty).
 *  - `required` passes through for objects at any nesting level.
 *  - `format` is a per-type open set: `date-time` (string), `float`/`double`
 *    (number), `int32`/`int64` (integer).
 *  - `minItems`/`maxItems` and `nullable` pass through on the types that
 *    support them.
 */
export function toGeminiFunctionDeclarations(tools: ToolDef[]): FunctionDeclaration[] {
  return tools.map((tool) => {
    if (!GEMINI_FUNCTION_NAME_PATTERN.test(tool.name)) {
      throw new ProviderError(
        'gemini',
        `Tool "${tool.name}": Gemini function names must match ${GEMINI_FUNCTION_NAME_PATTERN.source}`,
      )
    }

    const declaration: FunctionDeclaration = {
      name: tool.name,
      description: tool.description,
    }

    if (tool.parameters !== undefined) {
      if (tool.parameters.type !== 'object') {
        throw new ProviderError(
          'gemini',
          `Tool "${tool.name}": Gemini function parameters must be an object schema (got "${tool.parameters.type}")`,
        )
      }
      // ObjectSchema is a superset of FunctionDeclarationSchema (nullable is
      // allowed on the wire); the union return needs the explicit cast.
      declaration.parameters = toGeminiSchema(
        tool.parameters,
        tool.name,
        'parameters',
      ) as FunctionDeclarationSchema
    }

    return declaration
  })
}

function toGeminiSchema(schema: JsonSchema, toolName: string, path: string): Schema {
  for (const key of Object.keys(schema)) {
    if (!GEMINI_SCHEMA_KEYWORDS.has(key)) {
      throw new ProviderError(
        'gemini',
        `Tool "${toolName}" ${path}: unsupported JSON Schema keyword "${key}" (Gemini supports ${[
          'type',
          'description',
          'enum',
          'required',
          'properties',
          'items',
          'format',
          'nullable',
          'minItems',
          'maxItems',
        ].join(', ')})`,
      )
    }
  }

  const base = {
    ...(schema.description !== undefined ? { description: schema.description } : {}),
    ...(schema.nullable !== undefined
      ? { nullable: assertBoolean(schema.nullable, toolName, path, 'nullable') }
      : {}),
  }

  // `format` is an unknown passthrough keyword; validate it is a string once
  // so the per-type checks below stay type-safe.
  const format =
    schema.format === undefined ? undefined : assertFormat(schema.format, toolName, path)

  switch (schema.type) {
    case 'string': {
      if (
        schema.required !== undefined ||
        schema.properties !== undefined ||
        schema.items !== undefined
      ) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: required, properties and items are not valid on a string schema`,
        )
      }
      if (format !== undefined && format !== 'date-time' && format !== 'enum') {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: string format must be "date-time" or "enum" (got "${format}")`,
        )
      }
      if (schema.enum !== undefined) {
        for (const value of schema.enum) {
          if (typeof value !== 'string') {
            throw new ProviderError(
              'gemini',
              `Tool "${toolName}" ${path}: enum values must be strings (got ${typeof value})`,
            )
          }
        }
        return { type: SchemaType.STRING, format: 'enum', enum: schema.enum as string[], ...base }
      }
      if (format === 'enum') {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: format "enum" requires an enum`,
        )
      }
      if (schema.minItems !== undefined || schema.maxItems !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: minItems/maxItems are only valid for array schemas`,
        )
      }
      return {
        ...base,
        type: SchemaType.STRING,
        ...(format === 'date-time' ? { format: 'date-time' as const } : {}),
      }
    }

    case 'number': {
      if (format !== undefined && !NUMBER_FORMATS.has(format)) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: number format must be "float" or "double" (got "${format}")`,
        )
      }
      rejectObjectishKeywords(schema, toolName, path, 'number')
      return {
        ...base,
        type: SchemaType.NUMBER,
        ...(format === 'float' || format === 'double' ? { format } : {}),
      }
    }

    case 'integer': {
      if (format !== undefined && !INTEGER_FORMATS.has(format)) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: integer format must be "int32" or "int64" (got "${format}")`,
        )
      }
      rejectObjectishKeywords(schema, toolName, path, 'integer')
      return {
        ...base,
        type: SchemaType.INTEGER,
        ...(format === 'int32' || format === 'int64' ? { format } : {}),
      }
    }

    case 'boolean': {
      if (format !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: format is not valid for boolean schemas`,
        )
      }
      rejectObjectishKeywords(schema, toolName, path, 'boolean')
      return { ...base, type: SchemaType.BOOLEAN as const }
    }

    case 'array': {
      if (format !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: format is not valid for array schemas`,
        )
      }
      if (schema.properties !== undefined || schema.required !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: properties and required are not valid for array schemas`,
        )
      }
      if (schema.enum !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: enum is not valid for array schemas`,
        )
      }
      if (schema.items === undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: array schemas must declare items (Gemini rejects bare arrays)`,
        )
      }
      if (Array.isArray(schema.items)) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: tuple items (an array of schemas) are not supported by Gemini`,
        )
      }
      if (schema.minItems !== undefined && typeof schema.minItems !== 'number') {
        throw new ProviderError('gemini', `Tool "${toolName}" ${path}: minItems must be a number`)
      }
      if (schema.maxItems !== undefined && typeof schema.maxItems !== 'number') {
        throw new ProviderError('gemini', `Tool "${toolName}" ${path}: maxItems must be a number`)
      }
      return {
        ...base,
        type: SchemaType.ARRAY,
        items: toGeminiSchema(schema.items, toolName, `${path}[]`),
        ...(schema.minItems !== undefined ? { minItems: schema.minItems } : {}),
        ...(schema.maxItems !== undefined ? { maxItems: schema.maxItems } : {}),
      }
    }

    case 'object': {
      if (schema.items !== undefined || schema.enum !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: items and enum are not valid for object schemas`,
        )
      }
      if (format !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: format is not valid for object schemas`,
        )
      }
      if (schema.minItems !== undefined || schema.maxItems !== undefined) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: minItems/maxItems are only valid for array schemas`,
        )
      }
      if (schema.required !== undefined) {
        schema.required.forEach((name) => {
          assertString(name, toolName, path, 'required')
        })
      }
      const properties = schema.properties
      if (properties === undefined || Object.keys(properties).length === 0) {
        throw new ProviderError(
          'gemini',
          `Tool "${toolName}" ${path}: object schemas must declare at least one property (omit parameters entirely for argument-less tools)`,
        )
      }
      const mapped: Record<string, Schema> = {}
      for (const [name, property] of Object.entries(properties)) {
        mapped[name] = toGeminiSchema(property, toolName, `${path}.${name}`)
      }
      return {
        ...base,
        type: SchemaType.OBJECT,
        properties: mapped,
        ...(schema.required !== undefined ? { required: schema.required } : {}),
      }
    }
  }
}

function rejectObjectishKeywords(
  schema: JsonSchema,
  toolName: string,
  path: string,
  kind: string,
): void {
  if (schema.enum !== undefined) {
    throw new ProviderError(
      'gemini',
      `Tool "${toolName}" ${path}: enum is not valid for ${kind} schemas`,
    )
  }
  if (
    schema.required !== undefined ||
    schema.properties !== undefined ||
    schema.items !== undefined
  ) {
    throw new ProviderError(
      'gemini',
      `Tool "${toolName}" ${path}: required, properties and items are not valid for ${kind} schemas`,
    )
  }
  if (schema.minItems !== undefined || schema.maxItems !== undefined) {
    throw new ProviderError(
      'gemini',
      `Tool "${toolName}" ${path}: minItems/maxItems are only valid for array schemas`,
    )
  }
}

function assertBoolean(value: unknown, toolName: string, path: string, key: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ProviderError('gemini', `Tool "${toolName}" ${path}: ${key} must be a boolean`)
  }
  return value
}

function assertFormat(value: unknown, toolName: string, path: string): string {
  if (typeof value !== 'string') {
    throw new ProviderError('gemini', `Tool "${toolName}" ${path}: format must be a string`)
  }
  return value
}

function assertString(value: unknown, toolName: string, path: string, key: string): void {
  if (typeof value !== 'string') {
    throw new ProviderError('gemini', `Tool "${toolName}" ${path}: ${key} entries must be strings`)
  }
}

/**
 * OpenAI-compatible tool-name pattern (shared by Grok's chat.completions):
 * `[a-zA-Z0-9_-]` with a max length of 64. Unlike Gemini, dashes are allowed.
 */
const OPENAI_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

/**
 * Translates a ToolDef into Grok's OpenAI-compatible `tools` array:
 * `{ type: 'function', function: { name, description, parameters } }`.
 *
 * This is a nearly direct passthrough because our {@link ToolDef.parameters}
 * is already JSON-Schema shaped and OpenAI-compatible APIs accept full JSON
 * Schema (tuples, any-typed enums, empty-properties objects). What still
 * gets validated (and rejected with {@link ProviderError} on failure):
 *  - tool names must match `[a-zA-Z0-9_-]{1,64}` and be unique within the
 *    request (the API rejects both violations),
 *  - `parameters`, when present, must still parse against the restricted
 *    `jsonSchemaSchema` (guards against hand-built ToolDefs bypassing zod).
 * Handlers never leave the process; only the declaration goes on the wire.
 */
export function toGrokTools(tools: ToolDef[]): GrokFunctionTool[] {
  const seenNames = new Set<string>()
  const result: GrokFunctionTool[] = []
  for (const tool of tools) {
    if (!OPENAI_TOOL_NAME_PATTERN.test(tool.name)) {
      throw new ProviderError(
        'grok',
        `Tool "${tool.name}": Grok tool names must match ${OPENAI_TOOL_NAME_PATTERN.source}`,
      )
    }
    if (seenNames.has(tool.name)) {
      throw new ProviderError('grok', `Duplicate Grok tool name "${tool.name}"`)
    }
    seenNames.add(tool.name)

    if (tool.parameters !== undefined) {
      const parsed = jsonSchemaSchema.safeParse(tool.parameters)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const at = issue === undefined ? '' : ` at "${issue.path.join('.')}"`
        throw new ProviderError(
          'grok',
          `Tool "${tool.name}" parameters are not valid JSON Schema: ${issue?.message ?? 'invalid schema'}${at}`,
        )
      }
    }

    result.push({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
      },
    })
  }
  return result
}
