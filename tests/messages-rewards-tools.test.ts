/**
 * Scheduled and repeating messages, countdowns, rewards and stars through the MCP tools, against a small
 * stateful stand-in. Request shapes are the web app's own (captured 2026-12-22).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { clearCategoriesCache } from "../src/api/endpoints/categories.js";
import { parseSendAt, weeklyMessageRule } from "../src/api/endpoints/messages.js";
import { readBackPolicy } from "../src/api/endpoints/source-calendars.js";
import { runWithContext } from "../src/context.js";
import { registerTools } from "../src/tools/registry.js";

const ZONE = "America/Los_Angeles";
const config = { frameId: "frame-1", timezone: ZONE, token: "test-access-1", authType: "bearer" as const };
const NOW = Date.parse("2026-12-22T21:00:00Z");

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

interface Write { method: string; path: string; body: any }
let writes: Write[];
let nudges: any[];
let rewards: any[];
let events: any[];
let balance: number;
let ignoreRepeats: boolean;

const WEEK = 7 * 86_400_000;
const nudge = (id: string, at: string, over: object = {}, to: string[] = []) => ({
  id, type: "nudge",
  attributes: { body: "Hello", deliver_at: at, all_profiles: to.length === 0, all_devices: true, recurring: false, rrule: null, voice_kind: "silent", ...over },
  relationships: { categories: { data: to.map((c) => ({ id: c, type: "category" })) }, sender_category: { data: null } },
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  readBackPolicy.delayMs = 0;
  clearCategoriesCache();
  writes = [];
  nudges = [];
  events = [];
  balance = 5;
  ignoreRepeats = false;
  rewards = [{ id: "21", type: "reward", attributes: { name: "Movie", description: "With popcorn", emoji_icon: "🍿", point_value: 3, respawn_on_redemption: true, redeemed_at: null }, relationships: { category: { data: { id: "11", type: "category" } } } }];
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    const url = new URL(String(u));
    const path = url.pathname.replace("/api/frames/frame-1", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (method !== "GET") writes.push({ method, path, body });
    if (path === "/categories") return json({ data: ["11 Alex", "12 Sam"].map((s) => ({ id: s.split(" ")[0], type: "category", attributes: { label: s.split(" ")[1], linked_to_profile: true } })) });
    if (path === "/nudges" && method === "POST") {
      const first = Date.parse(body.deliver_at);
      const until = /UNTIL=(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(body.rrule ?? "");
      const end = until ? Date.parse(`${until[1]}-${until[2]}-${until[3]}T23:59:59Z`) : first;
      for (let t = first; t <= end; t += WEEK) {
        nudges.push(nudge("900", new Date(t).toISOString(), { body: body.body, recurring: Boolean(body.rrule), rrule: body.rrule }, body.category_ids ?? []));
        if (ignoreRepeats) break;
      }
      return json({ data: nudges.at(-1) });
    }
    if (path === "/nudges") return json({ data: nudges.filter((n) => Date.parse(n.attributes.deliver_at) >= Date.parse(url.searchParams.get("after")!) && Date.parse(n.attributes.deliver_at) <= Date.parse(url.searchParams.get("before")!)) });
    if (path.startsWith("/nudges/") && method === "DELETE") nudges = nudges.filter((n) => n.id !== path.split("/")[2]);
    if (path.startsWith("/nudges/") && method === "PATCH") for (const n of nudges.filter((x) => x.id === path.split("/")[2])) n.attributes.body = body.body;
    if (path === "/reward_points" && method === "POST") balance += body.points;
    if (path === "/reward_points") return json([{ category_id: 11, current_point_balance: balance, lifetime_points_earned: 9 }]);
    if (path === "/rewards") return json({ data: rewards.filter((r) => Boolean(r.attributes.redeemed_at) === url.searchParams.has("redeemed_at_min")) });
    if (path === "/calendar_events" && method === "GET") return json({ data: events });
    if (path === "/source_calendars") return json({ data: [{ id: "1", type: "source_calendar", attributes: { kind: "gmail", label: "Family", default_for_new_events: true, source_id: "cal@example.com" }, relationships: { calendar_account: { data: { id: "5" } } } }] });
    return json({ data: { id: "1", type: "x", attributes: {} } });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the weekly message rule", () => {
  it("is the captured string for the captured input", () => {
    expect(weeklyMessageRule(parseSendAt("2027-01-12T13:16", ZONE, NOW), "2027-02-03", ZONE)).toBe("FREQ=WEEKLY;INTERVAL=1;UNTIL=20270203T235959Z;WKST=SU;BYDAY=TU");
  });

  it("keeps the last evening message, which already falls on the next UTC day", () => {
    const at = parseSendAt("2027-01-12T19:30", ZONE, NOW);
    expect(weeklyMessageRule(at, "2027-01-26", ZONE)).toBe("FREQ=WEEKLY;INTERVAL=1;UNTIL=20270127T235959Z;WKST=SU;BYDAY=TU");
  });
});

describe("send_message at a set time", () => {
  it("previews every detail, then posts and reads the days back", async () => {
    const args = { body: "Bins", to: ["Alex"], sendAt: "2027-01-12T19:30", repeatWeeklyUntil: "2027-01-26" };
    const preview = await call("send_message", args);
    expect(preview.text).toContain("NOT SENT");
    for (const bit of ["Jan 12 2027", "7:30 PM", "3 times in all", "Jan 26 2027", "Alex"]) expect(preview.text).toContain(bit);
    expect(writes).toEqual([]);
    const sent = await call("send_message", { ...args, confirm: true });
    expect(sent).toMatchObject({ isError: false });
    expect(sent.text).toContain("Confirmed by reading it back");
    expect(writes[0]!.body).toEqual({ body: "Bins", deliver_at: "2027-01-12T19:30:00.000-08:00", all_profiles: false, all_devices: true, voice_kind: "silent", category_ids: ["11"], rrule: "FREQ=WEEKLY;INTERVAL=1;UNTIL=20270127T235959Z;WKST=SU;BYDAY=TU" });
  });

  it("does not claim a repeat that Skylight did not keep", async () => {
    ignoreRepeats = true;
    const r = await call("send_message", { body: "Bins", sendAt: "2027-01-12T19:30", repeatWeeklyUntil: "2027-01-26", confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("instead of 2027-01-12, 2027-01-19, 2027-01-26");
  });

  it("refuses the mistyped year, and a repeat with no first time, before posting", async () => {
    for (const bad of [{ sendAt: "2026-01-12T14:00" }, { sendAt: "2029-01-12T14:00" }, { sendAt: "tomorrow" }, { repeatWeeklyUntil: "2027-02-01" }]) {
      expect((await call("send_message", { body: "x", ...bad, confirm: true })).isError, JSON.stringify(bad)).toBe(true);
    }
    expect(writes).toEqual([]);
  });
});

describe("messages far from today, and to named people", () => {
  it("delete_message finds an old message only by its date", async () => {
    nudges = [nudge("77", "2026-01-05T22:00:00Z")];
    expect((await call("delete_message", { messageId: "77", confirm: true })).text).toContain("give its date");
    expect((await call("delete_message", { messageId: "77", date: "2026-01-05" })).text).toContain("from 2026-01-05");
    expect(writes).toEqual([]);
    expect((await call("delete_message", { messageId: "77", date: "2026-01-05", confirm: true })).text).toContain("Confirmed gone");
    expect(nudges).toEqual([]);
  });

  it("update_message keeps the recipients and the time of a message to one person", async () => {
    nudges = [nudge("78", "2027-01-12T21:14:00Z", {}, ["11"])];
    expect((await call("update_message", { messageId: "78", body: "New", date: "2027-01-12" })).isError).toBe(false);
    expect(writes[0]).toEqual({ method: "PATCH", path: "/nudges/78", body: { body: "New", deliver_at: "2027-01-12T13:14:00.000-08:00", all_profiles: false, all_devices: true, voice_kind: "silent", category_ids: ["11"] } });
  });
});

describe("update_message on a weekly message", () => {
  const RULE = "FREQ=WEEKLY;INTERVAL=1;UNTIL=20270203T235959Z;WKST=SU;BYDAY=TU";
  const weekly = (rrule = RULE) => ["12", "19", "26"].map((d) => nudge("79", `2027-01-${d}T21:16:00Z`, { recurring: true, rrule }, ["11"]));

  it("edited from a later day, sends the captured form of the first day, and reads it back", async () => {
    nudges = weekly();
    const r = await call("update_message", { messageId: "79", body: "ZZ 2", date: "2027-01-26" });
    expect(r).toMatchObject({ isError: false });
    expect(r.text).toContain("every day it shows");
    expect(writes).toEqual([{ method: "PATCH", path: "/nudges/79", body: { body: "ZZ 2", deliver_at: "2027-01-12T13:16:00.000-08:00", all_profiles: false, all_devices: true, voice_kind: "silent", category_ids: ["11"], rrule: RULE } }]);
  });

  it("refuses another kind of repeat, and moving one", async () => {
    nudges = weekly("FREQ=DAILY");
    expect((await call("update_message", { messageId: "79", body: "x", date: "2027-01-12" })).isError).toBe(true);
    nudges = weekly();
    expect((await call("update_message", { messageId: "79", body: "x", date: "2027-01-12", sendAt: "2027-01-13T09:00" })).isError).toBe(true);
    expect(writes).toEqual([]);
  });
});

describe("rewards", () => {
  it("update_reward sends the whole flat form", async () => {
    expect((await call("update_reward", { rewardId: "21", pointValue: 4 })).isError).toBe(false);
    expect(writes).toEqual([{ method: "PATCH", path: "/rewards/21", body: { name: "Movie", description: "With popcorn", point_value: 4, emoji_icon: "🍿", respawn_on_redemption: true, category_id: "11" } }]);
  });

  it("redeem_reward sends no body, and refuses the wrong person or too few stars", async () => {
    expect((await call("redeem_reward", { rewardId: "21", assignee: "Sam" })).text).toContain("not Sam's reward");
    balance = 2;
    expect((await call("redeem_reward", { rewardId: "21" })).text).toContain("only 2 stars");
    expect(writes).toEqual([]);
    balance = 5;
    expect((await call("redeem_reward", { rewardId: "21", assignee: "Alex" })).text).toContain("2 stars left");
    expect(writes).toEqual([{ method: "POST", path: "/rewards/21/redeem", body: undefined }]);
  });

  it("unredeem_reward works on a redeemed reward only", async () => {
    expect((await call("unredeem_reward", { rewardId: "21" })).isError).toBe(true);
    expect(writes).toEqual([]);
    rewards[0].attributes.redeemed_at = "2026-12-21T00:00:00Z";
    expect((await call("unredeem_reward", { rewardId: "21" })).isError).toBe(false);
    expect(writes).toEqual([{ method: "POST", path: "/rewards/21/unredeem", body: undefined }]);
  });

  it("refuses an id that could steer the path, before any request", async () => {
    for (const tool of ["update_reward", "redeem_reward", "unredeem_reward", "delete_reward"]) {
      const extra = tool === "update_reward" ? { name: "x" } : tool === "delete_reward" ? { confirm: true } : {};
      for (const rewardId of ["21/../x", "x/../21"]) expect((await call(tool, { rewardId, ...extra })).isError, tool).toBe(true);
    }
    expect(writes).toEqual([]);
  });

  it("adjust_stars adds and takes away, never below zero, and reports the balance it read back", async () => {
    expect((await call("adjust_stars", { assignee: "Alex", stars: 2 })).text).toContain("Balance 5 before, 7 now");
    expect((await call("adjust_stars", { assignee: "Alex", stars: -8 })).isError).toBe(true);
    expect((await call("adjust_stars", { assignee: "Alex", stars: 0 })).isError).toBe(true);
    expect(writes).toEqual([{ method: "POST", path: "/reward_points", body: { category_ids: ["11"], points: 2 } }]);
  });
});

describe("countdown", () => {
  const base = { summary: "Trip", startsAt: "2027-01-10T14:00", endsAt: "2027-01-10T15:00", countdown: true };
  const event = (over: object = {}) => ({ id: "55", type: "calendar_event", attributes: { summary: "Trip", source: "skylight", recurring: false, ...over }, relationships: { categories: { data: [{ id: "11", type: "category" }] } } });

  it("is sent for a one-off on Skylight's own calendar", async () => {
    expect((await call("create_calendar_event", { ...base, calendar: "skylight" })).isError).toBe(false);
    expect(writes[0]!.body.countdown_enabled).toBe(true);
  });

  it("is refused on the Google default and on a series, and nothing is created", async () => {
    expect((await call("create_calendar_event", { ...base, confirm: true })).text).toContain('calendar: "skylight"');
    expect((await call("create_calendar_event", { ...base, calendar: "skylight", repeat: { frequency: "weekly", count: 3 }, confirm: true })).isError).toBe(true);
    expect(writes).toEqual([]);
  });

  it("is turned off with the people sent along, as the app does, and only where captured", async () => {
    events = [event()];
    expect((await call("update_calendar_event", { eventId: "55", countdown: false })).text).toContain("needs the event's date");
    expect((await call("update_calendar_event", { eventId: "55", date: "2027-01-10", countdown: false })).isError).toBe(false);
    expect(writes).toEqual([{ method: "PUT", path: "/calendar_events/55", body: { category_ids: ["11"], countdown_enabled: false } }]);
    events = [event({ source: "google" })];
    expect((await call("update_calendar_event", { eventId: "55", date: "2027-01-10", countdown: true })).isError).toBe(true);
    expect(writes).toHaveLength(1);
  });
});
