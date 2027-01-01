/**
 * One MCP request = one fresh McpServer bound to the grant's Skylight
 * credential. Stateless Streamable HTTP: no sessions. The only Durable Object is
 * the change counter (write-limiter.ts), reached through a per-request guard.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../api/client.js";
import { runWithContext } from "../context.js";
import { registerTools, type ToolEffect } from "../tools/registry.js";
import { guardForRequest, type LimiterNamespace } from "./limiter.js";
import type { SkylightProps } from "./props.js";

/**
 * The hosted server registers read and write tools, never uploads photos (it is
 * given no way to read a file, so upload_photo is not registered), and deletes
 * only what is named here. Each entry is a deliberate, individual
 * exception to "no destructive tools on the hosted server".
 */
export const HOSTED_EFFECTS: readonly ToolEffect[] = ["read", "write"];
export const HOSTED_DESTRUCTIVE_ALLOWLIST: readonly string[] = [
  "delete_message",
  "delete_calendar_event",
  "delete_chore",
  "delete_list",
  "delete_list_item",
  "delete_reward",
  "delete_recipe",
  "delete_meal_sitting",
  "delete_task_box_item",
];

export async function handleMcpRequest(
  request: Request,
  props: SkylightProps,
  version: string,
  env: { WRITE_LIMITER?: LimiterNamespace } = {}
): Promise<Response> {
  const config = { frameId: props.frameId, timezone: props.timezone, token: props.accessToken, authType: "bearer" as const };
  const client = new SkylightClient(config, null);

  const server = new McpServer({ name: "skylight", version });
  registerTools(server, {
    hasPlus: props.hasPlus,
    effects: HOSTED_EFFECTS,
    include: HOSTED_DESTRUCTIVE_ALLOWLIST,
    writeGuard: guardForRequest(env.WRITE_LIMITER, props.frameId),
  });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await runWithContext({ client, config }, () => transport.handleRequest(request));
  } finally {
    await transport.close().catch(() => undefined);
  }
}
