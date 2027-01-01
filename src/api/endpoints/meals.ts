import { getClient } from "../client.js";
import { cachedLookup } from "../lookup-cache.js";
import { addDays } from "../../utils/schedule.js";
import type { ListItemResource } from "../types.js";

// Meal types
export interface MealCategoryResource {
  type: "meal_category";
  id: string;
  attributes: {
    /** Skylight calls the display name `label`; older code assumed `name`. */
    label?: string;
    name?: string;
    color?: string;
    position?: number;
    [key: string]: unknown;
  };
}

/** Display name of a meal category, whichever field the API used. */
export function mealCategoryName(category: MealCategoryResource): string {
  return category.attributes.label ?? category.attributes.name ?? "Unnamed";
}

export interface MealRecipeResource {
  type: "meal_recipe";
  id: string;
  attributes: {
    summary?: string;
    description?: string | null;
    [key: string]: unknown;
  };
  relationships?: {
    meal_category?: {
      data: { type: string; id: string } | null;
    };
  };
}

export interface MealSittingResource {
  type: "meal_sitting";
  id: string;
  attributes: {
    /** Free-text meal name, e.g. "Thai green curry". May be empty when a recipe is linked. */
    summary?: string | null;
    /** Dates (YYYY-MM-DD) this sitting appears on. */
    instances?: string[];
    date?: string;
    meal_time?: string;
    [key: string]: unknown;
  };
  relationships?: {
    meal_recipe?: {
      data: { type: string; id: string } | null;
    };
    meal_category?: {
      data: { type: string; id: string } | null;
    };
    /** Who the meal is for (Skylight's "Assign Meals to Profiles", 2026-11-12). Empty or absent: unassigned. */
    profiles?: {
      data: Array<{ type: string; id: string }>;
    };
  };
}

interface MealCategoriesResponse {
  data: MealCategoryResource[];
}

interface MealRecipesResponse {
  data: MealRecipeResource[];
  included?: MealCategoryResource[];
}

interface MealRecipeResponse {
  data: MealRecipeResource;
  included?: MealCategoryResource[];
}

interface MealSittingsResponse {
  data: MealSittingResource[];
  included?: Array<{ id: string; type: string; attributes?: Record<string, unknown> }>;
}

/**
 * Get meal categories (Breakfast, Lunch, Dinner, etc.)
 */
export async function getMealCategories(): Promise<MealCategoryResource[]> {
  return cachedLookup(
    "meal-categories",
    async () => (await getClient().get<MealCategoriesResponse>("/api/frames/{frameId}/meals/categories")).data
  );
}

export interface GetRecipesOptions {
  include?: string;
}

/**
 * Get all recipes
 */
export async function getRecipes(options: GetRecipesOptions = {}): Promise<MealRecipeResource[]> {
  const client = getClient();
  const response = await client.get<MealRecipesResponse>(
    "/api/frames/{frameId}/meals/recipes",
    { include: options.include ?? "meal_category" }
  );
  return response.data;
}

/**
 * Get a specific recipe
 */
export async function getRecipe(recipeId: string): Promise<MealRecipeResource> {
  const client = getClient();
  const response = await client.get<MealRecipeResponse>(
    recipePath(recipeId),
    { include: "meal_category" }
  );
  return response.data;
}

/** Recipe ids are numeric. Checked before one reaches a URL path. */
function recipePath(id: string): string {
  if (!/^\d{1,12}$/.test(id)) throw new Error("Recipe ID must be numeric (see get_recipes).");
  return `/api/frames/{frameId}/meals/recipes/${id}`;
}

/** The app's recipe form, sent whole by both the add and the edit (captured 2026-12-22). */
export interface RecipeForm {
  summary: string;
  description?: string;
  mealCategoryId: string;
}

const recipeBody = (summary: string, description: string, mealCategoryId: string | null) => ({ meal_category_id: mealCategoryId, summary, description });

/** Save a recipe. */
export async function createRecipe(form: RecipeForm): Promise<MealRecipeResource> {
  const response = await getClient().request<MealRecipeResponse>("/api/frames/{frameId}/meals/recipes", {
    method: "POST",
    params: { include: "meal_category" },
    body: recipeBody(form.summary, form.description ?? "", form.mealCategoryId),
  });
  return response.data;
}

/** Change a recipe. The app sends all three fields, so those not being changed come from `current`. */
export async function updateRecipe(current: MealRecipeResource, changes: Partial<RecipeForm>): Promise<MealRecipeResource> {
  const a = current.attributes;
  const response = await getClient().request<MealRecipeResponse>(recipePath(current.id), {
    method: "PATCH",
    params: { include: "meal_category" },
    body: recipeBody(changes.summary ?? a.summary ?? "", changes.description ?? a.description ?? "", changes.mealCategoryId ?? current.relationships?.meal_category?.data?.id ?? null),
  });
  return response.data;
}

/**
 * Delete a recipe. The app's "This recipe" choice sends an empty `apply_to_sittings` (captured 2026-12-22);
 * "This recipe and planned meals" sends "true" (captured 2027-01-01). Resolves with the ids of the meals that
 * went with it, as Skylight lists them.
 */
export async function deleteRecipe(recipeId: string, withPlannedMeals = false): Promise<string[]> {
  const res = await getClient().request<{ meta?: { deleted_sitting_ids?: Array<string | number> } }>(recipePath(recipeId), {
    method: "DELETE",
    params: { apply_to_sittings: withPlannedMeals ? "true" : "" },
  });
  return (res.meta?.deleted_sitting_ids ?? []).map(String);
}

export interface PlannedMeal {
  id: string;
  /** The days it is planned on, within the window read. */
  dates: string[];
}

/** The window `plannedFrom` looks at, in days before and after today. */
export const PLANNED_WINDOW = { before: 31, after: 180 };

/** Meals planned from a recipe, from a month back to half a year ahead. Ones outside that are not seen. */
export async function plannedFrom(recipeId: string, today: string): Promise<PlannedMeal[]> {
  const from = addDays(today, -PLANNED_WINDOW.before);
  const to = addDays(today, PLANNED_WINDOW.after);
  const { sittings } = await getMealSittingsWithProfiles({ dateMin: from, dateMax: addDays(to, 1) });
  return sittings
    .filter((s) => String(s.relationships?.meal_recipe?.data?.id ?? "") === recipeId)
    .map((s) => ({ id: String(s.id), dates: (s.attributes.instances ?? (s.attributes.date ? [s.attributes.date] : [])).filter((d) => d >= from && d <= to).sort() }));
}

/** How planned meals are named before they are deleted with their recipe: up to ten days, then a count. */
export function plannedText(meals: PlannedMeal[]): string {
  const days = [...new Set(meals.flatMap((m) => m.dates))].sort();
  const outside = "Planned meals more than a month back or half a year ahead were not looked up, and may go too.";
  if (days.length === 0) return `No planned meal from it was found. ${outside}`;
  return `The meals planned from it go too: ${days.slice(0, 10).join(", ")}${days.length > 10 ? ` and ${days.length - 10} more days` : ""}. ${outside}`;
}

/** How long to wait for Skylight to read a recipe's ingredients. It took about a second when captured. */
export const groceryDraftPolicy = { checks: 20, delayMs: 1000, emptyChecks: 3, retryDelayMs: 3000 };
/** The statuses seen once Skylight has finished reading. Any other one, known or not, means keep waiting. */
const DRAFT_READY = new Set(["ready_for_draft_review", "partially_approved", "approved", "no_results"]);

/**
 * The grocery items Skylight read from a recipe's text. They wait as drafts: a list does not show them
 * until they are approved, and one never approved stays out of sight (both seen 2026-12-22).
 */
export interface GroceryDraft {
  id: string;
  /** Seen: `processing`, `ready_for_draft_review`, `partially_approved`, `approved`, and `no_results`, final, when it found no ingredients.
   * Also seen, twice, for a recipe that had some; the cause is not known (see draftGroceries). */
  status: string | null;
  /** False while Skylight is still working on it; `items` is empty then. */
  ready: boolean;
  /** The list they go to: the household's grocery list. */
  listId: string | null;
  items: ListItemResource[];
}

const INTENTS = "/api/frames/{frameId}/auto_creation_intents";
function draftPath(id: string): string {
  if (!/^\d{1,12}$/.test(id)) throw new Error("Draft ID must be numeric (see add_recipe_to_grocery_list).");
  return `${INTENTS}/${id}`;
}

/** Ask Skylight to read a recipe's ingredients, as the app's Add to Grocery List does. Resolves with the draft's id. */
export async function startGroceryDraft(recipeId: string): Promise<string> {
  const response = await getClient().post<{ meta?: { auto_creation_intent_id?: string | number } }>(`${recipePath(recipeId)}/add_to_grocery_list`, { draft: true });
  const id = response?.meta?.auto_creation_intent_id;
  if (id === undefined || id === null) throw new Error("Skylight accepted the request but named no draft. Nothing is on the grocery list.");
  return String(id);
}

/**
 * Read a draft, waiting while Skylight is still working on it. The items are read only once it has finished.
 * A finished draft with no items is read a few times more, in case the items lag the status.
 */
export async function readGroceryDraft(draftId: string): Promise<GroceryDraft> {
  type Intent = { data?: { attributes?: { status?: string }; relationships?: { list?: { data?: { id: string | number } | null } } } };
  const path = draftPath(draftId);
  const pause = () => new Promise((resolve) => setTimeout(resolve, groceryDraftPolicy.delayMs));
  const isReady = (i: Intent) => DRAFT_READY.has(i.data?.attributes?.status ?? "");
  let intent = await getClient().get<Intent>(path);
  for (let i = 1; i < groceryDraftPolicy.checks && !isReady(intent); i++) {
    await pause();
    intent = await getClient().get<Intent>(path);
  }
  const status = intent.data?.attributes?.status ?? null;
  const ready = isReady(intent);
  const listId = intent.data?.relationships?.list?.data?.id;
  const readItems = async () => (await getClient().get<{ data?: ListItemResource[] }>(`${path}/created_list_items`)).data ?? [];
  const hasItems = ready && status !== "no_results";
  let items = hasItems ? await readItems() : [];
  for (let i = 1; i < groceryDraftPolicy.emptyChecks && hasItems && items.length === 0; i++) {
    await pause();
    items = await readItems();
  }
  return { id: draftId, status, ready, listId: listId === undefined || listId === null ? null : String(listId), items };
}

/**
 * Draft a recipe's groceries and read what was picked. "Nothing found" is asked once more: on 2026-12-22 Skylight
 * said so twice for a recipe with ingredients, and 15 of 15 repeats of the same steps then found them.
 */
export async function draftGroceries(recipeId: string, start = startGroceryDraft): Promise<GroceryDraft> {
  const draft = await readGroceryDraft(await start(recipeId));
  if (draft.status !== "no_results") return draft;
  await new Promise((resolve) => setTimeout(resolve, groceryDraftPolicy.retryDelayMs));
  return readGroceryDraft(await start(recipeId));
}

/** The drafted items not on the list yet. */
export const waitingItems = (draft: GroceryDraft): ListItemResource[] => draft.items.filter((i) => i.attributes.draft === true);

/** Put drafted items on the list. Skylight refuses the whole request when one of them is on it already. */
export async function approveGroceryDraft(draftId: string, itemIds: string[]): Promise<ListItemResource[]> {
  if (itemIds.length === 0) throw new Error("No items to add.");
  return (await getClient().post<{ data?: ListItemResource[] }>(`${draftPath(draftId)}/created_list_items/bulk_approve`, { ids: itemIds })).data ?? [];
}

export interface GetMealSittingsOptions {
  dateMin?: string;
  dateMax?: string;
}

/**
 * Get meal sittings (scheduled meals)
 */
export async function getMealSittings(
  options: GetMealSittingsOptions = {}
): Promise<MealSittingResource[]> {
  const client = getClient();
  const params: Record<string, string | undefined> = {};
  if (options.dateMin) params.date_min = options.dateMin;
  if (options.dateMax) params.date_max = options.dateMax;

  const response = await client.get<MealSittingsResponse>(
    "/api/frames/{frameId}/meals/sittings",
    params
  );
  return response.data;
}

/**
 * Meals for a range, with who each one is for. Reads under the API version the
 * Skylight apps send and asks for `include=profiles`, which is how the app reads
 * them (captured 2026-11-12). `getMealSittings` above is left as it was, because
 * the library entry reads through it and its output is a public contract.
 */
export async function getMealSittingsWithProfiles(
  options: GetMealSittingsOptions = {}
): Promise<{ sittings: MealSittingResource[]; profileLabels: Map<string, string> }> {
  const params: Record<string, string> = { include: "meal_category,meal_recipe,profiles" };
  if (options.dateMin) params.date_min = options.dateMin;
  if (options.dateMax) params.date_max = options.dateMax;
  const response = await getClient().request<MealSittingsResponse>("/api/frames/{frameId}/meals/sittings", {
    method: "GET",
    params,
    apiVersion: MEAL_EDIT_API_VERSION,
  });
  const profileLabels = new Map<string, string>();
  for (const inc of response.included ?? []) {
    const label = inc.attributes?.label;
    if (inc.type === "category" && typeof label === "string" && label.trim()) profileLabels.set(inc.id, label.trim());
  }
  return { sittings: response.data, profileLabels };
}

/** Names of the profiles a meal is assigned to; empty when it is unassigned. An id with no label reads "someone". */
export function mealProfileNames(sitting: MealSittingResource, profileLabels: Map<string, string>): string[] {
  const ids = sitting.relationships?.profiles?.data ?? [];
  return ids.map((p) => profileLabels.get(p.id) ?? "someone");
}

export interface CreateMealSittingOptions {
  date: string;
  mealCategoryId: string;
  /** Free-text meal name. Either this or recipeId should be given. */
  summary?: string;
  recipeId?: string;
  /** Repeat weekly on the weekday of `date` (the shape captured first, 2026-11-01). */
  repeat?: "weekly";
  /**
   * A rule built by utils/meal-repeat.ts from the Plan Meal form's options (captured 2026-11-20).
   * Takes precedence over `repeat`.
   */
  rrule?: string;
  /** Profile (category) ids the meal is for. Empty or missing: unassigned. Sends the app's whole form under MEAL_EDIT_API_VERSION. */
  profileIds?: string[];
  /** The "Instructions or ingredients" text. Sends the app's whole form under MEAL_EDIT_API_VERSION. */
  description?: string;
  /** The meal's note. Sends the app's whole form under MEAL_EDIT_API_VERSION. */
  note?: string;
}

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

/** Weekday code (SU..SA) of a YYYY-MM-DD date, independent of time zone. */
export function weekdayCode(date: string): string {
  assertIsoDate(date);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAY_CODES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

/** The rule the web app sends for "repeats every 1 week on <weekday>". */
export function weeklyRrule(date: string): string {
  return `FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=${weekdayCode(date)}`;
}

/**
 * Create a meal sitting (schedule a meal)
 */
export async function createMealSitting(
  options: CreateMealSittingOptions
): Promise<MealSittingResource> {
  const client = getClient();
  const body: Record<string, unknown> = {
    date: options.date,
    meal_category_id: options.mealCategoryId,
  };
  if (options.summary) {
    body.summary = options.summary;
  }
  if (options.recipeId) {
    body.meal_recipe_id = options.recipeId;
  }

  const profileIds = [...new Set(options.profileIds ?? [])];
  const rrule = options.rrule ?? (options.repeat === "weekly" ? weeklyRrule(options.date) : null);
  if (rrule || profileIds.length > 0 || options.description || options.note) {
    // A repeating or assigned create sends the web app's whole form (repeat captured 2026-11-01,
    // assignment 2026-11-12 under API version 2026-10-15). Not verified live from this code path.
    for (const id of profileIds) if (!/^\d{1,12}$/.test(id)) throw new Error("Profile IDs must be numeric.");
    const form = {
      date: options.date,
      summary: options.summary ?? "",
      description: options.description ?? "",
      note: options.note ?? "",
      meal_category_id: options.mealCategoryId,
      meal_recipe_id: options.recipeId ?? null,
      profile_ids: profileIds,
      rrule,
      add_to_grocery_list: false,
      saveToRecipeBox: false,
    };
    const created = await client.request<{ data: MealSittingResource | MealSittingResource[] }>(
      "/api/frames/{frameId}/meals/sittings",
      {
        method: "POST",
        body: form,
        apiVersion: MEAL_EDIT_API_VERSION,
        ...(profileIds.length > 0 ? { params: { include: "meal_category,meal_recipe,profiles" } } : {}),
      }
    );
    const first = Array.isArray(created.data) ? created.data[0] : created.data;
    if (!first) throw new Error("Skylight returned an empty response when creating the meal");
    return first;
  }

  // The API answers a create with a list envelope (one element), unlike GET by id.
  const response = await client.post<{ data: MealSittingResource | MealSittingResource[] }>(
    "/api/frames/{frameId}/meals/sittings",
    body
  );
  const data = Array.isArray(response.data) ? response.data[0] : response.data;
  if (!data) throw new Error("Skylight returned an empty response when creating the meal sitting");
  return data;
}

/**
 * Editing and deleting a sitting use the API version the web app sends; the
 * captures behind them were made with it. Create and list keep the repo default.
 */
export const MEAL_EDIT_API_VERSION = "2026-10-15";

/** Sitting ids are numeric. Validate before one ever reaches a URL path. */
export function assertSittingId(id: string): string {
  if (!/^\d{1,12}$/.test(id)) throw new Error("Sitting ID must be numeric (see get_meal_sittings).");
  return id;
}

/** A real calendar date as YYYY-MM-DD, validated before it reaches a URL path. */
export function assertIsoDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const valid = m && new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toISOString().slice(0, 10) === date;
  if (!valid) throw new Error("Date must be a real calendar date in YYYY-MM-DD form.");
  return date;
}

interface SittingEnvelope {
  data?: MealSittingResource[];
  meta?: { deleted_sitting_ids?: Array<string | number> };
}

function instanceQuery(date: string): Record<string, string> {
  return {
    date_min: date,
    date_max: addDays(date, 1),
    include: "meal_category,meal_recipe,profiles",
  };
}

/**
 * Find the sitting that has an occurrence on `date`. Read under the edit API
 * version so recurring/rrule fields are present for the one-off guard.
 */
export async function listMealSittingsOn(date: string): Promise<MealSittingResource[]> {
  assertIsoDate(date);
  const response = await getClient().request<SittingEnvelope>("/api/frames/{frameId}/meals/sittings", {
    method: "GET",
    params: instanceQuery(date),
    apiVersion: MEAL_EDIT_API_VERSION,
  });
  return (response.data ?? []).filter((s) => s.attributes.instances?.includes(date));
}

export async function findMealSitting(sittingId: string, date: string): Promise<MealSittingResource | null> {
  assertSittingId(sittingId);
  return (await listMealSittingsOn(date)).find((s) => s.id === sittingId) ?? null;
}

export type MealKind = "one-off" | "series" | "detached";

/**
 * one-off: not repeating. series: carries an rrule. detached: an occurrence
 * that was edited on its own; it has no rrule but still reports
 * `recurring: true` (captured 2026-11-01).
 */
export function mealKind(sitting: MealSittingResource): MealKind {
  const a = sitting.attributes;
  if (a.rrule) return "series";
  if (a.recurring === true) return "detached";
  return "one-off";
}

/** A one-off is the only kind that can be edited without a scope; detached occurrences are never edited here. */
function assertOneOff(sitting: MealSittingResource): void {
  const kind = mealKind(sitting);
  if (kind === "detached") {
    throw new Error(
      "This occurrence was edited on its own and is now a standalone meal that Skylight still marks as repeating. It cannot be edited here; use the Skylight app."
    );
  }
  if (kind === "series") {
    throw new Error("This meal repeats. Say which occurrences to change with scope: one, future or all.");
  }
}

export type MealDeleteScope = "one" | "future" | "all";
export type MealEditScope = "one" | "future" | "all";

/** How far back the series start is searched for. A series older than this cannot be edited with scope "all". */
export const SERIES_START_WINDOW_DAYS = 1825;

/**
 * Skylight does not expose a series' start date on the resource (captured live
 * 2026-11-02: attributes are description, draft, instances, note, recurring,
 * rrule, summary). An edit with apply_to=all moves the series start to the body
 * date, silently dropping earlier occurrences, so the body must carry the real
 * start. The earliest instance over a wide read window is that start, provided
 * the window reaches back past it. If the earliest instance sits within two
 * weeks of the window's edge the start may be earlier still, so return null and
 * let the caller refuse rather than guess.
 */
export async function findSeriesStart(sittingId: string, date: string): Promise<string | null> {
  assertSittingId(sittingId);
  assertIsoDate(date);
  const from = addDays(date, -SERIES_START_WINDOW_DAYS);
  const response = await getClient().request<SittingEnvelope>("/api/frames/{frameId}/meals/sittings", {
    method: "GET",
    params: { date_min: from, date_max: addDays(date, 1), include: "meal_category,meal_recipe,profiles" },
    apiVersion: MEAL_EDIT_API_VERSION,
  });
  const found = (response.data ?? []).find((x) => x.id === sittingId);
  const first = [...(found?.attributes.instances ?? [])].sort()[0];
  if (!first) return null;
  if (first < addDays(from, 14)) return null;
  return first;
}

export interface UpdateMealSittingOptions {
  existing: MealSittingResource;
  /** The occurrence being edited (its current date). */
  date: string;
  /** Move the meal to this date. */
  newDate?: string;
  summary?: string;
  note?: string;
  /** The "Instructions or ingredients" field in the app. */
  description?: string;
  mealCategoryId?: string;
  /** Replace who the meal is for. Omitted: keep as is. Empty array: unassign. */
  profileIds?: string[];
  /** Required for a repeating meal: which occurrences the change applies to. */
  scope?: MealEditScope;
  /** For scope "all": the series' original start date, from findSeriesStart. */
  seriesStart?: string;
  /**
   * Scope "all" on a series only: the new rule (utils/meal-repeat.ts), sent in place of the stored
   * one. Captured 2026-11-20: the app changes or adds an end date this way, same id back.
   */
  rrule?: string;
  /**
   * Allow editing an occurrence that was edited on its own (captured 2026-11-19: PATCH with
   * apply_to=one and rrule null, same id back). Off by default so the MCP tool keeps refusing.
   */
  allowDetached?: boolean;
}

export interface MealUpdateResult {
  /**
   * The sitting that now holds the edited occurrence. For a one-off or scope
   * "all" it is the same id. For "one" (a detached copy) and "future" (a split)
   * Skylight issues a new id; null if the response did not show it.
   */
  sittingId: string | null;
}

/**
 * Edit a sitting the way the web app does: PATCH the whole form to
 * /meals/sittings/{id}/instances/{currentDate}. Fields not being changed are
 * sent back as they are, because the API takes the full form.
 */
export async function updateMealSitting(options: UpdateMealSittingOptions): Promise<MealUpdateResult> {
  const { existing } = options;
  const kind = mealKind(existing);
  const date = assertIsoDate(options.date);
  const target = assertIsoDate(options.newDate ?? date);
  let scope: MealEditScope | undefined;
  let bodyDate = target;
  if (options.rrule !== undefined && kind !== "series") {
    throw new Error("Only a repeating meal's rule can be changed here; making a one-off repeat, or a repeating meal a one-off, is not supported.");
  }
  if (kind === "series") {
    scope = options.scope;
    if (!scope) assertOneOff(existing);
    if (target !== date) {
      throw new Error("Moving an occurrence of a repeating meal to another day is not supported here; use the Skylight app.");
    }
    if (options.rrule !== undefined && scope !== "all") {
      throw new Error("Changing how a meal repeats needs scope \"all\" (the only form captured).");
    }
    if (scope === "all") {
      // The body date becomes the series' start. Anything but the real start deletes history.
      if (!options.seriesStart) {
        throw new Error("Cannot edit the whole series: its start date could not be determined, and guessing would delete earlier occurrences.");
      }
      bodyDate = assertIsoDate(options.seriesStart);
    }
  } else if (kind === "detached" && options.allowDetached) {
    if (target !== date) throw new Error("Moving an occurrence that was edited on its own to another day is not supported here; use the Skylight app.");
    scope = "one";
  } else {
    assertOneOff(existing);
  }
  const a = existing.attributes;
  const payload = {
    date: bodyDate,
    note: options.note ?? (typeof a.note === "string" ? a.note : ""),
    rrule: kind === "series" ? (options.rrule !== undefined ? options.rrule : a.rrule) : null,
    summary: options.summary ?? a.summary ?? "",
    description: options.description ?? (typeof a.description === "string" ? a.description : ""),
    meal_category_id: options.mealCategoryId ?? existing.relationships?.meal_category?.data?.id ?? null,
    meal_recipe_id: existing.relationships?.meal_recipe?.data?.id ?? null,
    profile_ids:
      options.profileIds !== undefined
        ? [...new Set(options.profileIds)]
        : ((existing.relationships as { profiles?: { data?: Array<{ id: string }> } } | undefined)?.profiles?.data ?? []).map((p) => p.id),
    saveToRecipeBox: false,
  };
  const params: Record<string, string> = instanceQuery(date);
  if (scope) params.apply_to = scope;
  const response = await getClient().request<SittingEnvelope>(
    `/api/frames/{frameId}/meals/sittings/${assertSittingId(existing.id)}/instances/${date}`,
    { method: "PATCH", body: payload, params, apiVersion: MEAL_EDIT_API_VERSION }
  );
  if (kind === "detached") return { sittingId: existing.id };
  if (scope === "one" || scope === "future") {
    const moved = (response.data ?? []).find((x) => x.id !== existing.id && x.attributes.instances?.includes(date));
    return { sittingId: moved?.id ?? null };
  }
  return { sittingId: existing.id };
}

/**
 * Delete a sitting: DELETE /meals/sittings/{id}/instances/{date}, no body.
 * A one-off sends no scope. A repeating series sends `apply_to` (captured
 * 2026-11-01): `one` excludes that date, `future` ends the series before it,
 * `all` removes the whole series. A detached occurrence is refused.
 * Returns whether Skylight's response confirms the removal.
 */
export async function deleteMealSitting(
  existing: MealSittingResource,
  date: string,
  scope: MealDeleteScope = "one",
  allowDetached = false
): Promise<boolean> {
  assertIsoDate(date);
  const id = assertSittingId(existing.id);
  const kind = mealKind(existing);
  if (kind === "detached" && !allowDetached) {
    throw new Error(
      "This occurrence was edited on its own and is detached from its series. Deleting it is not supported here; use the Skylight app."
    );
  }
  const params = instanceQuery(date);
  // A detached occurrence is deleted with apply_to=one (captured 2026-11-19), as the app does.
  if (kind === "series") params.apply_to = scope;
  else if (kind === "detached") params.apply_to = "one";
  const response = await getClient().request<SittingEnvelope>(
    `/api/frames/{frameId}/meals/sittings/${id}/instances/${date}`,
    { method: "DELETE", params, apiVersion: MEAL_EDIT_API_VERSION }
  );
  const deleted = (response?.meta?.deleted_sitting_ids ?? []).map(String).includes(id);
  if (kind === "one-off" || kind === "detached" || scope === "all") return deleted;
  // one / future leave the series in place: it is returned without the date.
  const left = (response.data ?? []).find((s) => s.id === id);
  return !!left && !(left.attributes.instances ?? []).includes(date);
}
