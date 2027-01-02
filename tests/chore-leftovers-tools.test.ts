/** The chore tools for the shapes captured 2027-01-01: Up for Grabs, undoing a skip, and "N days after it is done". */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { clearCategoriesCache } from "../src/api/endpoints/categories.js";
import { runWithContext } from "../src/context.js";
import { registerTools } from "../src/tools/registry.js";

const config = { frameId: "frame-1", timezone: "UTC", token: "test-access-1", authType: "bearer" as const };
const day = "2037-03-02";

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
  const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { text: json.result.content.map((c) => c.text).join("\n"), isError: !!json.result.isError };
}

let credited: string;
let writes: Array<{ method: string; path: string; body: unknown }>;
beforeEach(() => {
  writes = [];
  credited = "1";
  const c = (id: string, over: Record<string, unknown>, who: string | null = "1") => ({ id, type: "chore", attributes: { summary: "Filter", status: "pending", start: day, recurring: false, routine: false, ...over }, relationships: { category: { data: who && { id: who, type: "category" } } } });
  const chores = [
    c("300", { up_for_grabs: true }, null),
    c("301", { up_for_grabs: true, status: "complete" }, null),
    c("302", { up_for_grabs: true, recurring: true }, null),
    c("400", { recurring: true, status: "skipped" }),
    c("401", { recurring: true }),
    c("402", { routine: true, recurring: true, status: "skipped" }),
    c("500-2037-03-02", { renewal_interval: 2, renewal_unit: "day" }),
  ];
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    const url = new URL(String(u));
    const path = url.pathname.replace("/api/frames/frame-1", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push({ method, path: path + url.search, body });
    if (path === "/categories") return new Response(JSON.stringify({ data: [{ id: "1", type: "category", attributes: { label: "Jordan", linked_to_profile: true } }] }));
    if (path === "/chores") return new Response(JSON.stringify({ data: chores }));
    return new Response(JSON.stringify({ data: { attributes: { status: body?.status }, ...(body?.category_id ? { relationships: { category: { data: { id: credited } } } } : {}) } }));
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearCategoriesCache();
});
const at = (choreId: string, more = {}) => ({ choreId, choreDate: day, ...more });

describe("Up for Grabs", () => {
  it("asks who did it, previews with their name, then sends their profile", async () => {
    expect(await call("complete_chore", at("300", { confirm: true }))).toMatchObject({ isError: true, text: expect.stringContaining("doneBy") });
    expect((await call("complete_chore", at("300", { confirm: true, doneBy: "Nobody" }))).isError).toBe(true);
    expect((await call("complete_chore", at("300", { doneBy: "Jordan" }))).text).toContain("done by Jordan");
    expect(writes).toEqual([]);
    expect((await call("complete_chore", at("300", { doneBy: "Jordan", confirm: true }))).text).toContain("Sent as done by Jordan");
    expect(writes).toEqual([{ method: "PUT", path: "/chores/300/completions", body: { status: "complete", category_id: "1", completed_on: day } }]);
  });

  it("get_chores does not call a done one unclaimed", async () => {
    const { text } = await call("get_chores", { date: day, dateEnd: day, status: "all" });
    expect(text).toContain("done, but Skylight does not show by whom");
    expect(text.match(/nobody \(up for grabs\)/g)).toHaveLength(2);
  });

  it("warns when Skylight credits someone else", async () => {
    credited = "2";
    expect((await call("complete_chore", at("300", { doneBy: "Jordan", confirm: true }))).text).toContain("someone other than Jordan");
  });

  it("undoing sends no person; doneBy elsewhere and a repeating one are refused", async () => {
    await call("complete_chore", at("301", { complete: false, confirm: true }));
    expect(writes).toEqual([{ method: "PUT", path: "/chores/301/completions", body: { status: "pending" } }]);
    for (const args of [at("401", { doneBy: "Jordan" }), at("301", { complete: false, doneBy: "Jordan" }), at("302", { doneBy: "Jordan" })]) expect((await call("complete_chore", { ...args, confirm: true })).isError).toBe(true);
    expect(writes).toHaveLength(1);
  });
});

describe("undoing a skip", () => {
  it("previews, then sends pending with the day; a day not skipped and a routine send nothing", async () => {
    expect((await call("skip_chore", at("400", { undo: true }))).text).toContain("Preview only");
    expect((await call("skip_chore", at("401", { undo: true, confirm: true }))).text).toContain("is not skipped");
    expect((await call("skip_chore", at("402", { undo: true, confirm: true }))).isError).toBe(true);
    expect(writes).toEqual([]);
    await call("skip_chore", at("400", { undo: true, confirm: true }));
    expect(writes).toEqual([{ method: "PUT", path: "/chores/400/completions", body: { status: "pending", instance_date: day } }]);
  });
});

describe("a chore that comes back after it is done", () => {
  const id = "500-2037-03-02";
  it("is described as such, and completing it names the day", async () => {
    expect((await call("get_chores", { date: day, dateEnd: day })).text).toContain("Comes back: 2 days after it is done");
    expect((await call("complete_chore", at(id))).text).toContain("due again 2 days after it is done");
    await call("complete_chore", at(id, { confirm: true }));
    expect(writes).toEqual([{ method: "PUT", path: "/chores/500/completions", body: { status: "complete", instance_date: day, completed_on: day } }]);
  });

  it("is deleted without a scope, after saying it goes completely; skip and update are refused", async () => {
    expect((await call("delete_chore", at(id, { scope: "one", confirm: true }))).isError).toBe(true);
    expect((await call("skip_chore", at(id, { confirm: true }))).isError).toBe(true);
    expect((await call("update_chore", at(id, { rewardPoints: 3 }))).isError).toBe(true);
    expect((await call("delete_chore", at(id))).text).toContain("completely");
    expect(writes).toEqual([]);
    await call("delete_chore", at(id, { confirm: true }));
    expect(writes).toEqual([{ method: "DELETE", path: `/chores/${id}`, body: undefined }]);
  });
});
