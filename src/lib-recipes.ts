/**
 * Recipe writes for the library entry (experimental): add, change and delete a saved recipe. Same contract
 * as the other library writes (src/lib-household.ts): one plan behind the preview and the commit, a `version`
 * check, a read-back, and SkylightWriteError with a stable `code`.
 *
 * Requests are the web app's own (captured 2026-12-22). Deleting sends its "This recipe" choice, which leaves
 * planned meals alone; "This recipe and planned meals" is left out until its request is captured.
 */

import {
  createRecipe,
  deleteRecipe,
  getMealCategories,
  getRecipe,
  getRecipes,
  mealCategoryName,
  updateRecipe,
  type MealRecipeResource,
} from "./api/endpoints/meals.js";
import {
  commitChange,
  commitCreate,
  type ChangePlan,
  type CreatePlan,
  type HouseholdChangePreview,
  type HouseholdCreatePreview,
  type ItemRef,
} from "./lib-household.js";
import { checkCategory, noUnknown, obj, sameText, text, textFindings, title } from "./lib-meal-writes.js";
import { asRead, fnv, writeError } from "./lib-writes.js";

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
  previewDeleteRecipe(input: ItemRef): Promise<HouseholdChangePreview<RecipeDetailDto>>;
  /** Delete a recipe, as the app's "This recipe" choice does: planned meals are not asked to go with it. */
  deleteRecipe(input: ItemRef): Promise<{ deleted: true; id: string }>;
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

async function planDelete(input: unknown): Promise<ChangePlan<MealRecipeResource[], RecipeDetailDto>> {
  const raw = obj(input, "meals.deleteRecipe");
  noUnknown(raw, new Set(["id", "version"]));
  const { dto } = await find(raw);
  return {
    preview: { action: "delete", item: dto, effect: `Permanently deletes the recipe "${dto.title ?? ""}". Meals planned from it are not deleted with it.`, changes: true },
    id: dto.id,
    read: () => getRecipes(),
    write: () => deleteRecipe(dto.id),
    done: (list) => !list.some((r) => String(r.id) === dto.id),
    where: RECIPES,
  };
}

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

export function recipesApi(run: Run, runRead: Run, runCommit: Run): RecipesApi {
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
    previewDeleteRecipe: (input) => runRead(async () => (await planDelete(input)).preview),
    deleteRecipe: (input) =>
      runCommit(async () => {
        const plan = await asRead(() => planDelete(input));
        await commitChange(plan);
        return { deleted: true as const, id: plan.id };
      }),
  };
}
