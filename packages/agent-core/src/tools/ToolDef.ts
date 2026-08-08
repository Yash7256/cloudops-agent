import { z } from 'zod'

/**
 * Recursive TS shape of a JSON Schema fragment, mirroring exactly what
 * {@link jsonSchemaSchema} validates. Declared explicitly because TypeScript
 * cannot infer a type referenced from its own initializer (TS7022/TS7024).
 */
export interface JsonSchema {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  /** Closed set of allowed values; when present must contain ≥1 literal. */
  enum?: unknown[]
  /** Object property names that must be present in a valid argument object. */
  required?: string[]
  /** Object children; each value is itself a JSON Schema fragment. */
  properties?: Record<string, JsonSchema>
  /**
   * Array element schema — a single schema applying to every element, or a
   * tuple of schemas for positional (variadic) elements.
   */
  items?: JsonSchema | JsonSchema[]
  /** Provider-specific JSON Schema keywords; ignored, but preserved. */
  [key: string]: unknown
}

/**
 * Zod schema for a JSON Schema fragment describing a single tool parameter.
 *
 * A *restricted surface* of JSON Schema — exactly the keywords the provider
 * adapters understand (type, description, enum, required, properties, items)
 * — but permissive: unknown keywords (e.g. `format`, `example`) round-trip
 * without validation errors on either side. Structural objects only; no
 * expression/substitution evaluation.
 *
 * The schema is recursive (properties/items nest arbitrarily deep). Values
 * satisfying it are `JsonSchema` at compile time and runtime.
 */
export const jsonSchemaSchema: z.ZodType<JsonSchema> = z.lazy(() =>
  z
    .object({
      type: z.enum(['string', 'number', 'integer', 'boolean', 'array', 'object']),
      description: z.string().optional(),
      /**
       * Closed set of allowed values. Optional, but when present must contain
       * at least one literal.
       */
      enum: z.array(z.unknown()).min(1).optional(),
      /**
       * Names of properties that must be present in a valid argument object.
       */
      required: z.array(z.string()).optional(),
      /** Object children. Each value is itself a JSON Schema fragment. */
      properties: z.record(z.lazy(() => jsonSchemaSchema)).optional(),
      /**
       * Array element schema. Either a single schema that applies to every
       * element, or a tuple of schemas for positional (variadic) elements.
       */
      items: z
        .union([z.lazy(() => jsonSchemaSchema), z.array(z.lazy(() => jsonSchemaSchema))])
        .optional(),
    })
    .passthrough(),
)

/** Runtime handler attached to an executable tool.
 *
 * Receives the *parsed* argument object (already JSON-decoded by the adapter)
 * and returns an arbitrary JSON-serializable payload that is fed back to the
 * model as the tool result. Handlers must not throw: providers should catch
 * and convert errors into a structured error string.
 */
export const toolHandlerSchema = z.function().args(z.unknown()).returns(z.promise(z.unknown()))

/** Runtime type of a tool handler: `(input: unknown) => Promise<unknown>`. */
export type ToolHandler = z.infer<typeof toolHandlerSchema>

/**
 * Zod schema describing a single tool available to the agent.
 *
 * `handler` is optional because some ToolDefs are *declarations only*: they
 * describe a capability the model may call, but the actual execution is
 * resolved by the caller (e.g. an allow-listed remote action) rather than by
 * the local process. Tools being offered to the model always carry `handler`;
 * parsing succeeds for both forms.
 */
export const toolDefSchema = z.object({
  /** Unique identifier used by the model and the provider adapters. */
  name: z.string().min(1, 'ToolDef.name is required'),
  /** Purpose/usage guide shown to the model so it knows when to call the tool. */
  description: z.string().min(1, 'ToolDef.description is required'),
  /** JSON Schema describing the arguments the model must produce. */
  parameters: jsonSchemaSchema.optional(),
  handler: toolHandlerSchema.optional(),
})

/**
 * Inferred TypeScript type for a tool. Equivalent to:
 * ```ts
 * { name: string; description: string;
 *   parameters?: JsonSchema; handler?: (input: unknown) => Promise<unknown> }
 * ```
 */
export type ToolDef = z.infer<typeof toolDefSchema>
