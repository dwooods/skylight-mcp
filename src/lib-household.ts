/**
 * Chores, lists, rewards, the Task Box and messages for the library entry (experimental): their DTOs and writes.
 *
 * Only requests captured from the Skylight web app, or run live by this project, are used here. Left out on
 * purpose until captured: a routine's person, editing a chore that renews after it is done, editing Task Box
 * templates, per-device messages, message repeats other than weekly until a date, and editing a repeating message.
 *
 * Same contract as the other library writes (src/lib-writes.ts): a preview and a commit with identical
 * arguments that run one plan against fresh reads, a `version` check on anything that already exists, a
 * read-back after the write, and SkylightWriteError with a stable `code` in the library's own words.
 */

import { getCategories } from "./api/endpoints/categories.js";
import {
  buildChoreRepeat,
  buildWeeklyRule,
  choreInstance,
  createChore,
  createRoutine,
  deleteChore,
  getChores,
  isChoreDone,
  isChoreSkipped,
  parseOccurrenceId,
  renewText,
  setChoreStatus,
  updateChore,
  weekdayPlace,
  FIFTH_WEEKDAY,
  WEEK_DAYS,
  type ChoreChanges,
  type ChoreInstance,
  type ChoreRepeat,
  type TimeOfDay,
  type WeekDay,
} from "./api/endpoints/chores.js";
import { createList, createListItem, deleteList, deleteListItems, getLists, getListWithItems, moveListItems, updateList, updateListItem, type ListChanges } from "./api/endpoints/lists.js";
import { createNudge, deleteNudge, editableRepeat, findNudge, firstShowing, getNudges, isoWithOffset, parseSendAt, updateNudge, weeklyDates, type NudgeResource } from "./api/endpoints/messages.js";
import { adjustRewardPoints, createReward, deleteReward, getRewardPoints, getRewards, redeemReward, rewardProfileId, unredeemReward, updateReward } from "./api/endpoints/rewards.js";
import { attributesOf } from "./api/endpoints/shape.js";
import { readBackUntil } from "./api/endpoints/source-calendars.js";
import { createTaskBoxItem, deleteTaskBoxItem, listTaskBoxItems } from "./api/endpoints/taskbox.js";
import type { CategoryResource, ChoreResource, ListItemForm, ListItemResource, ListKind, ListResource, RewardResource, TaskBoxItemResource } from "./api/types.js";
import { ids, noUnknown, obj, realDate, sameText, title } from "./lib-meal-writes.js";
import { afterWrite, asRead, fnv, mapWriteFailure, settleUnknown, writeError } from "./lib-writes.js";
import { getTodayDate } from "./utils/dates.js";
import { addDays, dateInZone, zonedToEpoch } from "./utils/schedule.js";

// ---------------------------------------------------------------------------
// What the importer sees

export interface ChoreDto {
  id: string;
  title: string;
  date: string | null;
  time: string | null;
  status: string;
  done: boolean;
  /** Skipped for that day: not done, and not due either. */
  skipped: boolean;
  profile: string | null;
  upForGrabs: boolean;
  routine: boolean;
  /** True for every day of a chore that repeats on a schedule, its first included. The id's shape does not tell you this. */
  recurring: boolean;
  /**
   * Set when the next one comes this long after the chore is done. `recurring` is false then and a delete takes no
   * `scope`. Its id changes when it is marked done or not done: use the chore `setDone` resolves with.
   */
  renews: { every: number; unit: string } | null;
  points: number | null;
  /** Longer notes, exactly as stored. */
  description: string | null;
  emoji: string | null;
  /** Fingerprint of the fields shown here. Pass it back with `id` and `date` to change or delete the chore; a changed one is refused as "stale". */
  version: string;
}

export interface ListDto {
  id: string;
  label: string;
  kind: string;
  color: string | null;
  /** Kept off the Skylight display; it still shows in the app. */
  hidden: boolean;
  /** Fingerprint of the fields shown here, for `lists.update` and `lists.delete`. Items are not part of it. */
  version: string;
}

export interface ListItemDto {
  id: string;
  label: string;
  done: boolean;
  section: string | null;
  version: string;
}

export interface RewardDto {
  id: string;
  title: string;
  /** What it costs, in stars. */
  points: number | null;
  /** Who can redeem it. A reward made for several people is one reward each. */
  profile: string | null;
  profileId: string | null;
  /** True when it comes back, as a new reward with a new id, after being redeemed. */
  respawns: boolean;
  description: string | null;
  emoji: string | null;
  /** ISO instant it was redeemed; null while it is open. */
  redeemedAt: string | null;
  version: string;
}

export interface StarBalanceDto {
  profileId: string;
  profile: string | null;
  balance: number | null;
  /** Every star ever earned; redeeming does not lower it. */
  lifetime: number | null;
}

/** A reusable chore or routine template. It has no person and no date. */
export interface TaskBoxItemDto {
  id: string;
  title: string;
  emoji: string | null;
  routine: boolean;
  points: number | null;
  version: string;
}

export interface MessageDto {
  id: string;
  /** Exactly as stored. Text a person wrote: a link in it is not redacted. Empty for a recording. */
  text: string;
  /** ISO instant it was or will be shown. */
  deliverAt: string | null;
  toEveryone: boolean;
  /** Recipients' names when it is not for everyone. */
  profiles: string[];
  profileIds: string[];
  /** The "From" person, when one was set. */
  from: string | null;
  allDevices: boolean;
  readAloud: boolean;
  recurring: boolean;
  version: string;
}

export interface CreateChoreInput {
  title: string;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM, 24-hour, in the frame's time zone. */
  time?: string;
  /** Ids from `profiles.list()`, at least one unless `upForGrabs`. Skylight makes one chore for each. */
  profileIds?: string[];
  /** A one-off chore that anyone can take. Give this or `profileIds`, not both. */
  upForGrabs?: boolean;
  /** Stars for doing it, 1 to 1000. */
  points?: number;
  emoji?: string;
  /** Longer notes, up to 2000 characters. */
  description?: string;
  /**
   * Repeat it every day, every week on `date`'s weekday, or every month on `date`'s day of the month (a month
   * without that day is skipped). `until` is the last day it can fall on; left out, it never ends.
   * `on: "weekday"`, for months only, takes `date`'s weekday and its place in the month instead: a 4th Friday
   * gives every 4th Friday. `date` must be the 1st to 28th for it.
   * `{ afterDays }` is the other kind: due again that many days (1 to 365) after it is marked done.
   */
  repeat?: { every: "day" | "week"; until?: string } | { every: "month"; until?: string; on?: "date" | "weekday" } | { afterDays: number };
}

export interface CreateRoutineInput {
  title: string;
  /** The first day it can fall on, YYYY-MM-DD. */
  date: string;
  profileIds: string[];
  days: WeekDay[];
  timeOfDay: TimeOfDay;
  /** Count streaks. Default false. */
  trackHabit?: boolean;
  points?: number;
  emoji?: string;
}

/** Names a chore by what `chores.list` returned. */
export interface ChoreRef {
  id: string;
  date: string;
  version: string;
}

export interface SetChoreDoneInput extends ChoreRef {
  done: boolean;
  /**
   * Who did it, an id from `profiles.list()`. Required to mark an Up for Grabs chore done, and refused otherwise.
   * Skylight's list does not show it afterwards (`profile` stays null), so keep it yourself if you need it.
   */
  doneBy?: string;
}

export interface DeleteChoreInput extends ChoreRef {
  /**
   * Repeating chores only (`recurring`), and required for them: "one" is that day only (not for a routine),
   * "future" this day and every later one, "all" the whole series.
   */
  scope?: "one" | "future" | "all";
}

/** At least one change. */
export interface UpdateChoreInput extends ChoreRef {
  title?: string;
  /** Stars, 1 to 1000. */
  points?: number;
  /** Move it to another day. One-off chores only. */
  newDate?: string;
  /** HH:MM, 24-hour. Not for routines. A time cannot be taken off. */
  time?: string;
  /** Give it to this person. Not for routines or Up for Grabs chores. */
  profileId?: string;
}

export type { ListKind };

export interface CreateListInput {
  label: string;
  kind: ListKind;
  /** #rrggbb. Left out: the color the app picks. */
  color?: string;
  /** Keep it off the Skylight display. Default false. */
  hidden?: boolean;
}

/** At least one change. */
export interface UpdateListInput extends ItemRef {
  label?: string;
  kind?: ListKind;
  color?: string;
  hidden?: boolean;
}

/** One or more items of one list, deleted together in one request. For the app's Clear Completed, pass the `done` ones. */
export interface DeleteListItemsInput {
  listId: string;
  /** 1 to 200, each as `lists.items()` returned it. */
  items: ItemRef[];
}

export interface DeleteListItemsPreview {
  action: "delete";
  items: ListItemDto[];
  effect: string;
}

export interface CreateListItemInput {
  listId: string;
  label: string;
  /** The section to put it under. */
  section?: string;
}

/** At least one change. */
export interface UpdateListItemInput extends ItemRef {
  listId: string;
  label?: string;
  /** Check it off, or uncheck it. */
  done?: boolean;
  /** Move it under this section, which is made if the list has none by that name. */
  section?: string;
}

export interface CreateRewardInput {
  title: string;
  /** Cost in stars, 1 to 100000. */
  points: number;
  profileIds: string[];
  /** Comes back after being redeemed. Default false. */
  respawns?: boolean;
  /** Up to 2000 characters. */
  description?: string;
  emoji?: string;
}

/** At least one change. An empty `description` clears it. */
export interface UpdateRewardInput extends ItemRef {
  title?: string;
  points?: number;
  respawns?: boolean;
  description?: string;
  emoji?: string;
}

export interface AdjustStarsInput {
  profileId: string;
  /** Stars to add, or a negative number to take away. -1000 to 1000, not 0. */
  by: number;
  /** The balance `rewards.balances()` returned. A different one now is refused as "stale", so a retry cannot count twice. */
  balance: number;
}

export interface CreateTaskBoxItemInput {
  title: string;
  emoji?: string;
  routine?: boolean;
  points?: number;
}

/** Names a reward or Task Box template by what its list returned. */
export interface ItemRef {
  id: string;
  version: string;
}

export interface CreateMessageInput {
  /** Up to 300 characters. Shown on every device, as soon as `create` runs unless `sendAt` is given. */
  text: string;
  /** Recipients. Left out: everyone. */
  profileIds?: string[];
  /** The "From" person. */
  fromProfileId?: string;
  /** Speak it on the frame. Default false. */
  readAloud?: boolean;
  /** Show it then instead of now: "YYYY-MM-DDTHH:MM" in the frame's time zone, up to a year ahead. */
  sendAt?: string;
  /** With `sendAt`: show it again every week on that weekday, up to and including this day (YYYY-MM-DD). */
  repeatWeeklyUntil?: string;
}

/** Names a message by what `messages.list` returned. */
export interface MessageRef extends ItemRef {
  /**
   * The day it shows, in the frame's time zone. Needed when that is more than 31 days from today, and for a
   * repeating message, whose showings share one id.
   */
  date?: string;
}

export interface UpdateMessageInput extends MessageRef {
  text: string;
  fromProfileId?: string;
  /** Move it to this time, as for `create`. Left out: the time stays. */
  sendAt?: string;
}

export interface HouseholdCreatePreview {
  action: "create";
  title: string;
  /** Names of the people it is for; empty when it is for everyone or no one. */
  profiles: string[];
  /** What the write does, in a sentence to show the person. */
  effect: string;
}

export interface HouseholdChangePreview<T> {
  action: "update" | "delete";
  item: T;
  effect: string;
  /** False when Skylight already has it that way: the commit then writes nothing. */
  changes: boolean;
}

// ---------------------------------------------------------------------------
// Projection

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+/;
const ID = /^\d+$/;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;
const MESSAGE_MAX = 300;

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const version = (...parts: unknown[]): string => {
  const text = JSON.stringify(parts);
  return fnv(text, 0x811c9dc5) + fnv(text, 0x9747b28c);
};

type Names = Map<string, string>;

/** Names by category id, with an email-shaped name replaced exactly as in `profiles.list()`. */
function namesOf(categories: CategoryResource[], profilesOnly = false): Names {
  const names: Names = new Map();
  for (const c of categories) {
    if (profilesOnly && c.attributes.linked_to_profile !== true) continue;
    const label = str(c.attributes.label)?.trim();
    if (label) names.set(String(c.id), EMAIL.test(label) ? "Calendar" : label);
  }
  return names;
}

export function toChore(chore: ChoreResource, names: Names): ChoreDto {
  const a = chore.attributes;
  const cid = chore.relationships?.category?.data?.id;
  const dto = {
    id: String(chore.id),
    title: str(a.summary) ?? "",
    // A later day of a repeating chore carries its date in its id; `start` may be the series' first day.
    date: parseOccurrenceId(String(chore.id))?.instanceDate ?? str(a.start),
    time: str(a.start_time),
    status: str(a.status) ?? "",
    done: isChoreDone(a.status),
    skipped: isChoreSkipped(a.status),
    profile: cid ? (names.get(String(cid)) ?? null) : null,
    upForGrabs: a.up_for_grabs === true,
    routine: a.routine === true,
    recurring: choreInstance(chore).recurring,
    renews: choreInstance(chore).renews,
    points: num(a.reward_points),
    description: str(a.description),
    emoji: str(a.emoji_icon),
  };
  // Built from ids, not from the person's name: a renamed profile does not make a chore stale.
  return { ...dto, version: version(dto.id, dto.title, dto.date, dto.time, dto.done, dto.skipped, cid ? String(cid) : "", dto.upForGrabs, dto.recurring, dto.renews ? renewText(dto.renews) : "", dto.points) };
}

export function toList(l: ListResource): ListDto {
  const a = l.attributes;
  const dto = { id: String(l.id), label: str(a.label) ?? "", kind: str(a.kind) ?? "", color: str(a.color), hidden: a.hide_on_device === true };
  return { ...dto, version: version(dto.id, dto.label, dto.kind, dto.color, dto.hidden) };
}

export function toListItem(i: ListItemResource): ListItemDto {
  const a = i.attributes;
  const dto = { id: String(i.id), label: str(a.label) ?? "", done: a.status === "completed", section: str(a.section) };
  return { ...dto, version: version(dto.id, dto.label, dto.done, dto.section) };
}

function toReward(r: RewardResource, names: Names): RewardDto {
  const a = r.attributes;
  const pid = rewardProfileId(r);
  const dto = {
    id: String(r.id),
    title: str(a.name) ?? "",
    points: num(a.point_value),
    profile: pid ? (names.get(pid) ?? null) : null,
    profileId: pid,
    respawns: a.respawn_on_redemption === true,
    description: str(a.description),
    emoji: str(a.emoji_icon),
    redeemedAt: str(a.redeemed_at),
  };
  return { ...dto, version: version(dto.id, dto.title, dto.points, pid, dto.respawns, dto.description, dto.emoji, dto.redeemedAt) };
}

function toTaskBoxItem(t: TaskBoxItemResource): TaskBoxItemDto {
  const a = t.attributes;
  const dto = { id: String(t.id), title: str(a.summary) ?? "", emoji: str(a.emoji_icon), routine: a.routine === true, points: num(a.reward_points) };
  return { ...dto, version: version(dto.id, dto.title, dto.emoji, dto.routine, dto.points) };
}

function toMessage(n: NudgeResource, names: Names): MessageDto {
  const a = n.attributes;
  const everyone = a.all_profiles === true;
  const profileIds = everyone ? [] : (n.relationships?.categories?.data ?? []).map((c) => String(c.id));
  const sender = n.relationships?.sender_category?.data?.id;
  const dto = {
    id: String(n.id),
    text: str(a.body) ?? "",
    deliverAt: str(a.deliver_at),
    toEveryone: everyone,
    profiles: profileIds.map((id) => names.get(id) ?? "Someone"),
    profileIds,
    from: sender ? (names.get(String(sender)) ?? "Someone") : null,
    allDevices: a.all_devices === true,
    readAloud: typeof a.voice_kind === "string" && a.voice_kind !== "silent",
    recurring: a.recurring === true || Boolean(a.rrule),
  };
  return { ...dto, version: version(dto.id, dto.text, dto.deliverAt, everyone, [...profileIds].sort(), sender ? String(sender) : "", dto.allDevices, dto.readAloud, dto.recurring) };
}

// ---------------------------------------------------------------------------
// Input checks

function points(value: unknown, max: number, required: boolean): number | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw writeError("bad_input", `points must be a whole number from 1 to ${max}.`);
  return value;
}

function emoji(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\p{Extended_Pictographic}|^\p{Regional_Indicator}/u.test(value) || value.length > 16) throw writeError("bad_input", "emoji must be one emoji.");
  return value;
}

function flag(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw writeError("bad_input", `${field} must be true or false.`);
  return value;
}

async function people(value: unknown): Promise<{ ids: string[]; names: string[] }> {
  const wanted = ids(value, "profileIds");
  if (wanted.length === 0) throw writeError("bad_input", "profileIds needs at least one id from profiles.list().");
  const profiles = namesOf(await getCategories(false), true);
  const missing = wanted.filter((id) => !profiles.has(id));
  if (missing.length) throw writeError("unknown_profile", "Some profile ids are not profiles: use ids from profiles.list().", { ids: missing });
  return { ids: wanted, names: wanted.map((id) => profiles.get(id)!) };
}

function messageText(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw writeError("bad_input", "text must be non-empty text.");
  const t = value.trim();
  if (t.length > MESSAGE_MAX) throw writeError("bad_input", `text is over ${MESSAGE_MAX} characters.`);
  if (CONTROL.test(t)) throw writeError("bad_input", "text cannot hold control characters.");
  return t;
}

function itemRef(raw: Record<string, unknown>): { id: string; version: string } {
  if (typeof raw.id !== "string" || !ID.test(raw.id)) throw writeError("bad_input", "id must be the id a list returned.");
  if (typeof raw.version !== "string" || !raw.version) throw writeError("bad_input", "version must be the version a list returned.");
  return { id: raw.id, version: raw.version };
}

/** The record as it is now, or `not_found` / `stale`. */
function current<R, T extends { version: string }>(record: R | undefined, project: (r: R) => T, wanted: string, reread: string): { record: R; dto: T } {
  if (record === undefined) throw writeError("not_found", `It is not there any more. Read ${reread} again.`);
  const dto = project(record);
  if (dto.version !== wanted) throw writeError("stale", `It changed since it was read. Read ${reread} again before changing it.`);
  return { record, dto };
}

// ---------------------------------------------------------------------------
// The two write flows

const base = (id: unknown): string => String(id).split("-")[0]!;

export interface CreatePlan<R> {
  preview: HouseholdCreatePreview;
  /** Reads the place the new records will show. */
  read: () => Promise<R[]>;
  /** Sends the write; resolves with the ids Skylight gave. */
  write: () => Promise<unknown[]>;
  /** One check per record expected: each must be matched by a different new record. */
  expect: Array<(record: R) => boolean>;
  /** How often to look for it, half a second apart, when it can take longer than usual to show. */
  checks?: number;
  where: string;
}

export async function commitCreate<R extends { id: unknown }>(plan: CreatePlan<R>): Promise<R[]> {
  const before = new Set((await asRead(plan.read)).map((r) => base(r.id)));
  // The new records, one per expectation, or undefined when any is missing or fits more than one record.
  const landed = (list: R[], only: Set<string> | null): R[] | undefined => {
    const fresh = list.filter((r) => !before.has(base(r.id)) && (only === null || only.has(base(r.id))));
    const found: R[] = [];
    for (const fits of plan.expect) {
      // Earliest first: an occurrence id is the series id followed by its day.
      const hits = fresh.filter(fits).sort((x, y) => String(x.id).localeCompare(String(y.id)));
      if (new Set(hits.map((r) => base(r.id))).size !== 1) return undefined;
      found.push(hits[0]!);
    }
    return found;
  };
  let created: unknown[];
  try {
    created = await plan.write();
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, plan.where), plan.where, async () =>
      landed((await readBackUntil(plan.read, (list) => landed(list, null) !== undefined, plan.checks)).value, null)
    );
  }
  const only = new Set(created.filter((id) => id !== undefined && id !== null && id !== "").map(base));
  if (only.size === 0) throw writeError("outcome_unknown", `Skylight accepted the write but did not say what it created. Read ${plan.where} before trying again.`);
  const id = [...only][0]!;
  const back = await afterWrite(id, plan.where, () => readBackUntil(plan.read, (list) => landed(list, only) !== undefined, plan.checks));
  const found = landed(back.value, only);
  if (!found) throw writeError("not_confirmed", `Skylight accepted the write, but reading it back does not show it as asked. Read ${plan.where} before trying again.`, { eventId: id });
  return found;
}

export interface ChangePlan<R, T> {
  preview: HouseholdChangePreview<T>;
  id: string;
  read: () => Promise<R>;
  write: () => Promise<unknown>;
  done: (value: R) => boolean;
  where: string;
}

export async function commitChange<R, T>(plan: ChangePlan<R, T>): Promise<R> {
  if (!plan.preview.changes) return asRead(plan.read);
  try {
    await plan.write();
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, plan.where), plan.where, async () => {
      const back = await readBackUntil(plan.read, plan.done);
      return back.ok ? back.value : undefined;
    });
  }
  const back = await afterWrite(plan.id, plan.where, () => readBackUntil(plan.read, plan.done));
  if (!back.ok) throw writeError("not_confirmed", `Skylight accepted the change, but reading it back does not show it. Read ${plan.where} before trying again.`, { eventId: plan.id });
  return back.value;
}

const deleted = (id: string): { deleted: true; id: string } => ({ deleted: true, id });

// ---------------------------------------------------------------------------
// Chores

const CHORES = "chores.list()";
const readChores = async (from: string, to: string): Promise<{ chores: ChoreResource[]; names: Names }> => {
  // The same read `chores.list` makes, so a version from there matches here. `before` is inclusive.
  const r = await getChores({ after: from, before: to, includeLate: false, includeUpForGrabs: true });
  return { chores: r.chores, names: choreNames(r.categories) };
};

export const choreNames = (categories: CategoryResource[]): Names => namesOf(categories);

const starText = (n: number | undefined): string => (n ? `, worth ${n} star${n === 1 ? "" : "s"}` : "");
const choreProfile = (c: ChoreResource): string => String(c.relationships?.category?.data?.id ?? "");

async function planCreateChore(input: unknown): Promise<CreatePlan<ChoreResource>> {
  const raw = obj(input, "chores.create");
  noUnknown(raw, new Set(["title", "date", "time", "profileIds", "upForGrabs", "points", "emoji", "description", "repeat"]));
  const summary = title(raw.title);
  const date = realDate(raw.date, "date");
  const time = clock(raw.time);
  const stars = points(raw.points, 1000, false);
  const icon = emoji(raw.emoji);
  const description = notes(raw.description);
  const grabs = flag(raw.upForGrabs, "upForGrabs");
  if (grabs && raw.profileIds !== undefined) throw writeError("bad_input", "Give profileIds or upForGrabs, not both.");
  if (grabs && raw.repeat !== undefined) throw writeError("unsupported", "An Up for Grabs chore can only be a one-off here: a repeating one has not been captured.");
  const repeat = choreRepeat(raw.repeat, date);
  const who = grabs ? null : await people(raw.profileIds);
  const audience: string[] = who?.ids ?? [""];
  const often = repeat?.text ?? "";
  return {
    preview: {
      action: "create",
      title: summary,
      profiles: who?.names ?? [],
      effect: `Adds the chore "${summary}" on ${date}${time ? ` at ${time}` : ""}${often} ${who ? `for ${who.names.join(", ")}` : "for anyone to take"}${starText(stars)}. It shows on the family's displays.`,
    },
    read: async () => (await readChores(date, date)).chores,
    write: async () =>
      (await createChore({ summary, start: date, startTime: time, assign: who?.ids ?? "up_for_grabs", rewardPoints: stars, emojiIcon: icon, description, repeat: repeat?.rule, renewAfterDays: repeat?.afterDays })).map((c) => c.id),
    expect: audience.map((id) => (c) =>
      choreProfile(c) === id &&
      (c.attributes.up_for_grabs === true) === grabs &&
      c.attributes.summary === summary &&
      choreInstance(c).date === date &&
      (c.attributes.start_time ?? "").slice(0, 5) === (time ?? "") &&
      (c.attributes.reward_points ?? 0) === (stars ?? 0) &&
      choreInstance(c).recurring === (repeat?.rule !== undefined) &&
      (repeat?.afterDays === undefined ? choreInstance(c).renews === null : choreInstance(c).renews?.every === repeat.afterDays && choreInstance(c).renews?.unit === "day") &&
      (!repeat?.until || c.attributes.recurring_until === repeat.until)),
    where: CHORES,
  };
}

function clock(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw writeError("invalid_time", "time must be HH:MM, 24-hour.");
  return value;
}

function notes(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw writeError("bad_input", "description must be non-empty text.");
  if (value.length > 2000 || CONTROL.test(value)) throw writeError("bad_input", "description must be at most 2000 characters, with no control characters.");
  return value.trim();
}

function choreRepeat(value: unknown, date: string): { text: string; until: string | null; rule?: ChoreRepeat; afterDays?: number } | null {
  if (value === undefined) return null;
  const raw = obj(value, "repeat");
  noUnknown(raw, new Set(["every", "until", "on", "afterDays"]));
  const afterDays = raw.afterDays;
  if (afterDays !== undefined) {
    if (raw.every !== undefined || raw.until !== undefined || raw.on !== undefined) throw writeError("invalid_repeat", "repeat.afterDays goes alone.");
    if (typeof afterDays !== "number" || !Number.isInteger(afterDays) || afterDays < 1 || afterDays > 365) throw writeError("invalid_repeat", "repeat.afterDays must be a whole number from 1 to 365.");
    return { text: `, due again ${renewText({ every: afterDays, unit: "day" })}`, until: null, afterDays };
  }
  if (raw.every !== "day" && raw.every !== "week" && raw.every !== "month") throw writeError("invalid_repeat", 'repeat.every must be "day", "week" or "month".');
  const until = raw.until === undefined ? null : realDate(raw.until, "repeat.until");
  if (until !== null && until < date) throw writeError("invalid_repeat", "repeat.until is before the first day.");
  if (raw.on !== undefined && (raw.every !== "month" || (raw.on !== "date" && raw.on !== "weekday"))) throw writeError("invalid_repeat", 'repeat.on is "date" or "weekday", and only with every: "month".');
  const nth = raw.on === "weekday";
  if (nth && weekdayPlace(date) > 4) throw writeError("invalid_repeat", FIFTH_WEEKDAY);
  const kind = nth ? "monthly_weekday" : ({ day: "daily", week: "weekly", month: "monthly" } as const)[raw.every];
  const text = `, repeating every ${raw.every}${nth ? " on that weekday, at the same place in the month" : ""}${until ? ` until ${until}` : " with no end"}`;
  return { text, until, rule: buildChoreRepeat(kind, date, until ?? undefined) };
}

async function planCreateRoutine(input: unknown): Promise<CreatePlan<ChoreResource>> {
  const raw = obj(input, "chores.createRoutine");
  noUnknown(raw, new Set(["title", "date", "profileIds", "days", "timeOfDay", "trackHabit", "points", "emoji"]));
  const summary = title(raw.title);
  const date = realDate(raw.date, "date");
  if (!Array.isArray(raw.days) || raw.days.length === 0 || !raw.days.every((d) => WEEK_DAYS.includes(d as WeekDay))) throw writeError("invalid_repeat", "days must be a list of MO, TU, WE, TH, FR, SA, SU.");
  if (raw.timeOfDay !== "morning" && raw.timeOfDay !== "afternoon" && raw.timeOfDay !== "evening") throw writeError("invalid_time", 'timeOfDay must be "morning", "afternoon" or "evening".');
  const days = raw.days as WeekDay[];
  const timeOfDay = raw.timeOfDay;
  const trackHabit = flag(raw.trackHabit, "trackHabit");
  const stars = points(raw.points, 1000, false);
  const icon = emoji(raw.emoji);
  const who = await people(raw.profileIds);
  const shown = WEEK_DAYS.filter((d) => days.includes(d)).join(", ");
  return {
    preview: { action: "create", title: summary, profiles: who.names, effect: `Adds the routine "${summary}" for ${who.names.join(", ")}, every ${shown} in the ${timeOfDay} from ${date} with no end${starText(stars)}${trackHabit ? ", counting streaks" : ""}. It shows on the family's displays.` },
    // Any weekday falls within a week of the start.
    read: async () => (await readChores(date, addDays(date, 6))).chores,
    write: async () => (await createRoutine({ summary, start: date, categoryIds: who.ids, recurrenceSet: [buildWeeklyRule(days, timeOfDay)], trackHabit, rewardPoints: stars ?? null, emojiIcon: icon ?? null })).map((c) => c.id),
    expect: who.ids.map((id) => (c) => choreProfile(c) === id && c.attributes.summary === summary && c.attributes.routine === true && (c.attributes.reward_points ?? 0) === (stars ?? 0)),
    where: CHORES,
  };
}

type ChoreRead = { chores: ChoreResource[]; names: Names };

async function loadChore(raw: Record<string, unknown>): Promise<{ id: string; dto: ChoreDto; record: ChoreResource; chore: ChoreInstance; what: string; read: () => Promise<ChoreRead> }> {
  const id = raw.id;
  if (typeof id !== "string" || !(ID.test(id) || parseOccurrenceId(id))) throw writeError("bad_input", "id must be a chore's id from chores.list().");
  if (typeof raw.version !== "string" || !raw.version) throw writeError("bad_input", "version must be the version chores.list() returned.");
  const date = realDate(raw.date, "date");
  const read = () => readChores(date, date);
  const { chores, names } = await read();
  const { record, dto } = current(chores.find((c) => String(c.id) === id), (c) => toChore(c, names), raw.version, CHORES);
  return { id, dto, record, chore: choreInstance(record), what: `"${dto.title}" on ${dto.date}`, read };
}

/** The chore after a status change: by id, or by series and day for a renewing one, whose id changes with its status. */
function sameChore(chore: ChoreInstance, { chores }: ChoreRead): ChoreResource | undefined {
  const match = (c: ChoreResource): boolean => {
    const now = choreInstance(c);
    return now.seriesId === chore.seriesId && now.date === chore.date;
  };
  return chores.find((c) => String(c.id) === chore.id) ?? (chore.renews ? chores.find(match) : undefined);
}

async function planSetDone(input: unknown, timeZone: string): Promise<ChoreChangePlan> {
  const raw = obj(input, "chores.setDone");
  noUnknown(raw, new Set(["id", "date", "version", "done", "doneBy"]));
  if (typeof raw.done !== "boolean") throw writeError("bad_input", "done must be true or false.");
  const done = raw.done;
  const { id, dto, chore, what, read } = await loadChore(raw);
  if (dto.upForGrabs && (chore.recurring || chore.renews)) throw writeError("unsupported", "How Skylight completes an Up for Grabs chore that repeats has not been captured. Mark it in the Skylight app.");
  if (dto.skipped) throw writeError("unsupported", "That day was skipped. Undo the skip first, with chores.unskip().");
  if (raw.doneBy !== undefined && !(dto.upForGrabs && done)) throw writeError("bad_input", "doneBy is only for marking an Up for Grabs chore done.");
  const changes = dto.done !== done;
  if (dto.upForGrabs && done && changes && raw.doneBy === undefined) throw writeError("bad_input", "An Up for Grabs chore needs doneBy: the profile id of who did it.");
  const who = raw.doneBy === undefined ? undefined : await people([raw.doneBy]);
  const doer = who?.ids[0];
  const renewal = chore.renews ? (done ? ` It is due again ${renewText(chore.renews)}.` : " The next day it set up goes away.") : "";
  const effect = !changes
    ? `${what} is already ${done ? "done" : "not done"}. Nothing would change.`
    : done
      ? `Marks ${what} done${who ? ` by ${who.names[0]}, who gets its stars` : ""}. It awards any stars it has, counts toward a routine's streak, and shows on the family's displays.${renewal}`
      : `Marks ${what} not done. It takes back that day's stars and streak credit; a longest-streak record is not lowered.${dto.upForGrabs ? " It goes back up for grabs." : ""}${renewal}`;
  const stored = (r: ChoreRead) => sameChore(chore, r);
  // Seen live: the list shows a done Up for Grabs chore with no person, so who did it is checked against
  // Skylight's answer to the write. Anyone else named, there or in the list, is not confirmed.
  let credited: string | null = null;
  const theirs = (profile: string | null) => doer === undefined || !profile || profile === doer;
  return {
    preview: { action: "update", item: dto, effect, changes },
    id,
    read,
    write: async () => {
      credited = (await setChoreStatus(chore, done ? "complete" : "pending", getTodayDate(timeZone), doer)).creditedTo;
    },
    done: (r) => {
      const c = stored(r);
      return c !== undefined && isChoreDone(c.attributes.status) === done && theirs(choreProfile(c)) && theirs(credited);
    },
    stored,
    where: CHORES,
  };
}

async function planSkip(input: unknown, timeZone: string): Promise<ChangePlan<ChoreRead, ChoreDto>> {
  const raw = obj(input, "chores.skip");
  noUnknown(raw, new Set(["id", "date", "version"]));
  const { id, dto, chore, what, read } = await loadChore(raw);
  if (!chore.recurring || chore.routine) throw writeError("unsupported", "Only a chore that repeats on a schedule and is not a routine can be skipped here.");
  if (dto.done) throw writeError("unsupported", "That day is already done.");
  return {
    preview: { action: "update", item: dto, effect: dto.skipped ? `${what} is already skipped. Nothing would change.` : `Skips ${what}: it is not due that day and awards no stars.`, changes: !dto.skipped },
    id,
    read,
    write: () => setChoreStatus(chore, "skipped", getTodayDate(timeZone)),
    done: ({ chores }) => chores.some((c) => String(c.id) === id && isChoreSkipped(c.attributes.status)),
    where: CHORES,
  };
}

async function planUnskip(input: unknown, timeZone: string): Promise<ChangePlan<ChoreRead, ChoreDto>> {
  const raw = obj(input, "chores.unskip");
  noUnknown(raw, new Set(["id", "date", "version"]));
  const { id, dto, chore, what, read } = await loadChore(raw);
  if (!chore.recurring || chore.routine) throw writeError("unsupported", "Only a chore that repeats on a schedule and is not a routine can be un-skipped here.");
  return {
    preview: { action: "update", item: dto, effect: dto.skipped ? `Undoes the skip of ${what}: it is due again that day. It shows on the family's displays.` : `${what} is not skipped. Nothing would change.`, changes: dto.skipped },
    id,
    read,
    write: () => setChoreStatus(chore, "pending", getTodayDate(timeZone)),
    done: ({ chores }) => chores.some((c) => String(c.id) === id && !isChoreSkipped(c.attributes.status) && !isChoreDone(c.attributes.status)),
    where: CHORES,
  };
}

/** `stored` finds the changed chore in a read-back, whose id may be another one than before. */
type ChoreChangePlan = ChangePlan<ChoreRead, ChoreDto> & { stored: (read: ChoreRead) => ChoreResource | undefined };

async function planUpdateChore(input: unknown): Promise<ChoreChangePlan> {
  const raw = obj(input, "chores.update");
  noUnknown(raw, new Set(["id", "date", "version", "title", "points", "newDate", "time", "profileId"]));
  const summary = raw.title === undefined ? undefined : title(raw.title);
  const stars = points(raw.points, 1000, false);
  const newDate = raw.newDate === undefined ? undefined : realDate(raw.newDate, "newDate");
  const time = clock(raw.time);
  if ([summary, stars, newDate, time, raw.profileId].every((v) => v === undefined)) throw writeError("bad_input", "Give at least one of title, points, newDate, time and profileId.");
  const who = raw.profileId === undefined ? undefined : await people([raw.profileId]);
  const { id, dto, chore, record, what, read } = await loadChore(raw);
  if (chore.renews) throw writeError("unsupported", "How Skylight edits a chore that comes back after it is done has not been captured. Change it in the Skylight app.");
  if (chore.routine && (time !== undefined || who)) throw writeError("unsupported", "A routine's time and person cannot be changed here.");
  if (dto.upForGrabs && who) throw writeError("unsupported", "An Up for Grabs chore gets its person when it is marked done: use chores.setDone() with doneBy.");
  if (newDate !== undefined && chore.recurring) throw writeError("unsupported", "Only a one-off chore can be moved to another day here.");

  const changes: ChoreChanges = {};
  const said: string[] = [];
  if (summary !== undefined && !sameText(dto.title, summary)) (changes.summary = summary), said.push(`its title to "${summary}"`);
  if (stars !== undefined && dto.points !== stars) (changes.rewardPoints = stars), said.push(`its stars to ${stars}`);
  if (newDate !== undefined && dto.date !== newDate) (changes.start = newDate), said.push(`its day to ${newDate}`);
  const oldTime = dto.time?.slice(0, 5) ?? "";
  if (time !== undefined && oldTime !== time) (changes.startTime = time), said.push(`its time to ${time}`);
  if (who && choreProfile(record) !== who.ids[0]) (changes.categoryId = who.ids[0]!), said.push(`its person to ${who.names[0]}`);
  const day = changes.start ?? chore.date;
  const before = new Set<string>();
  if (chore.recurring && said.length) for (const c of (await read()).chores) before.add(choreInstance(c).seriesId);

  // Skylight moves a repeating chore to a new series from this day on, except on its first day, when the series
  // keeps its id. Its answer says which. Without an answer, either will do: the old series only fits once changed.
  let answered: string | null = null;
  const stored = ({ chores }: ChoreRead): ChoreResource | undefined => {
    const hits = chores.filter((c) => {
      const now = choreInstance(c);
      const same = !chore.recurring ? now.id === id : answered !== null ? now.seriesId === base(answered) : now.seriesId === chore.seriesId || !before.has(now.seriesId);
      return same && now.date === day && sameText(c.attributes.summary, changes.summary ?? dto.title) && (c.attributes.reward_points ?? null) === (changes.rewardPoints ?? dto.points) &&
        (c.attributes.start_time?.slice(0, 5) ?? "") === (changes.startTime ?? oldTime) && choreProfile(c) === (changes.categoryId ?? choreProfile(record));
    });
    return hits.length === 1 ? hits[0] : undefined;
  };
  return {
    preview: {
      action: "update",
      item: dto,
      effect: said.length ? `Changes ${what}: ${said.join(", ")}${chore.recurring ? ". It applies to this day and every later one, and the chore can get a new id" : ""}. It shows on the family's displays.` : `${what} is already like that. Nothing would change.`,
      changes: said.length > 0,
    },
    id,
    read: changes.start === undefined ? read : () => readChores(day, day),
    write: async () => {
      answered = (await updateChore(id, changes)).newId;
    },
    done: (r) => stored(r) !== undefined,
    stored: (r) => (said.length ? stored(r) : r.chores.find((c) => String(c.id) === id)),
    where: CHORES,
  };
}

async function planDeleteChore(input: unknown): Promise<ChangePlan<ChoreRead, ChoreDto>> {
  const raw = obj(input, "chores.delete");
  noUnknown(raw, new Set(["id", "date", "version", "scope"]));
  const scope = raw.scope;
  if (scope !== undefined && scope !== "one" && scope !== "future" && scope !== "all") throw writeError("bad_input", 'scope must be "one", "future" or "all".');
  const { id, dto, chore, what, read } = await loadChore(raw);
  if (chore.recurring && scope === undefined) throw writeError("scope_required", 'That is a repeating chore: say scope "one" (that day only; not for a routine), "future" (this day and every later one) or "all" (the whole series).');
  if (!chore.recurring && scope !== undefined) throw writeError("scope_not_allowed", "scope applies to a repeating chore only.");
  if (chore.routine && scope === "one") throw writeError("scope_not_allowed", 'A routine can be deleted with scope "future" or "all" only.');
  const target = scope === "all" ? `every day of "${dto.title}", past and future` : scope === "future" ? `${what} and every later day` : scope === "one" ? `${what}, and no other day` : chore.renews ? `${what}, completely: every day it was done and the next one` : what;
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes ${target}${dto.routine ? ", with its streak history" : ""}.`, changes: true },
    id,
    read,
    write: () => deleteChore(chore, scope),
    // By series and day, not by id: the same day must be gone whatever id it is listed under.
    done: ({ chores }) => !chores.map(choreInstance).some((c) => c.seriesId === chore.seriesId && c.date === chore.date),
    where: CHORES,
  };
}

// ---------------------------------------------------------------------------
// Lists

const LISTS = "lists.list()";
const ITEMS = "lists.items()";

function listKind(value: unknown): ListKind {
  if (value !== "shopping" && value !== "to_do" && value !== "other") throw writeError("bad_input", 'kind must be "shopping", "to_do" or "other".');
  return value;
}
const KIND_TEXT: Record<ListKind, string> = { shopping: "shopping", to_do: "to-do", other: "other" };
function listColor(value: unknown): string {
  if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw writeError("bad_input", "color must be #rrggbb.");
  return value;
}
function listText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || /[\n]/.test(value) || CONTROL.test(value)) throw writeError("bad_input", `${field} must be one line of text, at most 200 characters.`);
  return value.trim();
}
function listIdOf(raw: Record<string, unknown>): string {
  if (typeof raw.listId !== "string" || !ID.test(raw.listId)) throw writeError("bad_input", "listId must be an id from lists.list().");
  return raw.listId;
}
const sameColor = (a: string | null, b: string): boolean => a?.toLowerCase() === b.toLowerCase();

async function planCreateList(input: unknown): Promise<CreatePlan<ListResource>> {
  const raw = obj(input, "lists.create");
  noUnknown(raw, new Set(["label", "kind", "color", "hidden"]));
  const label = listText(raw.label, "label");
  const kind = listKind(raw.kind);
  const color = raw.color === undefined ? undefined : listColor(raw.color);
  const hidden = flag(raw.hidden, "hidden");
  return {
    preview: { action: "create", title: label, profiles: [], effect: `Adds the ${KIND_TEXT[kind]} list "${label}". ${hidden ? "It is hidden on the family's displays and shows only in the app." : "It shows on the family's displays."}` },
    read: getLists,
    write: async () => [(await createList(label, kind, color, hidden)).id],
    expect: [(l) => sameText(l.attributes.label, label) && l.attributes.kind === kind && (l.attributes.hide_on_device === true) === hidden && (color === undefined || sameColor(l.attributes.color, color))],
    where: LISTS,
  };
}

async function planUpdateList(input: unknown): Promise<ChangePlan<ListResource[], ListDto>> {
  const raw = obj(input, "lists.update");
  noUnknown(raw, new Set(["id", "version", "label", "kind", "color", "hidden"]));
  const ref = itemRef(raw);
  const wanted: ListChanges = {};
  if (raw.label !== undefined) wanted.label = listText(raw.label, "label");
  if (raw.kind !== undefined) wanted.kind = listKind(raw.kind);
  if (raw.color !== undefined) wanted.color = listColor(raw.color);
  if (raw.hidden !== undefined) wanted.hide_on_device = flag(raw.hidden, "hidden");
  if (Object.keys(wanted).length === 0) throw writeError("bad_input", "Give at least one of label, kind, color and hidden.");
  const { record, dto } = current((await getLists()).find((l) => String(l.id) === ref.id), toList, ref.version, LISTS);
  const fits = (l: ListDto): boolean => (wanted.label === undefined || sameText(l.label, wanted.label)) && (wanted.kind === undefined || l.kind === wanted.kind) && (!wanted.color || sameColor(l.color, wanted.color)) && (wanted.hide_on_device === undefined || l.hidden === wanted.hide_on_device);
  const said = [wanted.label && `its name to "${wanted.label}"`, wanted.kind && `its type to ${KIND_TEXT[wanted.kind]}`, wanted.color && `its color to ${wanted.color}`, wanted.hide_on_device !== undefined && (wanted.hide_on_device ? "hidden on the display" : "shown on the display")].filter(Boolean).join(", ");
  const changes = !fits(dto);
  return {
    preview: { action: "update", item: dto, effect: changes ? `Changes the list "${dto.label}": ${said}. It shows on the family's displays.` : `The list "${dto.label}" is already like that. Nothing would change.`, changes },
    id: ref.id,
    read: getLists,
    write: () => updateList(record, wanted),
    done: (all) => all.some((l) => String(l.id) === ref.id && fits(toList(l))),
    where: LISTS,
  };
}

async function planDeleteList(input: unknown): Promise<ChangePlan<ListResource[], ListDto>> {
  const raw = obj(input, "lists.delete");
  noUnknown(raw, new Set(["id", "version"]));
  const ref = itemRef(raw);
  const { list, items } = await readItems(ref.id);
  const { dto } = current(list, toList, ref.version, LISTS);
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the ${list.attributes.default_grocery_list ? "default grocery " : ""}list "${dto.label}" and everything on it (${items.length} item${items.length === 1 ? "" : "s"}).`, changes: true },
    id: ref.id,
    read: getLists,
    write: () => deleteList(ref.id),
    done: (all) => !all.some((l) => String(l.id) === ref.id),
    where: LISTS,
  };
}

const readItems = async (listId: string): Promise<{ list: ListResource; items: ListItemResource[] }> => {
  // Read from the list of lists first, so a list that is gone is not_found rather than a failed read.
  const list = (await getLists()).find((l) => String(l.id) === listId);
  if (!list) throw writeError("not_found", `That list is not there any more. Read ${LISTS} again.`);
  return { list, items: (await getListWithItems(listId)).items };
};

async function planCreateListItem(input: unknown): Promise<CreatePlan<ListItemResource>> {
  const raw = obj(input, "lists.createItem");
  noUnknown(raw, new Set(["listId", "label", "section"]));
  const listId = listIdOf(raw);
  const label = listText(raw.label, "label");
  const section = raw.section === undefined ? undefined : listText(raw.section, "section");
  const { list } = await readItems(listId);
  return {
    preview: { action: "create", title: label, profiles: [], effect: `Adds "${label}" to the list "${toList(list).label}"${section ? `, under "${section}"` : ""}. It shows on the family's displays.` },
    read: async () => (await getListWithItems(listId)).items,
    write: async () => [(await createListItem(listId, label, section)).id],
    expect: [(i) => sameText(i.attributes.label, label) && sameText(i.attributes.section, section ?? null)],
    where: ITEMS,
  };
}

async function planUpdateListItem(input: unknown): Promise<ChangePlan<ListItemResource[], ListItemDto>> {
  const raw = obj(input, "lists.updateItem");
  noUnknown(raw, new Set(["listId", "id", "version", "label", "done", "section"]));
  const listId = listIdOf(raw);
  const ref = itemRef(raw);
  const label = raw.label === undefined ? undefined : listText(raw.label, "label");
  const checked = raw.done === undefined ? undefined : flag(raw.done, "done");
  const section = raw.section === undefined ? undefined : listText(raw.section, "section");
  const edits = label !== undefined || checked !== undefined;
  if (!edits && section === undefined) throw writeError("bad_input", "Give at least one of label, done and section.");
  // The app moves an item with a request of its own. One commit is one request, so a failure can never leave half of it done.
  if (edits && section !== undefined) throw writeError("bad_input", "Move an item to a section on its own, not together with label or done.");
  const { list, items } = await readItems(listId);
  const { record, dto } = current(items.find((i) => String(i.id) === ref.id), toListItem, ref.version, ITEMS);
  const fits = (i: ListItemDto): boolean => (label === undefined || sameText(i.label, label)) && (checked === undefined || i.done === checked) && (section === undefined || sameText(i.section, section));
  const form: Partial<ListItemForm> = {};
  if (label !== undefined) form.label = label;
  if (checked !== undefined) form.status = checked ? "completed" : "pending";
  const said = [checked === true && "checks it off", checked === false && "unchecks it", label !== undefined && `renames it to "${label}"`, section !== undefined && `moves it under "${section}"`].filter(Boolean).join(" and ");
  const changes = !fits(dto);
  return {
    preview: { action: "update", item: dto, effect: changes ? `"${dto.label}" on the list "${toList(list).label}": ${said}. It shows on the family's displays.` : `"${dto.label}" is already like that. Nothing would change.`, changes },
    id: ref.id,
    read: async () => (await getListWithItems(listId)).items,
    write: () => (section !== undefined ? moveListItems(listId, [ref.id], section) : updateListItem(listId, record, form)),
    done: (all) => all.some((i) => String(i.id) === ref.id && fits(toListItem(i))),
    where: ITEMS,
  };
}

async function planDeleteListItems(input: unknown): Promise<ChangePlan<ListItemResource[], ListItemDto[]>> {
  const raw = obj(input, "lists.deleteItems");
  noUnknown(raw, new Set(["listId", "items"]));
  const listId = listIdOf(raw);
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > 200) throw writeError("bad_input", "items must hold 1 to 200 items from lists.items().");
  const refs = raw.items.map((i) => itemRef(obj(i, "items")));
  const gone = new Set(refs.map((r) => r.id));
  if (gone.size !== refs.length) throw writeError("bad_input", "items names one item twice.");
  const { list, items } = await readItems(listId);
  // All or nothing: one changed item refuses the whole request.
  const dtos = refs.map((r) => current(items.find((i) => String(i.id) === r.id), toListItem, r.version, ITEMS).dto);
  return {
    preview: { action: "delete", item: dtos, effect: `Permanently deletes ${dtos.map((d) => `"${d.label}"`).join(", ")} from the list "${toList(list).label}".`, changes: true },
    id: refs[0]!.id,
    read: async () => (await getListWithItems(listId)).items,
    write: () => deleteListItems(listId, [...gone]),
    done: (all) => !all.some((i) => gone.has(String(i.id))),
    where: ITEMS,
  };
}

// ---------------------------------------------------------------------------
// Rewards, Task Box, messages

const REWARDS = "rewards.list()";
const TASK_BOX = "taskBox.list()";
const MESSAGES = "messages.list()";

async function planCreateReward(input: unknown): Promise<CreatePlan<RewardResource>> {
  const raw = obj(input, "rewards.create");
  noUnknown(raw, new Set(["title", "points", "profileIds", "respawns", "description", "emoji"]));
  const name = title(raw.title);
  const cost = points(raw.points, 100_000, true)!;
  const respawns = flag(raw.respawns, "respawns");
  const description = notesText(raw.description);
  const icon = emoji(raw.emoji);
  const who = await people(raw.profileIds);
  return {
    preview: { action: "create", title: name, profiles: who.names, effect: `Adds the reward "${name}" for ${who.names.join(", ")}, costing ${starCount(cost)}${respawns ? ", available again after each time" : ""}.` },
    read: () => getRewards(),
    write: async () => (await createReward({ name, pointValue: cost, categoryIds: who.ids, respawnOnRedemption: respawns, description, emojiIcon: icon })).map((r) => r.id),
    expect: who.ids.map(
      (id) => (r) =>
        rewardProfileId(r) === id && r.attributes.name === name && r.attributes.point_value === cost && (r.attributes.respawn_on_redemption === true) === respawns && sameText(r.attributes.description, description ?? null) && sameText(r.attributes.emoji_icon, icon ?? null)
    ),
    where: REWARDS,
  };
}

const starCount = (n: number): string => `${n} star${n === 1 ? "" : "s"}`;

function notesText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 2000 || CONTROL.test(value)) throw writeError("bad_input", "description must be text of at most 2000 characters.");
  return value.trim();
}

/** The reward as it is now: an open one, or one redeemed in the last 30 days (the web app's own window). */
async function findReward(raw: Record<string, unknown>, redeemed = false) {
  const ref = itemRef(raw);
  const read = (): Promise<RewardResource[]> => getRewards(redeemed ? { redeemedAtMin: daysAgo(30) } : {});
  const [rewards, categories] = await Promise.all([read(), getCategories()]);
  const names = namesOf(categories);
  return { ref, ...current(rewards.find((r) => String(r.id) === ref.id), (r) => toReward(r, names), ref.version, REWARDS) };
}

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

async function planUpdateReward(input: unknown): Promise<ChangePlan<RewardResource[], RewardDto>> {
  const raw = obj(input, "rewards.update");
  noUnknown(raw, new Set(["id", "version", "title", "points", "respawns", "description", "emoji"]));
  const name = raw.title === undefined ? undefined : title(raw.title);
  const cost = points(raw.points, 100_000, false);
  const respawns = raw.respawns === undefined ? undefined : flag(raw.respawns, "respawns");
  const description = notesText(raw.description);
  const icon = emoji(raw.emoji);
  if ([name, cost, respawns, description, icon].every((v) => v === undefined)) throw writeError("bad_input", "Give at least one of title, points, respawns, description and emoji.");
  const { ref, record, dto } = await findReward(raw);
  if (dto.profileId === null) throw writeError("unsupported", "Skylight did not say who this reward is for, so it cannot be changed here.");
  const fits = (r: RewardResource): boolean => {
    const a = r.attributes;
    return (
      (name === undefined || a.name === name) &&
      (cost === undefined || a.point_value === cost) &&
      (respawns === undefined || (a.respawn_on_redemption === true) === respawns) &&
      (description === undefined || sameText(a.description, description)) &&
      (icon === undefined || sameText(a.emoji_icon, icon))
    );
  };
  const said = [
    name !== undefined && `renames it to "${name}"`,
    cost !== undefined && `sets the cost to ${starCount(cost)}`,
    respawns !== undefined && (respawns ? "makes it available again after each time" : "makes it a one-time reward"),
    description !== undefined && "changes its description",
    icon !== undefined && `sets its emoji to ${icon}`,
  ].filter(Boolean);
  const changes = !fits(record);
  return {
    preview: { action: "update", item: dto, effect: changes ? `The reward "${dto.title}"${dto.profile ? ` for ${dto.profile}` : ""}: ${said.join(" and ")}.` : `The reward "${dto.title}" is already like that. Nothing would change.`, changes },
    id: ref.id,
    read: () => getRewards(),
    write: () => updateReward(record, { name, pointValue: cost, respawnOnRedemption: respawns, description: description === undefined ? undefined : description || null, emojiIcon: icon }),
    done: (list) => list.some((r) => String(r.id) === ref.id && fits(r)),
    where: REWARDS,
  };
}

async function planRedeemReward(input: unknown): Promise<ChangePlan<RewardResource[], RewardDto>> {
  const raw = obj(input, "rewards.redeem");
  noUnknown(raw, new Set(["id", "version"]));
  const { ref, dto } = await findReward(raw);
  if (dto.profileId === null || dto.points === null) throw writeError("unsupported", "Skylight did not say who this reward is for or what it costs, so it cannot be redeemed here.");
  const { balance } = await starsOf(dto.profileId);
  if (balance < dto.points) throw writeError("not_enough_stars", `The reward costs ${starCount(dto.points)} and the person has ${balance}.`);
  return {
    preview: { action: "update", item: dto, effect: `Redeems "${dto.title}"${dto.profile ? ` for ${dto.profile}` : ""}: ${starCount(dto.points)} of ${balance}, leaving ${balance - dto.points}.${dto.respawns ? " It then comes back as a new reward with a new id." : ""}`, changes: true },
    id: ref.id,
    read: () => getRewards({ redeemedAtMin: daysAgo(30) }),
    write: () => redeemReward(ref.id),
    done: (list) => list.some((r) => String(r.id) === ref.id),
    where: REWARDS,
  };
}

async function planUnredeemReward(input: unknown): Promise<ChangePlan<RewardResource[], RewardDto>> {
  const raw = obj(input, "rewards.unredeem");
  noUnknown(raw, new Set(["id", "version"]));
  const { ref, dto } = await findReward(raw, true);
  return {
    preview: { action: "update", item: dto, effect: `Undoes redeeming "${dto.title}"${dto.profile ? ` for ${dto.profile}` : ""}${dto.points === null ? "" : ` and gives ${starCount(dto.points)} back`}.`, changes: true },
    id: ref.id,
    read: () => getRewards(),
    write: () => unredeemReward(ref.id),
    done: (list) => list.some((r) => String(r.id) === ref.id),
    where: REWARDS,
  };
}

const BALANCES = "rewards.balances()";

async function readBalances(): Promise<StarBalanceDto[]> {
  const [rows, names] = await Promise.all([getRewardPoints(), getCategories().then((c) => namesOf(c))]);
  return rows.flatMap((row) => {
    const a = attributesOf(row);
    if (a.category_id === undefined || a.category_id === null) return [];
    const id = String(a.category_id);
    return [{ profileId: id, profile: names.get(id) ?? null, balance: num(a.current_point_balance), lifetime: num(a.lifetime_points_earned) }];
  });
}

async function starsOf(profileId: string): Promise<{ row: StarBalanceDto; balance: number }> {
  const row = (await readBalances()).find((b) => b.profileId === profileId);
  if (!row || row.balance === null) throw writeError("unsupported", "Skylight shows no star balance for this person.");
  return { row, balance: row.balance };
}

async function planAdjustStars(input: unknown): Promise<ChangePlan<StarBalanceDto[], StarBalanceDto>> {
  const raw = obj(input, "rewards.adjustStars");
  noUnknown(raw, new Set(["profileId", "by", "balance"]));
  const by = raw.by;
  if (typeof by !== "number" || !Number.isInteger(by) || by === 0 || Math.abs(by) > 1000) throw writeError("bad_input", "by must be a whole number from -1000 to 1000, and not 0.");
  if (typeof raw.balance !== "number" || !Number.isInteger(raw.balance)) throw writeError("bad_input", "balance must be the person's balance from rewards.balances().");
  const who = await people([raw.profileId]);
  const { row, balance } = await starsOf(who.ids[0]!);
  // The request adds, so sending it twice counts twice: the balance the caller saw is the version check.
  if (balance !== raw.balance) throw writeError("stale", "The balance changed since it was read. Read rewards.balances() again before changing it.");
  const after = balance + by;
  if (after < 0) throw writeError("not_enough_stars", `That would take the balance below zero: the person has ${balance}.`);
  return {
    preview: { action: "update", item: row, effect: `${by > 0 ? `Gives ${who.names[0]!} ${starCount(by)}` : `Takes ${starCount(-by)} from ${who.names[0]!}`}: ${balance} now, ${after} after.`, changes: true },
    id: row.profileId,
    read: readBalances,
    write: () => adjustRewardPoints(row.profileId, by),
    done: (list) => list.some((b) => b.profileId === row.profileId && b.balance === after),
    where: BALANCES,
  };
}

async function planDeleteReward(input: unknown): Promise<ChangePlan<RewardResource[], RewardDto>> {
  const raw = obj(input, "rewards.delete");
  noUnknown(raw, new Set(["id", "version"]));
  const ref = itemRef(raw);
  const [rewards, categories] = await Promise.all([getRewards(), getCategories()]);
  const names = namesOf(categories);
  const { dto } = current(rewards.find((r) => String(r.id) === ref.id), (r) => toReward(r, names), ref.version, REWARDS);
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the reward "${dto.title}"${dto.profile ? ` for ${dto.profile}` : ""}. Stars already earned stay.`, changes: true },
    id: ref.id,
    read: () => getRewards(),
    write: () => deleteReward(ref.id),
    done: (list) => !list.some((r) => String(r.id) === ref.id),
    where: REWARDS,
  };
}

async function planCreateTaskBoxItem(input: unknown): Promise<CreatePlan<TaskBoxItemResource>> {
  const raw = obj(input, "taskBox.create");
  noUnknown(raw, new Set(["title", "emoji", "routine", "points"]));
  const summary = title(raw.title);
  const icon = emoji(raw.emoji);
  const routine = flag(raw.routine, "routine");
  const stars = points(raw.points, 1000, false);
  return {
    preview: { action: "create", title: summary, profiles: [], effect: `Adds the ${routine ? "routine" : "chore"} template "${summary}" to the Task Box${starText(stars)}. It schedules nothing.` },
    read: listTaskBoxItems,
    write: async () => [(await createTaskBoxItem({ summary, emojiIcon: icon, routine, rewardPoints: stars })).id],
    expect: [(t) => t.attributes.summary === summary && (t.attributes.routine === true) === routine && (t.attributes.reward_points ?? 0) === (stars ?? 0) && sameText(t.attributes.emoji_icon, icon ?? null)],
    where: TASK_BOX,
  };
}

async function planDeleteTaskBoxItem(input: unknown): Promise<ChangePlan<TaskBoxItemResource[], TaskBoxItemDto>> {
  const raw = obj(input, "taskBox.delete");
  noUnknown(raw, new Set(["id", "version"]));
  const ref = itemRef(raw);
  const { dto } = current((await listTaskBoxItems()).find((t) => String(t.id) === ref.id), toTaskBoxItem, ref.version, TASK_BOX);
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the template "${dto.title}" from the Task Box. Chores already scheduled from it stay.`, changes: true },
    id: ref.id,
    read: listTaskBoxItems,
    write: () => deleteTaskBoxItem(ref.id),
    done: (list) => !list.some((t) => String(t.id) === ref.id),
    where: TASK_BOX,
  };
}

const senderOf = (n: NudgeResource): string | null => {
  const id = n.relationships?.sender_category?.data?.id;
  return id ? String(id) : null;
};

async function planCreateMessage(input: unknown, timeZone: string): Promise<CreatePlan<NudgeResource>> {
  const raw = obj(input, "messages.create");
  noUnknown(raw, new Set(["text", "profileIds", "fromProfileId", "readAloud", "sendAt", "repeatWeeklyUntil"]));
  const body = messageText(raw.text);
  const readAloud = flag(raw.readAloud, "readAloud");
  const at = sendTime(raw.sendAt, timeZone);
  const days = weekly(raw.repeatWeeklyUntil, at, timeZone);
  // An empty list is refused by people(), never read as "everyone".
  const to = raw.profileIds === undefined ? null : await people(raw.profileIds);
  const from = raw.fromProfileId === undefined ? null : await people([raw.fromProfileId]);
  // A day either side, so a send at midnight is still inside the window.
  const read = (): Promise<NudgeResource[]> => {
    const day = at === undefined ? getTodayDate(timeZone) : dateInZone(at, timeZone);
    return getNudges(addDays(day, -1), addDays(day, 1), timeZone);
  };
  const when = at === undefined ? "right away" : `on ${isoWithOffset(at, timeZone).slice(0, 16).replace("T", " at ")}${days ? `, then every week, ${days.length} times in all, the last on ${days[days.length - 1]!}` : ""}`;
  return {
    preview: {
      action: "create",
      title: body,
      profiles: to?.names ?? [],
      effect: `Shows "${body}" to ${to ? to.names.join(", ") : "everyone"} on every Skylight device ${when}${from ? `, from ${from.names[0]!}` : ""}${readAloud ? ", read aloud" : ""}.`,
    },
    read,
    write: async () => [(await createNudge({ body, readAloud, senderCategoryId: from?.ids[0], recipientCategoryIds: to?.ids, deliverAt: at, repeatWeeklyUntil: raw.repeatWeeklyUntil as string | undefined, timeZone }))?.id],
    expect: [
      (n) => {
        const stored = (n.relationships?.categories?.data ?? []).map((c) => String(c.id)).sort().join(",");
        const audience = to ? n.attributes.all_profiles !== true && stored === [...to.ids].sort().join(",") : n.attributes.all_profiles === true;
        const timed = at === undefined || (Date.parse(n.attributes.deliver_at ?? "") === at && (n.attributes.recurring === true || Boolean(n.attributes.rrule)) === (days !== null));
        return audience && timed && sameText(n.attributes.body, body) && senderOf(n) === (from?.ids[0] ?? null);
      },
    ],
    where: MESSAGES,
  };
}

function sendTime(value: unknown, timeZone: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw writeError("invalid_time", "sendAt must be a local time YYYY-MM-DDTHH:MM.");
  try {
    return parseSendAt(value, timeZone);
  } catch (error) {
    throw writeError("invalid_time", (error as Error).message);
  }
}

function weekly(until: unknown, at: number | undefined, timeZone: string): string[] | null {
  if (until === undefined) return null;
  if (at === undefined || typeof until !== "string") throw writeError("invalid_repeat", "repeatWeeklyUntil is a date, YYYY-MM-DD, and needs sendAt.");
  try {
    return weeklyDates(at, until, timeZone);
  } catch (error) {
    throw writeError("invalid_repeat", (error as Error).message);
  }
}

async function findMessage(raw: Record<string, unknown>, timeZone: string) {
  const ref = itemRef(raw);
  const date = raw.date === undefined ? undefined : realDate(raw.date, "date");
  const [found, categories] = await Promise.all([findNudge(ref.id, timeZone, date), getCategories()]);
  const names = namesOf(categories);
  const { record, dto } = current(found ?? undefined, (n) => toMessage(n, names), ref.version, MESSAGES);
  return { id: ref.id, record, dto, read: () => findNudge(ref.id, timeZone, date) };
}

async function planUpdateMessage(input: unknown, timeZone: string): Promise<ChangePlan<NudgeResource | null, MessageDto>> {
  const raw = obj(input, "messages.update");
  noUnknown(raw, new Set(["id", "version", "date", "text", "fromProfileId", "sendAt"]));
  const at = sendTime(raw.sendAt, timeZone);
  const body = messageText(raw.text);
  const { id, record, dto, read } = await findMessage(raw, timeZone);
  if ((!dto.toEveryone && dto.profileIds.length === 0) || !dto.allDevices || (dto.recurring && !editableRepeat(record))) throw writeError("unsupported", "Only a message that shows on every device, once or weekly until a date, can be edited here. Edit this one in the Skylight app.");
  if (dto.recurring && at !== undefined) throw writeError("unsupported", "A repeating message cannot be moved here. Change its time in the Skylight app.");
  const from = raw.fromProfileId === undefined ? null : await people([raw.fromProfileId]);
  const sender = from?.ids[0] ?? senderOf(record);
  const start = dto.recurring ? await firstShowing(record, timeZone) : record;
  const moves = at !== undefined && Date.parse(dto.deliverAt ?? "") !== at;
  return {
    preview: { action: "update", item: dto, effect: `Changes the message${dto.recurring ? ", every day it shows," : ""} to "${body}"${from ? `, from ${from.names[0]!}` : ""}${moves ? `, and moves it to ${isoWithOffset(at, timeZone).slice(0, 16).replace("T", " at ")}` : ""}. The change shows on every device right away.`, changes: !sameText(dto.text, body) || moves || sender !== senderOf(record) },
    id,
    read: moves ? () => findNudge(id, timeZone, dateInZone(at, timeZone)) : read,
    write: () => updateNudge({ existing: start, body, senderCategoryId: from?.ids[0], deliverAt: at, timeZone }),
    done: (n) => n !== null && (!moves || Date.parse(n.attributes.deliver_at ?? "") === at) && sameText(n.attributes.body, body) && senderOf(n) === sender,
    where: MESSAGES,
  };
}

async function planDeleteMessage(input: unknown, timeZone: string): Promise<ChangePlan<NudgeResource | null, MessageDto>> {
  const raw = obj(input, "messages.delete");
  noUnknown(raw, new Set(["id", "version", "date"]));
  const { id, record, dto, read } = await findMessage(raw, timeZone);
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the message "${dto.text}"${dto.recurring ? " and all its repeats" : ""} for everyone.`, changes: true },
    id,
    read,
    write: () => deleteNudge(record),
    done: (n) => n === null,
    where: MESSAGES,
  };
}

// ---------------------------------------------------------------------------
// The importer's functions

export interface HouseholdApi {
  chores: {
    /** Check a new chore and show what `create` would do. Changes nothing. */
    previewCreate(input: CreateChoreInput): Promise<HouseholdCreatePreview>;
    /** Re-run the same check, write, read back. Resolves with one chore per person, in the order given; one chore when it is up for grabs. */
    create(input: CreateChoreInput): Promise<ChoreDto[]>;
    previewCreateRoutine(input: CreateRoutineInput): Promise<HouseholdCreatePreview>;
    /** A weekly routine per person. Resolves with the first day of each. */
    createRoutine(input: CreateRoutineInput): Promise<ChoreDto[]>;
    previewSetDone(input: SetChoreDoneInput): Promise<HouseholdChangePreview<ChoreDto>>;
    /** Mark a chore, or one day of a repeating one, done or not done. An Up for Grabs chore needs `doneBy`. A skipped day is `unsupported`: undo the skip first. */
    setDone(input: SetChoreDoneInput): Promise<ChoreDto>;
    previewSkip(input: ChoreRef): Promise<HouseholdChangePreview<ChoreDto>>;
    /** Skip one day of a repeating chore. Routines and one-off chores are `unsupported`. */
    skip(input: ChoreRef): Promise<ChoreDto>;
    previewUnskip(input: ChoreRef): Promise<HouseholdChangePreview<ChoreDto>>;
    /** Undo a skip: the day is due again. */
    unskip(input: ChoreRef): Promise<ChoreDto>;
    previewUpdate(input: UpdateChoreInput): Promise<HouseholdChangePreview<ChoreDto>>;
    /** A repeating chore changes from that day on and, except on its first day, comes back with a NEW id. */
    update(input: UpdateChoreInput): Promise<ChoreDto>;
    previewDelete(input: DeleteChoreInput): Promise<HouseholdChangePreview<ChoreDto>>;
    delete(input: DeleteChoreInput): Promise<{ deleted: true; id: string }>;
  };
  lists: {
    previewCreate(input: CreateListInput): Promise<HouseholdCreatePreview>;
    create(input: CreateListInput): Promise<ListDto>;
    previewUpdate(input: UpdateListInput): Promise<HouseholdChangePreview<ListDto>>;
    update(input: UpdateListInput): Promise<ListDto>;
    previewCreateItem(input: CreateListItemInput): Promise<HouseholdCreatePreview>;
    createItem(input: CreateListItemInput): Promise<ListItemDto>;
    previewUpdateItem(input: UpdateListItemInput): Promise<HouseholdChangePreview<ListItemDto>>;
    /** Check off, uncheck or rename an item, or move it to a section (a move goes on its own). */
    updateItem(input: UpdateListItemInput): Promise<ListItemDto>;
    /** The effect says how many items go with the list. */
    previewDelete(input: ItemRef): Promise<HouseholdChangePreview<ListDto>>;
    /** Deletes the list and everything on it, items added since the preview included. */
    delete(input: ItemRef): Promise<{ deleted: true; id: string }>;
    previewDeleteItems(input: DeleteListItemsInput): Promise<DeleteListItemsPreview>;
    /** All or nothing: if one item changed or is gone, none is deleted. */
    deleteItems(input: DeleteListItemsInput): Promise<{ deleted: true; ids: string[] }>;
  };
  /** Needs Skylight Plus. */
  rewards: {
    /** The rewards open now. With `redeemedSince` (YYYY-MM-DD), the ones redeemed from that day on instead. */
    list(options?: { redeemedSince?: string }): Promise<RewardDto[]>;
    /** Stars per person. */
    balances(): Promise<StarBalanceDto[]>;
    previewCreate(input: CreateRewardInput): Promise<HouseholdCreatePreview>;
    /** Resolves with one reward per person, in the order given. */
    create(input: CreateRewardInput): Promise<RewardDto[]>;
    previewUpdate(input: UpdateRewardInput): Promise<HouseholdChangePreview<RewardDto>>;
    update(input: UpdateRewardInput): Promise<RewardDto>;
    previewRedeem(input: ItemRef): Promise<HouseholdChangePreview<RewardDto>>;
    /** Spends the stars of the person the reward is for. Too few is `not_enough_stars`. Resolves with the redeemed reward. */
    redeem(input: ItemRef): Promise<RewardDto>;
    previewUnredeem(input: ItemRef): Promise<HouseholdChangePreview<RewardDto>>;
    /** Undo a redemption of the last 30 days. Take `id` and `version` from `redeem` or `list({ redeemedSince })`. */
    unredeem(input: ItemRef): Promise<RewardDto>;
    previewAdjustStars(input: AdjustStarsInput): Promise<HouseholdChangePreview<StarBalanceDto>>;
    /** Give stars, or take some away. Never below zero (`not_enough_stars`). Resolves with the new balance. */
    adjustStars(input: AdjustStarsInput): Promise<StarBalanceDto>;
    previewDelete(input: ItemRef): Promise<HouseholdChangePreview<RewardDto>>;
    delete(input: ItemRef): Promise<{ deleted: true; id: string }>;
  };
  taskBox: {
    list(): Promise<TaskBoxItemDto[]>;
    previewCreate(input: CreateTaskBoxItemInput): Promise<HouseholdCreatePreview>;
    create(input: CreateTaskBoxItemInput): Promise<TaskBoxItemDto>;
    previewDelete(input: ItemRef): Promise<HouseholdChangePreview<TaskBoxItemDto>>;
    delete(input: ItemRef): Promise<{ deleted: true; id: string }>;
  };
  /** Needs Skylight Plus. Without a `date`, changes reach messages within 31 days either side of today. */
  messages: {
    /** Both days included, at most 31 days, oldest first. */
    list(range: { from: string; to: string }): Promise<MessageDto[]>;
    previewCreate(input: CreateMessageInput): Promise<HouseholdCreatePreview>;
    /** Shows on the family's devices at once, unless `sendAt` is given. */
    create(input: CreateMessageInput): Promise<MessageDto>;
    previewUpdate(input: UpdateMessageInput): Promise<HouseholdChangePreview<MessageDto>>;
    update(input: UpdateMessageInput): Promise<MessageDto>;
    previewDelete(input: MessageRef): Promise<HouseholdChangePreview<MessageDto>>;
    /** A repeating message goes with all its repeats. */
    delete(input: MessageRef): Promise<{ deleted: true; id: string }>;
  };
}

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

export function householdApi(timeZone: string, run: Run, runRead: Run, runCommit: Run): HouseholdApi {
  const allNames = async (): Promise<Names> => namesOf(await getCategories());
  /** Name what a write stored. The write stands, so a failure here is `not_confirmed`, not a lost write. */
  const named = <R extends { id: unknown }, T>(records: R[], where: string, project: (r: R, names: Names) => T): Promise<T[]> =>
    afterWrite(String(records[0]!.id), where, async () => {
      const names = await allNames();
      return records.map((r) => project(r, names));
    });
  const removal = <R, T>(plan: (input: unknown) => Promise<ChangePlan<R, T>>) => ({
    previewDelete: (input: ItemRef) => runRead(async () => (await plan(input)).preview),
    delete: (input: ItemRef) =>
      runCommit(async () => {
        const p = await asRead(() => plan(input));
        await commitChange(p);
        return deleted(p.id);
      }),
  });
  const creation = <R extends { id: unknown }>(plan: (input: unknown) => Promise<CreatePlan<R>>) => ({
    preview: (input: unknown) => runRead(async () => (await plan(input)).preview),
    commit: async (input: unknown): Promise<R[]> => commitCreate(await asRead(() => plan(input))),
  });
  const chore = creation(planCreateChore);
  const routine = creation(planCreateRoutine);
  const list = creation(planCreateList);
  const listItem = creation(planCreateListItem);
  const reward = creation(planCreateReward);
  const template = creation(planCreateTaskBoxItem);
  const message = creation((input) => planCreateMessage(input, timeZone));

  /** Run a change on a chore and name what the read-back shows. */
  const changeChore = (plan: ChangePlan<ChoreRead, ChoreDto>, stored: (read: ChoreRead) => ChoreResource | undefined = (r) => r.chores.find((c) => String(c.id) === plan.id)) =>
    commitChange(plan).then((read) => {
      const record = stored(read);
      if (!record) throw writeError("not_found", "It is not there any more. Read chores.list() again.");
      return toChore(record, read.names);
    });
  const changeItem = async <R extends { id: unknown }, T>(plan: ChangePlan<R[], T>, project: (r: R) => T): Promise<T> => {
    const record = (await commitChange(plan)).find((r) => String(r.id) === plan.id);
    if (!record) throw writeError("not_found", `It is not there any more. Read ${plan.where} again.`);
    return project(record);
  };

  const changeReward = async (plan: ChangePlan<RewardResource[], RewardDto>): Promise<RewardDto> => {
    const record = (await commitChange(plan)).find((r) => String(r.id) === plan.id);
    if (!record) throw writeError("not_found", "It is not there any more. Read rewards.list() again.");
    return (await named([record], REWARDS, toReward))[0]!;
  };

  return {
    lists: {
      previewCreate: list.preview,
      create: (input) => runCommit(async () => toList((await list.commit(input))[0]!)),
      previewUpdate: (input) => runRead(async () => (await planUpdateList(input)).preview),
      update: (input) => runCommit(async () => changeItem(await asRead(() => planUpdateList(input)), toList)),
      previewCreateItem: listItem.preview,
      createItem: (input) => runCommit(async () => toListItem((await listItem.commit(input))[0]!)),
      previewUpdateItem: (input) => runRead(async () => (await planUpdateListItem(input)).preview),
      updateItem: (input) => runCommit(async () => changeItem(await asRead(() => planUpdateListItem(input)), toListItem)),
      ...removal(planDeleteList),
      previewDeleteItems: (input) =>
        runRead(async () => {
          const { item, effect } = (await planDeleteListItems(input)).preview;
          return { action: "delete", items: item, effect };
        }),
      deleteItems: (input) =>
        runCommit(async () => {
          const p = await asRead(() => planDeleteListItems(input));
          await commitChange(p);
          return { deleted: true, ids: p.preview.item.map((i) => i.id) };
        }),
    },
    chores: {
      previewCreate: chore.preview,
      create: (input) => runCommit(async () => named(await chore.commit(input), CHORES, toChore)),
      previewCreateRoutine: routine.preview,
      createRoutine: (input) => runCommit(async () => named(await routine.commit(input), CHORES, toChore)),
      previewSetDone: (input) => runRead(async () => (await planSetDone(input, timeZone)).preview),
      setDone: (input) => runCommit(async () => {
          const plan = await asRead(() => planSetDone(input, timeZone));
          return changeChore(plan, plan.stored);
        }),
      previewSkip: (input) => runRead(async () => (await planSkip(input, timeZone)).preview),
      skip: (input) => runCommit(async () => changeChore(await asRead(() => planSkip(input, timeZone)))),
      previewUnskip: (input) => runRead(async () => (await planUnskip(input, timeZone)).preview),
      unskip: (input) => runCommit(async () => changeChore(await asRead(() => planUnskip(input, timeZone)))),
      previewUpdate: (input) => runRead(async () => (await planUpdateChore(input)).preview),
      update: (input) =>
        runCommit(async () => {
          const plan = await asRead(() => planUpdateChore(input));
          return changeChore(plan, plan.stored);
        }),
      ...(removal(planDeleteChore) as Pick<HouseholdApi["chores"], "previewDelete" | "delete">),
    },
    rewards: {
      list: (options) =>
        run(async () => {
          const raw = obj(options ?? {}, "rewards.list");
          noUnknown(raw, new Set(["redeemedSince"]));
          const since = raw.redeemedSince === undefined ? undefined : isoWithOffset(zonedToEpoch(realDate(raw.redeemedSince, "redeemedSince"), "00:00", timeZone), timeZone);
          const [rewards, names] = await Promise.all([getRewards({ redeemedAtMin: since }), allNames()]);
          return rewards.map((r) => toReward(r, names));
        }),
      balances: () => run(readBalances),
      previewCreate: reward.preview,
      create: (input) => runCommit(async () => named(await reward.commit(input), REWARDS, toReward)),
      previewUpdate: (input) => runRead(async () => (await planUpdateReward(input)).preview),
      update: (input) => runCommit(async () => changeReward(await asRead(() => planUpdateReward(input)))),
      previewRedeem: (input) => runRead(async () => (await planRedeemReward(input)).preview),
      redeem: (input) => runCommit(async () => changeReward(await asRead(() => planRedeemReward(input)))),
      previewUnredeem: (input) => runRead(async () => (await planUnredeemReward(input)).preview),
      unredeem: (input) => runCommit(async () => changeReward(await asRead(() => planUnredeemReward(input)))),
      previewAdjustStars: (input) => runRead(async () => (await planAdjustStars(input)).preview),
      adjustStars: (input) =>
        runCommit(async () => {
          const plan = await asRead(() => planAdjustStars(input));
          return (await commitChange(plan)).find((b) => b.profileId === plan.id)!;
        }),
      ...removal(planDeleteReward),
    },
    taskBox: {
      list: () => run(async () => (await listTaskBoxItems()).map(toTaskBoxItem)),
      previewCreate: template.preview,
      create: (input) => runCommit(async () => toTaskBoxItem((await template.commit(input))[0]!)),
      ...removal(planDeleteTaskBoxItem),
    },
    messages: {
      list: (range) =>
        run(async () => {
          const raw = obj(range, "messages.list");
          noUnknown(raw, new Set(["from", "to"]));
          const from = realDate(raw.from, "from");
          const to = realDate(raw.to, "to");
          if (to < from) throw writeError("bad_input", "to is before from.");
          if (addDays(from, 30) < to) throw writeError("bad_input", "A messages range is at most 31 days.");
          const [nudges, names] = await Promise.all([getNudges(from, to, timeZone), allNames()]);
          return nudges
            .filter((n) => {
              const at = Date.parse(n.attributes.deliver_at ?? "");
              if (Number.isNaN(at)) return true;
              const day = dateInZone(at, timeZone);
              return day >= from && day <= to;
            })
            .sort((a, b) => Date.parse(a.attributes.deliver_at ?? "") - Date.parse(b.attributes.deliver_at ?? ""))
            .map((n) => toMessage(n, names));
        }),
      previewCreate: message.preview,
      create: (input) => runCommit(async () => (await named(await message.commit(input), MESSAGES, toMessage))[0]!),
      previewUpdate: (input) => runRead(async () => (await planUpdateMessage(input, timeZone)).preview),
      update: (input) =>
        runCommit(async () => {
          const plan = await asRead(() => planUpdateMessage(input, timeZone));
          const stored = await commitChange(plan);
          if (!stored) throw writeError("not_found", "It is not there any more. Read messages.list() again.");
          return (await named([stored], MESSAGES, toMessage))[0]!;
        }),
      ...removal((input) => planDeleteMessage(input, timeZone)),
    },
  };
}
