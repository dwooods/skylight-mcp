import { getClient } from "../client.js";
import { isoWithOffset } from "./messages.js";
import { addDays, eventToInterval, zonedToEpoch } from "../../utils/schedule.js";
import type {
  CalendarEventsResponse,
  CalendarEventResource,
  CalendarEventResponse,
  SourceCalendarsResponse,
  SourceCalendarResource,
  CreateCalendarEventRequest,
  UpdateCalendarEventRequest,
} from "../types.js";

export interface GetCalendarEventsOptions {
  dateMin: string;
  dateMax: string;
  timezone?: string;
  include?: string;
}

/** Over before `from` begins in this zone. An event whose times cannot be read is never called over. */
function endedBefore(event: CalendarEventResource, from: number, timeZone: string): boolean {
  const i = eventToInterval({ id: String(event.id), attributes: event.attributes as Record<string, unknown> }, timeZone);
  // The start check keeps a zero-length event at the very start of the range.
  return i !== null && i.start < from && i.end <= from;
}

/**
 * Calendar events that touch the days dateMin to dateMax, both included.
 *
 * Skylight's own window is narrower at both ends, so this asks for one day more on each side:
 * - date_max is exclusive.
 * - A repeating all-day event is left out when date_min is its own (last) day: a search for only
 *   New Year's Day missed the holiday (seen live 2027-01-01). Whatever was over before dateMin is
 *   dropped again here.
 */
export async function getCalendarEvents(
  options: GetCalendarEventsOptions
): Promise<CalendarEventResource[]> {
  const client = getClient();
  const timeZone = options.timezone ?? client.timezone;

  const response = await client.get<CalendarEventsResponse>(
    "/api/frames/{frameId}/calendar_events",
    {
      date_min: addDays(options.dateMin, -1),
      date_max: addDays(options.dateMax, 1),
      timezone: timeZone,
      // Without this the list names at most one profile per event (captured from the web app,
      // which always sends it), so a two-person event would read back as one person.
      include: options.include ?? "categories",
    }
  );
  const from = zonedToEpoch(options.dateMin, "00:00", timeZone);
  return response.data.filter((e) => !endedBefore(e, from, timeZone));
}

/**
 * Get source calendars (connected calendar accounts)
 */
export async function getSourceCalendars(): Promise<SourceCalendarResource[]> {
  const client = getClient();
  const response = await client.get<SourceCalendarsResponse>(
    "/api/frames/{frameId}/source_calendars"
  );
  return response.data;
}

/**
 * A free-tier "Dinner plan": what the Skylight web app sends on an account without Plus, where
 * the calendar's + button offers "Dinner plan" in place of Meals (captured 2026-11-10, 200). It
 * is an ordinary all-day calendar event with kind "meal"; the server tags it with a "Dinner Plan"
 * label itself. Dates only (YYYY-MM-DD), one day, no profiles, no synced calendar, no repeat:
 * only that shape was captured.
 */
export function dinnerPlanEvent(options: { title: string; date: string; description?: string; timeZone: string }): CreateCalendarEventRequest {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.date) || Number.isNaN(Date.parse(`${options.date}T00:00:00Z`))) {
    throw new Error("A dinner plan needs a date, YYYY-MM-DD.");
  }
  const next = new Date(Date.parse(`${options.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return {
    summary: options.title,
    kind: "meal",
    starts_at: options.date,
    ends_at: next,
    all_day: true,
    timezone: options.timeZone,
    description: options.description ?? "",
    location: "",
    category_ids: [],
    rrule: null,
    countdown_enabled: false,
  };
}

/**
 * Create a calendar event
 */
export async function createCalendarEvent(
  data: CreateCalendarEventRequest
): Promise<CalendarEventResource> {
  const client = getClient();
  const response = await client.post<CalendarEventResponse>(
    "/api/frames/{frameId}/calendar_events",
    data
  );
  return response.data;
}

/**
 * How much of a repeating series a change reaches. Captured from the Skylight web app
 * (2026-11-07): "one" is this occurrence, "future" is this and every later one, "all" is the
 * whole series. An edit with "future" is refused by Skylight's API (400); a delete accepts all three.
 */
export type EventScope = "one" | "future" | "all";

/**
 * Update a calendar event. For an occurrence of a repeating event pass `applyTo`
 * ("one" or "all"; the app sends it in the JSON body). Leave it out for a one-off event.
 */
export async function updateCalendarEvent(
  eventId: string,
  data: UpdateCalendarEventRequest,
  applyTo?: Exclude<EventScope, "future">
): Promise<CalendarEventResource> {
  const client = getClient();
  const response = await client.request<CalendarEventResponse>(
    `/api/frames/{frameId}/calendar_events/${eventId}`,
    { method: "PUT", body: applyTo ? { ...data, apply_to: applyTo } : data }
  );
  return response.data;
}

/**
 * Delete a calendar event. For an occurrence of a repeating event pass `applyTo`
 * (the app sends it as the `apply_to` query parameter on a DELETE with no body).
 */
export async function deleteCalendarEvent(eventId: string, applyTo?: EventScope): Promise<void> {
  const client = getClient();
  await client.request(`/api/frames/{frameId}/calendar_events/${eventId}`, {
    method: "DELETE",
    params: applyTo ? { apply_to: applyTo } : undefined,
  });
}

/**
 * Skylight reads a start/end time with no offset as UTC, even when a timezone is
 * sent, so "08:00" landed at 01:00 Pacific. Give a local wall-clock time the
 * frame zone's offset. Times that already carry Z or an offset, and date-only
 * values (all-day events), pass through unchanged.
 */
export function withFrameOffset(value: string, timeZone: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return value;
  const seconds = m[3] ? Number(m[3]) : 0;
  return isoWithOffset(zonedToEpoch(m[1]!, m[2]!, timeZone) + seconds * 1000, timeZone);
}
