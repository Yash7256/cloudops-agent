/**
 * Typed error raised by every provider adapter in agent-core.
 *
 * Consumers can catch `ProviderError` to distinguish provider failures
 * (network errors, bad API keys, malformed ToolDefs, blocked generations)
 * from their own business errors. The underlying failure is preserved in
 * `cause` when the error originated inside the provider SDK.
 */
export interface ProviderErrorOptions {
  /** Underlying error that triggered this failure, if any. */
  cause?: unknown
}

export class ProviderError extends Error {
  /** Short stable identifier of the provider that raised the error. */
  readonly providerId: string

  constructor(providerId: string, message: string, options: ProviderErrorOptions = {}) {
    super(message, { cause: options.cause })
    this.name = 'ProviderError'
    this.providerId = providerId
  }
}
