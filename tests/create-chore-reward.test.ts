import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { clearCategoriesCache } from "../src/api/endpoints/categories.js";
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
  const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { text: json.result.content.map((c) => c.text).join("\n"), isError: !!json.result.isError };
}

interface Seen { url: string; method: string; body: unknown }

/** Responses mirror the captured success cases: `data` is an ARRAY, one item per profile. */
function stub(): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      seen.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === "POST" && u.includes("/chores/create_multiple")) {
        return new Response(
          JSON.stringify({ data: [{ id: "900", type: "chore", attributes: { summary: "Dishes", start: "2026-11-09", start_time: null, recurring: false } }] }),
          { status: 200 }
        );
      }
      if (method === "POST" && u.endsWith("/rewards")) {
        return new Response(
          JSON.stringify({ data: [{ id: "800", type: "reward", attributes: { name: "Movie", point_value: 5, respawn_on_redemption: false } }] }),
          { status: 201 }
        );
      }
      if (u.includes("/categories")) {
        return new Response(JSON.stringify({ data: [{ id: "7", type: "category", attributes: { label: "Jordan", linked_to_profile: true } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    })
  );
  return seen;
}

const writes = (seen: Seen[]) => seen.filter((s) => s.method !== "GET");

afterEach(() => {
  vi.unstubAllGlobals();
  clearCategoriesCache();
});

describe("create_chore", () => {
  it("posts the captured flat body to create_multiple with category_ids", async () => {
    const seen = stub();
    const r = await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan" });
    expect(r.isError).toBe(false);
    const post = writes(seen)[0];
    expect(post.method).toBe("POST");
    expect(post.url).toContain("/frames/frame-1/chores/create_multiple");
    expect(post.body).toEqual({
      summary: "Dishes",
      start: "2026-11-09",
      start_time: null,
      category_ids: ["7"],
      routine: false,
      up_for_grabs: false,
      recurrence_set: null,
      recurring_until: null,
      renewal_interval: null,
      renewal_unit: null,
    });
    // No JSON:API envelope: the property that caused the 422.
    expect(post.body).not.toHaveProperty("data");
    expect(r.text).toContain("ID: 900");
  });

  it("sends reward_points as captured when stars are given", async () => {
    const seen = stub();
    await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", rewardPoints: 1 });
    expect(writes(seen)[0].body).toMatchObject({ reward_points: 1, routine: false, category_ids: ["7"] });
  });

  it("refuses without an assignee and writes nothing", async () => {
    const seen = stub();
    const r = await call("create_chore", { summary: "Dishes", date: "2026-11-09" });
    expect(r.isError).toBe(true);
    expect(writes(seen)).toHaveLength(0);
  });

  it("sends Up for Grabs, notes, emoji and repeats as the app does", async () => {
    const seen = stub();
    await call("create_chore", { summary: "Dishes", date: "2026-11-09", upForGrabs: true, description: "All of them", emojiIcon: "🍽️" });
    expect(writes(seen)[0].body).toMatchObject({ up_for_grabs: true, timer_seconds: null, description: "All of them", emoji_icon: "🍽️" });
    expect(writes(seen)[0].body).not.toHaveProperty("category_ids");
    const r = await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", repeat: "daily", repeatUntil: "2026-11-12" });
    expect(writes(seen)[1].body).toMatchObject({ recurrence_set: ["RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=20261112T235959Z"], recurring_until: "2026-11-12T23:59:59.999Z", category_ids: ["7"] });
    // The stub answers with a one-off, so the reply must not claim a repeat.
    expect(r.text).toContain("Warning");
    await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", repeat: "monthly" });
    expect(writes(seen)[2].body).toMatchObject({ recurrence_set: ["RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=9"], recurring_until: null });
    // 2026-11-09 is a Monday, 2026-11-15 a Sunday. Part order as captured, with and without an end.
    await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", repeat: "weekly" });
    await call("create_chore", { summary: "Dishes", date: "2026-11-15", assignee: "Jordan", repeat: "weekly", repeatUntil: "2026-11-30" });
    expect(writes(seen)[3].body).toMatchObject({ routine: false, recurrence_set: ["RRULE:FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=MO"], recurring_until: null });
    expect(writes(seen)[4].body).toMatchObject({ recurrence_set: ["RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20261130T235959Z;WKST=SU;BYDAY=SU"], recurring_until: "2026-11-30T23:59:59.999Z" });
    // 2027-01-22 is the 4th Friday: the rule is the one Skylight stored for it.
    await call("create_chore", { summary: "Dishes", date: "2027-01-22", assignee: "Jordan", repeat: "monthly_weekday" });
    expect(writes(seen)[5].body).toMatchObject({ recurrence_set: ["RRULE:FREQ=MONTHLY;INTERVAL=1;BYSETPOS=4;BYDAY=FR"], recurring_until: null, renewal_interval: null, renewal_unit: null });
    const after = await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", repeatAfterDays: 2 });
    expect(writes(seen)[6].body).toMatchObject({ recurrence_set: null, recurring_until: null, renewal_interval: 2, renewal_unit: "day" });
    expect(after.text).toContain("Warning");
  });

  it("refuses combinations that were never captured, and writes nothing", async () => {
    const seen = stub();
    for (const args of [{ assignee: "Jordan", upForGrabs: true }, { upForGrabs: true, repeat: "daily" }, { assignee: "Jordan", repeatUntil: "2026-11-12" }, { assignee: "Jordan", repeat: "daily", repeatUntil: "2026-11-08" }, { assignee: "Jordan", repeat: "yearly" }, { upForGrabs: true, repeatAfterDays: 2 }, { assignee: "Jordan", repeat: "daily", repeatAfterDays: 2 }, { assignee: "Jordan", repeatUntil: "2026-11-12", repeatAfterDays: 2 }, { assignee: "Jordan", repeatAfterDays: 0 }, { assignee: "Jordan", date: "2027-01-29", repeat: "monthly_weekday" }]) {
      expect((await call("create_chore", { summary: "Dishes", date: "2026-11-09", ...args })).isError).toBe(true);
    }
    expect(writes(seen)).toEqual([]);
  });

  it("refuses the removed recurrence arguments instead of quietly making a one-off chore", async () => {
    const seen = stub();
    const r = await call("create_chore", { summary: "Dishes", date: "2026-11-09", assignee: "Jordan", recurring: true, recurrencePattern: "daily" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("recurring");
    expect(writes(seen)).toEqual([]);
  });
});

describe("create_reward", () => {
  it("posts the captured flat body with category_ids", async () => {
    const seen = stub();
    const r = await call("create_reward", { name: "Movie", pointValue: 5, assignee: "Jordan" });
    expect(r.isError).toBe(false);
    const post = writes(seen)[0];
    expect(post.method).toBe("POST");
    expect(post.url).toMatch(/\/frames\/frame-1\/rewards$/);
    expect(post.body).toEqual({ name: "Movie", point_value: 5, respawn_on_redemption: false, category_ids: ["7"] });
    expect(post.body).not.toHaveProperty("data");
    expect(r.text).toContain("ID: 800");
  });

  it("refuses without an assignee and writes nothing", async () => {
    const seen = stub();
    const r = await call("create_reward", { name: "Movie", pointValue: 5 });
    expect(r.isError).toBe(true);
    expect(writes(seen)).toHaveLength(0);
  });
});
