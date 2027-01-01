/**
 * The recipe tools against a small stateful stand-in. Request shapes are the web app's own (captured 2026-12-22).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { groceryDraftPolicy } from "../src/api/endpoints/meals.js";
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
let status: string[];
let text: string;
const item = (id: string, label: string, draft?: boolean, state = "pending") => ({ id, type: "list_item", attributes: { label, status: state, section: label === "milk" ? "Dairy" : "Bakery", draft } });
const stored = (id: string, form: { summary: string; description: string; meal_category_id: string }) => ({
  id, type: "meal_recipe", attributes: { summary: form.summary, description: form.description }, relationships: { meal_category: { data: { id: form.meal_category_id, type: "meal_category" } } },
});

beforeEach(() => {
  writes = [];
  requests = 0;
  groceryDraftPolicy.delayMs = groceryDraftPolicy.retryDelayMs = 0;
  status = ["processing", "ready_for_draft_review"];
  text = "water\nsalt";
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    requests++;
    const url = new URL(String(u));
    const path = url.pathname.replace("/api/frames/frame-1", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (method !== "GET") writes.push({ method, path: path + url.search, body });
    if (path === "/meals/categories") return json({ data: [["12", "Dinner"], ["13", "Lunch"]].map(([id, label]) => ({ id, type: "meal_category", attributes: { label } })) });
    if (path.endsWith("/add_to_grocery_list")) return json({ meta: { auto_creation_intent_id: 77 } });
    if (path === "/auto_creation_intents/77") return json({ data: { attributes: { status: status.length > 1 ? status.shift() : status[0] }, relationships: { list: { data: { id: "5", type: "list" } } } } });
    // bagels were added before: an approved item of the same draft is not offered again.
    if (path === "/auto_creation_intents/77/created_list_items") return json({ data: [item("1", "milk", true), item("2", "bread", true), item("3", "bagels", false)] });
    if (path.endsWith("/bulk_approve")) return json({ data: [] });
    if (path === "/lists/5") return json({ data: { id: "5", type: "list", attributes: { label: "Groceries", kind: "shopping" } }, included: [item("8", "Milk"), item("9", "Bread", undefined, "completed")] });
    if (method === "DELETE") return json({ meta: { deleted_sitting_ids: url.searchParams.get("apply_to_sittings") === "true" ? [41, 42] : [] } });
    if (path === "/meals/sittings") return json({ data: [["41", "8", "2037-03-02"], ["42", "8", "2037-03-09"], ["43", "9", "2037-03-03"]].map(([id, r, d]) => ({ id, type: "meal_sitting", attributes: { instances: [d] }, relationships: { meal_recipe: { data: { id: r, type: "meal_recipe" } } } })) });
    if (body) return json({ data: stored(path.split("/")[3] ?? "900", body) });
    return json({ data: stored("8", { summary: "Soup", description: text, meal_category_id: "12" }) });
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

  it("delete_recipe_with_meals names the days first, then sends the app's other choice", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2037-03-01T12:00:00Z") });
    try {
      const p = await call("delete_recipe_with_meals", { recipeId: "8" });
      expect(p.text).toContain("2037-03-02, 2037-03-09");
      expect(p.text).not.toContain("2037-03-03");
      expect(writes).toEqual([]);
      expect((await call("delete_recipe_with_meals", { recipeId: "8", confirm: true })).text).toContain("2 planned meals");
      expect(writes).toEqual([{ method: "DELETE", path: "/meals/recipes/8?apply_to_sittings=true", body: undefined }]);
    } finally {
      vi.useRealTimers();
    }
  });

  const START = { method: "POST", path: "/meals/recipes/8/add_to_grocery_list", body: { draft: true } };
  const approve = (...ids: string[]) => ({ method: "POST", path: "/auto_creation_intents/77/created_list_items/bulk_approve", body: { ids } });

  it("add_recipe_to_grocery_list shows what Skylight picked, then adds exactly that draft", async () => {
    const p = await call("add_recipe_to_grocery_list", { recipeId: "8" });
    expect(p.text).toContain("Preview only");
    expect(p.text).toContain("- milk (Dairy) [already on the list]\n- bread (Bakery)\n");
    expect(p.text).not.toContain("bagels");
    expect(p.text).toContain('draftId: "77"');
    expect(writes).toEqual([START]);
    const done = await call("add_recipe_to_grocery_list", { recipeId: "8", draftId: "77", skip: ["MILK"], confirm: true });
    expect(done).toEqual({ isError: false, text: 'Added to "Groceries": bread.' });
    expect(writes).toEqual([START, approve("2")]);
  });

  it("confirm without a draft drafts and adds in one go", async () => {
    await call("add_recipe_to_grocery_list", { recipeId: "8", confirm: true });
    expect(writes).toEqual([START, approve("1", "2")]);
  });

  it("adds nothing when a skipped name is unknown, all are skipped, Skylight is not done, or the recipe has no text", async () => {
    const add = (more: object) => call("add_recipe_to_grocery_list", { recipeId: "8", draftId: "77", confirm: true, ...more });
    expect((await add({ skip: ["mlik"] })).text).toContain('Nothing was added: skip names "mlik"');
    expect((await add({ skip: ["milk", "bread"] })).isError).toBe(true);
    status = ["queued"];
    expect((await add({})).text).toContain("still reading");
    status = ["processing", "no_results"];
    expect((await add({})).text).toContain("found no ingredients");
    expect((await add({ draftId: "77/../9" })).isError).toBe(true);
    text = "";
    expect((await add({ draftId: undefined })).text).toContain("no text");
    expect(writes).toEqual([]);
  });

  it("asks Skylight a second time when it finds nothing, and only then", async () => {
    status = ["no_results", "ready_for_draft_review"];
    expect((await call("add_recipe_to_grocery_list", { recipeId: "8" })).text).toContain("milk");
    expect(writes).toEqual([START, START]);
    status = ["no_results"];
    expect((await call("add_recipe_to_grocery_list", { recipeId: "8", confirm: true })).text).toContain("found no ingredients");
    expect(writes).toEqual([START, START, START, START]);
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
