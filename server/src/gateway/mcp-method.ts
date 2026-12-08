/** The MCP request methods the router proxies, as they are named on the wire and in the activity log. */
export const McpMethod = {
  ToolsList: 'tools/list',
  ToolsCall: 'tools/call',
  ResourcesList: 'resources/list',
  ResourceTemplatesList: 'resources/templates/list',
  ResourcesRead: 'resources/read',
  ResourcesSubscribe: 'resources/subscribe',
  ResourcesUnsubscribe: 'resources/unsubscribe',
  PromptsList: 'prompts/list',
  PromptsGet: 'prompts/get',
  CompletionComplete: 'completion/complete',
  LoggingSetLevel: 'logging/setLevel',
} as const;
export type McpMethod = (typeof McpMethod)[keyof typeof McpMethod];

/** The MCP notifications the router relays and reads, as they are named on the wire. */
export const McpNotification = {
  Progress: 'notifications/progress',
  Message: 'notifications/message',
  ResourcesUpdated: 'notifications/resources/updated',
  ToolsListChanged: 'notifications/tools/list_changed',
  PromptsListChanged: 'notifications/prompts/list_changed',
  ResourcesListChanged: 'notifications/resources/list_changed',
} as const;
export type McpNotification = (typeof McpNotification)[keyof typeof McpNotification];
