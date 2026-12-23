import { getRecipe, readGroceryDraft, startGroceryDraft, waitingItems } from "../api/endpoints/meals.js";
import type { ListItemResource } from "../api/types.js";

/**
 * For the MCP tools: the items Skylight picked out of a recipe and has not put on the list yet. Starts a draft
 * unless given one. Nothing here reaches the list, so every error says so.
 */
export async function recipeGroceries(recipeId: string, draftId?: string): Promise<{ id: string; listId: string; items: ListItemResource[] }> {
  if (draftId === undefined && !(await getRecipe(recipeId)).attributes.description?.trim()) {
    throw new Error("This recipe has no text to take ingredients from. Nothing was added.");
  }
  const draft = await readGroceryDraft(draftId ?? (await startGroceryDraft(recipeId)));
  if (!draft.ready) throw new Error(`Skylight is still reading the recipe. Nothing was added. Call again in a minute with draftId: "${draft.id}".`);
  const items = waitingItems(draft);
  if (items.length === 0) throw new Error("No picked item is waiting: Skylight found no ingredients this time, or they were all added already. Nothing was added. If the recipe does list ingredients, call again without draftId in half a minute.");
  if (!draft.listId) throw new Error("Skylight did not say which list the items go to. Nothing was added.");
  return { id: draft.id, listId: draft.listId, items };
}
