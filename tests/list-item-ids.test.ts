import { afterEach, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { runWithContext } from "../src/context.js";
import { registerTools } from "../src/tools/registry.js";

const config = { frameId: "frame-1", timezone: "UTC", token: "test-access-1", authType: "bearer" as const };

afterEach(() => vi.unstubAllGlobals());

// update_list_item and delete_list_item need both ids, and get_list_items is the only tool that can give them.
it("get_list_items prints the list id and every item id, in and out of sections", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const list = { id: "5", type: "list", attributes: { label: "Groceries", kind: "shopping", color: null, default_grocery_list: true } };
      const item = (id: string, label: string, section: string | null) => ({ id, type: "list_item", attributes: { label, status: "pending", section } });
      const body = String(url).endsWith("/lists/5") ? { data: list, included: [item("50", "Milk", "Dairy"), item("51", "Bread", null)] } : { data: [list] };
      return new Response(JSON.stringify(body), { status: 200 });
    })
  );
  const server = new McpServer({ name: "skylight", version: "t" });
  registerTools(server, { hasPlus: true, photos: false });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const req = new Request("https://w.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_list_items", arguments: { listName: "Groceries" } } }),
  });
  const res = await runWithContext({ client: new SkylightClient(config, null), config }, () => transport.handleRequest(req));
  const text = ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
  expect(text).toContain("Groceries (list ID: 5)");
  expect(text).toContain("Milk (ID: 50)");
  expect(text).toContain("Bread (ID: 51)");
});
