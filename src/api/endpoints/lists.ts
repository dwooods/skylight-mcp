import { getClient } from "../client.js";
import type {
  ListsResponse,
  ListResponse,
  ListResource,
  ListItemResource,
  ListForm,
  ListItemForm,
  ListItemResponse,
} from "../types.js";

/**
 * Get all lists
 */
export async function getLists(): Promise<ListResource[]> {
  const client = getClient();
  const response = await client.get<ListsResponse>("/api/frames/{frameId}/lists");
  return response.data;
}

export interface GetListWithItemsResult {
  list: ListResource;
  items: ListItemResource[];
  sections?: unknown[];
}

/**
 * Get a specific list with its items
 */
export async function getListWithItems(listId: string): Promise<GetListWithItemsResult> {
  const client = getClient();
  const response = await client.get<ListResponse>(`/api/frames/{frameId}/lists/${listId}`);

  return {
    list: response.data,
    items: (response.included as ListItemResource[]) ?? [],
    sections: response.meta?.sections as unknown[] | undefined,
  };
}

/**
 * Find a list by name (case-insensitive): the exact name, else, unless `exact` is set, the first that contains it.
 */
export async function findListByName(name: string, exact = false): Promise<ListResource | undefined> {
  const lists = await getLists();
  const wanted = name.trim().toLowerCase();
  const same = lists.find((list) => list.attributes.label.trim().toLowerCase() === wanted);
  return same ?? (exact ? undefined : lists.find((list) => list.attributes.label.toLowerCase().includes(wanted)));
}

/**
 * Find a list by type (shopping or to_do)
 */
export async function findListByType(
  kind: "shopping" | "to_do",
  preferDefault = true
): Promise<ListResource | undefined> {
  const lists = await getLists();
  const filtered = lists.filter((list) => list.attributes.kind === kind);

  if (preferDefault && kind === "shopping") {
    const defaultList = filtered.find((list) => list.attributes.default_grocery_list);
    if (defaultList) return defaultList;
  }

  return filtered[0];
}

/** The color the web app gives a new list when none is picked. */
export const DEFAULT_LIST_COLOR = "#00526d";

/** Create a list: `POST /lists` with the app's whole form, flat. */
export async function createList(label: string, kind: "shopping" | "to_do", color?: string): Promise<ListResource> {
  const body: ListForm = { label, color: color ?? DEFAULT_LIST_COLOR, kind, default_grocery_list: false, hide_on_device: false, draft: false };
  return (await getClient().post<ListResponse>("/api/frames/{frameId}/lists", body)).data;
}

export type ListChanges = Partial<Pick<ListForm, "label" | "kind" | "color">>;

/** Update a list. The app sends the whole form back, so what is not being changed comes from `current`. */
export async function updateList(current: ListResource, changes: ListChanges): Promise<ListResource> {
  const a = current.attributes;
  const body: ListForm = {
    label: a.label,
    color: a.color,
    kind: a.kind,
    hide_on_device: a.hide_on_device ?? false,
    draft: a.draft ?? false,
    default_grocery_list: a.default_grocery_list ?? false,
    ...changes,
  };
  return (await getClient().request<ListResponse>(`/api/frames/{frameId}/lists/${current.id}`, { method: "PUT", body })).data;
}

/**
 * Delete a list
 */
export async function deleteList(listId: string): Promise<void> {
  const client = getClient();
  await client.request(`/api/frames/{frameId}/lists/${listId}`, { method: "DELETE" });
}

/** Add an item: `POST /lists/{id}/list_items`, flat. */
export async function createListItem(listId: string, label: string, section?: string): Promise<ListItemResource> {
  const body = { label, section: section ?? null };
  return (await getClient().post<ListItemResponse>(`/api/frames/{frameId}/lists/${listId}/list_items`, body)).data;
}

/** Check off, uncheck, rename, or take out of a section. The app always sends all three fields, so the rest comes from `current`. */
export async function updateListItem(listId: string, current: ListItemResource, changes: Partial<ListItemForm>): Promise<ListItemResource> {
  const a = current.attributes;
  const body: ListItemForm = { label: a.label, status: a.status, section: a.section ?? null, ...changes };
  return (await getClient().request<ListItemResponse>(`/api/frames/{frameId}/lists/${listId}/list_items/${current.id}`, { method: "PUT", body })).data;
}

/** Move items into a section, which is created if the list has none by that name. The app's own request for a move. */
export async function moveListItems(listId: string, itemIds: string[], section: string): Promise<void> {
  await getClient().request(`/api/frames/{frameId}/lists/${listId}/list_items/bulk_update_section`, {
    method: "PUT",
    body: { item_ids: itemIds, section },
  });
}

/**
 * Delete a list item
 */
export async function deleteListItem(listId: string, itemId: string): Promise<void> {
  const client = getClient();
  await client.request(`/api/frames/{frameId}/lists/${listId}/list_items/${itemId}`, {
    method: "DELETE",
  });
}
