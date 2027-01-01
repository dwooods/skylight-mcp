/**
 * A search that starts on the day of a repeating all-day event must show it. Skylight leaves such an
 * event out when date_min is its own (last) day: New Year's Day 2027 was missing from a search for
 * only that day. The fake below leaves it out the same way, so a read that asks Skylight for just
 * the requested days fails here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkylightClient } from "../src/api/client.js";
import { getCalendarEvents } from "../src/api/endpoints/calendar.js";
import { runWithContext } from "../src/context.js";
import { handleMcpRequest } from "../src/worker/mcp.js";
import type { SkylightProps } from "../src/worker/props.js";

const LA = "America/Los_Angeles";
type Attrs = { summary: string; starts_at: string; ends_at: string; all_day: boolean; recurring?: boolean };
const ev = (id: string, a: Attrs) => ({ id, type: "calendar_event", attributes: a });

const newYear = ev("10-1", { summary: "New Year's Day", starts_at: "2027-01-01T00:00:00.000-08:00", ends_at: "2027-01-02T00:00:00.000-08:00", all_day: true, recurring: true });
const eve = ev("11-1", { summary: "New Year's Eve", starts_at: "2026-12-31T00:00:00.000-08:00", ends_at: "2027-01-01T00:00:00.000-08:00", all_day: true, recurring: true });
const retreat = ev("12-1", { summary: "Retreat", starts_at: "2026-12-30T00:00:00.000-08:00", ends_at: "2027-01-02T00:00:00.000-08:00", all_day: true, recurring: true });
const dinner = ev("13", { summary: "Dinner out", starts_at: "2026-12-31T18:00:00.000-08:00", ends_at: "2026-12-31T20:00:00.000-08:00", all_day: false });
const untilMidnight = ev("14", { summary: "Late shift", starts_at: "2026-12-31T20:00:00.000-08:00", ends_at: "2027-01-01T00:00:00.000-08:00", all_day: false });
const overnight = ev("15", { summary: "Party", starts_at: "2026-12-31T21:00:00.000-08:00", ends_at: "2027-01-01T01:00:00.000-08:00", all_day: false });
const marker = ev("16", { summary: "Midnight toast", starts_at: "2027-01-01T00:00:00.000-08:00", ends_at: "2027-01-01T00:00:00.000-08:00", all_day: false });
const unreadable = ev("17", { summary: "Odd times", starts_at: "soon", ends_at: "later", all_day: false });
const ALL = [newYear, eve, retreat, dinner, untilMidnight, overnight, marker, unreadable];

/** Skylight's list: the whole fixture, less each repeating all-day event whose last day is date_min or earlier. */
function stub(): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    urls.push(String(input));
    if (!u.pathname.endsWith("/calendar_events")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    const min = u.searchParams.get("date_min")!;
    const nextDay = new Date(Date.parse(`${min}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const data = ALL.filter((e) => !(e.attributes.recurring && e.attributes.all_day && e.attributes.ends_at.slice(0, 10) <= nextDay));
    return new Response(JSON.stringify({ data }), { status: 200 });
  }));
  return urls;
}

const config = { frameId: "frame-1", timezone: LA, token: "test-access-1", authType: "bearer" as const };
const read = (dateMin: string, dateMax: string, timezone?: string) =>
  runWithContext({ client: new SkylightClient(config, null), config }, () => getCalendarEvents({ dateMin, dateMax, timezone }));
const titles = async (...a: Parameters<typeof read>) => (await read(...a)).map((e) => String(e.attributes.summary)).sort();

const props: SkylightProps = { accessToken: "test-access-1", refreshToken: "test-refresh-1", fingerprint: "fp", expiresAt: Date.now() + 3_600_000, frameId: "frame-1", timezone: LA, hasPlus: true };
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
  const res = await handleMcpRequest(new Request("https://w.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), props, "t");
  const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
  return json.result.content.map((c) => c.text).join("\n");
}

const realTz = process.env.TZ;
afterEach(() => {
  vi.unstubAllGlobals();
  if (realTz === undefined) delete process.env.TZ;
  else process.env.TZ = realTz;
});

describe("events on the first day of a search", () => {
  it("a one-day search shows that day's holiday and what is still going on, and nothing that was over", async () => {
    stub();
    expect(await titles("2027-01-01", "2027-01-01")).toEqual(["Midnight toast", "New Year's Day", "Odd times", "Party", "Retreat"]);
  });

  it("judges what was over in the configured timezone when none is passed", async () => {
    stub();
    expect(await titles("2027-01-01", "2027-01-01", undefined)).toEqual(await titles("2027-01-01", "2027-01-01", LA));
  });

  it("asks Skylight for one day more on each side, whatever timezone the computer is in", async () => {
    for (const tz of ["America/Los_Angeles", "UTC", "Asia/Tokyo"]) {
      process.env.TZ = tz;
      expect(new Date(2027, 0, 1).getTimezoneOffset(), "TZ did not take").toBe({ "America/Los_Angeles": 480, UTC: 0, "Asia/Tokyo": -540 }[tz]);
      const urls = stub();
      await read("2027-01-01", "2027-01-01");
      expect(urls[0]).toContain("date_min=2026-12-31&date_max=2027-01-02");
    }
  });

  it("get_calendar_events for one day names the holiday, not the day before's events", async () => {
    stub();
    const text = await tool("get_calendar_events", { date: "2027-01-01" });
    expect(text).toContain("New Year's Day");
    expect(text).not.toContain("New Year's Eve");
    expect(text).not.toContain("Dinner out");
  });

  it("get_week_overview shows a holiday on its first day", async () => {
    stub();
    const text = await tool("get_week_overview", { date: "2027-01-01", days: 2 });
    expect(text).toContain("all day: New Year's Day");
    expect(text).not.toContain("New Year's Eve");
  });
});
