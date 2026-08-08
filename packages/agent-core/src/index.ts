export { toolDefSchema, toolHandlerSchema, jsonSchemaSchema } from './tools/ToolDef.js'
export type { ToolDef, ToolHandler, JsonSchema } from './tools/ToolDef.js'
export type {
  AgentLLM,
  AgentCompleteParams,
  AgentCompletionResult,
  AgentTextCompletion,
  AgentToolCompletion,
  AgentMessage,
  AgentUserMessage,
  AgentAssistantMessage,
  AgentToolResultMessage,
  AgentToolCall,
  AgentStopReason,
} from './providers/AgentLLM.js'
export { toGeminiFunctionDeclarations, toGrokTools } from './providers/translateToolDefs.js'
export type { GeminiFunctionDeclaration, GrokFunctionTool } from './providers/translateToolDefs.js'
export { GeminiProvider, GEMINI_DEFAULT_MODEL } from './providers/GeminiProvider.js'
export type { GeminiProviderConfig } from './providers/GeminiProvider.js'
export {
  GrokProvider,
  GROK_DEFAULT_MODEL,
  GROK_DEFAULT_BASE_URL,
} from './providers/GrokProvider.js'
export type { GrokProviderConfig } from './providers/GrokProvider.js'
export { ProviderError } from './errors.js'

/** Scaffold constant kept for the workspace smoke tests. */
export const agentCoreVersion: string = '0.1.0'
