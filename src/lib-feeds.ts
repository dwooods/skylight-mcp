/**
 * Subscribed calendar feeds for the library entry (experimental): add, remove, and choose whose they are.
 *
 * This is the one place an importer hands the library an address. A feed address works like a password,
 * so it goes to exactly one place, the body of Skylight's add call on the pinned host, and nowhere else:
 * no return value, no error message, no log line. The address is compared with Skylight's stored copy
 * inside the library (to find the new calendar and to spot a feed already synced), and that copy is never
 * returned either. Skylight fetches the feed itself; nothing here contacts the feed's host.
 *
 * Same contract as the other library writes (src/lib-writes.ts): a preview and a commit with identical
 * arguments that run one plan against fresh reads, a read-back after the write, and SkylightWriteError
 * with a stable `code` in the library's own words. Skylight's response text is never passed through.
 */

import { getSourceCalendars } from "./api/endpoints/calendar.js";
import { getCategories } from "./api/endpoints/categories.js";
import { addCalendarFeed, checkFeedUrl, readBackUntil, removeSourceCalendar, setSourceCalendarCategories } from "./api/endpoints/source-calendars.js";
import type { CategoryResource, SourceCalendarResource } from "./api/types.js";
import { redactFeedUrl } from "./utils/redact.js";
import { afterWrite, asRead, mapWriteFailure, settleUnknown, sourceLabels, writeError, type SkylightWriteError } from "./lib-writes.js";

/** A subscribed feed as the library shows it. Never its address: `host` is the scheme and host only. */
export interface FeedDto {
  /** The synced calendar's id, as in `calendar.sources()`. */
  id: string;
  /** The calendar's name in Skylight (Skylight reads it from the feed when it is added). */
  name: string;
  /** Scheme and host, for example "https://calendar.example.com". */
  host: string;
  /** Names of the profiles the feed is linked to, as `profiles.list()` labels them. */
  people: string[];
}

export interface AddFeedOptions {
  /** Profile names from `profiles.list()`, matched exactly (case-insensitive). Omitted or empty: no one, the feed shows under its own label only. */
  people?: string[];
}

export interface AddFeedPreview {
  action: "addFeed";
  /** Scheme and host of the address given. */
  host: string;
  /** The profiles that would be linked, as `profiles.list()` labels them. */
  people: string[];
  /**
   * True when this link is already synced, in this form or another (webcal://, webcals://, https:// or http://
   * with the same rest): `addFeed` would add nothing and return the existing feed.
   */
  alreadySynced: boolean;
  /**
   * The feed already synced, when `alreadySynced` is true (its id, name, host and people as they are now);
   * null otherwise. `host` is the stored link's scheme and host, which may be another scheme form than the one given.
   */
  existing: FeedDto | null;
}

/**
 * What `addFeed` did. `added`: the feed is new, its people are linked, and it reads back as shown.
 * `already_synced`: Skylight already had this link, in this form or another scheme's (webcal://, https://, ...); nothing was added and its people were left
 * as they were (use `setFeedPeople` to change them). `id`, `name` are null only when Skylight said
 * "already synced" but the library could not find which calendar it meant.
 */
export interface AddFeedResult {
  status: "added" | "already_synced";
  id: string | null;
  name: string | null;
  host: string;
  people: string[];
}

export interface RemoveFeedPreview {
  action: "removeFeed";
  feed: FeedDto;
  effect: string;
}

export interface SetFeedPeoplePreview {
  action: "setFeedPeople";
  feed: FeedDto;
  /** The profiles linked after the change. The feed's own label is kept. */
  people: string[];
  /** False when the feed is already linked to exactly these people: the commit then writes nothing. */
  changes: boolean;
}

const ID = /^\d+$/;
const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+/;

// ---------------------------------------------------------------------------
// Reading: feeds and people, projected without the address.

const isFeed = (cal: SourceCalendarResource): boolean => (cal.attributes as Record<string, unknown>).kind === "webcal";

/** The address Skylight stored for a feed. Compared inside the library only; never returned. */
function storedAddress(cal: SourceCalendarResource): string | null {
  const v = (cal.attributes as Record<string, unknown>).source_id;
  return typeof v === "string" ? v.trim() : null;
}

const SAME_FEED_SCHEMES = /^(?:https?|webcals?):\/\//i;

/**
 * One key for every form of the same link: webcal://, webcals://, https:// and http:// differ only in how a
 * calendar app opens them, so the scheme is dropped and the host lowercased; the rest (path, query, any
 * credentials) is compared exactly. Skylight itself matches on the exact text (verified live 2026-11-03: the
 * webcal:// copy of an https:// feed became a second calendar), so the library does this matching. The key
 * holds the secret and is compared in memory only: never returned, logged or stored.
 */
export function sameFeedKey(address: string): string | null {
  const trimmed = address.trim();
  if (!SAME_FEED_SCHEMES.test(trimmed)) return null;
  const rest = trimmed.replace(SAME_FEED_SCHEMES, "");
  const cut = rest.search(/[/?#]/);
  return cut === -1 ? rest.toLowerCase() : rest.slice(0, cut).toLowerCase() + rest.slice(cut);
}

function sameFeed(cal: SourceCalendarResource, key: string): boolean {
  const stored = storedAddress(cal);
  return isFeed(cal) && stored !== null && sameFeedKey(stored) === key;
}

/** Scheme and host of an address, the same form `SourceDto.host` uses. */
export function feedHost(address: string): string | null {
  const m = /^([a-z]+:\/\/[^/]+)/i.exec(redactFeedUrl(address));
  return m ? m[1]! : null;
}

/** A profile's name as it leaves the library: an email-shaped name is replaced, exactly as in `profiles.list()`. */
function profileName(c: CategoryResource): string | null {
  const label = typeof c.attributes.label === "string" ? c.attributes.label.trim() : "";
  if (!label) return null;
  return EMAIL.test(label) ? "Calendar" : label;
}

function linkedIds(cal: SourceCalendarResource): string[] | null {
  const data = cal.relationships?.categories?.data;
  return Array.isArray(data) ? data.map((c) => String(c.id)) : null;
}

/** Names of the profiles a calendar is linked to, in the calendar's order. Labels are left out. */
export function linkedPeople(cal: SourceCalendarResource, categories: CategoryResource[]): string[] {
  const byId = new Map(categories.map((c) => [String(c.id), c]));
  const names: string[] = [];
  for (const id of linkedIds(cal) ?? []) {
    const c = byId.get(id);
    if (c?.attributes.linked_to_profile !== true) continue;
    const name = profileName(c);
    if (name) names.push(name);
  }
  return names;
}

function toFeed(cal: SourceCalendarResource, categories: CategoryResource[], labelsAsIs: boolean): FeedDto {
  const address = storedAddress(cal);
  return {
    id: String(cal.id),
    name: sourceLabels([cal], labelsAsIs).get(String(cal.id)) ?? "Calendar",
    host: (address && feedHost(address)) ?? "feed",
    people: linkedPeople(cal, categories),
  };
}

/** Profile names to profile ids. Exact, case-insensitive; unknown or ambiguous is refused, never guessed. */
function resolvePeople(names: string[], categories: CategoryResource[]): { ids: string[]; names: string[] } {
  const profiles = categories.filter((c) => c.attributes.linked_to_profile === true);
  const ids: string[] = [];
  const out: string[] = [];
  const unknown: string[] = [];
  const ambiguous: string[] = [];
  for (const raw of names) {
    const wanted = raw.trim().toLowerCase();
    const hits = profiles.filter((c) => profileName(c)?.toLowerCase() === wanted);
    if (hits.length === 0) unknown.push(raw.trim());
    else if (hits.length > 1) ambiguous.push(raw.trim());
    else if (!ids.includes(String(hits[0]!.id))) {
      ids.push(String(hits[0]!.id));
      out.push(profileName(hits[0]!)!);
    }
  }
  if (unknown.length) throw writeError("unknown_profile", `No profile called ${unknown.map((n) => `"${n}"`).join(", ")}. Use names from profiles.list().`);
  if (ambiguous.length) throw writeError("unknown_profile", `${ambiguous.map((n) => `"${n}"`).join(", ")} matches more than one profile. Rename one in Skylight.`);
  return { ids, names: out };
}

function peopleList(value: unknown, required: boolean): string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v.trim() !== "" && v.length <= 100)) {
    throw writeError("bad_input", "people must be a list of profile names from profiles.list().");
  }
  if (required && value.length === 0) {
    throw writeError("bad_input", "people cannot be empty: a feed stays linked to at least one profile here. To stop syncing it, remove the feed.");
  }
  return value as string[];
}

function feedId(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) throw writeError("bad_input", "id must be a synced calendar's id (digits), from calendar.sources().");
  return value;
}

async function findFeed(id: string): Promise<{ cal: SourceCalendarResource; categories: CategoryResource[] }> {
  const [cals, categories] = await Promise.all([getSourceCalendars(), getCategories(false)]);
  const cal = cals.find((c) => String(c.id) === id);
  if (!cal) throw writeError("not_found", "No synced calendar has that id. Read calendar.sources() again.");
  if (!isFeed(cal)) throw writeError("not_a_feed", "That is an account calendar (Google or similar), not a subscribed feed. It can only be changed in the Skylight app.");
  return { cal, categories };
}

// ---------------------------------------------------------------------------
// Add

interface AddPlan {
  preview: AddFeedPreview;
  /** Kept inside the library: the plan object itself is never returned. */
  address: string;
  /** The scheme-free form of the address, for matching (see sameFeedKey). Never returned. */
  key: string;
  peopleIds: string[];
  existing: SourceCalendarResource | null;
  before: Set<string>;
  categories: CategoryResource[];
}

const ADD_KEYS = new Set(["people"]);

/** The one check behind previewAddFeed and addFeed. It only reads; nothing is sent to Skylight's add call. */
export function planAddFeed(address: unknown, options: unknown, labelsAsIs: boolean): Promise<AddPlan> {
  return asRead(async () => {
    if (typeof address !== "string") throw writeError("invalid_feed_address", "The address must be text.", { addressReason: "not_text" });
    const check = checkFeedUrl(address);
    // checkFeedUrl's reasons are fixed sentences: none of them repeats the address.
    if (!check.ok) throw writeError("invalid_feed_address", check.reason, { addressReason: check.code });
    if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
      throw writeError("bad_input", "The second argument must be { people }.");
    }
    const opts = (options ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(opts)) if (!ADD_KEYS.has(key)) throw writeError("bad_input", `Unknown option "${key}".`);
    const names = peopleList(opts.people, false);
    const [cals, categories] = await Promise.all([getSourceCalendars(), getCategories(false)]);
    const people = names.length ? resolvePeople(names, categories) : { ids: [], names: [] };
    // Skylight matches an existing feed on the exact text only, so the library matches every scheme form itself
    // (David, 2026-12-04): a webcal:// link whose https:// form is synced is the same feed, not a new one.
    const key = sameFeedKey(check.url);
    if (key === null) throw writeError("invalid_feed_address", "That is not a valid web address.", { addressReason: "not_a_url" });
    const existing = cals.find((c) => sameFeed(c, key)) ?? null;
    const host = feedHost(check.url);
    if (!host) throw writeError("invalid_feed_address", "That is not a valid web address.", { addressReason: "not_a_url" });
    return {
      preview: {
        action: "addFeed",
        host,
        people: people.names,
        alreadySynced: existing !== null,
        existing: existing ? toFeed(existing, categories, labelsAsIs) : null,
      },
      address: check.url,
      key,
      peopleIds: people.ids,
      existing,
      before: new Set(cals.map((c) => String(c.id))),
      categories,
    };
  });
}

/** The calendar Skylight created for this add: new since the plan, a feed, with this address. */
function pickNew(plan: AddPlan, list: SourceCalendarResource[]): SourceCalendarResource | undefined {
  return list.find((c) => !plan.before.has(String(c.id)) && sameFeed(c, plan.key));
}

function alreadySynced(plan: AddPlan, cal: SourceCalendarResource | null, labelsAsIs: boolean): AddFeedResult {
  if (!cal) return { status: "already_synced", id: null, name: null, host: plan.preview.host, people: [] };
  return { status: "already_synced", ...toFeed(cal, plan.categories, labelsAsIs) };
}

/**
 * Every feed write's errors that carry a record id carry it as `feedId` too (Mantel, 2026-12-04): the id is
 * the synced calendar's, and `eventId` is kept for importers that already read it.
 */
async function tagFeedId<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const e = error as SkylightWriteError | null;
    if (e?.name === "SkylightWriteError" && e.eventId !== undefined) e.feedId = e.eventId;
    throw error;
  }
}

export function commitAddFeed(address: unknown, options: unknown, labelsAsIs: boolean): Promise<AddFeedResult> {
  return tagFeedId(() => addFeedOnce(address, options, labelsAsIs));
}

async function addFeedOnce(address: unknown, options: unknown, labelsAsIs: boolean): Promise<AddFeedResult> {
  const plan = await planAddFeed(address, options, labelsAsIs);
  if (plan.existing) return alreadySynced(plan, plan.existing, labelsAsIs);

  try {
    const result = await addCalendarFeed(plan.address);
    if (result.status === "already_synced") {
      // Skylight says it has it, though the plan did not see it (a list that lagged, or a match Skylight
      // makes that the exact string does not). Leave its people alone.
      const list = await getSourceCalendars().catch(() => [] as SourceCalendarResource[]);
      return alreadySynced(plan, list.find((c) => sameFeed(c, plan.key)) ?? null, labelsAsIs);
    }
  } catch (error) {
    const e = error as { statusCode?: number; message?: string } | null;
    if (e?.statusCode === 422 && /not a calendar url/i.test(String(e.message))) {
      throw writeError("feed_rejected", "Skylight could not read that address as a calendar. Check the link (a calendar's public or subscription address, pasted once). Nothing was added.", { status: 422 });
    }
    const landed = await settleUnknown(mapWriteFailure(error, "calendar.sources()"), "calendar.sources()", async () => {
      const back = await readBackUntil(getSourceCalendars, (list) => pickNew(plan, list) !== undefined);
      return back.ok ? pickNew(plan, back.value) : undefined;
    });
    return linkAndReport(plan, landed, labelsAsIs);
  }
  // Skylight's answer names its own account record, not the synced calendar, so the new calendar is found
  // in the list: new since the plan, a feed, with this exact address.
  let found: SourceCalendarResource | undefined;
  try {
    found = pickNew(plan, (await readBackUntil(getSourceCalendars, (list) => pickNew(plan, list) !== undefined)).value);
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "AuthenticationError" || name === "CredentialSaveError") throw error;
    found = undefined;
  }
  if (!found) {
    throw writeError("not_confirmed", "Skylight accepted the feed, but it does not show in the synced calendars yet. Read calendar.sources() before trying again.");
  }
  return linkAndReport(plan, found, labelsAsIs);
}

/** Link the chosen people (keeping the label Skylight made for the feed), read back, and report. */
async function linkAndReport(plan: AddPlan, cal: SourceCalendarResource, labelsAsIs: boolean): Promise<AddFeedResult> {
  const id = String(cal.id);
  if (plan.peopleIds.length === 0) return { status: "added", ...toFeed(cal, plan.categories, labelsAsIs) };
  const notLinked = `The feed was added (id ${id}), but linking its people was not confirmed. Read calendar.sources(), then use setFeedPeople.`;
  const current = linkedIds(cal);
  if (current === null) throw writeError("not_confirmed", notLinked, { eventId: id });
  const wanted = [...new Set([...current, ...plan.peopleIds])];
  try {
    await setSourceCalendarCategories(id, wanted);
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "AuthenticationError" || name === "CredentialSaveError") throw error;
    throw writeError("not_confirmed", notLinked, { eventId: id });
  }
  const linked = await readLinks(id, wanted).catch(() => undefined);
  if (!linked) throw writeError("not_confirmed", notLinked, { eventId: id });
  return { status: "added", ...toFeed(linked, plan.categories, labelsAsIs) };
}

/** Read the list until the calendar is linked to exactly `wanted`; undefined if it never shows that. */
async function readLinks(id: string, wanted: string[]): Promise<SourceCalendarResource | undefined> {
  const matches = (list: SourceCalendarResource[]): boolean => {
    const got = linkedIds(list.find((c) => String(c.id) === id) ?? ({} as SourceCalendarResource)) ?? [];
    return got.length === wanted.length && wanted.every((c) => got.includes(c));
  };
  const back = await readBackUntil(getSourceCalendars, matches);
  return back.ok ? back.value.find((c) => String(c.id) === id) : undefined;
}

// ---------------------------------------------------------------------------
// Remove

interface RemovePlan {
  preview: RemoveFeedPreview;
  id: string;
}

export function planRemoveFeed(idInput: unknown, labelsAsIs: boolean): Promise<RemovePlan> {
  return asRead(async () => {
    const id = feedId(idInput);
    const { cal, categories } = await findFeed(id);
    if ((cal.attributes as Record<string, unknown>).default_for_new_events === true) {
      throw writeError("unsupported", "That calendar is where new events are saved. Change the default in the Skylight app first.");
    }
    const feed = toFeed(cal, categories, labelsAsIs);
    return {
      id,
      preview: {
        action: "removeFeed",
        feed,
        effect: `Stops syncing "${feed.name}" (${feed.host}). Its events disappear from the family calendar and the wall until the feed is added again. The feed itself is not changed.`,
      },
    };
  });
}

export function commitRemoveFeed(idInput: unknown, labelsAsIs: boolean): Promise<{ removed: true; id: string }> {
  return tagFeedId(() => removeFeedOnce(idInput, labelsAsIs));
}

async function removeFeedOnce(idInput: unknown, labelsAsIs: boolean): Promise<{ removed: true; id: string }> {
  const plan = await planRemoveFeed(idInput, labelsAsIs);
  const gone = (list: SourceCalendarResource[]): boolean => !list.some((c) => String(c.id) === plan.id);
  try {
    await removeSourceCalendar(plan.id);
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, "calendar.sources()"), "calendar.sources()", async () => {
      const back = await readBackUntil(getSourceCalendars, gone);
      return back.ok ? { removed: true as const, id: plan.id } : undefined;
    });
  }
  const back = await afterWrite(plan.id, "calendar.sources()", () => readBackUntil(getSourceCalendars, gone));
  if (!back.ok) throw writeError("not_confirmed", "Skylight accepted the remove, but the feed still shows on reading it back. Read calendar.sources() before trying again.", { eventId: plan.id });
  return { removed: true, id: plan.id };
}

// ---------------------------------------------------------------------------
// People

interface PeoplePlan {
  preview: SetFeedPeoplePreview;
  id: string;
  wanted: string[];
}

export function planSetFeedPeople(idInput: unknown, peopleInput: unknown, labelsAsIs: boolean): Promise<PeoplePlan> {
  return asRead(async () => {
    const id = feedId(idInput);
    const names = peopleList(peopleInput, true);
    const { cal, categories } = await findFeed(id);
    const current = linkedIds(cal);
    if (current === null) throw writeError("unsupported", "Skylight did not say who this feed is linked to, so nothing can be changed safely.");
    const people = resolvePeople(names, categories);
    const isProfile = new Set(categories.filter((c) => c.attributes.linked_to_profile === true).map((c) => String(c.id)));
    // Skylight replaces the whole set, so the feed's own label (and anything else that is not a profile) is sent back as it is.
    const wanted = [...current.filter((c) => !isProfile.has(c)), ...people.ids];
    const changes = !(wanted.length === current.length && wanted.every((c) => current.includes(c)));
    return { id, wanted, preview: { action: "setFeedPeople", feed: toFeed(cal, categories, labelsAsIs), people: people.names, changes } };
  });
}

export function commitSetFeedPeople(idInput: unknown, peopleInput: unknown, labelsAsIs: boolean): Promise<FeedDto> {
  return tagFeedId(() => setFeedPeopleOnce(idInput, peopleInput, labelsAsIs));
}

async function setFeedPeopleOnce(idInput: unknown, peopleInput: unknown, labelsAsIs: boolean): Promise<FeedDto> {
  const plan = await planSetFeedPeople(idInput, peopleInput, labelsAsIs);
  if (!plan.preview.changes) return plan.preview.feed;
  try {
    await setSourceCalendarCategories(plan.id, plan.wanted);
  } catch (error) {
    return settleUnknown(mapWriteFailure(error, "calendar.sources()"), "calendar.sources()", async () => {
      const cal = await readLinks(plan.id, plan.wanted);
      return cal ? toFeed(cal, await getCategories(), labelsAsIs) : undefined;
    });
  }
  const cal = await afterWrite(plan.id, "calendar.sources()", () => readLinks(plan.id, plan.wanted));
  if (!cal) throw writeError("not_confirmed", "Skylight accepted the change, but the feed does not show those people on reading it back. Read calendar.sources() before trying again.", { eventId: plan.id });
  return afterWrite(plan.id, "calendar.sources()", async () => toFeed(cal, await getCategories(), labelsAsIs));
}
