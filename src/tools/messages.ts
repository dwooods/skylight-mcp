import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { assertNudgeId, createNudge, deleteNudge, findNudge, firstShowing, getNudges, parseSendAt, updateNudge, weeklyDates, type NudgeResource } from "../api/endpoints/messages.js";
import { getCategories, resolveProfile, resolveProfileIds } from "../api/endpoints/categories.js";
import { readBackUntil } from "../api/endpoints/source-calendars.js";
import { getConfig } from "../config.js";
import { parseDate, getDateOffset } from "../utils/dates.js";
import { addDays, dateInZone, formatDay, formatTime } from "../utils/schedule.js";
import { formatErrorForMcp } from "../utils/errors.js";

export function registerMessageTools(server: McpServer): void {
  server.tool(
    "get_messages",
    `Get messages (Skylight calls them "nudges") shown on the family frame.

Use this when:
- Checking what has already been posted to the frame
- Avoiding a duplicate before sending a reminder

Returns: Messages grouped by day with time, text, recipients and sender.
Defaults to the last 7 days through the next 7 days. Max 31 days.`,
    {
      date: z.string().optional().describe("Start date (YYYY-MM-DD or 'today'). Default: 7 days ago."),
      dateEnd: z.string().optional().describe("End date, inclusive. Default: 7 days ahead."),
    },
    async ({ date, dateEnd }) => {
      try {
        const { timezone } = getConfig();
        const start = date ? parseDate(date, timezone) : getDateOffset(-7, timezone);
        const end = dateEnd ? parseDate(dateEnd, timezone) : getDateOffset(7, timezone);
        if (end < start) throw new Error("dateEnd is before date.");
        const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
        if (days > 31) throw new Error("Range is limited to 31 days.");

        const [nudges, categories] = await Promise.all([
          getNudges(start, end, timezone),
          getCategories().catch(() => []),
        ]);
        const names = new Map(categories.map((c) => [c.id, c.attributes.label ?? `profile ${c.id}`]));

        if (nudges.length === 0) {
          return { content: [{ type: "text" as const, text: `No messages from ${start} to ${end}.` }] };
        }

        const sorted = [...nudges].sort((a, b) => Date.parse(a.attributes.deliver_at ?? "") - Date.parse(b.attributes.deliver_at ?? ""));
        const byDay = new Map<string, string[]>();
        for (const n of sorted) {
          const at = Date.parse(n.attributes.deliver_at ?? "");
          if (Number.isNaN(at)) continue;
          const day = dateInZone(at, timezone);
          const line = `- ${formatTime(at, timezone)}: "${n.attributes.body ?? ""}"${describeRoute(n, names)} [message ID: ${n.id}]`;
          byDay.set(day, [...(byDay.get(day) ?? []), line]);
        }
        const text = [...byDay.entries()].map(([d, lines]) => `${formatDay(d)}\n${lines.join("\n")}`).join("\n\n");
        return { content: [{ type: "text" as const, text: `Messages ${start} to ${end}:\n\n${text}` }] };
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatErrorForMcp(error) }], isError: true };
      }
    }
  );
  server.tool(
    "send_message",
    `Post a message to the family frame, on all devices: now, or at a set time with sendAt, and every
week with repeatWeeklyUntil. Shown to everyone unless "to" names profiles.

Without sendAt it appears on the family frame for the whole household immediately. The
Skylight app has no way to delete a message; delete_message can.

Two-step by design. Called without confirm it only previews and posts nothing.
Show the user the exact text and get a clear yes, then call again with confirm: true.
Never pass confirm: true on the first call, and never invent message text the user
did not ask for. Read aloud is OFF by default; enable it only if the user asked.

Check get_messages first to avoid posting a duplicate.`,
    {
      body: z.string().min(1).max(300).describe("Message text, up to 300 characters."),
      readAloud: z.boolean().optional().describe("Speak the message on the frame when delivered. Default false."),
      from: z.string().optional().describe("Optional sender profile name, e.g. a family member. Omit for no sender."),
      to: z.array(z.string()).optional().describe("Profile names to send to (see get_family_members), e.g. [\"Jordan\"]. Omit to send to everyone."),
      sendAt: z.string().optional().describe("Show it at this time instead of now: local YYYY-MM-DDTHH:MM, up to a year ahead. A past time is refused."),
      repeatWeeklyUntil: z.string().optional().describe("With sendAt: show it again every week on that weekday, up to and including this date (YYYY-MM-DD). Other repeats must be set in the Skylight app."),
      confirm: z.boolean().optional().describe("Must be true to actually post. Default false: preview only."),
    },
    async ({ body, readAloud, from, to, sendAt, repeatWeeklyUntil, confirm }) => {
      try {
        const text = body.trim();
        if (!text) throw new Error("Message is empty.");
        const recipients = to && to.length > 0 ? await resolveProfileIds(to) : undefined;
        const audience = recipients ? recipients.labels.join(", ") : "everyone";
        let senderCategoryId: string | undefined;
        if (from) senderCategoryId = (await resolveProfile(from)).id;
        const who = senderCategoryId ? ` from ${from}` : "";
        const { timezone } = getConfig();
        if (repeatWeeklyUntil !== undefined && sendAt === undefined) throw new Error("repeatWeeklyUntil needs sendAt, the first time the message shows.");
        const deliverAt = sendAt === undefined ? undefined : parseSendAt(sendAt, timezone);
        const days = deliverAt === undefined ? [] : repeatWeeklyUntil === undefined ? [dateInZone(deliverAt, timezone)] : weeklyDates(deliverAt, repeatWeeklyUntil, timezone);
        const weekly = days.length > 1 ? ` and every week after that, ${days.length} times in all, the last on ${formatDay(days[days.length - 1]!)} ${days[days.length - 1]!.slice(0, 4)}` : "";
        const when = deliverAt === undefined ? "" : ` on ${formatDay(days[0]!)} ${days[0]!.slice(0, 4)} at ${formatTime(deliverAt, timezone)}${weekly}`;
        if (confirm !== true) {
          return {
            content: [
              {
                type: "text" as const,
                text: `NOT SENT. Preview: would post to ${audience} on all devices${when || " right away"}${who}${readAloud ? ", read aloud" : ", silent"}: "${text}"\n\nIf the user approves this exact text, call send_message again with the same arguments and confirm: true.`,
              },
            ],
          };
        }
        const sent = await createNudge({ body: text, readAloud: readAloud === true, senderCategoryId, recipientCategoryIds: recipients?.ids, deliverAt, repeatWeeklyUntil, timeZone: timezone });
        const id = sent?.id ? ` [message ID: ${sent.id}]` : "";
        if (deliverAt !== undefined) {
          // Read back the first month: this is what shows whether Skylight keeps the days that were asked for.
          const end = [days[days.length - 1]!, addDays(days[0]!, 30)].sort()[0]!;
          const expected = days.filter((d) => d <= end).join(", ");
          const shown = await readBackUntil(
            async () => (await getNudges(days[0]!, end, timezone)).filter((n) => String(n.id) === String(sent?.id)).map((n) => dateInZone(Date.parse(n.attributes.deliver_at ?? ""), timezone)).sort().join(", "),
            (got) => got === expected
          );
          if (!shown.ok) throw new Error(`Skylight accepted the message${id}, but reading it back shows it on ${shown.value || "no day"} instead of ${expected}. Check get_messages before trying again.`);
          return { content: [{ type: "text" as const, text: `Scheduled for ${audience}${when}${who}${readAloud ? " (read aloud)" : ""}: "${text}"${id}. Confirmed by reading it back${end < days[days.length - 1]! ? ` through ${end}` : ""}.` }] };
        }
        return {
          content: [{ type: "text" as const, text: `Posted to the frame${recipients ? ` for ${audience}` : ""}${who}${readAloud ? " (read aloud)" : ""}: "${text}"${id}` }],
        };
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatErrorForMcp(error) }], isError: true };
      }
    }
  );
  server.tool(
    "update_message",
    `Edit the text (and optionally the sender or the delivery time) of a message on the frame.

Only messages that show on all devices, once or weekly until a date, can be edited;
anything else must be edited in the Skylight app. Editing a repeating message changes
every showing, and it cannot be moved with sendAt. Recipients and the read-aloud setting are
kept, and so is the delivery time unless sendAt is given. The edit is visible on the
frame immediately. Get the message ID and its day from get_messages. Without date it
looks within 31 days either side of today.`,
    {
      messageId: z.string().describe("Numeric message ID from get_messages."),
      body: z.string().min(1).max(300).describe("New message text, up to 300 characters."),
      from: z.string().optional().describe("Optional new sender profile name. Omit to keep the current sender."),
      date: z.string().optional().describe("The day the message shows now (YYYY-MM-DD), needed when it is more than 31 days from today."),
      sendAt: z.string().optional().describe("Move it to this time: local YYYY-MM-DDTHH:MM, in the future. Omit to keep the current time."),
    },
    async ({ messageId, body, from, date, sendAt }) => {
      try {
        const id = assertNudgeId(messageId.trim());
        const text = body.trim();
        if (!text) throw new Error("Message is empty.");
        const { timezone } = getConfig();
        const day = date === undefined ? undefined : parseDate(date, timezone);
        const existing = await findNudge(id, timezone, day);
        if (!existing) throw new Error(day ? `No message with ID ${id} on ${day}.` : `No message with ID ${id} within 31 days of today. If it is further off, give its date.`);
        let senderCategoryId: string | undefined;
        if (from) senderCategoryId = (await resolveProfile(from)).id;
        const deliverAt = sendAt === undefined ? undefined : parseSendAt(sendAt, timezone);
        const repeats = Boolean(existing.attributes.rrule);
        await updateNudge({ existing: repeats ? await firstShowing(existing, timezone) : existing, body: text, senderCategoryId, deliverAt, timeZone: timezone });
        if (repeats) {
          const shown = dateInZone(Date.parse(existing.attributes.deliver_at ?? ""), timezone);
          const back = await readBackUntil(() => findNudge(id, timezone, shown), (n) => n?.attributes.body === text);
          if (!back.ok) throw new Error(`Skylight accepted the edit, but reading ${shown} back does not show it. Check get_messages before trying again.`);
          return { content: [{ type: "text" as const, text: `Updated message ${id} on every day it shows: "${text}". Confirmed by reading ${shown} back.` }] };
        }
        const moved = deliverAt === undefined ? "" : `, now on ${dateInZone(deliverAt, timezone)} at ${formatTime(deliverAt, timezone)}`;
        return { content: [{ type: "text" as const, text: `Updated message ${id}: "${text}"${moved}` }] };
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatErrorForMcp(error) }], isError: true };
      }
    }
  );
  server.tool(
    "delete_message",
    `Delete a message from the family frame. A repeating message goes with all its repeats.

The Skylight app has no delete button for messages. This calls the delete endpoint
that other Skylight clients use; if it fails, report that plainly and do not retry.

Two-step. Without confirm it only previews which message would go. Show the user the
text and get a clear yes before calling with confirm: true. After deleting it reads the
message list back and reports whether the message is really gone. Get the ID from
get_messages. Without date it looks within 31 days either side of today.`,
    {
      messageId: z.string().describe("Numeric message ID from get_messages."),
      date: z.string().optional().describe("The day the message shows (YYYY-MM-DD), needed when it is more than 31 days from today."),
      confirm: z.boolean().optional().describe("Must be true to actually delete. Default false: preview only."),
    },
    async ({ messageId, date, confirm }) => {
      try {
        const id = assertNudgeId(messageId.trim());
        const { timezone } = getConfig();
        const day = date === undefined ? undefined : parseDate(date, timezone);
        const existing = await findNudge(id, timezone, day);
        if (!existing) throw new Error(day ? `No message with ID ${id} on ${day}.` : `No message with ID ${id} within 31 days of today. If it is further off, give its date.`);
        const text = existing.attributes.body ?? "";
        const shownAt = Date.parse(existing.attributes.deliver_at ?? "");
        if (confirm !== true) {
          return {
            content: [
              {
                type: "text" as const,
                text: `NOT DELETED. This would delete message ${id}${Number.isNaN(shownAt) ? "" : ` from ${dateInZone(shownAt, timezone)}`}: "${text}"${existing.attributes.recurring ? " (it repeats; the whole series would go)" : ""}.\n\nIf the user approves, call delete_message again with the same arguments and confirm: true.`,
              },
            ],
          };
        }
        await deleteNudge(existing);
        const still = await findNudge(id, timezone, day);
        if (still) {
          throw new Error(`Skylight accepted the delete call but message ${id} is still listed. Do not assume it is gone; check the app.`);
        }
        return { content: [{ type: "text" as const, text: `Deleted message ${id}: "${text}". Confirmed gone from the message list.` }] };
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatErrorForMcp(error) }], isError: true };
      }
    }
  );
}

function describeRoute(n: NudgeResource, names: Map<string, string>): string {
  const a = n.attributes;
  const rel = n.relationships;
  const to = a.all_profiles
    ? "everyone"
    : (rel?.categories?.data ?? []).map((c) => names.get(c.id) ?? `profile ${c.id}`).join(", ");
  const from = rel?.sender_category?.data ? names.get(rel.sender_category.data.id) : undefined;
  const parts = [to ? `to ${to}` : "", from ? `from ${from}` : "", a.recurring ? "recurring" : "", a.all_devices ? "" : "selected devices"].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}
