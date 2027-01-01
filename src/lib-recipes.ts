/**
 * Recipe writes for the library entry (experimental): add, change and delete a saved recipe. Same contract
 * as the other library writes (src/lib-household.ts): one plan behind the preview and the commit, a `version`
 * check, a read-back, and SkylightWriteError with a stable `code`.
 *
 * Requests are the web app's own (captured 2026-12-22 and 2027-01-01). Deleting sends its "This recipe" choice,
 * which leaves planned meals alone, unless `withMeals` asks for "This recipe and planned meals".
 *
 * Groceries are the one preview that is not a pure read. Skylight itself picks the items out of the recipe's
 * text, so the preview asks it to, and they wait in Skylight as drafts that no list shows until the commit.
 */

import {
  approveGroceryDraft,
  draftGroceries,
  createRecipe,
  deleteRecipe,
  getMealCategories,
  getRecipe,
  getRecipes,
  mealCategoryName,
  plannedFrom,
  plannedText,
  readGroceryDraft,
  startGroceryDraft,
  updateRecipe,
  waitingItems,
  type GroceryDraft,
  type MealRecipeResource,
  type PlannedMeal,
} from "./api/endpoints/meals.js";
import { getListWithItems } from "./api/endpoints/lists.js";
import { readBackUntil } from "./api/endpoints/source-calendars.js";
import {
  commitChange,
  commitCreate,
  toListItem,
  type ChangePlan,
  type CreatePlan,
  type HouseholdChangePreview,
  type HouseholdCreatePreview,
  type ItemRef,
  type ListItemDto,
} from "./lib-household.js";
import { checkCategory, ids, noUnknown, obj, sameText, text, textFindings, title } from "./lib-meal-writes.js";
import { afterWrite, asRead, fnv, mapWriteFailure, settleUnknown, writeError } from "./lib-writes.js";
import { getTodayDate } from "./utils/dates.js";

export interface RecipeDto {
  id: string;
  title: string | null;
  /** Id of its meal category, as in `meals.categories()`. */
  categoryId: string | null;
  /** Fingerprint of the title, text and category. Pass it to `updateRecipe` and `deleteRecipe`. */
  version: string;
}

export interface RecipeDetailDto extends RecipeDto {
  /** The recipe's text (ingredients, steps, links), exactly as stored. Null when empty. */
  description: string | null;
  /** The meal category's name, as `meals.categories()` gives it. */
  category: string | null;
}

export interface CreateRecipeInput {
  title: string;
  /** Meal category id, from `meals.categories()`. */
  category: string;
  /** Ingredients and steps, as free text. The app puts one ingredient on each line. */
  description?: string;
}

export interface UpdateRecipeInput extends ItemRef {
  title?: string;
  category?: string;
  /** An empty string clears the text. */
  description?: string;
}

export interface RecipeCreatePreview extends HouseholdCreatePreview {
  category: { id: string; name: string };
  description: string | null;
  /** Advice about the text, such as characters some displays cannot show. */
  warnings: string[];
}

export interface RecipeUpdatePreview extends HouseholdChangePreview<RecipeDetailDto> {
  warnings: string[];
}

export interface DeleteRecipeInput extends ItemRef {
  /** Also delete the meals planned from it. Default false: they stay. */
  withMeals?: boolean;
}

export interface RecipeDeletePreview extends HouseholdChangePreview<RecipeDetailDto> {
  /** With `withMeals`, the planned meals found from a month back to half a year ahead. Ones outside that may go too. */
  meals: PlannedMeal[];
}

export interface RecipeGroceriesPreview {
  action: "create";
  /** Pass `draftId` and `version` to `addRecipeGroceries`, with the ids of the items to add. */
  draftId: string;
  version: string;
  list: { id: string; label: string };
  /** What Skylight picked out of the recipe's text. `onList`: an open item of that name is on the list already, and adding makes a second one. */
  items: Array<{ id: string; label: string; section: string | null; onList: boolean }>;
  effect: string;
}

export interface RecipeGroceriesInput {
  draftId: string;
  version: string;
  /** At least one id from the preview's `items`. The rest stay out of sight. */
  itemIds: string[];
}

export interface RecipesApi {
  recipes(): Promise<RecipeDto[]>;
  /** One recipe with its text. */
  recipe(id: string): Promise<RecipeDetailDto>;
  /** Check a new recipe and say what `createRecipe` would do. Changes nothing. */
  previewCreateRecipe(input: CreateRecipeInput): Promise<RecipeCreatePreview>;
  /** Save a recipe. Nothing is planned and nothing goes on the grocery list. */
  createRecipe(input: CreateRecipeInput): Promise<RecipeDetailDto>;
  previewUpdateRecipe(input: UpdateRecipeInput): Promise<RecipeUpdatePreview>;
  /** Change a recipe. Meals already planned from it show the new name and text too. */
  updateRecipe(input: UpdateRecipeInput): Promise<RecipeDetailDto>;
  previewDeleteRecipe(input: DeleteRecipeInput): Promise<RecipeDeletePreview>;
  /** Delete a recipe. The meals planned from it stay, unless `withMeals` is true. */
  deleteRecipe(input: DeleteRecipeInput): Promise<{ deleted: true; id: string }>;
  /**
   * Have Skylight pick the grocery items out of a recipe's text, to choose from. Takes a second or more, up to
   * about 20 (`draft_not_ready`). Unlike other previews it leaves something behind in Skylight: a draft no list shows.
   */
  previewRecipeGroceries(input: ItemRef): Promise<RecipeGroceriesPreview>;
  /** Put the chosen items on the grocery list and read it back. Resolves with them as stored. */
  addRecipeGroceries(input: RecipeGroceriesInput): Promise<ListItemDto[]>;
}

const RECIPES = "meals.recipes()";
const ID = /^\d{1,12}$/;

type Categories = Map<string, string>;
const readCategories = async (): Promise<Categories> => new Map((await getMealCategories()).map((c) => [String(c.id), mealCategoryName(c)]));
const categoryOf = (r: MealRecipeResource): string | null => {
  const id = r.relationships?.meal_category?.data?.id;
  return id === undefined || id === null ? null : String(id);
};
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function toRecipe(r: MealRecipeResource): RecipeDto {
  const name = str(r.attributes.summary);
  const categoryId = categoryOf(r);
  const parts = JSON.stringify([String(r.id), name, (str(r.attributes.description) ?? "").trim(), categoryId]);
  return { id: String(r.id), title: name, categoryId, version: fnv(parts, 0x811c9dc5) + fnv(parts, 0x9747b28c) };
}

function toDetail(r: MealRecipeResource, categories: Categories): RecipeDetailDto {
  const dto = toRecipe(r);
  return { ...dto, description: str(r.attributes.description), category: dto.categoryId === null ? null : (categories.get(dto.categoryId) ?? null) };
}

/** The recipe as it is now, from the list: a recipe that is gone is then simply missing, not an error status. */
async function find(raw: Record<string, unknown>): Promise<{ record: MealRecipeResource; dto: RecipeDetailDto; categories: Categories }> {
  if (typeof raw.id !== "string" || !ID.test(raw.id)) throw writeError("bad_input", `id must be a recipe id from ${RECIPES}.`);
  if (typeof raw.version !== "string" || !raw.version) throw writeError("bad_input", `version must be the version ${RECIPES} returned.`);
  const [recipes, categories] = await Promise.all([getRecipes(), readCategories()]);
  const record = recipes.find((r) => String(r.id) === raw.id);
  if (!record) throw writeError("not_found", `It is not there any more. Read ${RECIPES} again.`);
  const dto = toDetail(record, categories);
  if (dto.version !== raw.version) throw writeError("stale", `It changed since it was read. Read ${RECIPES} again before changing it.`);
  return { record, dto, categories };
}

const fits = (r: MealRecipeResource, want: { summary?: string; description?: string; mealCategoryId?: string }): boolean =>
  (want.summary === undefined || r.attributes.summary === want.summary) &&
  (want.description === undefined || sameText(r.attributes.description, want.description)) &&
  (want.mealCategoryId === undefined || categoryOf(r) === want.mealCategoryId);

async function planCreate(input: unknown): Promise<Omit<CreatePlan<MealRecipeResource>, "preview"> & { preview: RecipeCreatePreview; categories: Categories }> {
  const raw = obj(input, "meals.createRecipe");
  noUnknown(raw, new Set(["title", "category", "description"]));
  const summary = title(raw.title);
  const description = raw.description === undefined ? "" : text(raw.description, "description");
  const warnings = textFindings({ description });
  const categories = await readCategories();
  const category = checkCategory(raw.category, categories);
  const want = { summary, description, mealCategoryId: category.id };
  return {
    preview: { action: "create", title: summary, profiles: [], category, description: description || null, warnings, effect: `Saves the recipe "${summary}" under ${category.name}. It plans no meal.` },
    categories,
    read: () => getRecipes(),
    write: async () => [(await createRecipe(want)).id],
    expect: [(r) => fits(r, want)],
    where: RECIPES,
  };
}

async function planUpdate(input: unknown): Promise<Omit<ChangePlan<MealRecipeResource[], RecipeDetailDto>, "preview"> & { preview: RecipeUpdatePreview; categories: Categories }> {
  const raw = obj(input, "meals.updateRecipe");
  noUnknown(raw, new Set(["id", "version", "title", "category", "description"]));
  const summary = raw.title === undefined ? undefined : title(raw.title);
  const description = raw.description === undefined ? undefined : text(raw.description, "description");
  if (summary === undefined && description === undefined && raw.category === undefined) throw writeError("bad_input", "Give at least one of title, category and description.");
  const warnings = textFindings({ description });
  const { record, dto, categories } = await find(raw);
  const category = raw.category === undefined ? undefined : checkCategory(raw.category, categories);
  const want = { summary, description, mealCategoryId: category?.id };
  const changes = !fits(record, want);
  const said = [
    summary !== undefined && `renames it to "${summary}"`,
    category && `moves it to ${category.name}`,
    description !== undefined && (description ? "replaces its text" : "clears its text"),
  ].filter(Boolean);
  return {
    preview: {
      action: "update",
      item: dto,
      changes,
      warnings,
      effect: changes ? `The recipe "${dto.title ?? ""}": ${said.join(" and ")}. Meals already planned from it change too.` : `The recipe "${dto.title ?? ""}" is already like that. Nothing would change.`,
    },
    categories,
    id: dto.id,
    read: () => getRecipes(),
    write: () => updateRecipe(record, want),
    done: (list) => list.some((r) => String(r.id) === dto.id && fits(r, want)),
    where: RECIPES,
  };
}

type RecipeDeletePlan = Omit<ChangePlan<{ recipes: MealRecipeResource[]; meals: PlannedMeal[] }, RecipeDetailDto>, "preview"> & { preview: RecipeDeletePreview };

async function planDelete(input: unknown, timeZone: string): Promise<RecipeDeletePlan> {
  const raw = obj(input, "meals.deleteRecipe");
  noUnknown(raw, new Set(["id", "version", "withMeals"]));
  if (raw.withMeals !== undefined && typeof raw.withMeals !== "boolean") throw writeError("bad_input", "withMeals must be true or false.");
  const withMeals = raw.withMeals === true;
  const { dto } = await find(raw);
  const planned = async () => (withMeals ? plannedFrom(dto.id, getTodayDate(timeZone)) : []);
  const meals = await planned();
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the recipe "${dto.title ?? ""}". ${withMeals ? plannedText(meals) : "Meals planned from it are not deleted with it."}`, changes: true, meals },
    id: dto.id,
    read: async () => ({ recipes: await getRecipes(), meals: await planned() }),
    write: () => deleteRecipe(dto.id, withMeals),
    done: (r) => !r.recipes.some((x) => String(x.id) === dto.id) && r.meals.length === 0,
    where: RECIPES,
  };
}

// ---------------------------------------------------------------------------
// Groceries

const GROCERIES = "lists.items()";

/** A draft as it is now, with the list it goes to. */
async function readGroceries(draft: GroceryDraft): Promise<{ preview: RecipeGroceriesPreview; waiting: Set<string> }> {
  const draftId = draft.id;
  if (!draft.ready) throw writeError("draft_not_ready", "Skylight is still reading the recipe. Nothing is on the grocery list. Ask for the preview again in a minute.");
  const waiting = waitingItems(draft);
  if (waiting.length === 0) throw writeError("no_items", "No picked item is waiting: Skylight found no ingredients, or they were all added already. Nothing was added. If the recipe does list ingredients, ask for the preview again.");
  if (draft.listId === null || !ID.test(draft.listId)) throw writeError("unsupported", "Skylight did not say which list the items go to. Nothing is on the grocery list.");
  const { list, items } = await getListWithItems(draft.listId);
  const open = new Set(items.filter((i) => i.attributes.status !== "completed").map((i) => i.attributes.label.trim().toLowerCase()));
  const parts = JSON.stringify([draftId, draft.listId, waiting.map((i) => [String(i.id), i.attributes.label, i.attributes.section ?? null]).sort()]);
  const label = list.attributes.label;
  return {
    waiting: new Set(waiting.map((i) => String(i.id))),
    preview: {
      action: "create",
      draftId,
      version: fnv(parts, 0x811c9dc5) + fnv(parts, 0x9747b28c),
      list: { id: draft.listId, label },
      items: waiting.map((i) => ({ id: String(i.id), label: i.attributes.label, section: str(i.attributes.section), onList: open.has(i.attributes.label.trim().toLowerCase()) })),
      effect: `Adds the chosen items to the list "${label}". They show on the family's displays.`,
    },
  };
}

async function previewGroceries(input: unknown): Promise<RecipeGroceriesPreview> {
  const raw = obj(input, "meals.previewRecipeGroceries");
  noUnknown(raw, new Set(["id", "version"]));
  const { dto } = await find(raw);
  if (!dto.description?.trim()) throw writeError("bad_input", "The recipe has no text to take ingredients from.");
  const start = async (id: string) => {
    try {
      return await startGroceryDraft(id);
    } catch (error) {
      throw mapWriteFailure(error, GROCERIES);
    }
  };
  return (await readGroceries(await draftGroceries(dto.id, start))).preview;
}

async function commitGroceries(input: unknown): Promise<ListItemDto[]> {
  const plan = await asRead(async () => {
    const raw = obj(input, "meals.addRecipeGroceries");
    noUnknown(raw, new Set(["draftId", "version", "itemIds"]));
    if (typeof raw.draftId !== "string" || !ID.test(raw.draftId)) throw writeError("bad_input", "draftId must be the one previewRecipeGroceries() returned.");
    const chosen = ids(raw.itemIds, "itemIds");
    if (chosen.length === 0) throw writeError("bad_input", "itemIds needs at least one item id.");
    const { preview, waiting } = await readGroceries(await readGroceryDraft(raw.draftId));
    if (preview.version !== raw.version) throw writeError("stale", "The drafted items changed since the preview. Ask for the preview again.");
    if (chosen.some((id) => !waiting.has(id))) throw writeError("bad_input", "itemIds must hold ids from the preview's items.");
    return { draftId: raw.draftId, chosen, listId: preview.list.id };
  });
  const onList = async () => (await getListWithItems(plan.listId)).items.filter((i) => plan.chosen.includes(String(i.id)));
  const back = () => readBackUntil(onList, (items) => items.length === plan.chosen.length);
  try {
    await approveGroceryDraft(plan.draftId, plan.chosen);
  } catch (error) {
    const landed = await settleUnknown(mapWriteFailure(error, GROCERIES), GROCERIES, async () => {
      const read = await back();
      return read.ok ? read.value : undefined;
    });
    return landed.map(toListItem);
  }
  const read = await afterWrite(plan.chosen[0]!, GROCERIES, back);
  if (!read.ok) throw writeError("not_confirmed", `Skylight accepted the items, but the list does not show them all. Read ${GROCERIES} before trying again.`, { eventId: plan.chosen[0]! });
  return read.value.map(toListItem);
}

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

export function recipesApi(timeZone: string, run: Run, runRead: Run, runCommit: Run): RecipesApi {
  return {
    recipes: () => run(async () => (await getRecipes()).map(toRecipe)),
    recipe: (id) =>
      run(async () => {
        if (typeof id !== "string" || !ID.test(id)) throw new Error("id must be a numeric recipe id.");
        const [recipe, categories] = await Promise.all([getRecipe(id), readCategories()]);
        return toDetail(recipe, categories);
      }),
    previewCreateRecipe: (input) => runRead(async () => (await planCreate(input)).preview),
    createRecipe: (input) =>
      runCommit(async () => {
        const plan = await asRead(() => planCreate(input));
        return toDetail((await commitCreate(plan))[0]!, plan.categories);
      }),
    previewUpdateRecipe: (input) => runRead(async () => (await planUpdate(input)).preview),
    updateRecipe: (input) =>
      runCommit(async () => {
        const plan = await asRead(() => planUpdate(input));
        const record = (await commitChange(plan)).find((r) => String(r.id) === plan.id);
        if (!record) throw writeError("not_found", `It is not there any more. Read ${RECIPES} again.`);
        return toDetail(record, plan.categories);
      }),
    previewDeleteRecipe: (input) => runRead(async () => (await planDelete(input, timeZone)).preview),
    deleteRecipe: (input) =>
      runCommit(async () => {
        const plan = await asRead(() => planDelete(input, timeZone));
        await commitChange(plan);
        return { deleted: true as const, id: plan.id };
      }),
    previewRecipeGroceries: (input) => runRead(() => previewGroceries(input)),
    addRecipeGroceries: (input) => runCommit(() => commitGroceries(input)),
  };
}
