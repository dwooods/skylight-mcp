import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { runWithContext } from "../src/context.js";
import { registerTools } from "../src/tools/registry.js";
import { HOSTED_DESTRUCTIVE_ALLOWLIST, HOSTED_EFFECTS } from "../src/worker/mcp.js";

const config = { frameId: "frame-1", timezone: "UTC", token: "test-access-1", authType: "bearer" as const };

/** Registers exactly what the hosted server registers, or with `local` everything. */
async function call(name: string, args: Record<string, unknown>, local = false): Promise<{ text: string; isError: boolean }> {
  const server = new McpServer({ name: "skylight", version: "t" });
  registerTools(server, local ? { hasPlus: true, photos: false } : { hasPlus: true, effects: HOSTED_EFFECTS, include: HOSTED_DESTRUCTIVE_ALLOWLIST, photos: false });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const req = new Request("https://w.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const res = await runWithContext({ client: new SkylightClient(config, null), config }, () => transport.handleRequest(req));
  const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { text: json.result.content.map((c) => c.text).join("\n"), isError: !!json.result.isError };
}

interface Seen { path: string; method: string; body: any }
const LISTS = [
  { id: "4", type: "list", attributes: { label: "Groceries for camp", kind: "to_do", color: "#111111", default_grocery_list: false } },
  { id: "5", type: "list", attributes: { label: "Groceries", kind: "shopping", color: "#2178af", default_grocery_list: true, hide_on_device: true, draft: false } },
];

function stub(failMove = false): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(String(url)).pathname.replace("/api/frames/frame-1", "");
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") seen.push({ path, method, body });
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
      if (path.endsWith("/bulk_update_section")) return failMove ? json({}, 422) : json({ data: LISTS[1] });
      if (method === "GET") return path === "/lists" ? json({ data: LISTS }) : json({ data: LISTS.find((l) => path === `/lists/${l.id}`), included: [{ id: "51", type: "list_item", attributes: { label: "Milk", status: "pending", section: "Dairy" } }] });
      return json({ data: { id: "9", type: "list", attributes: body } });
    })
  );
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

// Bodies as the web app sends them (captured 2026-12-22): flat, and an update carries the whole form.
describe("list writes", () => {
  it("create_list and create_list_item send flat bodies", async () => {
    const seen = stub();
    await call("create_list", { label: "Packing", kind: "to_do" });
    await call("create_list_item", { listId: "5", label: "Eggs" });
    expect(seen).toEqual([
      { method: "POST", path: "/lists", body: { label: "Packing", color: "#00526d", kind: "to_do", default_grocery_list: false, hide_on_device: false, draft: false } },
      { method: "POST", path: "/lists/5/list_items", body: { label: "Eggs", section: null } },
    ]);
  });

  it("update_list keeps every setting that was not named", async () => {
    const seen = stub();
    await call("update_list", { listId: "5", label: "Food" });
    expect(seen).toEqual([{ method: "PUT", path: "/lists/5", body: { label: "Food", color: "#2178af", kind: "shopping", hide_on_device: true, draft: false, default_grocery_list: true } }]);
  });

  it("update_list_item checks off without losing the text or section, and moves with the app's own request", async () => {
    const seen = stub();
    await call("update_list_item", { listId: "5", itemId: "51", status: "completed" });
    const r = await call("update_list_item", { listId: "5", itemId: "51", section: "Fridge" });
    expect(seen).toEqual([
      { method: "PUT", path: "/lists/5/list_items/51", body: { label: "Milk", status: "completed", section: "Dairy" } },
      { method: "PUT", path: "/lists/5/list_items/bulk_update_section", body: { item_ids: ["51"], section: "Fridge" } },
    ]);
    expect(r.text).toContain('moved to "Fridge"');
  });

  it("says which half happened when the move fails after the edit", async () => {
    stub(true);
    const r = await call("update_list_item", { listId: "5", itemId: "51", status: "completed", section: "Fridge" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("marked completed");
    expect(r.text).toContain("then failed");
  });

  it("nothing to change, or an item that is not on the list, writes nothing", async () => {
    const seen = stub();
    for (const [name, args] of [["update_list", { listId: "5" }], ["update_list_item", { listId: "5", itemId: "51" }], ["update_list_item", { listId: "5", itemId: "404", status: "completed" }], ["update_list_item", { listId: "5", itemId: "51", section: " " }]] as const) expect((await call(name, args)).isError).toBe(true);
    expect(seen).toEqual([]);
  });
});

describe("naming a list", () => {
  it("prefers the exact name over an earlier list that contains it", async () => {
    const seen = stub();
    await call("create_list_item", { listName: "groceries", label: "Eggs" });
    expect(seen[0]!.path).toBe("/lists/5/list_items");
  });

  it("changing or deleting a list needs its exact name", async () => {
    const seen = stub();
    for (const [name, args] of [["delete_list", { listName: "Grocer", confirm: true }], ["update_list", { listName: "Grocer", label: "x" }]] as const) expect((await call(name, args)).isError).toBe(true);
    expect(seen).toEqual([]);
    await call("delete_list", { listName: "Groceries", confirm: true });
    expect(seen).toMatchObject([{ method: "DELETE", path: "/lists/5" }]);
  });
});

/** A grocery list whose items the test can change, with a stand-in for the organizer. */
function grocery(opts: { statuses?: string[]; sorts?: boolean; failPoll?: boolean } = {}) {
  const items = [
    { id: "51", type: "list_item", attributes: { label: "Milk", status: "pending", section: null as string | null } },
    { id: "52", type: "list_item", attributes: { label: "Eggs", status: "completed", section: null as string | null } },
  ];
  const statuses = [...(opts.statuses ?? ["done"])];
  const seen: Seen[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(String(url)).pathname.replace("/api/frames/frame-1", "");
    if (method !== "GET") seen.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const job = (status: string) => json({ data: { id: "77", type: "auto_creation_intent", attributes: { status } } });
    if (method === "POST" && path === "/auto_creation_intents") return job("processing");
    if (path === "/auto_creation_intents/77") {
      if (opts.failPoll) return json({}, 500);
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
      if (status !== "processing" && opts.sorts !== false) items[0]!.attributes.section = "Dairy";
      return job(status);
    }
    if (path === "/lists") return json({ data: LISTS });
    return json({ data: LISTS.find((l) => path === `/lists/${l.id}`), included: items });
  });
  return { seen, items };
}

// Captured 2026-12-22: the app deletes one item and clears the completed ones with the same request.
describe("deleting items", () => {
  it("delete_list_item names the item, then sends bulk_destroy", async () => {
    const { seen } = grocery();
    expect((await call("delete_list_item", { listId: "5", itemId: "51" })).text).toContain('"Milk" from the list "Groceries"');
    expect((await call("delete_list_item", { listId: "5", itemId: "404", confirm: true })).isError).toBe(true);
    expect(seen).toEqual([]);
    await call("delete_list_item", { listId: "5", itemId: "51", confirm: true });
    expect(seen).toEqual([{ method: "DELETE", path: "/lists/5/list_items/bulk_destroy", body: { ids: ["51"] } }]);
  });

  it("delete_completed_list_items deletes only what the preview named", async () => {
    const { seen, items } = grocery();
    const preview = await call("delete_completed_list_items", { listName: "Groceries" }, true);
    expect(preview.text).toContain('["52"]');
    expect(preview.text).not.toContain("Milk");
    expect((await call("delete_completed_list_items", { listId: "5", confirm: true }, true)).isError).toBe(true);
    // Not checked off, so not part of any preview.
    expect((await call("delete_completed_list_items", { listId: "5", confirm: true, itemIds: ["51", "52"] }, true)).isError).toBe(true);
    expect(seen).toEqual([]);
    items[0]!.attributes.status = "completed"; // after the preview
    await call("delete_completed_list_items", { listId: "5", confirm: true, itemIds: ["52"] }, true);
    expect(seen).toEqual([{ method: "DELETE", path: "/lists/5/list_items/bulk_destroy", body: { ids: ["52"] } }]);
  });

  it("clearing a whole list's completed items is not offered on the hosted server", async () => {
    const { seen } = grocery();
    expect((await call("delete_completed_list_items", { listId: "5", confirm: true, itemIds: ["52"] })).isError).toBe(true);
    expect(seen).toEqual([]);
  });

  it("delete_list says what goes with it", async () => {
    grocery();
    expect((await call("delete_list", { listId: "5" })).text).toMatch(/Groceries.*default grocery list.*2 items: "Milk", "Eggs"/);
  });
});

describe("organize_grocery_list", () => {
  afterEach(() => vi.useRealTimers());
  const run = async (args: Record<string, unknown>) => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const done = call("organize_grocery_list", args);
    let settled = false;
    void done.finally(() => (settled = true));
    while (!settled) {
      await vi.advanceTimersByTimeAsync(1500);
      await new Promise((r) => setImmediate(r));
    }
    return done;
  };

  it("previews, then sends the captured body, waits for the job and names the sections", async () => {
    const { seen } = grocery({ statuses: ["processing", "processing", "done"] });
    expect((await run({})).text).toContain("Preview only");
    expect(seen).toEqual([]);
    expect((await run({ confirm: true })).text).toContain("Sections: Dairy");
    expect(seen).toEqual([{ method: "POST", path: "/auto_creation_intents", body: { ext: null, engine: "grocery_list_organizer", list_id: "5", created_via: "app_form", draft_first: false } }]);
  });

  it("never claims success it did not see: no change, still running, or progress unreadable", async () => {
    grocery({ sorts: false });
    expect((await run({ confirm: true })).text).toContain("no item");
    grocery({ statuses: ["processing"] });
    expect((await run({ confirm: true })).text).toContain("still sorting");
    grocery({ failPoll: true });
    expect((await run({ confirm: true })).text).toContain("do not start it again");
  });

  it("refuses a list that is not a shopping list", async () => {
    const { seen } = grocery();
    expect((await run({ listId: "4", confirm: true })).isError).toBe(true);
    expect(seen).toEqual([]);
  });
});

describe("list type and visibility", () => {
  it("makes a hidden list of type Other, and shows one again without touching the rest", async () => {
    const seen = stub();
    await call("create_list", { label: "Ideas", kind: "other", hidden: true });
    const r = await call("update_list", { listId: "5", hidden: false });
    expect(seen[0]!.body).toMatchObject({ kind: "other", hide_on_device: true });
    expect(seen[1]!.body).toEqual({ label: "Groceries", color: "#2178af", kind: "shopping", hide_on_device: false, draft: false, default_grocery_list: true });
    expect(r.text).toContain("shown on the display");
    expect((await call("get_lists", {})).text).toContain("Hidden on the display");
  });
});
