/** A tool's `outputSchema`, as the downstream listed it. */
export type OutputSchema = Readonly<Record<string, unknown>>;

/**
 * What each server's tools said they answer, by the name the endpoint exposes the server under.
 *
 * @remarks
 * A proxied `tools/call` result goes out through the upstream server's codec (`projectCallToolResult`), which on the
 * 2025 era wraps `structuredContent` as `{ result }` where the tool's `outputSchema` has a non-object root, as its
 * listing was wrapped (SEP-2106). The codec needs that schema, and a call carries only the tool's name, so the
 * schemas are kept from the listings that went through this endpoint. A tool not listed since the router started is
 * projected on its value alone: a non-object value is still wrapped.
 */
export class OutputSchemas {
  private readonly byServer = new Map<string, Map<string, OutputSchema>>();

  /**
   * Notes what a page of a server's tool listing said.
   *
   * @param server - The server, by its name on the endpoint.
   * @param tools - The tools, by their downstream names.
   */
  record(server: string, tools: readonly { name: string; outputSchema?: OutputSchema }[]): void {
    let byTool = this.byServer.get(server);
    if (!byTool) {
      byTool = new Map();
      this.byServer.set(server, byTool);
    }
    for (const tool of tools) {
      if (tool.outputSchema === undefined) {
        byTool.delete(tool.name);
      } else {
        byTool.set(tool.name, tool.outputSchema);
      }
    }
  }

  /**
   * Finds a tool's last listed `outputSchema`.
   *
   * @param server - The server, by its name on the endpoint.
   * @param tool - The tool's downstream name.
   * @returns The schema; undefined when the tool declared none or has not been listed here.
   */
  of(server: string, tool: string): OutputSchema | undefined {
    return this.byServer.get(server)?.get(tool);
  }
}
