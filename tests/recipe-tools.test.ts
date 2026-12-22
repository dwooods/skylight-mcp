/**
 * The recipe tools against a small stateful stand-in. Request shapes are the web app's own (captured 2026-12-22).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { runWithContext } from "../src/context.js";
import { registerTools } from "../src/tools/registry.js";

const config = { frameId: "frame-1", timezone: "UTC", token: "test-access-1", authType: "bearer" as const };

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const server = new McpServer({ name: "skylight", version: "t" });
  registerTools(server, { hasPlus: true, photos: false });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const req = new Request("https://w.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const res = await runWithContext({ client: new SkylightClient(config, null), config }, () => transport.handleRequest(req));
  const json = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { text: json.result.content.map((c) => c.text).join("\n"), isError: Boolean(json.result.isError) };
}

let writes: Array<{ method: string; path: string; body: unknown }>;
let requests: number;
const stored = (id: string, form: { summary: string; description: string; meal_category_id: string }) => ({
  id, type: "meal_recipe", attributes: { summary: form.summary, description: form.description }, relationships: { meal_category: { data: { id: form.meal_category_id, type: "meal_category" } } },
});

beforeEach(() => {
  writes = [];
  requests = 0;
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    requests++;
    const url = new URL(String(u));
    const path = url.pathname.replace("/api/frames/frame-1", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (method !== "GET") writes.push({ method, path: path + url.search, body });
    if (path === "/meals/categories") return json({ data: [["12", "Dinner"], ["13", "Lunch"]].map(([id, label]) => ({ id, type: "meal_category", attributes: { label } })) });
    if (method === "DELETE") return json({ meta: { deleted_sitting_ids: [] } });
    if (body) return json({ data: stored(path.split("/")[3] ?? "900", body) });
    return json({ data: stored("8", { summary: "Soup", description: "water\nsalt", meal_category_id: "12" }) });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("recipe tools", () => {
  it("create_recipe sends the app's form, under Dinner unless told otherwise, by name or ID", async () => {
    expect((await call("create_recipe", { summary: "Toast", description: "bread\nbutter" })).text).toBe('Saved recipe "Toast" under Dinner (ID: 900)');
    await call("create_recipe", { summary: "Wrap", mealCategoryId: "lunch" });
    await call("create_recipe", { summary: "Wrap", mealCategoryId: "13" });
    const path = "/meals/recipes?include=meal_category";
    expect(writes).toEqual([
      { method: "POST", path, body: { meal_category_id: "12", summary: "Toast", description: "bread\nbutter" } },
      { method: "POST", path, body: { meal_category_id: "13", summary: "Wrap", description: "" } },
      { method: "POST", path, body: { meal_category_id: "13", summary: "Wrap", description: "" } },
    ]);
  });

  it("an unknown category is refused and the real ones are named", async () => {
    const r = await call("create_recipe", { summary: "Toast", mealCategoryId: "Brunch" });
    expect(r).toEqual({ isError: true, text: expect.stringContaining("Dinner, Lunch") });
    expect(writes).toEqual([]);
  });

  it("update_recipe sends the fields it was not given as they are stored", async () => {
    await call("update_recipe", { recipeId: "8", summary: "Stew" });
    await call("update_recipe", { recipeId: "8", description: null, mealCategoryId: "Lunch" });
    const path = "/meals/recipes/8?include=meal_category";
    expect(writes).toEqual([
      { method: "PATCH", path, body: { meal_category_id: "12", summary: "Stew", description: "water\nsalt" } },
      { method: "PATCH", path, body: { meal_category_id: "13", summary: "Soup", description: "" } },
    ]);
    expect((await call("update_recipe", { recipeId: "8" })).isError).toBe(true);
    expect(writes).toHaveLength(2);
  });

  it("delete_recipe names the recipe first, then sends the app's choice that leaves planned meals", async () => {
    const p = await call("delete_recipe", { recipeId: "8" });
    expect(p.text).toContain('"Soup"');
    expect(p.text).toContain("not deleted with it");
    expect(writes).toEqual([]);
    await call("delete_recipe", { recipeId: "8", confirm: true });
    expect(writes).toEqual([{ method: "DELETE", path: "/meals/recipes/8?apply_to_sittings=", body: undefined }]);
  });

  it("a recipe ID that is not a number never reaches a URL", async () => {
    for (const recipeId of ["8/../../x", "x/../8", "../../lists/5"]) {
      for (const [name, more] of [["get_recipe", {}], ["update_recipe", { summary: "x" }], ["delete_recipe", { confirm: true }], ["add_recipe_to_grocery_list", {}]] as const) {
        expect((await call(name, { recipeId, ...more })).isError, name).toBe(true);
      }
    }
    expect(requests).toBe(0);
  });
});
