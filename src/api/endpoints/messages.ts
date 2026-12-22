import { getClient } from "../client.js";
import { addDays, dateInZone, offsetAt, wallTime, zonedToEpoch } from "../../utils/schedule.js";

/**
 * Messages need the API version the web app sends. Under the repo-wide older
 * version the responses omit all_profiles / all_devices / voice_kind, which
 * made get_messages misreport recipients and the edit guard refuse everything.
 */
export const NUDGES_API_VERSION = "2026-10-15";

/**
 * Skylight calls frame messages "nudges". Shape taken from the web app's
 * list call: GET /api/frames/{frameId}/nudges?after=<ISO>&before=<ISO>.
 */
export interface NudgeResource {
  type: "nudge";
  id: string;
  attributes: {
    body?: string | null;
    /** ISO instant the message is (or was) delivered to the frame. */
    deliver_at?: string;
    rrule?: string | null;
    recurring_until?: string | null;
    voice_kind?: string | null;
    recurring?: boolean;
    all_profiles?: boolean;
    all_devices?: boolean;
    /** Short-lived presigned storage URL. Never surfaced by this server. */
    audio_url?: string | null;
    [key: string]: unknown;
  };
  relationships?: {
    /** Recipient profiles. */
    categories?: { data: Array<{ type: string; id: string }> };
    /** The optional "From" profile. */
    sender_category?: { data: { type: string; id: string } | null };
    devices?: { data: Array<{ type: string; id: string }> };
  };
}

interface NudgesResponse {
  data: NudgeResource[];
}

/** ISO-8601 with the zone's numeric offset, e.g. 2026-10-01T00:00:00.000-07:00. */
export function isoWithOffset(epochMs: number, timeZone: string): string {
  const offsetMin = Math.round(offsetAt(epochMs, timeZone) / 60_000);
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  const local = new Date(epochMs + offsetMin * 60_000).toISOString().slice(0, 23);
  return `${local}${sign}${hh}:${mm}`;
}

/** Messages delivered between two local dates, inclusive. */
export async function getNudges(startDate: string, endDate: string, timeZone: string): Promise<NudgeResource[]> {
  const after = isoWithOffset(zonedToEpoch(startDate, "00:00", timeZone), timeZone);
  const before = isoWithOffset(zonedToEpoch(addDays(endDate, 1), "00:00", timeZone) - 1, timeZone);
  const response = await getClient().request<NudgesResponse>("/api/frames/{frameId}/nudges", {
    method: "GET",
    params: { after, before },
    apiVersion: NUDGES_API_VERSION,
  });
  return response.data ?? [];
}

export interface CreateNudgeOptions {
  body: string;
  /** Read aloud on the frame when delivered. Off by default. */
  readAloud?: boolean;
  /** Profile (category) id shown as the sender. Omitted when not given. */
  senderCategoryId?: string;
  /** Send only to these profile (category) ids. Omitted means everyone. */
  recipientCategoryIds?: string[];
  /** Deliver at this instant (epoch ms) instead of now. */
  deliverAt?: number;
  /** With `deliverAt`: repeat every week on its weekday, up to and including this day (YYYY-MM-DD). */
  repeatWeeklyUntil?: string;
  timeZone: string;
}

const DAY_MS = 86_400_000;
/** A date further off than this is far more likely a mistyped year than a plan. */
const MAX_AHEAD_DAYS = 366;
const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/**
 * When a message is to be delivered, from a local "YYYY-MM-DDTHH:MM". Throws a plain sentence. A past time is
 * refused because Skylight accepts one without complaint and files the message in the past, where nobody sees it.
 */
export function parseSendAt(value: string, timeZone: string, now = Date.now()): number {
  const at = wallTime(value, timeZone);
  if (at === null) throw new Error("sendAt must be a local time YYYY-MM-DDTHH:MM, with no offset or Z.");
  if (at <= now) throw new Error("sendAt is in the past. Check the date, the year included.");
  if (at > now + MAX_AHEAD_DAYS * DAY_MS) throw new Error("sendAt is more than a year away. Check the date, the year included.");
  return at;
}

/** The days a weekly message falls on, first to last. Throws a plain sentence when `until` cannot be right. */
export function weeklyDates(deliverAt: number, until: string, timeZone: string): string[] {
  const first = dateInZone(deliverAt, timeZone);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`)) || addDays(until, 0) !== until) throw new Error("repeatWeeklyUntil must be a date, YYYY-MM-DD.");
  if (until < addDays(first, 7)) throw new Error(`repeatWeeklyUntil must be at least a week after the first day (${first}); otherwise it never repeats.`);
  if (until > addDays(first, 731)) throw new Error("repeatWeeklyUntil is more than two years after the first day.");
  const days: string[] = [];
  for (let d = first; d <= until; d = addDays(d, 7)) days.push(d);
  return days;
}

/**
 * The web app's weekly rule (captured 2026-12-22), a bare RRULE string with UNTIL at the end of a UTC day. An
 * evening delivery west of Greenwich already falls on the next UTC day, so UNTIL is that delivery's UTC day:
 * with the plain local date the last message would be cut off.
 */
export function weeklyMessageRule(deliverAt: number, until: string, timeZone: string): string {
  const days = weeklyDates(deliverAt, until, timeZone);
  const time = isoWithOffset(deliverAt, timeZone).slice(11, 16);
  const last = new Date(zonedToEpoch(days[days.length - 1]!, time, timeZone)).toISOString().slice(0, 10);
  const end = last > until ? last : until;
  const weekday = WEEKDAY_CODES[new Date(`${days[0]!}T00:00:00Z`).getUTCDay()]!;
  return `FREQ=WEEKLY;INTERVAL=1;UNTIL=${end.replace(/-/g, "")}T235959Z;WKST=SU;BYDAY=${weekday}`;
}

interface CreateNudgeResponse {
  data?: NudgeResource | NudgeResource[];
}

/**
 * Send a message on every device, now or at a set time, once or every week.
 * All shapes are the web app's own: "Send Now", and (captured 2026-12-22) one
 * for named profiles, scheduled, and repeating weekly until a date. Choosing
 * devices, other repeats and a repeat with no end were not captured.
 */
export async function createNudge(options: CreateNudgeOptions): Promise<NudgeResource | null> {
  const payload: Record<string, unknown> = {
    body: options.body,
    deliver_at: isoWithOffset(options.deliverAt ?? Date.now(), options.timeZone),
    all_profiles: !options.recipientCategoryIds?.length,
    all_devices: true,
    voice_kind: options.readAloud ? "kirk_voice" : "silent",
  };
  if (options.recipientCategoryIds?.length) payload.category_ids = options.recipientCategoryIds;
  if (options.senderCategoryId) payload.sender_category_id = options.senderCategoryId;
  if (options.deliverAt !== undefined) {
    payload.rrule = options.repeatWeeklyUntil ? weeklyMessageRule(options.deliverAt, options.repeatWeeklyUntil, options.timeZone) : null;
  } else if (options.repeatWeeklyUntil) {
    throw new Error("A repeating message needs sendAt, the first time it shows.");
  }
  const response = await getClient().request<CreateNudgeResponse>("/api/frames/{frameId}/nudges", {
    method: "POST",
    body: payload,
    apiVersion: NUDGES_API_VERSION,
  });
  const data = response?.data;
  return Array.isArray(data) ? (data[0] ?? null) : (data ?? null);
}

/** Message ids are numeric. Validate before one ever reaches a URL path. */
export function assertNudgeId(id: string): string {
  if (!/^\d{1,12}$/.test(id)) throw new Error("Message ID must be numeric (see get_messages).");
  return id;
}

/**
 * Find one message by id: on `date` (YYYY-MM-DD) when given, else within +/- 31 days of today. Each showing
 * of a repeating message carries the same id, so `date` also picks which one.
 */
export async function findNudge(id: string, timeZone: string, date?: string): Promise<NudgeResource | null> {
  if (date !== undefined) return (await getNudges(date, date, timeZone)).find((n) => n.id === id) ?? null;
  const today = new Date();
  const day = (offset: number): string => {
    const d = new Date(today.getTime() + offset * 86_400_000);
    return d.toLocaleDateString("en-CA", { timeZone });
  };
  const nudges = await getNudges(day(-31), day(31), timeZone);
  return nudges.find((n) => n.id === id) ?? null;
}

/** The app's own weekly rule with an end date: the only repeat whose edit was captured. */
const WEEKLY_RULE = /^FREQ=WEEKLY;INTERVAL=1;UNTIL=\d{8}T235959Z;WKST=SU;BYDAY=(SU|MO|TU|WE|TH|FR|SA)$/;
export const editableRepeat = (n: NudgeResource): boolean => WEEKLY_RULE.test(n.attributes.rrule ?? "");

/**
 * The first showing of a weekly message. The app's edit form carries the series' start and rule, so an edit made
 * from a later showing must send the first one: sending its own time could move the start and drop the earlier days.
 * Walks back a month at a time; a weekly message is in every one of those windows until its start.
 */
export async function firstShowing(nudge: NudgeResource, timeZone: string): Promise<NudgeResource> {
  const at = (n: NudgeResource): number => Date.parse(n.attributes.deliver_at ?? "");
  let first = nudge;
  for (let i = 0; i < 60; i++) {
    const day = dateInZone(at(first), timeZone);
    const earlier = (await getNudges(addDays(day, -28), addDays(day, -1), timeZone)).filter((n) => n.id === nudge.id && at(n) < at(first));
    if (earlier.length === 0) return first;
    first = earlier.reduce((a, b) => (at(b) < at(a) ? b : a));
  }
  throw new Error("Could not find where this repeating message starts; edit it in the Skylight app.");
}

export interface UpdateNudgeOptions {
  /** For a repeating message, its first showing (see `firstShowing`). */
  existing: NudgeResource;
  body: string;
  /** Replace the sender profile id. Keeps the current sender when undefined. */
  senderCategoryId?: string;
  /** Move it to this instant (epoch ms). Keeps the current time when undefined. */
  deliverAt?: number;
  timeZone: string;
}

/**
 * Edit a message the way the web app does: PATCH with the whole form.
 * Captured for a message on all devices, to everyone or (2026-12-22) to named
 * profiles, once or weekly until a date. The app asks for no scope on a
 * repeating one: the edit changes every showing, and the rule is sent back as is.
 */
export async function updateNudge(options: UpdateNudgeOptions): Promise<void> {
  const { existing } = options;
  const a = existing.attributes;
  const everyone = a.all_profiles === true;
  const recipients = (existing.relationships?.categories?.data ?? []).map((c) => String(c.id));
  if (a.all_devices !== true || ((a.recurring === true || a.rrule) && !editableRepeat(existing)) || (!everyone && recipients.length === 0)) {
    throw new Error("Only a message that shows on all devices, once or weekly until a date, can be edited here. Edit this one in the Skylight app.");
  }
  if (a.rrule && options.deliverAt !== undefined) throw new Error("A repeating message cannot be moved here. Change its time in the Skylight app.");
  const deliverAt = Date.parse(a.deliver_at ?? "");
  if (Number.isNaN(deliverAt)) throw new Error("Message has no delivery time; edit it in the Skylight app.");
  const sender = options.senderCategoryId ?? existing.relationships?.sender_category?.data?.id;
  const payload: Record<string, unknown> = {
    body: options.body,
    deliver_at: isoWithOffset(options.deliverAt ?? deliverAt, options.timeZone),
    all_profiles: everyone,
    all_devices: true,
    voice_kind: a.voice_kind ?? "silent",
  };
  if (!everyone) payload.category_ids = recipients;
  if (a.rrule) payload.rrule = a.rrule;
  if (sender) payload.sender_category_id = sender;
  await getClient().request(`/api/frames/{frameId}/nudges/${assertNudgeId(existing.id)}`, {
    method: "PATCH",
    body: payload,
    apiVersion: NUDGES_API_VERSION,
  });
}

/**
 * Delete a message: DELETE /nudges/{id}. The Skylight web app offers no delete
 * button, so this call is taken from two other open-source clients and has not
 * been confirmed against this account's API version until a live run says so.
 * Returns the HTTP outcome only; callers must read back to confirm removal.
 */
export async function deleteNudge(existing: NudgeResource): Promise<void> {
  await getClient().request(`/api/frames/{frameId}/nudges/${assertNudgeId(existing.id)}`, {
    method: "DELETE",
    apiVersion: NUDGES_API_VERSION,
  });
}
