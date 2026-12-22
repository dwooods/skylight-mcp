/**
 * Meal writes for the library entry (experimental): create, update, delete. Same contract as the
 * event writes in lib-writes.ts: a preview that changes nothing and a commit that re-runs the same
 * plan against fresh reads, writes, then reads back; errors are `SkylightWriteError` with a stable
 * `code` and never carry Skylight's response text.
 *
 * What a meal is not: Skylight gives meals no update stamp, so `version` (lib-meals.ts) is a
 * fingerprint of the fields shown and the rule. A change landing between the re-read and the write
 * is not caught.
 *
 * Scope "one" on a series makes the occurrence a meal of its own (a "detached" meal, new id, still
 * marked as repeating, no link back). Such a meal is edited and deleted without a scope (captured
 * 2026-11-19). Refused, with code `unsupported`, because the request shape was never captured:
 * moving an occurrence (of a series, or one edited on its own) to another day, and editing a whole
 * series whose start cannot be found.
 */

import { getCategories } from "./api/endpoints/categories.js";
import {
  assertIsoDate,
  createMealSitting,
  deleteMealSitting,
  findSeriesStart,
  getMealCategories,
  listMealSittingsOn,
  mealCategoryName,
  mealKind,
  updateMealSitting,
  type MealKind,
  type MealSittingResource,
} from "./api/endpoints/meals.js";
import { readBackUntil } from "./api/endpoints/source-calendars.js";
import { afterWrite, asRead, mapReadFailure, mapWriteFailure, settleUnknown, writeError } from "./lib-writes.js";
import { mealVersion } from "./lib-meals.js";
import { checkMealText } from "./utils/meal-text.js";
import {
  buildRrule,
  normalizeRepeat,
  occurrences,
  parseRrule,
  repeatNotices,
  sameRepeat,
  RepeatInputError,
  type MealRepeat,
  type RepeatNotice,
  type Weekday,
} from "./utils/meal-repeat.js";

export type { MealRepeat, OtherRepeat, RepeatNotice, Weekday } from "./utils/meal-repeat.js";

/**
 * How a meal repeats, as Skylight's Plan Meal form sets it (captured 2026-11-20). `"weekly"` is
 * every week on the weekday of the meal's date, with no end.
 */
export type MealRepeatInput =
  | "weekly"
  | {
      every: "day" | "week" | "month" | "year";
      /** Whole number 1-99, default 1. */
      interval?: number;
      /** "week" only. Default: the weekday of the meal's date, which the list must include. */
      weekdays?: Weekday[];
      /** "month" only. Default "date". Both take the day from the meal's date. */
      monthlyOn?: "date" | "weekday";
      /** YYYY-MM-DD, inclusive, on or after the meal's date. Omit for no end. */
      until?: string | null;
    };

/** The dates the rule gives, as the library expands it: the first few, and the last when it ends. */
export interface MealOccurrences {
  first: string[];
  last: string | null;
}

function repeatFrom(input: unknown, start: string): MealRepeat {
  try {
    return normalizeRepeat(input, start);
  } catch (error) {
    if (error instanceof RepeatInputError) throw writeError("invalid_repeat", error.message);
    throw error;
  }
}

export interface CreateMealInput {
  title: string;
  /** YYYY-MM-DD. */
  date: string;
  /** A category id from `meals.categories()`. */
  category: string;
  description?: string;
  note?: string;
  /** Profile ids from `profiles.list()`. */
  profileIds?: string[];
  /** How it repeats. Omit for a one-off. */
  repeat?: MealRepeatInput;
}

export interface MealRef {
  id: string;
  /** The date the meal was read on. */
  date: string;
  version: string;
}

export interface UpdateMealInput extends MealRef {
  /**
   * A repeating meal only: "one" (this day; it becomes a meal of its own under a new id), "future"
   * (this and every later one; the later ones get a new id) or "all" (the whole series). A meal that
   * was already edited on its own, and a one-off, take no scope.
   */
  scope?: "one" | "future" | "all";
  /** What to change; anything left out stays. `date` moves a one-off meal. */
  changes: {
    title?: string;
    category?: string;
    description?: string;
    note?: string;
    profileIds?: string[];
    date?: string;
    /** A repeating meal with scope "all" only: the whole new rule, taken from the series' start. */
    repeat?: MealRepeatInput;
  };
}

export interface DeleteMealInput extends MealRef {
  /** A repeating meal only: "one", "future" or "all". */
  scope?: "one" | "future" | "all";
}

export interface CreateMealPreview {
  action: "create";
  title: string;
  date: string;
  category: { id: string; name: string };
  description: string | null;
  note: string | null;
  profileIds: string[];
  profiles: string[];
  /** The rule as it will be stored, or null for a one-off. */
  repeat: MealRepeat | null;
  occurrences: MealOccurrences | null;
  notices: RepeatNotice[];
  warnings: string[];
}

export interface UpdateMealPreview<T> {
  action: "update";
  /** The meal as it is now. */
  meal: T;
  scope: "one" | "future" | "all" | null;
  /** The fields that will be written. A cleared text field is null. */
  changes: { title?: string; category?: { id: string; name: string }; description?: string | null; note?: string | null; profileIds?: string[]; profiles?: string[]; date?: string; repeat?: MealRepeat };
  effect: string;
  /** When the rule changes: its dates from the series' start. Otherwise null. */
  occurrences: MealOccurrences | null;
  notices: RepeatNotice[];
  warnings: string[];
}

export interface DeleteMealPreview<T> {
  action: "delete";
  meal: T;
  scope: "one" | "future" | "all" | null;
  effect: string;
}

const TITLE_MAX = 200;
const TEXT_MAX = 5000;
const ID = /^\d{1,12}$/;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/;
const CREATE_KEYS = new Set(["title", "date", "category", "description", "note", "profileIds", "repeat"]);
const UPDATE_KEYS = new Set(["id", "date", "version", "scope", "changes"]);
const DELETE_KEYS = new Set(["id", "date", "version", "scope"]);
const CHANGE_KEYS = new Set(["title", "category", "description", "note", "profileIds", "date", "repeat"]);

export function obj(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw writeError("bad_input", `${what} needs an object.`);
  return value as Record<string, unknown>;
}

export function noUnknown(raw: Record<string, unknown>, keys: Set<string>, where = ""): void {
  for (const key of Object.keys(raw)) if (!keys.has(key)) throw writeError("bad_input", `Unknown field "${where}${key}".`);
}

export function realDate(value: unknown, field: string): string {
  if (typeof value !== "string") throw writeError("bad_input", `${field} must be a date, YYYY-MM-DD.`);
  try {
    return assertIsoDate(value);
  } catch {
    throw writeError("bad_input", `${field} must be a real calendar date, YYYY-MM-DD.`);
  }
}

export function title(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw writeError("invalid_title", "title must be non-empty text.");
  const t = value.trim();
  if (t.length > TITLE_MAX) throw writeError("invalid_title", `title is over ${TITLE_MAX} characters.`);
  if (CONTROL.test(t) || /[\r\n]/.test(t)) throw writeError("invalid_title", "title cannot hold line breaks or control characters.");
  return t;
}

/** Free text: line breaks kept, trimmed at the ends. An empty string clears the field (stored as nothing). */
export function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw writeError("bad_input", `${field} must be text.`);
  if (value.length > TEXT_MAX) throw writeError("bad_input", `${field} is over ${TEXT_MAX} characters.`);
  if (CONTROL.test(value)) throw writeError("bad_input", `${field} cannot hold control characters.`);
  return value.trim();
}

export function ids(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw writeError("bad_input", `${field} must be a list of ids.`);
  for (const v of value) if (typeof v !== "string" || !ID.test(v)) throw writeError("bad_input", `${field} must hold numeric id strings.`);
  return [...new Set(value as string[])];
}

export function sameText(stored: unknown, wanted: string | null): boolean {
  return (typeof stored === "string" ? stored : "").trim() === (wanted ?? "").trim();
}

export function textFindings(fields: { summary?: string; note?: string; description?: string }): string[] {
  const found = checkMealText(fields);
  if (found.errors.length > 0) throw writeError("bad_input", found.errors[0]!);
  return found.warnings;
}

interface Refs {
  categories: Map<string, string>;
  /** Profile id -> label, from `profiles.list()`. */
  profiles: Map<string, string>;
}

async function refs(): Promise<Refs> {
  const [cats, all] = await Promise.all([getMealCategories(), getCategories()]);
  const profiles = new Map<string, string>();
  for (const c of all) {
    const label = (c.attributes as { label?: unknown }).label;
    if (c.attributes.linked_to_profile === true && typeof label === "string" && label.trim()) profiles.set(String(c.id), label.trim());
  }
  return { categories: new Map(cats.map((c) => [String(c.id), mealCategoryName(c)])), profiles };
}

export function checkCategory(id: unknown, categories: Map<string, string>): { id: string; name: string } {
  if (typeof id !== "string" || !ID.test(id)) throw writeError("bad_input", "category must be a meal category id from meals.categories().");
  const name = categories.get(id);
  if (name === undefined) throw writeError("unknown_meal_category", "No meal category has that id: use an id from meals.categories().", { ids: [id] });
  return { id, name };
}

function checkProfiles(list: string[], r: Refs): void {
  const missing = list.filter((id) => !r.profiles.has(id));
  if (missing.length > 0) throw writeError("unknown_profile", "Some profile ids are not profiles: use ids from profiles.list().", { ids: missing });
}

function profileIdsOf(s: MealSittingResource): string[] {
  return (s.relationships?.profiles?.data ?? []).map((p) => String(p.id));
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");
}

// ---------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------

interface CreatePlan {
  preview: CreateMealPreview;
}

/** The one check behind previewCreate and create. It only reads; a failed read is `read_failed`. */
export function planCreateMeal(input: unknown): Promise<CreatePlan> {
  return asRead(() => planCreateMealInner(input));
}

async function planCreateMealInner(input: unknown): Promise<CreatePlan> {
  const raw = obj(input, "create");
  noUnknown(raw, CREATE_KEYS);
  const t = title(raw.title);
  const date = realDate(raw.date, "date");
  const description = raw.description === undefined ? null : text(raw.description, "description") || null;
  const note = raw.note === undefined ? null : text(raw.note, "note") || null;
  const profileIds = raw.profileIds === undefined ? [] : ids(raw.profileIds, "profileIds");
  const repeat = raw.repeat === undefined || raw.repeat === null ? null : repeatFrom(raw.repeat, date);
  const warnings = textFindings({ summary: t, ...(note ? { note } : {}), ...(description ? { description } : {}) });
  const r = await refs();
  const category = checkCategory(raw.category, r.categories);
  checkProfiles(profileIds, r);
  return {
    preview: {
      action: "create",
      title: t,
      date,
      category,
      description,
      note,
      profileIds,
      profiles: profileIds.map((id) => r.profiles.get(id)!),
      repeat,
      occurrences: repeat ? occurrences(repeat, date) : null,
      notices: repeat ? repeatNotices(repeat, date) : [],
      warnings,
    },
  };
}

function matchesCreate(s: MealSittingResource, p: CreateMealPreview): boolean {
  const a = s.attributes;
  if ((typeof a.summary === "string" ? a.summary : "") !== p.title) return false;
  if (!sameText(a.description, p.description) || !sameText(a.note, p.note)) return false;
  if (String(s.relationships?.meal_category?.data?.id ?? "") !== p.category.id) return false;
  if (!sameSet(profileIdsOf(s), p.profileIds)) return false;
  if (p.repeat) return a.recurring === true && sameRepeat(typeof a.rrule === "string" ? a.rrule : null, p.repeat, p.date);
  return !a.rrule && a.recurring !== true;
}

export async function commitCreateMeal(input: unknown): Promise<MealSittingResource> {
  const { preview: p } = await planCreateMeal(input);
  // What was already there, so a self-check after an unknown outcome can tell a new meal from an old one.
  const before = new Set((await asRead(() => listMealSittingsOn(p.date))).map((s) => s.id));
  let created: MealSittingResource;
  try {
    created = await createMealSitting({
      date: p.date,
      mealCategoryId: p.category.id,
      summary: p.title,
      ...(p.description ? { description: p.description } : {}),
      ...(p.note ? { note: p.note } : {}),
      ...(p.profileIds.length > 0 ? { profileIds: p.profileIds } : {}),
      ...(p.repeat ? { rrule: buildRrule(p.repeat, p.date) } : {}),
    });
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, "the meals"), "the meals", async () => {
      const fresh = (list: MealSittingResource[]) => list.filter((s) => !before.has(s.id) && matchesCreate(s, p));
      const back = await readBackUntil(() => listMealSittingsOn(p.date), (list) => fresh(list).length > 0);
      const found = fresh(back.value);
      // Exactly one new meal that fits: that is the write. Two would be a guess.
      return found.length === 1 ? found[0] : undefined;
    });
  }
  const id = created?.id !== undefined && created?.id !== null ? String(created.id) : "";
  if (!id) throw writeError("outcome_unknown", "Skylight accepted the write but did not say which meal it created. Read the meals before trying again.");
  const back = await afterWrite(id, "the meals", () =>
    readBackUntil(() => listMealSittingsOn(p.date), (list) => list.some((s) => s.id === id && matchesCreate(s, p)))
  );
  const stored = back.value.find((s) => s.id === id);
  if (!back.ok || !stored) {
    throw writeError(
      "not_confirmed",
      stored
        ? "Skylight created the meal but reading it back shows different fields from those asked. Read it before changing it."
        : "Skylight accepted the write but the meal did not show on reading it back. It may still appear: read the meals before trying again.",
      { eventId: id }
    );
  }
  return stored;
}

// ---------------------------------------------------------------------------------------------
// Update and delete
// ---------------------------------------------------------------------------------------------

interface Found {
  sitting: MealSittingResource;
  kind: MealKind;
}

async function findForWrite(raw: Record<string, unknown>, keys: Set<string>, verb: string): Promise<Found & { date: string }> {
  noUnknown(raw, keys);
  if (typeof raw.id !== "string" || !ID.test(raw.id)) throw writeError("bad_input", "id must be a meal id from meals.sittings().");
  const date = realDate(raw.date, "date");
  if (typeof raw.version !== "string" || raw.version === "") throw writeError("bad_input", "version is required: pass the meal's version from meals.sittings().");
  let list: MealSittingResource[];
  try {
    list = await listMealSittingsOn(date);
  } catch (error) {
    throw mapReadFailure(error);
  }
  const sitting = list.find((s) => s.id === raw.id);
  if (!sitting) throw writeError("not_found", `No meal with that id on ${date}: it may have moved or been deleted. Read the meals again.`);
  if (mealVersion(sitting) !== raw.version) {
    throw writeError("stale", `The meal changed since it was read. Nothing was ${verb}: read it again and show the new version before asking again.`);
  }
  return { sitting, kind: mealKind(sitting), date };
}



interface UpdatePlan {
  found: Found;
  date: string;
  scope: "one" | "future" | "all" | null;
  newDate: string;
  seriesStart: string | undefined;
  /** The new rule (scope "all" only), else null. */
  repeat: MealRepeat | null;
  /** The day the read-back looks at: the series' start when the rule changes (the edited day may drop out), else the meal's day. */
  readDate: string;
  expect: { title: string; description: string | null; note: string | null; category: string; profileIds: string[] };
  preview: Omit<UpdateMealPreview<never>, "meal">;
}

export function planUpdateMeal(input: unknown): Promise<UpdatePlan> {
  return asRead(() => planUpdateMealInner(input));
}

async function planUpdateMealInner(input: unknown): Promise<UpdatePlan> {
  const raw = obj(input, "update");
  if (raw.scope !== undefined && raw.scope !== "one" && raw.scope !== "future" && raw.scope !== "all") {
    throw writeError("bad_input", 'scope must be "one", "future" or "all".');
  }
  const ch = obj(raw.changes, "changes");
  noUnknown(ch, CHANGE_KEYS, "changes.");
  if (Object.keys(ch).length === 0) throw writeError("bad_input", "changes is empty: say what to change.");
  // Cheap checks first, so a bad request does not cost a read.
  const want: UpdateMealPreview<never>["changes"] = {};
  const fields: { summary?: string; note?: string; description?: string } = {};
  let categoryId: string | undefined;
  let profileIds: string[] | undefined;
  if (ch.title !== undefined) fields.summary = want.title = title(ch.title);
  if (ch.description !== undefined) {
    const d = text(ch.description, "changes.description");
    want.description = d || null;
    if (d) fields.description = d;
  }
  if (ch.note !== undefined) {
    const n = text(ch.note, "changes.note");
    want.note = n || null;
    if (n) fields.note = n;
  }
  if (ch.profileIds !== undefined) profileIds = want.profileIds = ids(ch.profileIds, "changes.profileIds");
  if (ch.category !== undefined) categoryId = typeof ch.category === "string" ? ch.category : "";
  const moveTo = ch.date === undefined ? undefined : realDate(ch.date, "changes.date");
  const warnings = textFindings(fields);

  const found = await findForWrite(raw, UPDATE_KEYS, "changed");
  const { sitting, kind, date } = found;
  const scope = (raw.scope as "one" | "future" | "all" | undefined) ?? null;
  if (kind === "series") {
    if (scope === null) throw writeError("scope_required", 'That is an occurrence of a repeating meal: say scope "one" (this day only), "future" (this and every later one) or "all" (the whole series).');
    if (moveTo !== undefined && moveTo !== date) throw writeError("unsupported", "Moving an occurrence of a repeating meal to another day is not supported here: use the Skylight app.");
    if (ch.repeat !== undefined && scope !== "all") {
      throw writeError("unsupported", 'Changing how a meal repeats needs scope "all" (the whole series); other scopes are not supported yet.');
    }
    if (ch.repeat !== undefined && parseRrule(typeof sitting.attributes.rrule === "string" ? sitting.attributes.rrule : null)?.every === "other") {
      throw writeError("unsupported", "This series repeats in a way the library does not describe, so its rule cannot be changed here (a whole-series edit could drop parts of it): use the Skylight app.");
    }
  } else {
    if (ch.repeat !== undefined) {
      throw writeError("unsupported", "Only a repeating meal's rule can be changed: making a one-off repeat, or a meal edited on its own, is not supported.");
    }
    if (scope !== null) throw writeError("scope_not_allowed", "scope applies to an occurrence of a repeating meal only.");
    if (kind === "detached" && moveTo !== undefined && moveTo !== date) {
      throw writeError("unsupported", "Moving an occurrence that was edited on its own to another day is not supported here: use the Skylight app.");
    }
  }
  const r = await refs();
  let category: { id: string; name: string } | undefined;
  if (categoryId !== undefined) {
    category = checkCategory(categoryId, r.categories);
    want.category = category;
  }
  if (profileIds) {
    checkProfiles(profileIds, r);
    want.profiles = profileIds.map((id) => r.profiles.get(id)!);
  }
  let seriesStart: string | undefined;
  if (kind === "series" && scope === "all") {
    let start: string | null;
    try {
      start = await findSeriesStart(sitting.id, date);
    } catch (error) {
      throw mapReadFailure(error);
    }
    if (!start) {
      throw writeError("unsupported", 'Cannot edit the whole series: its start date could not be found, and a guess would delete earlier occurrences. Use scope "future", or the Skylight app.');
    }
    seriesStart = start;
  }
  const newDate = moveTo ?? date;
  if (newDate !== date) want.date = newDate;
  const currentRule = typeof sitting.attributes.rrule === "string" ? sitting.attributes.rrule : null;
  let repeat: MealRepeat | null = null;
  if (ch.repeat !== undefined) {
    if (ch.repeat === null) throw writeError("unsupported", "Turning a repeating meal into a one-off is not supported here: use the Skylight app.");
    repeat = repeatFrom(ch.repeat, seriesStart!);
    if (sameRepeat(currentRule, repeat, seriesStart!)) repeat = null; // already stored; not a change
    else want.repeat = repeat;
  }

  const a = sitting.attributes;
  const expect = {
    title: want.title ?? (typeof a.summary === "string" ? a.summary : ""),
    description: want.description !== undefined ? want.description : typeof a.description === "string" && a.description.trim() ? a.description.trim() : null,
    note: want.note !== undefined ? want.note : typeof a.note === "string" && a.note.trim() ? a.note.trim() : null,
    category: category?.id ?? String(sitting.relationships?.meal_category?.data?.id ?? ""),
    profileIds: profileIds ?? profileIdsOf(sitting),
  };
  const now = {
    title: typeof a.summary === "string" ? a.summary : "",
    description: typeof a.description === "string" && a.description.trim() ? a.description.trim() : null,
    note: typeof a.note === "string" && a.note.trim() ? a.note.trim() : null,
    category: String(sitting.relationships?.meal_category?.data?.id ?? ""),
    profileIds: profileIdsOf(sitting),
  };
  if (
    expect.title === now.title && expect.description === now.description && expect.note === now.note &&
    expect.category === now.category && sameSet(expect.profileIds, now.profileIds) && newDate === date && repeat === null
  ) {
    throw writeError("bad_input", "Those values are already stored: nothing to change.");
  }
  const name = expect.title || "this meal";
  const effect =
    scope === "one" ? `only "${name}" on ${date}, which becomes a meal of its own under a new id (the rest of the series stays)`
    : scope === "future" ? `"${name}" on ${date} and every later occurrence (Skylight gives the later ones a new id)`
    : scope === "all" ? `the whole series "${name}", every occurrence past and future`
    : kind === "detached" ? `"${name}" on ${date}, which was edited on its own (the rest of the series stays)`
    : newDate !== date ? `"${name}", moved from ${date} to ${newDate}`
    : `"${name}" on ${date}`;
  return {
    found: { sitting, kind },
    date,
    scope,
    newDate,
    seriesStart,
    repeat,
    readDate: repeat ? seriesStart! : newDate,
    expect,
    preview: {
      action: "update",
      scope,
      changes: want,
      effect,
      occurrences: repeat ? occurrences(repeat, seriesStart!) : null,
      notices: repeat ? repeatNotices(repeat, seriesStart!) : [],
      warnings,
    },
  };
}

function matchesExpect(s: MealSittingResource, plan: UpdatePlan): boolean {
  const a = s.attributes;
  const e = plan.expect;
  if ((typeof a.summary === "string" ? a.summary : "") !== e.title) return false;
  if (!sameText(a.description, e.description) || !sameText(a.note, e.note)) return false;
  if (String(s.relationships?.meal_category?.data?.id ?? "") !== e.category) return false;
  if (!sameSet(profileIdsOf(s), e.profileIds)) return false;
  if (!(a.instances ?? []).includes(plan.readDate)) return false;
  if (plan.repeat) return a.recurring === true && sameRepeat(typeof a.rrule === "string" ? a.rrule : null, plan.repeat, plan.seriesStart!);
  // A series keeps its rule, except the day that was split off with scope "one"; a one-off stays a one-off.
  if (plan.found.kind === "series" && plan.scope !== "one") return Boolean(a.rrule);
  if (plan.found.kind === "one-off") return !a.rrule && a.recurring !== true;
  return !a.rrule;
}

/** Update, then read back. Resolves with the meal as stored, under its id after the change ("future" gives the rest of the series a new id). */
export async function commitUpdateMeal(input: unknown): Promise<MealSittingResource> {
  const plan = await planUpdateMeal(input);
  const old = plan.found.sitting;
  const w = plan.preview.changes;
  let result: { sittingId: string | null } = { sittingId: null };
  let failure: unknown = null;
  try {
    result = await updateMealSitting({
      existing: old,
      date: plan.date,
      ...(w.date ? { newDate: w.date } : {}),
      ...(w.title !== undefined ? { summary: w.title } : {}),
      ...(w.description !== undefined ? { description: w.description ?? "" } : {}),
      ...(w.note !== undefined ? { note: w.note ?? "" } : {}),
      ...(w.category ? { mealCategoryId: w.category.id } : {}),
      ...(w.profileIds ? { profileIds: w.profileIds } : {}),
      ...(plan.scope ? { scope: plan.scope } : {}),
      ...(plan.seriesStart ? { seriesStart: plan.seriesStart } : {}),
      ...(plan.repeat ? { rrule: buildRrule(plan.repeat, plan.seriesStart!) } : {}),
      allowDetached: true,
    });
  } catch (error) {
    failure = mapWriteFailure(error, "the meals");
  }
  const pick = (list: MealSittingResource[]): MealSittingResource | undefined =>
    list.find((s) => {
      if (!matchesExpect(s, plan)) return false;
      if (plan.scope === "future") return result.sittingId ? s.id === result.sittingId : true;
      if (plan.scope === "one") return result.sittingId ? s.id === result.sittingId : s.id !== old.id;
      return s.id === old.id;
    });
  const readBack = () => readBackUntil(() => listMealSittingsOn(plan.readDate), (list) => pick(list) !== undefined);
  if (failure) return settleUnknown(failure, "the meals", async () => pick((await readBack()).value));
  const back = await afterWrite(old.id, "the meals", readBack);
  const stored = pick(back.value);
  if (!back.ok || !stored) {
    throw writeError("not_confirmed", "Skylight accepted the change but reading it back did not show it as asked. Read the meals before trying again.", { eventId: old.id });
  }
  return stored;
}

interface DeletePlan {
  found: Found;
  date: string;
  scope: "one" | "future" | "all" | null;
  effect: string;
}

export function planDeleteMeal(input: unknown): Promise<DeletePlan> {
  return asRead(() => planDeleteMealInner(input));
}

async function planDeleteMealInner(input: unknown): Promise<DeletePlan> {
  const raw = obj(input, "delete");
  if (raw.scope !== undefined && raw.scope !== "one" && raw.scope !== "future" && raw.scope !== "all") {
    throw writeError("bad_input", 'scope must be "one", "future" or "all".');
  }
  const found = await findForWrite(raw, DELETE_KEYS, "deleted");
  const scope = (raw.scope as DeletePlan["scope"] | undefined) ?? null;
  if (found.kind === "series" && scope === null) {
    throw writeError("scope_required", 'That is an occurrence of a repeating meal: say scope "one", "future" (this and every later one) or "all" (the whole series).');
  }
  if (found.kind !== "series" && scope !== null) throw writeError("scope_not_allowed", "scope applies to an occurrence of a repeating meal only.");
  const t = typeof found.sitting.attributes.summary === "string" && found.sitting.attributes.summary ? found.sitting.attributes.summary : "this meal";
  const date = found.date;
  const effect =
    scope === "one" ? `only the occurrence of "${t}" on ${date}`
    : scope === "future" ? `"${t}" on ${date} and every later occurrence`
    : scope === "all" ? `the whole series "${t}", every occurrence past and future`
    : found.kind === "detached" ? `"${t}" on ${date}, which was edited on its own (the rest of the series stays)`
    : `"${t}" on ${date}`;
  return { found: { sitting: found.sitting, kind: found.kind }, date, scope, effect };
}

/** Delete, then read the date back until the meal is gone from it. */
export async function commitDeleteMeal(input: unknown): Promise<{ deleted: true; id: string; scope: DeletePlan["scope"] }> {
  const plan = await planDeleteMeal(input);
  const id = plan.found.sitting.id;
  try {
    await deleteMealSitting(plan.found.sitting, plan.date, plan.scope ?? "one", true);
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, "the meals"), "the meals", async () => {
      const gone = await readBackUntil(() => listMealSittingsOn(plan.date), (list) => !list.some((s) => s.id === id));
      return gone.ok ? { deleted: true as const, id, scope: plan.scope } : undefined;
    });
  }
  const back = await afterWrite(id, "the meals", () => readBackUntil(() => listMealSittingsOn(plan.date), (list) => !list.some((s) => s.id === id)));
  if (!back.ok) throw writeError("not_confirmed", "Skylight accepted the delete but the meal still shows on reading it back. Read the meals before trying again.", { eventId: id });
  return { deleted: true, id, scope: plan.scope };
}
