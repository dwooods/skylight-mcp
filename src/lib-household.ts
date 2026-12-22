/**
 * Chores, rewards, the Task Box and messages for the library entry (experimental): their DTOs and writes.
 *
 * Only requests captured from the Skylight web app, or run live by this project, are used here. Left out on
 * purpose until captured: marking a one-off chore done, editing chores and rewards, redeeming, editing
 * Task Box templates, every list write, and scheduled, repeating or per-device messages.
 *
 * Same contract as the other library writes (src/lib-writes.ts): a preview and a commit with identical
 * arguments that run one plan against fresh reads, a `version` check on anything that already exists, a
 * read-back after the write, and SkylightWriteError with a stable `code` in the library's own words.
 */

import { getCategories } from "./api/endpoints/categories.js";
import {
  buildWeeklyRule,
  completeChoreOccurrence,
  createChore,
  createRoutine,
  deleteChore,
  deleteChoreOccurrence,
  getChores,
  isChoreDone,
  parseOccurrenceId,
  WEEK_DAYS,
  type TimeOfDay,
  type WeekDay,
} from "./api/endpoints/chores.js";
import { createNudge, deleteNudge, findNudge, getNudges, updateNudge, type NudgeResource } from "./api/endpoints/messages.js";
import { createReward, deleteReward, getRewardPoints, getRewards } from "./api/endpoints/rewards.js";
import { attributesOf } from "./api/endpoints/shape.js";
import { readBackUntil } from "./api/endpoints/source-calendars.js";
import { createTaskBoxItem, deleteTaskBoxItem, listTaskBoxItems } from "./api/endpoints/taskbox.js";
import type { CategoryResource, ChoreResource, RewardResource, TaskBoxItemResource } from "./api/types.js";
import { ids, noUnknown, obj, realDate, sameText, title } from "./lib-meal-writes.js";
import { afterWrite, asRead, fnv, mapWriteFailure, settleUnknown, writeError } from "./lib-writes.js";
import { getTodayDate } from "./utils/dates.js";
import { addDays, dateInZone } from "./utils/schedule.js";

// ---------------------------------------------------------------------------
// What the importer sees

export interface ChoreDto {
  id: string;
  title: string;
  date: string | null;
  time: string | null;
  status: string;
  done: boolean;
  profile: string | null;
  upForGrabs: boolean;
  routine: boolean;
  recurring: boolean;
  points: number | null;
  /** Fingerprint of the fields shown here. Pass it back with `id` and `date` to change or delete the chore; a changed one is refused as "stale". */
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
  /** True when it comes back after being redeemed. */
  respawns: boolean;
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
  /** Ids from `profiles.list()`, at least one. Skylight makes one chore for each. */
  profileIds: string[];
  /** Stars for doing it, 1 to 1000. */
  points?: number;
  emoji?: string;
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
}

export interface DeleteChoreInput extends ChoreRef {
  /** Repeating chores only, and required for them: "future" is this day and every later one, "all" the whole series. */
  scope?: "future" | "all";
}

export interface CreateRewardInput {
  title: string;
  /** Cost in stars, 1 to 100000. */
  points: number;
  profileIds: string[];
  /** Comes back after being redeemed. Default false. */
  respawns?: boolean;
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
  /** Up to 300 characters. Shown on every device as soon as `create` runs. */
  text: string;
  /** Recipients. Left out: everyone. */
  profileIds?: string[];
  /** The "From" person. */
  fromProfileId?: string;
  /** Speak it on the frame. Default false. */
  readAloud?: boolean;
}

export interface UpdateMessageInput extends ItemRef {
  text: string;
  fromProfileId?: string;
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
    // An occurrence of a repeating chore carries its own day in its id ({series}-{YYYY-MM-DD}-{HHMM},
    // verified live for completions); `start` may be the series' first day.
    date: parseOccurrenceId(String(chore.id))?.instanceDate ?? str(a.start),
    time: str(a.start_time),
    status: str(a.status) ?? "",
    done: isChoreDone(a.status),
    profile: cid ? (names.get(String(cid)) ?? null) : null,
    upForGrabs: a.up_for_grabs === true,
    routine: a.routine === true,
    recurring: a.recurring === true,
    points: num(a.reward_points),
  };
  // Built from ids, not from the person's name: a renamed profile does not make a chore stale.
  return { ...dto, version: version(dto.id, dto.title, dto.date, dto.time, dto.done, cid ? String(cid) : "", dto.upForGrabs, dto.points) };
}

function toReward(r: RewardResource, names: Names): RewardDto {
  const a = r.attributes;
  const pid = rewardProfile(r);
  const dto = { id: String(r.id), title: str(a.name) ?? "", points: num(a.point_value), profile: pid ? (names.get(pid) ?? null) : null, profileId: pid, respawns: a.respawn_on_redemption === true };
  return { ...dto, version: version(dto.id, dto.title, dto.points, pid, dto.respawns) };
}

function rewardProfile(r: RewardResource): string | null {
  const id = (r as { relationships?: { category?: { data?: { id?: unknown } | null } } }).relationships?.category?.data?.id;
  return id === undefined || id === null ? null : String(id);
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

interface CreatePlan<R> {
  preview: HouseholdCreatePreview;
  /** Reads the place the new records will show. */
  read: () => Promise<R[]>;
  /** Sends the write; resolves with the ids Skylight gave. */
  write: () => Promise<unknown[]>;
  /** One check per record expected: each must be matched by a different new record. */
  expect: Array<(record: R) => boolean>;
  where: string;
}

async function commitCreate<R extends { id: unknown }>(plan: CreatePlan<R>): Promise<R[]> {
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
      landed((await readBackUntil(plan.read, (list) => landed(list, null) !== undefined)).value, null)
    );
  }
  const only = new Set(created.filter((id) => id !== undefined && id !== null && id !== "").map(base));
  if (only.size === 0) throw writeError("outcome_unknown", `Skylight accepted the write but did not say what it created. Read ${plan.where} before trying again.`);
  const id = [...only][0]!;
  const back = await afterWrite(id, plan.where, () => readBackUntil(plan.read, (list) => landed(list, only) !== undefined));
  const found = landed(back.value, only);
  if (!found) throw writeError("not_confirmed", `Skylight accepted the write, but reading it back does not show it as asked. Read ${plan.where} before trying again.`, { eventId: id });
  return found;
}

interface ChangePlan<R, T> {
  preview: HouseholdChangePreview<T>;
  id: string;
  read: () => Promise<R>;
  write: () => Promise<unknown>;
  done: (value: R) => boolean;
  where: string;
}

async function commitChange<R, T>(plan: ChangePlan<R, T>): Promise<R> {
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
  noUnknown(raw, new Set(["title", "date", "time", "profileIds", "points", "emoji"]));
  const summary = title(raw.title);
  const date = realDate(raw.date, "date");
  if (raw.time !== undefined && (typeof raw.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time))) throw writeError("invalid_time", "time must be HH:MM, 24-hour.");
  const time = raw.time as string | undefined;
  const stars = points(raw.points, 1000, false);
  const icon = emoji(raw.emoji);
  const who = await people(raw.profileIds);
  return {
    preview: { action: "create", title: summary, profiles: who.names, effect: `Adds the chore "${summary}" on ${date}${time ? ` at ${time}` : ""} for ${who.names.join(", ")}${starText(stars)}. It shows on the family's displays.` },
    read: async () => (await readChores(date, date)).chores,
    write: async () => (await createChore({ summary, start: date, startTime: time, categoryIds: who.ids, rewardPoints: stars, emojiIcon: icon })).map((c) => c.id),
    expect: who.ids.map((id) => (c) =>
      choreProfile(c) === id &&
      c.attributes.summary === summary &&
      c.attributes.start === date &&
      (c.attributes.start_time ?? "").slice(0, 5) === (time ?? "") &&
      (c.attributes.reward_points ?? 0) === (stars ?? 0) &&
      c.attributes.recurring !== true),
    where: CHORES,
  };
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

async function findChore(raw: Record<string, unknown>): Promise<{ id: string; date: string; dto: ChoreDto; read: () => Promise<{ chores: ChoreResource[]; names: Names }> }> {
  const id = raw.id;
  if (typeof id !== "string" || !(ID.test(id) || parseOccurrenceId(id))) throw writeError("bad_input", "id must be a chore's id from chores.list().");
  if (typeof raw.version !== "string" || !raw.version) throw writeError("bad_input", "version must be the version chores.list() returned.");
  const date = realDate(raw.date, "date");
  const read = () => readChores(date, date);
  const { chores, names } = await read();
  const { dto } = current(chores.find((c) => String(c.id) === id), (c) => toChore(c, names), raw.version, CHORES);
  return { id, date, dto, read };
}

type ChoreRead = { chores: ChoreResource[]; names: Names };

async function planSetDone(input: unknown, timeZone: string): Promise<ChangePlan<ChoreRead, ChoreDto>> {
  const raw = obj(input, "chores.setDone");
  noUnknown(raw, new Set(["id", "date", "version", "done"]));
  if (typeof raw.done !== "boolean") throw writeError("bad_input", "done must be true or false.");
  const done = raw.done;
  const occurrence = typeof raw.id === "string" ? parseOccurrenceId(raw.id) : null;
  if (typeof raw.id === "string" && ID.test(raw.id)) throw writeError("unsupported", "Only one day of a repeating chore or routine can be marked here: how Skylight marks a one-off chore has not been captured.");
  const { id, dto, read } = await findChore(raw);
  const changes = dto.done !== done;
  const effect = !changes
    ? `"${dto.title}" on ${dto.date} is already ${done ? "done" : "not done"}. Nothing would change.`
    : done
      ? `Marks "${dto.title}" on ${dto.date} done. It awards its stars, counts toward a routine's streak, and shows on the family's displays.`
      : `Marks "${dto.title}" on ${dto.date} not done. It takes back that day's stars and streak credit; a longest-streak record is not lowered.`;
  return {
    preview: { action: "update", item: dto, effect, changes },
    id,
    read,
    write: () => completeChoreOccurrence(occurrence!, done, getTodayDate(timeZone)),
    done: ({ chores }) => chores.some((c) => String(c.id) === id && isChoreDone(c.attributes.status) === done),
    where: CHORES,
  };
}

async function planDeleteChore(input: unknown): Promise<ChangePlan<ChoreRead, ChoreDto>> {
  const raw = obj(input, "chores.delete");
  noUnknown(raw, new Set(["id", "date", "version", "scope"]));
  const scope = raw.scope;
  if (scope !== undefined && scope !== "future" && scope !== "all") throw writeError("bad_input", 'scope must be "future" or "all".');
  const { id, dto, read } = await findChore(raw);
  const occurrence = parseOccurrenceId(id);
  if (occurrence && scope === undefined) throw writeError("scope_required", 'That is a repeating chore: say scope "future" (this day and every later one) or "all" (the whole series).');
  if (!occurrence && scope !== undefined) throw writeError("scope_not_allowed", "scope applies to a repeating chore only.");
  const what = scope === "all" ? `every day of "${dto.title}", past and future` : scope === "future" ? `"${dto.title}" on ${dto.date} and every later day` : `"${dto.title}" on ${dto.date}`;
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes ${what}${dto.routine ? ", with its streak history" : ""}.`, changes: true },
    id,
    read,
    write: () => (scope === undefined ? deleteChore(id) : deleteChoreOccurrence(id, scope)),
    done: ({ chores }) => !chores.some((c) => (scope === undefined ? String(c.id) === id : base(c.id) === base(id))),
    where: CHORES,
  };
}

// ---------------------------------------------------------------------------
// Rewards, Task Box, messages

const REWARDS = "rewards.list()";
const TASK_BOX = "taskBox.list()";
const MESSAGES = "messages.list()";

async function planCreateReward(input: unknown): Promise<CreatePlan<RewardResource>> {
  const raw = obj(input, "rewards.create");
  noUnknown(raw, new Set(["title", "points", "profileIds", "respawns"]));
  const name = title(raw.title);
  const cost = points(raw.points, 100_000, true)!;
  const respawns = flag(raw.respawns, "respawns");
  const who = await people(raw.profileIds);
  return {
    preview: { action: "create", title: name, profiles: who.names, effect: `Adds the reward "${name}" for ${who.names.join(", ")}, costing ${cost} star${cost === 1 ? "" : "s"}${respawns ? ", available again after each time" : ""}.` },
    read: () => getRewards(),
    write: async () => (await createReward({ name, pointValue: cost, categoryIds: who.ids, respawnOnRedemption: respawns })).map((r) => r.id),
    expect: who.ids.map((id) => (r) => rewardProfile(r) === id && r.attributes.name === name && r.attributes.point_value === cost && (r.attributes.respawn_on_redemption === true) === respawns),
    where: REWARDS,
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
  noUnknown(raw, new Set(["text", "profileIds", "fromProfileId", "readAloud"]));
  const body = messageText(raw.text);
  const readAloud = flag(raw.readAloud, "readAloud");
  // An empty list is refused by people(), never read as "everyone".
  const to = raw.profileIds === undefined ? null : await people(raw.profileIds);
  const from = raw.fromProfileId === undefined ? null : await people([raw.fromProfileId]);
  // A day either side, so a send at midnight is still inside the window.
  const read = (): Promise<NudgeResource[]> => {
    const today = getTodayDate(timeZone);
    return getNudges(addDays(today, -1), addDays(today, 1), timeZone);
  };
  return {
    preview: {
      action: "create",
      title: body,
      profiles: to?.names ?? [],
      effect: `Shows "${body}" to ${to ? to.names.join(", ") : "everyone"} on every Skylight device right away${from ? `, from ${from.names[0]!}` : ""}${readAloud ? ", read aloud" : ""}.`,
    },
    read,
    write: async () => [(await createNudge({ body, readAloud, senderCategoryId: from?.ids[0], recipientCategoryIds: to?.ids, timeZone }))?.id],
    expect: [
      (n) => {
        const stored = (n.relationships?.categories?.data ?? []).map((c) => String(c.id)).sort().join(",");
        const audience = to ? n.attributes.all_profiles !== true && stored === [...to.ids].sort().join(",") : n.attributes.all_profiles === true;
        return audience && sameText(n.attributes.body, body) && senderOf(n) === (from?.ids[0] ?? null);
      },
    ],
    where: MESSAGES,
  };
}

async function findMessage(raw: Record<string, unknown>, timeZone: string) {
  const ref = itemRef(raw);
  const [found, categories] = await Promise.all([findNudge(ref.id, timeZone), getCategories()]);
  const names = namesOf(categories);
  const { record, dto } = current(found ?? undefined, (n) => toMessage(n, names), ref.version, MESSAGES);
  return { id: ref.id, record, dto, read: () => findNudge(ref.id, timeZone) };
}

async function planUpdateMessage(input: unknown, timeZone: string): Promise<ChangePlan<NudgeResource | null, MessageDto>> {
  const raw = obj(input, "messages.update");
  noUnknown(raw, new Set(["id", "version", "text", "fromProfileId"]));
  const body = messageText(raw.text);
  const { id, record, dto, read } = await findMessage(raw, timeZone);
  if (!dto.toEveryone || !dto.allDevices || dto.recurring) throw writeError("unsupported", "Only a one-time message to everyone on every device can be edited here. Edit this one in the Skylight app.");
  const from = raw.fromProfileId === undefined ? null : await people([raw.fromProfileId]);
  const sender = from?.ids[0] ?? senderOf(record);
  return {
    preview: { action: "update", item: dto, effect: `Changes the message to "${body}"${from ? `, from ${from.names[0]!}` : ""}. The change shows on every device right away.`, changes: !sameText(dto.text, body) || sender !== senderOf(record) },
    id,
    read,
    write: () => updateNudge({ existing: record, body, senderCategoryId: from?.ids[0], timeZone }),
    done: (n) => n !== null && sameText(n.attributes.body, body) && senderOf(n) === sender,
    where: MESSAGES,
  };
}

async function planDeleteMessage(input: unknown, timeZone: string): Promise<ChangePlan<NudgeResource | null, MessageDto>> {
  const raw = obj(input, "messages.delete");
  noUnknown(raw, new Set(["id", "version"]));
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
    /** Check a new one-off chore and show what `create` would do. Changes nothing. */
    previewCreate(input: CreateChoreInput): Promise<HouseholdCreatePreview>;
    /** Re-run the same check, write, read back. Resolves with one chore per person, in the order given. */
    create(input: CreateChoreInput): Promise<ChoreDto[]>;
    previewCreateRoutine(input: CreateRoutineInput): Promise<HouseholdCreatePreview>;
    /** A weekly routine per person. Resolves with the first day of each. */
    createRoutine(input: CreateRoutineInput): Promise<ChoreDto[]>;
    previewSetDone(input: SetChoreDoneInput): Promise<HouseholdChangePreview<ChoreDto>>;
    /** Mark one day of a repeating chore or routine done or not done. One-off chores are `unsupported`. */
    setDone(input: SetChoreDoneInput): Promise<ChoreDto>;
    previewDelete(input: DeleteChoreInput): Promise<HouseholdChangePreview<ChoreDto>>;
    delete(input: DeleteChoreInput): Promise<{ deleted: true; id: string }>;
  };
  /** Needs Skylight Plus. */
  rewards: {
    list(): Promise<RewardDto[]>;
    /** Stars per person. */
    balances(): Promise<StarBalanceDto[]>;
    previewCreate(input: CreateRewardInput): Promise<HouseholdCreatePreview>;
    /** Resolves with one reward per person, in the order given. */
    create(input: CreateRewardInput): Promise<RewardDto[]>;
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
  /** Needs Skylight Plus. Changes reach messages within 31 days either side of today. */
  messages: {
    /** Both days included, at most 31 days, oldest first. */
    list(range: { from: string; to: string }): Promise<MessageDto[]>;
    previewCreate(input: CreateMessageInput): Promise<HouseholdCreatePreview>;
    /** Shows on the family's devices at once. */
    create(input: CreateMessageInput): Promise<MessageDto>;
    previewUpdate(input: UpdateMessageInput): Promise<HouseholdChangePreview<MessageDto>>;
    update(input: UpdateMessageInput): Promise<MessageDto>;
    previewDelete(input: ItemRef): Promise<HouseholdChangePreview<MessageDto>>;
    delete(input: ItemRef): Promise<{ deleted: true; id: string }>;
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
  const reward = creation(planCreateReward);
  const template = creation(planCreateTaskBoxItem);
  const message = creation((input) => planCreateMessage(input, timeZone));

  return {
    chores: {
      previewCreate: chore.preview,
      create: (input) => runCommit(async () => named(await chore.commit(input), CHORES, toChore)),
      previewCreateRoutine: routine.preview,
      createRoutine: (input) => runCommit(async () => named(await routine.commit(input), CHORES, toChore)),
      previewSetDone: (input) => runRead(async () => (await planSetDone(input, timeZone)).preview),
      setDone: (input) =>
        runCommit(async () => {
          const plan = await asRead(() => planSetDone(input, timeZone));
          const { chores, names } = await commitChange(plan);
          const stored = chores.find((c) => String(c.id) === plan.id);
          if (!stored) throw writeError("not_found", "It is not there any more. Read chores.list() again.");
          return toChore(stored, names);
        }),
      ...(removal(planDeleteChore) as Pick<HouseholdApi["chores"], "previewDelete" | "delete">),
    },
    rewards: {
      list: () =>
        run(async () => {
          const [rewards, names] = await Promise.all([getRewards(), allNames()]);
          return rewards.map((r) => toReward(r, names));
        }),
      balances: () =>
        run(async () => {
          const [rows, names] = await Promise.all([getRewardPoints(), allNames()]);
          return rows.flatMap((row) => {
            const a = attributesOf(row);
            if (a.category_id === undefined || a.category_id === null) return [];
            const id = String(a.category_id);
            return [{ profileId: id, profile: names.get(id) ?? null, balance: num(a.current_point_balance), lifetime: num(a.lifetime_points_earned) }];
          });
        }),
      previewCreate: reward.preview,
      create: (input) => runCommit(async () => named(await reward.commit(input), REWARDS, toReward)),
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
