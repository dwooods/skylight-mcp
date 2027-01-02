import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { getChores, createChore, updateChore, deleteChore, findChore, choreInstance, setChoreStatus, isChoreDone, isChoreSkipped, createRoutine, buildChoreRepeat, buildWeeklyRule, renewText, weekdayPlace, FIFTH_WEEKDAY, WEEK_DAYS, type ChoreChanges, type ChoreInstance } from "../api/endpoints/chores.js";
import { resolveProfile, resolveProfileIds } from "../api/endpoints/categories.js";
import { getTodayDate, getDateOffset, parseDate, parseTime, formatDateForDisplay } from "../utils/dates.js";
import { formatErrorForMcp } from "../utils/errors.js";
import { getConfig } from "../config.js";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(`${text} Nothing was changed.`), isError: true as const });

const isClockTime = (time: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(parseTime(time));
const BAD_TIME = "time must be a clock time like '10:00 AM' or '14:30'.";

const CHORE_DATE = z.string().optional().describe("The chore's day as get_chores shows it (YYYY-MM-DD). Only needed for an id with no date in it, when the chore is over a month old or more than two months ahead.");

/** Reads the chore an id names, because an id alone does not say whether the chore repeats. */
async function loadChore(choreId: string, date: string | undefined): Promise<{ chore: ChoreInstance; title: string; status: string; upForGrabs: boolean; what: string; today: string } | { missing: string }> {
  const { timezone } = getConfig();
  const today = getTodayDate(timezone);
  const found = await findChore(choreId, today, date ? parseDate(date, timezone) : undefined);
  if (!found) return { missing: `No chore with id "${choreId}" was found${date ? ` on ${date}` : ""}. Take the id from get_chores; if it is over a month old or more than two months ahead, pass its date too.` };
  const chore = choreInstance(found);
  const a = found.attributes;
  const kind = chore.routine ? "routine" : chore.recurring ? "repeating chore" : chore.renews ? `chore that comes back ${renewText(chore.renews)}` : "one-off chore";
  return { chore, title: a.summary, status: a.status, upForGrabs: a.up_for_grabs === true, what: `"${a.summary}" on ${chore.date} (${kind})`, today };
}

export function registerChoreTools(server: McpServer): void {
  // get_chores tool
  server.tool(
    "get_chores",
    `Get chores from Skylight.

Use this to answer:
- "What chores do I need to do today?"
- "Show me this week's chores"
- "What's on the chore chart?"
- "What chores does [name] have?"

Returns chores with their assignees, due dates, and completion status.`,
    {
      date: z
        .string()
        .optional()
        .describe("Start date (YYYY-MM-DD or 'today'). Defaults to today."),
      dateEnd: z
        .string()
        .optional()
        .describe("End date (YYYY-MM-DD). Defaults to 7 days from start."),
      includeLate: z
        .boolean()
        .optional()
        .default(true)
        .describe("Include overdue chores from past dates"),
      assignee: z
        .string()
        .optional()
        .describe("Filter by family member name (e.g., 'Casey', 'Mom')"),
      status: z
        .enum(["pending", "completed", "all"])
        .optional()
        .default("pending")
        .describe("Filter by completion status. Skipped chores show only under 'all'."),
    },
    async ({ date, dateEnd, includeLate, assignee, status }) => {
      try {
        const config = getConfig();
        const startDate = date ? parseDate(date, config.timezone) : getTodayDate(config.timezone);
        const endDate = dateEnd ? parseDate(dateEnd, config.timezone) : getDateOffset(7, config.timezone);

        const result = await getChores({
          after: startDate,
          before: endDate,
          includeLate: includeLate ?? true,
          includeUpForGrabs: true,
        });

        let chores = result.chores;

        // Filter by status
        if (status !== "all") {
          const wantDone = status === "completed";
          chores = chores.filter((chore) => isChoreDone(chore.attributes.status) === wantDone && !isChoreSkipped(chore.attributes.status));
        }

        // Build category lookup for assignee names
        const categoryMap = new Map(result.categories.map((c) => [c.id, c.attributes.label ?? "Unknown"]));

        // Filter by assignee if specified: exact profile name, so "Ben" never matches "Benjamin"
        if (assignee) {
          const wanted = (await resolveProfile(assignee)).id;
          chores = chores.filter((chore) => chore.relationships?.category?.data?.id === wanted);
        }

        if (chores.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `No ${status === "all" ? "" : status + " "}chores found${assignee ? ` for ${assignee}` : ""}.`,
              },
            ],
          };
        }

        // Format chores for display
        const choreList = chores
          .map((chore) => {
            const attrs = chore.attributes;
            const categoryId = chore.relationships?.category?.data?.id;
            const assigneeName = categoryId ? categoryMap.get(categoryId) : null;

            const parts = [
              `- ${attrs.summary} (ID: ${chore.id})`,
              `  Date: ${formatDateForDisplay(attrs.start)}${attrs.start_time ? ` at ${attrs.start_time}` : ""}`,
              `  Status: ${attrs.status}`,
            ];

            if (attrs.description) parts.push(`  Notes: ${attrs.description}`);

            if (assigneeName) {
              parts.push(`  Assigned to: ${assigneeName}`);
            } else if (attrs.up_for_grabs) {
              parts.push(isChoreDone(attrs.status) ? "  Up for grabs: done, but Skylight does not show by whom" : "  Assigned to: nobody (up for grabs)");
            }

            if (attrs.routine) {
              parts.push(`  Routine: Yes (a habit that repeats; shows on the routine chart)`);
            }

            if (attrs.recurring) {
              parts.push(`  Recurring: Yes${attrs.recurrence_set ? ` (${attrs.recurrence_set})` : ""}`);
            }
            const { renews } = choreInstance(chore);
            if (renews) parts.push(`  Comes back: ${renewText(renews)}`);

            if (attrs.reward_points) {
              parts.push(`  Reward points: ${attrs.reward_points}`);
            }

            return parts.join("\n");
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text" as const,
              text: `Chores:\n\n${choreList}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // create_chore tool
  server.tool(
    "create_chore",
    `Add a chore to Skylight: one-off, repeating daily, weekly or monthly, or coming back some days after it is done.

Use this when the user wants to:
- Add a task like "empty the dishwasher" on a date, for a family member
- Put up a chore anyone can take ("Up for Grabs")
- Add a chore that repeats every day, on the same weekday every week, or every month on the same day or the same weekday ("4th Friday")
- Add a chore that is due again N days after it was last done (repeatAfterDays), like changing a filter

Give an assignee, or upForGrabs: true (not both): Skylight rejects a chore with neither. For several weekdays use create_routine, or one weekly chore per weekday. A fixed every-other-day repeat is not supported.

The chore will appear on the Skylight display.`,
    {
      summary: z.string().describe("Chore description (e.g., 'Empty the dishwasher')"),
      date: z
        .string()
        .optional()
        .describe("Due date, or first day of a repeating chore (YYYY-MM-DD or 'today', 'tomorrow', day name). Defaults to today."),
      time: z
        .string()
        .optional()
        .describe("Due time (e.g., '10:00 AM', '14:30'). Optional."),
      assignee: z
        .string()
        .optional()
        .describe("Family member's exact profile name (e.g., 'Casey'). Required unless upForGrabs is true."),
      upForGrabs: z.boolean().optional().default(false).describe("true for a one-off chore that anyone can take"),
      rewardPoints: z
        .number()
        .optional()
        .describe("Reward points (stars) for completing this chore"),
      description: z.string().optional().describe("Longer notes shown with the chore"),
      emojiIcon: z.string().optional().describe("Optional emoji"),
      repeat: z.enum(["daily", "weekly", "monthly", "monthly_weekday"]).optional().describe("'daily', 'weekly' on the start date's weekday, 'monthly' on the start date's day of the month (a month without that day is skipped), or 'monthly_weekday' on the start date's weekday and place in the month (start on a 4th Friday for every 4th Friday; 1st to 4th only)"),
      repeatAfterDays: z.number().int().min(1).max(365).optional().describe("Due again this many days after it is marked done. Not with repeat or repeatUntil."),
      repeatUntil: z.string().optional().describe("Last day it can repeat on (YYYY-MM-DD). Left out: no end. Only with repeat."),
    },
    async ({ summary, date, time, assignee, upForGrabs, rewardPoints, description, emojiIcon, repeat, repeatAfterDays, repeatUntil }) => {
      try {
        const config = getConfig();
        const choreDate = date ? parseDate(date, config.timezone) : getTodayDate(config.timezone);
        if (time !== undefined && !isClockTime(time)) return refuse(BAD_TIME);
        if (upForGrabs === (assignee !== undefined)) return refuse("Give either an assignee or upForGrabs: true.");
        if (upForGrabs && (repeat || repeatAfterDays !== undefined)) return refuse("An Up for Grabs chore can only be a one-off here: a repeating one has not been captured.");
        if (repeatAfterDays !== undefined && (repeat || repeatUntil !== undefined)) return refuse("Give repeat or repeatAfterDays, not both, and no repeatUntil with repeatAfterDays.");
        if (repeatUntil !== undefined && !repeat) return refuse("repeatUntil needs repeat.");
        if (repeat === "monthly_weekday" && weekdayPlace(choreDate) > 4) return refuse(FIFTH_WEEKDAY);
        const until = repeatUntil === undefined ? undefined : parseDate(repeatUntil, config.timezone);
        if (until !== undefined && until < choreDate) return refuse("repeatUntil is before the first day.");

        const created = await createChore({
          summary,
          start: choreDate,
          startTime: time ? parseTime(time) : undefined,
          // Exact name; refuses partial matches
          assign: assignee === undefined ? "up_for_grabs" : [(await resolveProfile(assignee)).id],
          rewardPoints,
          description,
          emojiIcon,
          repeat: repeat && buildChoreRepeat(repeat, choreDate, until),
          renewAfterDays: repeatAfterDays,
        });
        const attrs = created[0]!.attributes;

        const parts = [
          `Created chore: "${attrs.summary}" (ID: ${created[0]!.id})`,
          `Date: ${formatDateForDisplay(attrs.start)}${attrs.start_time ? ` at ${attrs.start_time}` : ""}`,
          assignee === undefined ? "Up for grabs: anyone can take it" : `Assigned to: ${assignee}`,
        ];
        if (repeat) {
          parts.push(`Repeats: ${repeat === "monthly_weekday" ? "every month, same weekday and place in the month" : repeat}${until ? ` until ${until}` : ", with no end"}`);
          if (attrs.recurring !== true) parts.push("Warning: Skylight stored this as a one-off chore. Check it in the app.");
          else if (until && attrs.recurring_until !== until) parts.push(`Warning: Skylight stored ${attrs.recurring_until ?? "no"} as its last day. Check it in the app.`);
        }
        if (repeatAfterDays !== undefined) {
          const { renews } = choreInstance(created[0]!);
          parts.push(renews?.every === repeatAfterDays && renews.unit === "day" ? `Comes back: ${renewText(renews)}` : "Warning: Skylight did not store the repeat as asked. Check it in the app.");
        }
        return reply(parts.join("\n"));
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // update_chore tool
  server.tool(
    "update_chore",
    `Change a chore's title, stars, date, time or person, or a routine's weekly schedule.

What can change depends on the chore:
- One-off chore: summary, rewardPoints, time, assignee, date.
- Repeating chore: summary, rewardPoints, time, assignee. (Not one that comes back some days after it is done: edit that in the app.)
- Routine: summary, rewardPoints, and the weekly schedule (days plus timeOfDay, together).

For a repeating chore or routine the change applies to the day the id names and every later day. Earlier days keep the old values, and the chore usually gets a NEW id, which the reply gives. Changing a routine's schedule can reset its streak history, so it needs acknowledgeReset: true after the user agrees.

Not supported here: removing a time, changing the person of an Up for Grabs chore, or putting a chore up for grabs. Make those changes in the Skylight app. To mark a chore done use complete_chore.`,
    {
      choreId: z.string().describe("ID of the chore, from get_chores"),
      choreDate: CHORE_DATE,
      summary: z.string().optional().describe("New chore description"),
      status: z.enum(["pending", "completed"]).optional().describe("Not supported: use complete_chore to mark a chore done or not done"),
      date: z.string().optional().describe("One-off chores only: new due date (YYYY-MM-DD or 'today', 'tomorrow')"),
      time: z.string().optional().describe("New due time (e.g. '10:00 AM', '14:30'). Not for routines: use timeOfDay."),
      assignee: z.string().optional().describe("New family member's exact profile name. Not for routines or Up for Grabs chores."),
      rewardPoints: z.number().int().min(1).optional().describe("New reward points (stars)"),
      days: z.array(z.enum(WEEK_DAYS as unknown as [string, ...string[]])).optional().describe("Routines only: weekdays it repeats on (MO TU WE TH FR SA SU). Give with timeOfDay."),
      timeOfDay: z.enum(["morning", "afternoon", "evening"]).optional().describe("Routines only: 'In the' part of day. Give with days."),
      acknowledgeReset: z.boolean().optional().default(false).describe("Set true only after the user agrees that a schedule change may reset the routine's streak history"),
    },
    async ({ choreId, choreDate, summary, status, date, time, assignee, rewardPoints, days, timeOfDay, acknowledgeReset }) => {
      try {
        if (status !== undefined) {
          return refuse("update_chore cannot change completion: Skylight records completions on a separate endpoint, and sending a status here does not award stars or update streaks. Use complete_chore with the chore's id from get_chores.");
        }
        if (time !== undefined && !isClockTime(time)) return refuse(BAD_TIME);
        if ((days === undefined) !== (timeOfDay === undefined)) return refuse("Give days and timeOfDay together to change a schedule.");
        if (days !== undefined && days.length === 0) return refuse("days cannot be empty.");
        if (summary === undefined && rewardPoints === undefined && date === undefined && time === undefined && assignee === undefined && days === undefined) return refuse("Nothing to change: give a summary, rewardPoints, a date, a time, an assignee, or days with timeOfDay.");

        const loaded = await loadChore(choreId, choreDate);
        if ("missing" in loaded) return refuse(loaded.missing);
        const { chore, what } = loaded;
        if (chore.renews) return refuse(`${what}: how the app edits a chore like that has not been captured. Change it in the Skylight app.`);
        if (date !== undefined && chore.recurring) return refuse(`${what} repeats, and only a one-off chore's date can be changed here.`);
        if (chore.routine && (time !== undefined || assignee !== undefined)) return refuse(`${what}: how the app changes a routine's person has not been captured, and its time is set by days with timeOfDay.`);
        if (loaded.upForGrabs && assignee !== undefined) return refuse(`${what} is up for grabs, and how the app gives one to a person has not been captured. Do it in the Skylight app.`);
        if (days !== undefined && !chore.routine) return refuse(`${what} is not a routine, so days and timeOfDay do not apply.`);
        if (days !== undefined && !acknowledgeReset) {
          return refuse("Changing the schedule of a routine can reset its streak history, and Skylight gives the chore a new id. Tell the user, and call again with acknowledgeReset: true after they agree.");
        }

        const changes: ChoreChanges = {};
        if (summary !== undefined) changes.summary = summary;
        if (rewardPoints !== undefined) changes.rewardPoints = rewardPoints;
        if (date !== undefined) changes.start = parseDate(date, getConfig().timezone);
        if (time !== undefined) changes.startTime = parseTime(time);
        if (assignee !== undefined) changes.categoryId = (await resolveProfile(assignee)).id;
        if (days !== undefined && timeOfDay !== undefined) changes.recurrenceSet = [buildWeeklyRule(days as typeof WEEK_DAYS[number][], timeOfDay)];
        const result = await updateChore(choreId, changes);

        const lines = [`Updated "${result.summary ?? loaded.title}".`];
        const missed = [
          changes.summary !== undefined && result.summary !== changes.summary && "title",
          changes.rewardPoints !== undefined && result.rewardPoints !== changes.rewardPoints && "stars",
          changes.start !== undefined && result.start !== changes.start && "date",
          changes.startTime !== undefined && result.startTime !== changes.startTime && "time",
          changes.categoryId !== undefined && result.categoryId !== changes.categoryId && "person",
        ].filter(Boolean);
        if (missed.length) lines.push(`Warning: Skylight accepted the request, but its answer does not show the new ${missed.join(", ")}. Check get_chores.`);
        if (result.recurrenceSet && days !== undefined) lines.push(`Schedule: ${result.recurrenceSet.join("; ")}`);
        if (chore.recurring) {
          lines.push(`Changed from ${chore.date} on; earlier days are as they were.`);
          if (result.newId === chore.seriesId) lines.push("The chore keeps its id.");
          else lines.push(result.newId ? `Skylight re-keyed this chore: the series id is now ${result.newId}. Ids from before this edit are stale; run get_chores again.` : "Run get_chores again; ids may have changed.");
        }
        return reply(lines.join("\n"));
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // create_routine tool
  server.tool(
    "create_routine",
    `Create a routine: a weekly recurring chore that shows on the routine chart for one or more family members.

Use this when the user wants a repeating habit like "brush teeth every morning" for specific people. A separate routine is created for each profile.

Parameters:
- summary (required): routine name
- profiles (required): family member names, as in get_family_members
- days (required): weekdays it repeats on (MO TU WE TH FR SA SU)
- timeOfDay (required): morning, afternoon or evening
- startDate: first day (YYYY-MM-DD or 'today'); defaults to today
- trackHabit: track streaks (default false)
- rewardPoints: stars per completion
- emojiIcon: optional emoji

Only weekly schedules are supported (every day = all seven days). Returns the new series ids.`,
    {
      summary: z.string().min(1).describe("Routine name"),
      profiles: z.array(z.string()).min(1).describe("Family member names"),
      days: z.array(z.enum(WEEK_DAYS as unknown as [string, ...string[]])).min(1).describe("Weekdays: MO TU WE TH FR SA SU"),
      timeOfDay: z.enum(["morning", "afternoon", "evening"]).describe("In the morning, afternoon or evening"),
      startDate: z.string().optional().describe("First day (YYYY-MM-DD or 'today'). Defaults to today."),
      trackHabit: z.boolean().optional().default(false).describe("Track streaks"),
      rewardPoints: z.number().optional().describe("Stars per completion"),
      emojiIcon: z.string().optional().describe("Optional emoji"),
    },
    async ({ summary, profiles, days, timeOfDay, startDate, trackHabit, rewardPoints, emojiIcon }) => {
      try {
        const config = getConfig();
        const start = startDate ? parseDate(startDate, config.timezone) : getTodayDate(config.timezone);
        const resolved = await resolveProfileIds(profiles);
        const created = await createRoutine({
          summary,
          start,
          categoryIds: resolved.ids,
          recurrenceSet: [buildWeeklyRule(days as typeof WEEK_DAYS[number][], timeOfDay)],
          trackHabit,
          rewardPoints: rewardPoints ?? null,
          emojiIcon: emojiIcon ?? null,
        });
        const text = created.length
          ? `Created routine "${summary}" for ${resolved.labels.join(", ")} (${timeOfDay}, ${days.join(",")}). Series ids: ${created.map((c) => c.id).join(", ")}.`
          : `Skylight accepted the request but returned no routine; check the app.`;
        return { content: [{ type: "text" as const, text }] };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // complete_chore tool
  server.tool(
    "complete_chore",
    `Mark one day of a chore or routine done, or undo that.

This is visible to the family and has real effects: completing a chore with a reward awards stars, and completing a routine extends its streak, both shown on the Skylight display. Undoing restores the status and the stars, but a routine's "longest streak" record cannot be reduced.

Without confirm: true this only previews what would happen and changes nothing. Show the preview to the user and get an explicit yes before calling again with confirm: true.

An Up for Grabs chore needs doneBy: who did it. They get its stars, but Skylight's chore list does not show afterwards who did it. Undoing puts it back up for grabs. Ask the user who did it, never guess. A chore that comes back some days after it is done gets its next day when it is completed, and undoing removes that day again. A skipped day has to be un-skipped first (skip_chore with undo: true).`,
    {
      choreId: z.string().describe("ID of the chore, from get_chores"),
      choreDate: CHORE_DATE,
      complete: z.boolean().optional().default(true).describe("true to mark complete, false to mark not complete"),
      doneBy: z.string().optional().describe("Up for Grabs chores only, and required to complete one: exact profile name of who did it"),
      confirm: z.boolean().optional().default(false).describe("Must be true to make the change; otherwise a preview is returned"),
    },
    async ({ choreId, choreDate, complete, doneBy, confirm }) => {
      try {
        const loaded = await loadChore(choreId, choreDate);
        if ("missing" in loaded) return refuse(loaded.missing);
        const { chore, what, status, today } = loaded;
        if (loaded.upForGrabs && (chore.recurring || chore.renews)) return refuse(`${what} is up for grabs and repeats, and how the app completes one like that has not been captured. Mark it in the Skylight app.`);
        if (isChoreSkipped(status)) return refuse(`${what} was skipped. Undo the skip first, with skip_chore and undo: true.`);
        if (doneBy !== undefined && !(loaded.upForGrabs && complete)) return refuse("doneBy only applies to completing an Up for Grabs chore.");
        if (isChoreDone(status) === complete) return reply(`${what} is already ${complete ? "complete" : "not complete"}. Nothing was changed.`);
        if (loaded.upForGrabs && complete && doneBy === undefined) return refuse(`${what} is up for grabs, so say who did it: ask the user, then pass doneBy.`);
        const who = doneBy === undefined ? undefined : await resolveProfile(doneBy);

        if (!confirm) {
          const warnings = complete
            ? "This shows on the family's Skylight display, awards any stars attached to the chore, and extends a routine's streak."
            : "This shows on the family's Skylight display and removes the stars and streak credit for that day. A routine's longest-streak record is not reduced.";
          const more = who ? ` ${who.label} gets any stars it has.` : loaded.upForGrabs ? " It goes back up for grabs." : chore.renews ? (complete ? ` It is due again ${renewText(chore.renews)}.` : " The next day it set up goes away.") : "";
          return reply(`Preview only, nothing changed. Would mark ${what} ${complete ? "complete" : "not complete"}${who ? `, done by ${who.label}` : ""}.\n${warnings}${more}\nCall again with confirm: true after the user says yes.`);
        }

        const result = await setChoreStatus(chore, complete ? "complete" : "pending", today, who?.id);
        const lines = [`${complete ? "Marked complete" : "Marked not complete"}: ${what}. Status now: ${result.status ?? "unknown"}.`];
        if (who && result.creditedTo !== null && result.creditedTo !== who.id) lines.push(`Warning: Skylight's answer credits someone other than ${who.label}. Check it in the Skylight app.`);
        else if (who) lines.push(`Sent as done by ${who.label}. The chore list will not show who did it.`);
        if (result.pointsBalance !== null) lines.push(`Points balance: ${result.pointsBalance}`);
        if (result.currentStreak !== null) lines.push(`Streak: ${result.currentStreak} (longest ${result.longestStreak ?? "unknown"})`);
        return reply(lines.join("\n"));
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // skip_chore tool
  server.tool(
    "skip_chore",
    `Skip one day of a repeating chore, or undo a skip (undo: true). A skipped day is not due and awards no stars. Every other day is unchanged.

Chores that repeat on a schedule only. Routines, one-off chores and chores that come back after they are done are refused, because the app's request for those has not been captured. get_chores lists skipped days with status: "all".

Without confirm: true this only previews. Show the preview to the user and get an explicit yes before calling again with confirm: true.`,
    {
      choreId: z.string().describe("ID of the day to skip, from get_chores"),
      choreDate: CHORE_DATE,
      undo: z.boolean().optional().default(false).describe("true to undo a skip: the day is due again"),
      confirm: z.boolean().optional().default(false).describe("Must be true to make the change; otherwise a preview is returned"),
    },
    async ({ choreId, choreDate, undo, confirm }) => {
      try {
        const loaded = await loadChore(choreId, choreDate);
        if ("missing" in loaded) return refuse(loaded.missing);
        const { chore, what, status, today } = loaded;
        if (!chore.recurring || chore.routine) return refuse(`${what} cannot be skipped here: only a chore that repeats on a schedule and is not a routine can.`);
        if (undo) {
          if (!isChoreSkipped(status)) return reply(`${what} is not skipped. Nothing was changed.`);
          if (!confirm) return reply(`Preview only, nothing changed. Would undo the skip of ${what}, so it is due again that day. It shows on the family's Skylight display.\nCall again with confirm: true after the user says yes.`);
          const back = await setChoreStatus(chore, "pending", today);
          return reply(`Undid the skip of ${what}. Status now: ${back.status ?? "unknown"}.`);
        }
        if (isChoreSkipped(status)) return reply(`${what} is already skipped. Nothing was changed.`);
        if (isChoreDone(status)) return refuse(`${what} is already done.`);
        if (!confirm) return reply(`Preview only, nothing changed. Would skip ${what}. It shows on the family's Skylight display. undo: true takes it back.\nCall again with confirm: true after the user says yes.`);
        const result = await setChoreStatus(chore, "skipped", today);
        return reply(`Skipped ${what}. Status now: ${result.status ?? "unknown"}.`);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // delete_chore tool
  server.tool(
    "delete_chore",
    `Delete a chore from Skylight.

The tool reads the chore first, so it knows whether it repeats. A repeating chore or routine needs scope:
- "one": that day only (repeating chores, not routines)
- "future": that day and every later day
- "all": the whole series, past and future

A one-off chore takes no scope. Neither does one that comes back some days after it is done: deleting it removes it completely, the days already done included. Without confirm: true nothing is deleted and a preview is returned.

This is permanent. Deleting a routine also loses its streak history. The tool reads the chores back and reports whether it is gone.`,
    {
      choreId: z.string().describe("ID of the chore to delete, from get_chores"),
      choreDate: CHORE_DATE,
      scope: z.enum(["one", "future", "all"]).optional().describe("Repeating chores and routines only, and required for them: 'one' = that day (not routines), 'future' = this and later days, 'all' = the whole series"),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ choreId, choreDate, scope, confirm }) => {
      try {
        const loaded = await loadChore(choreId, choreDate);
        if ("missing" in loaded) return refuse(loaded.missing);
        const { chore, what } = loaded;
        if (chore.recurring && !scope) {
          return refuse(`${what} repeats, so say how much to delete: ${chore.routine ? "" : 'scope "one" (that day only), '}scope "future" (this day and every later day) or scope "all" (the whole series).`);
        }
        if (!chore.recurring && scope) return refuse(`scope only applies to repeating chores and routines; ${what} does not repeat. Call again without scope.`);
        if (chore.routine && scope === "one") return refuse(`${what} is a routine: only scope "future" or "all" has been captured for those.`);

        const target = scope === "all" ? `the whole series "${loaded.title}" (every day, past and future)` : scope === "future" ? `${what} and every later day` : scope === "one" ? `${what}, that day only` : chore.renews ? `${what}, completely: every day it was done and the next one` : what;
        if (!confirm) {
          return reply(`Preview only, nothing deleted. Would permanently delete ${target}.${chore.routine ? " If it is habit-tracked, its streak history goes too." : ""} Call again with confirm: true after the user says yes.`);
        }
        await deleteChore(chore, scope);
        let verdict = "Could not read the chores back to confirm.";
        try {
          // By series and day: after a delete of one day, another day must not be taken for it.
          const { chores } = await getChores({ after: chore.date, before: chore.date, includeLate: false, includeUpForGrabs: true });
          const left = chores.map(choreInstance).some((c) => c.seriesId === chore.seriesId && c.date === chore.date);
          verdict = left ? "Skylight accepted the request but it is still listed; check the app." : "Confirmed: it no longer appears.";
        } catch {
          // read-back is best effort; the delete itself already succeeded
        }
        return reply(`Deleted ${target}. ${verdict}`);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );
}
