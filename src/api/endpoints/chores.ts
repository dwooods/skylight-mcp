import { getClient } from "../client.js";
import type {
  ChoresResponse,
  ChoreResource,
  CategoryResource,
} from "../types.js";
import { addDays } from "../../utils/schedule.js";

/**
 * A chore is done when Skylight says so. The live API reports `complete` (seen on a
 * real chore and in the web app's completion response); older code and docs said
 * `completed`. Accept both so neither a Skylight change nor an old value flips a done chore to pending.
 */
export function isChoreDone(status: string | null | undefined): boolean {
  return status === "complete" || status === "completed";
}

/** Skipped for the day: neither done nor still to do. */
export function isChoreSkipped(status: string | null | undefined): boolean {
  return status === "skipped";
}

export interface GetChoresOptions {
  after?: string;
  before?: string;
  includeLate?: boolean;
  /** Shared "Up for Grabs" chores. The web app always asks for them; without this they are never returned. */
  includeUpForGrabs?: boolean;
}

export interface GetChoresResult {
  chores: ChoreResource[];
  categories: CategoryResource[];
}

/**
 * Get chores for a date range, for everyone with a profile.
 *
 * `filter=linked_to_profile` is always sent, as the web app always sends it. Without it, chores made for a
 * profile with no `selected_for_chore_chart` were saved and then missing from this list (live, 2026-12-22).
 */
export async function getChores(options: GetChoresOptions = {}): Promise<GetChoresResult> {
  const client = getClient();
  const params: Record<string, string | boolean | undefined> = {
    after: options.after,
    before: options.before,
    include_late: options.includeLate,
    include_up_for_grabs: options.includeUpForGrabs,
    filter: "linked_to_profile",
  };

  const response = await client.get<ChoresResponse>(
    "/api/frames/{frameId}/chores",
    params
  );

  return {
    chores: response.data,
    categories: response.included ?? [],
  };
}

export interface CreateChoreOptions {
  summary: string;
  start: string;
  startTime?: string;
  /** Profile (category) ids, at least one, or "up_for_grabs" for a chore anyone can take. Skylight answers 422 "Category is required." to neither. */
  assign: string[] | "up_for_grabs";
  description?: string;
  rewardPoints?: number;
  emojiIcon?: string;
  /** From buildChoreRepeat. Left out: a one-off chore. */
  repeat?: ChoreRepeat;
  /** Comes back this many days after it is done. Not with `repeat`. Only days are captured (2027-01-01). */
  renewAfterDays?: number;
}

/**
 * Create a chore: `POST /chores/create_multiple` with a flat body, every field captured from the web app
 * (2026-11-08 and 2026-12-22). Skylight returns an array: one chore per profile, or one chore with no
 * profile when it is up for grabs. Optional fields are sent only when asked for, as the app does.
 */
export async function createChore(options: CreateChoreOptions): Promise<ChoreResource[]> {
  const client = getClient();
  const grabs = options.assign === "up_for_grabs";
  const body: Record<string, unknown> = {
    summary: options.summary,
    start: options.start,
    start_time: options.startTime ?? null,
    ...(grabs ? { timer_seconds: null } : { category_ids: options.assign }),
    routine: false,
    up_for_grabs: grabs,
    recurrence_set: options.repeat?.recurrenceSet ?? null,
    recurring_until: options.repeat?.recurringUntil ?? null,
    renewal_interval: options.renewAfterDays ?? null,
    renewal_unit: options.renewAfterDays === undefined ? null : "day",
  };
  if (options.description !== undefined) body.description = options.description;
  if (options.rewardPoints !== undefined) body.reward_points = options.rewardPoints;
  if (options.emojiIcon !== undefined) body.emoji_icon = options.emojiIcon;

  const response = await client.request<{ data?: ChoreResource[] }>("/api/frames/{frameId}/chores/create_multiple", {
    method: "POST",
    body,
  });
  const created = response.data ?? [];
  if (created.length === 0) throw new Error("Skylight accepted the chore but returned no chore; check get_chores before retrying.");
  return created;
}

export type ChoreRepeatKind = "daily" | "weekly" | "monthly" | "monthly_weekday";

/** Which one of its weekday in the month a date is: 1 for the 1st to 7th, up to 5. */
export const weekdayPlace = (date: string): number => Math.ceil(Number(date.slice(8, 10)) / 7);
export const FIFTH_WEEKDAY = "The start date is a 5th weekday of its month, which most months do not have. Start on the 1st to 28th.";

export interface ChoreRepeat {
  recurrenceSet: string[];
  recurringUntil: string | null;
}

/**
 * The rule for a repeating chore that is not a routine. Captured: daily with an end, weekly on the start's
 * weekday with and without one, monthly on the start's day of the month with no end, and monthly on a 4th
 * Friday ("monthly_weekday", which takes the start's own weekday and its place in the month, 1st to 4th).
 *
 * `until` is the last day it can fall on. The app sends the end of that day in local time as a UTC instant
 * (UNTIL=20261226T075959Z for Dec 25 in California), and Skylight keeps only the date, Dec 26: one day late,
 * because its own rules count the UNTIL date as included. So the picked date itself is sent here.
 */
export function buildChoreRepeat(every: ChoreRepeatKind, start: string, until?: string): ChoreRepeat {
  const nth = weekdayPlace(start);
  if (every === "monthly_weekday" && nth > 4) throw new Error(FIFTH_WEEKDAY);
  const parts = [`FREQ=${every === "monthly_weekday" ? "MONTHLY" : every.toUpperCase()}`, "INTERVAL=1"];
  if (until !== undefined) parts.push(`UNTIL=${until.replaceAll("-", "")}T235959Z`);
  // getUTCDay counts from Sunday, WEEK_DAYS from Monday.
  const weekday = WEEK_DAYS[(new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7];
  if (every === "weekly") parts.push("WKST=SU", `BYDAY=${weekday}`);
  if (every === "monthly_weekday") parts.push(`BYSETPOS=${nth}`, `BYDAY=${weekday}`);
  if (every === "monthly") parts.push(`BYMONTHDAY=${Number(start.slice(8, 10))}`);
  return { recurrenceSet: [`RRULE:${parts.join(";")}`], recurringUntil: until === undefined ? null : `${until}T23:59:59.999Z` };
}

/** `{series id}-{YYYY-MM-DD}` for one day of a repeating chore, with `-{HHMM}` after it for a routine. */
const OCCURRENCE_ID = /^(\d+)-(\d{4}-\d{2}-\d{2})(?:-(\d{2})(\d{2}))?$/;

export interface ChoreOccurrence {
  seriesId: string;
  instanceDate: string;
  /** Routines only. */
  instanceTime: string | null;
}

/**
 * Split an occurrence id into its pieces. Null for any other id.
 *
 * Null does NOT mean one-off: a repeating chore's first day carries the plain series id (seen live
 * 2026-12-22). Only the chore itself says whether it repeats: use `choreInstance` on a fresh read.
 */
export function parseOccurrenceId(id: string): ChoreOccurrence | null {
  const m = OCCURRENCE_ID.exec(id);
  if (!m) return null;
  return { seriesId: m[1]!, instanceDate: m[2]!, instanceTime: m[3] ? `${m[3]}:${m[4]}` : null };
}

/** One day of a chore, as the write endpoints need it. */
export interface ChoreInstance {
  id: string;
  seriesId: string;
  date: string;
  time: string | null;
  /** Repeats on a schedule, routines included: a delete needs a scope. False for one that `renews`. */
  recurring: boolean;
  routine: boolean;
  /** Comes back this long after it is done. It has one open day at a time, and a delete takes all of it. */
  renews: { every: number; unit: string } | null;
}

export function choreInstance(chore: ChoreResource): ChoreInstance {
  const id = String(chore.id);
  const occurrence = parseOccurrenceId(id);
  const a = chore.attributes;
  const routine = a.routine === true;
  // Once done, a renewing chore is listed as {series}-{date}, so its id must not make it look scheduled.
  const scheduled = a.recurring === true || routine || (a.recurrence_set?.length ?? 0) > 0;
  const renews = !scheduled && a.renewal_interval && a.renewal_unit ? { every: a.renewal_interval, unit: a.renewal_unit } : null;
  return {
    id,
    seriesId: occurrence?.seriesId ?? id,
    date: occurrence?.instanceDate ?? a.start,
    time: occurrence?.instanceTime ?? null,
    // Any sign of repeating counts, so a delete can only err towards asking for a scope.
    recurring: scheduled || (occurrence !== null && renews === null),
    routine,
    renews,
  };
}

/**
 * The chore as it is now, or undefined. An occurrence id names its own day. A plain id does not, so without
 * `date` this looks from a month back to two months ahead.
 */
export async function findChore(id: string, today: string, date?: string): Promise<ChoreResource | undefined> {
  const day = parseOccurrenceId(id)?.instanceDate ?? date;
  const { chores } = await getChores({
    after: day ?? addDays(today, -31),
    before: day ?? addDays(today, 62),
    includeLate: false,
    includeUpForGrabs: true,
  });
  return chores.find((c) => String(c.id) === id);
}

/** "2 days after it is done", for a chore that renews. */
export const renewText = (r: { every: number; unit: string }): string => `${r.every} ${r.unit}${r.every === 1 ? "" : "s"} after it is done`;

export interface CompletionResult {
  summary: string | null;
  status: string | null;
  /** Points balance after the change, when Skylight reports it. */
  pointsBalance: number | null;
  pointsLifetime: number | null;
  currentStreak: number | null;
  longestStreak: number | null;
  /** Profile id Skylight's answer credits, if it names one. The chore list shows no person on a done Up for Grabs chore. */
  creditedTo: string | null;
}

/**
 * Mark one day of a chore done, not done or skipped: `PUT /chores/{series id}/completions`. A one-off chore
 * sends no instance fields, a repeating one its date, a routine its date and time (all captured).
 * `completed_on` is the day the app is showing, which for a chore dated ahead is the chore's own day.
 * "pending" also undoes a skip. `doneBy` is the profile id of who did an Up for Grabs chore.
 */
export async function setChoreStatus(chore: ChoreInstance, status: "complete" | "pending" | "skipped", today: string, doneBy?: string): Promise<CompletionResult> {
  const client = getClient();
  const body: Record<string, unknown> = { status };
  if (doneBy !== undefined) body.category_id = doneBy;
  if (chore.recurring || chore.renews) {
    body.instance_date = chore.date;
    if (chore.time !== null) body.instance_time = chore.time;
  }
  if (status !== "pending") body.completed_on = chore.date > today ? chore.date : today;

  const res = await client.request<{
    data?: { attributes?: { summary?: string; status?: string }; relationships?: { category?: { data?: { id?: string | number } | null } } };
    meta?: { reward_points?: { current_point_balance?: number; lifetime_points_earned?: number } };
    included?: Array<{ type?: string; attributes?: { current_streak?: number; longest_streak?: number } }>;
  }>(`/api/frames/{frameId}/chores/${chore.seriesId}/completions`, { method: "PUT", body });

  const tracker = res.included?.find((i) => i.type === "habit_tracker");
  const credited = res.data?.relationships?.category?.data?.id;
  return {
    summary: res.data?.attributes?.summary ?? null,
    status: res.data?.attributes?.status ?? null,
    pointsBalance: res.meta?.reward_points?.current_point_balance ?? null,
    pointsLifetime: res.meta?.reward_points?.lifetime_points_earned ?? null,
    currentStreak: tracker?.attributes?.current_streak ?? null,
    longestStreak: tracker?.attributes?.longest_streak ?? null,
    creditedTo: credited === undefined ? null : String(credited),
  };
}

export type DeleteScope = "one" | "future" | "all";

/**
 * Delete a chore. A repeating one needs a scope, sent as `?apply_to=`: "one" (captured on a repeating chore
 * that is not a routine), "future" is "this and future tasks" and "all" the whole series. It is required here
 * by the instance rather than by the caller, so a repeating chore can never be deleted without one. One that
 * renews after it is done takes no scope, as in the app, and goes completely.
 */
export async function deleteChore(chore: ChoreInstance, scope?: DeleteScope): Promise<void> {
  if (chore.recurring !== (scope !== undefined)) throw new Error(chore.recurring ? "A repeating chore needs a scope to delete." : "A one-off chore takes no scope.");
  const client = getClient();
  await client.request(`/api/frames/{frameId}/chores/${chore.id}`, {
    method: "DELETE",
    ...(scope ? { params: { apply_to: scope } } : {}),
  });
}

export type TimeOfDay = "morning" | "afternoon" | "evening";
export type WeekDay = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";

export const WEEK_DAYS: readonly WeekDay[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/** The web app's "In the" choices: Morning 6, Afternoon 14, Evening 20 (all captured live). */
export const TIME_OF_DAY_HOUR: Record<TimeOfDay, number> = { morning: 6, afternoon: 14, evening: 20 };

/** A weekly routine rule exactly as the web app writes it. Only the weekly shape has been captured. */
export function buildWeeklyRule(days: readonly WeekDay[], timeOfDay: TimeOfDay): string {
  const ordered = WEEK_DAYS.filter((d) => days.includes(d));
  return `RRULE:FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYHOUR=${TIME_OF_DAY_HOUR[timeOfDay]};BYDAY=${ordered.join(",")}`;
}

export interface ChoreChanges {
  summary?: string;
  /** One-off chores only. */
  start?: string;
  rewardPoints?: number;
  /** HH:MM. Not for routines, whose time is part of their schedule. */
  startTime?: string;
  /** Profile id. Not for an Up for Grabs chore. */
  categoryId?: string;
  /** Routines only. */
  recurrenceSet?: string[];
}

export interface ChoreEditResult {
  /** The id to use from now on. A repeating chore edited after its first day gets a new series from that day on. */
  newId: string | null;
  summary: string | null;
  start: string | null;
  startTime: string | null;
  categoryId: string | null;
  rewardPoints: number | null;
  recurrenceSet: string[] | null;
}

/**
 * Edit a chore: `PUT /chores/{id as listed}` with a flat body holding only what changes. Captured: title, stars
 * and date on a one-off; stars, time and person on a repeating chore; title and weekly schedule on a routine.
 * Editing a repeating chore ends the old series the day before and starts a new one, so earlier days keep their
 * old values. Editing its first day leaves no earlier days, and the series keeps its id.
 */
export async function updateChore(choreId: string, changes: ChoreChanges): Promise<ChoreEditResult> {
  const client = getClient();
  const body: Record<string, unknown> = {};
  if (changes.summary !== undefined) body.summary = changes.summary;
  if (changes.rewardPoints !== undefined) body.reward_points = changes.rewardPoints;
  if (changes.start !== undefined) body.start = changes.start;
  if (changes.startTime !== undefined) body.start_time = changes.startTime;
  if (changes.categoryId !== undefined) body.category_id = changes.categoryId;
  if (changes.recurrenceSet !== undefined) body.recurrence_set = changes.recurrenceSet;
  const res = await client.request<{ data?: Partial<ChoreResource> }>(`/api/frames/{frameId}/chores/${choreId}`, { method: "PUT", body });
  const a: Partial<ChoreResource["attributes"]> = res.data?.attributes ?? {};
  const category = res.data?.relationships?.category?.data?.id;
  return {
    newId: res.data?.id === undefined ? null : String(res.data.id),
    summary: a.summary ?? null,
    start: a.start ?? null,
    startTime: a.start_time?.slice(0, 5) ?? null,
    categoryId: category === undefined || category === null ? null : String(category),
    rewardPoints: a.reward_points ?? null,
    recurrenceSet: a.recurrence_set ?? null,
  };
}

export interface CreateRoutineOptions {
  summary: string;
  start: string;
  categoryIds: string[];
  recurrenceSet: string[];
  trackHabit: boolean;
  rewardPoints: number | null;
  emojiIcon: string | null;
}

/** Create a routine for one or more profiles: `POST /chores/create_multiple` (captured live), one chore per profile. */
export async function createRoutine(options: CreateRoutineOptions): Promise<Array<{ id: string; summary: string }>> {
  const client = getClient();
  const res = await client.request<{ data?: Array<{ id: string; attributes?: { summary?: string } }> }>(
    "/api/frames/{frameId}/chores/create_multiple",
    {
      method: "POST",
      body: {
        summary: options.summary,
        start: options.start,
        category_ids: options.categoryIds,
        routine: true,
        track_habit: options.trackHabit,
        up_for_grabs: false,
        emoji_icon: options.emojiIcon,
        reward_points: options.rewardPoints,
        recurrence_set: options.recurrenceSet,
        recurring_until: null,
        renewal_interval: null,
        renewal_unit: null,
        start_time: null,
      },
    }
  );
  return (res.data ?? []).map((c) => ({ id: c.id, summary: c.attributes?.summary ?? options.summary }));
}
