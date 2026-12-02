/**
 * Aggregate-endpoint namespacing: tools/prompts/resources of downstream
 * servers are exposed as `<server>__<name>`. Splitting matches against the
 * known server names (longest first) because server names may themselves
 * contain underscores.
 */

/** What sits between the server name and the downstream name. */
const NAMESPACE_SEPARATOR = '__';

/**
 * Prefixes a downstream name or URI with its server's name.
 *
 * @param serverName - The server the name belongs to.
 * @param name - The tool name, prompt name or resource URI as the server knows it.
 * @returns `<serverName>__<name>`.
 */
export function namespaceName(serverName: string, name: string): string {
  return `${serverName}${NAMESPACE_SEPARATOR}${name}`;
}

/**
 * Namespaces a listed tool as an aggregate shows it.
 *
 * @typeParam T - The tool's shape.
 * @param serverName - The server it belongs to.
 * @param tool - The tool as the server listed it; not mutated.
 * @returns A copy whose `name` is `<serverName>__<name>`.
 */
export function namespaceTool<T extends { name: string }>(serverName: string, tool: T): T {
  return { ...tool, name: namespaceName(serverName, tool.name) };
}

/**
 * Namespaces a listed prompt as an aggregate shows it.
 *
 * @typeParam T - The prompt's shape.
 * @param serverName - The server it belongs to.
 * @param prompt - The prompt as the server listed it; not mutated.
 * @returns A copy whose `name` is `<serverName>__<name>`.
 */
export function namespacePrompt<T extends { name: string }>(serverName: string, prompt: T): T {
  return { ...prompt, name: namespaceName(serverName, prompt.name) };
}

/**
 * Namespaces a listed resource as an aggregate shows it.
 *
 * @typeParam T - The resource's shape.
 * @param serverName - The server it belongs to.
 * @param resource - The resource as the server listed it; not mutated.
 * @returns A copy whose `uri` and `name` are prefixed; a missing `name` stays missing.
 */
export function namespaceResource<T extends { uri: string; name?: string }>(serverName: string, resource: T): T {
  return { ...resource, uri: namespaceName(serverName, resource.uri), ...namespacedName(serverName, resource.name) };
}

/**
 * Namespaces a listed resource template as an aggregate shows it.
 *
 * @typeParam T - The template's shape.
 * @param serverName - The server it belongs to.
 * @param template - The template as the server listed it; not mutated.
 * @returns A copy whose `uriTemplate` and `name` are prefixed; a missing `name` stays missing.
 *
 * @remarks
 * The URI template is prefixed so that a read of a URI expanded from it routes back to this server.
 */
export function namespaceResourceTemplate<T extends { uriTemplate: string; name?: string }>(
  serverName: string,
  template: T,
): T {
  return {
    ...template,
    uriTemplate: namespaceName(serverName, template.uriTemplate),
    ...namespacedName(serverName, template.name),
  };
}

/**
 * Builds the `name` field of a namespaced resource or template.
 *
 * @param serverName - The server it belongs to.
 * @param [name] - The name as the server gave it.
 * @returns `{ name }` prefixed, or nothing when the server gave none.
 */
function namespacedName(serverName: string, name?: string): { name?: string } {
  return name === undefined ? {} : { name: namespaceName(serverName, name) };
}

/** What a namespaced name names, as a refusal words it. */
export const NameKind = {
  Tool: 'tool',
  Resource: 'resource',
  Prompt: 'prompt',
  CompletionRef: 'completion ref',
} as const;
/** One of the {@link NameKind} values. */
export type NameKind = (typeof NameKind)[keyof typeof NameKind];

/**
 * Words the refusal of a namespaced name that no exposed server owns.
 *
 * @param kind - What the name names.
 * @param full - The name or URI as the caller sent it.
 * @param serverNames - The servers the name could have belonged to.
 * @returns One sentence naming the expected shape and the servers that would have matched.
 */
export function unknownNamespacedNameMessage(kind: NameKind, full: string, serverNames: readonly string[]): string {
  const noneExposed = serverNames.length === 0;
  const known = noneExposed ? 'none is exposed here' : `one of ${[...serverNames].sort().join(', ')}`;
  return `Unknown ${kind} "${full}": expected <server>__<name>, where <server> is ${known}.`;
}

/** A namespaced name taken apart. */
export interface NamespacedName {
  serverName: string;
  /** The name or URI as the server itself knows it. */
  name: string;
}

/**
 * Splits a namespaced name back into its server and the downstream name.
 *
 * @param full - The name as the aggregate exposed it.
 * @param serverNames - The servers it could belong to; the longest matching prefix wins.
 * @returns The two parts, or undefined when no server's prefix matches or nothing follows it.
 */
export function splitNamespacedName(full: string, serverNames: readonly string[]): NamespacedName | undefined {
  const byLengthDesc = [...serverNames].sort((a, b) => b.length - a.length);
  for (const serverName of byLengthDesc) {
    if (full.startsWith(serverName + NAMESPACE_SEPARATOR)) {
      const name = full.slice(serverName.length + NAMESPACE_SEPARATOR.length);
      const hasName = name.length > 0;
      if (hasName) {
        return { serverName, name };
      }
    }
  }
  return undefined;
}
