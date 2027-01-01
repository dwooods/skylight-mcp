import { expect, it } from "vitest";
import { liveSuite } from "./harness.js";

// Smoke: every read tool answers without an error against the real frame.
// No data is changed. Plus-only tools are skipped on a free account.

const PLUS_ONLY = new Set(["get_meal_categories", "get_meal_sittings", "get_recipes", "get_rewards", "get_reward_points"]);

const READS = [
  "get_frame_info",
  "get_family_members",
  "get_devices",
  "get_colors",
  "get_avatars",
  "get_source_calendars",
  "get_calendar_events",
  "get_chores",
  "get_task_box",
  "get_lists",
  "get_meal_categories",
  "get_meal_sittings",
  "get_recipes",
  "get_rewards",
  "get_reward_points",
  "get_messages",
  "get_week_overview",
  "find_conflicts",
  "find_free_slots",
];

liveSuite("read tools answer", { tags: ["read", "smoke"] }, (ctx) => {
  for (const tool of READS) {
    it(tool, async () => {
      if (PLUS_ONLY.has(tool) && !ctx.hasPlus) {
        ctx.note(`${tool} skipped: account has no Plus`);
        return;
      }
      const result = await ctx.call(tool);
      expect(result.isError, `${tool}: ${result.text.slice(0, 200)}`).toBe(false);
      expect(result.text.length).toBeGreaterThan(0);
    });
  }

  // Skylight leaves a repeating all-day event out of a search that starts on its own day; our read must not.
  it("a one-day search shows that day's repeating all-day events", async () => {
    const wide = await ctx.call("get_calendar_events", { date: ctx.today(), dateEnd: ctx.daysFromToday(365) });
    expect(wide.isError).toBe(false);
    const found = wide.text
      .split(/^- Event /m)
      .filter((b) => /^ {2}all_day: true$/m.test(b) && /^ {2}recurring: true$/m.test(b))
      .map((b) => ({ id: /^\(ID: ([^)]+)\)/.exec(b)?.[1], date: /^ {2}starts_at: (\d{4}-\d{2}-\d{2})/m.exec(b)?.[1] }))
      .filter((e): e is { id: string; date: string } => e.id !== undefined && e.date !== undefined && e.date > ctx.today())
      .slice(0, 3);
    if (found.length === 0) {
      ctx.note("one-day search not checked: no repeating all-day event in the next year");
      return;
    }
    for (const e of found) {
      const day = await ctx.call("get_calendar_events", { date: e.date });
      expect(day.text.includes(`(ID: ${e.id})`), `a repeating all-day event is missing from a search for ${e.date} alone`).toBe(true);
    }
  });
});
