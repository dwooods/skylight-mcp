import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  getLists,
  getListWithItems,
  findListByName,
  findListByType,
  createList,
  updateList,
  deleteList,
  createListItem,
  updateListItem,
  moveListItems,
  deleteListItems,
  type ListChanges,
  startOrganize,
  getOrganizeJob,
} from "../api/endpoints/lists.js";
import type { ListItemResource, ListKind } from "../api/types.js";
import { formatErrorForMcp } from "../utils/errors.js";

const KIND_NAME: Record<ListKind, string> = { shopping: "shopping", to_do: "to-do", other: "other" };
const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const fail = (text: string) => ({ ...reply(text), isError: true as const });
const ORGANIZE_CHECKS = 10;
const ORGANIZE_WAIT_MS = 1500;
const plural = (n: number) => `${n} item${n === 1 ? "" : "s"}`;
/** Names what is on a list without printing hundreds of lines. */
const naming = (items: ListItemResource[]) => items.slice(0, 20).map((i) => `"${i.attributes.label}"`).join(", ") + (items.length > 20 ? ` and ${items.length - 20} more` : "");
/** Every item's section, to tell whether organizing changed anything. */
const sectionsOf = (items: ListItemResource[]) => JSON.stringify(items.map((i) => [String(i.id), i.attributes.section ?? null]).sort());

/**
 * Result of resolving a list ID from listId or listName
 */
type ListResolutionResult =
  | { success: true; id: string; name: string }
  | { success: false; error: string };

/**
 * Resolve a list ID from either listId or listName
 * Returns error if neither provided (unless defaultToGrocery is true)
 */
async function resolveListId(
  listId?: string,
  listName?: string,
  defaultToGrocery = false,
  exactName = false
): Promise<ListResolutionResult> {
  if (listId) {
    return { success: true, id: listId, name: listName ?? listId };
  }

  if (listName) {
    const list = await findListByName(listName, exactName);
    if (!list) {
      return { success: false, error: `Could not find a list named ${exactName ? "exactly " : ""}"${listName}". Use get_lists to see the names.` };
    }
    return { success: true, id: list.id, name: list.attributes.label };
  }

  if (defaultToGrocery) {
    const list = await findListByType("shopping", true);
    if (!list) {
      return { success: false, error: "No default grocery list found. Use get_lists to see available lists." };
    }
    return { success: true, id: list.id, name: list.attributes.label };
  }

  return { success: false, error: "Either listId or listName is required" };
}

export function registerListTools(server: McpServer): void {
  // get_lists tool
  server.tool(
    "get_lists",
    `Get all lists from Skylight (grocery lists, to-do lists, etc.).

Use this to see what lists are available before adding items.
Returns list names, types (shopping/to_do/other), item counts, and whether a list is hidden on the display.`,
    {},
    async () => {
      try {
        const lists = await getLists();

        if (lists.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No lists found in Skylight.",
              },
            ],
          };
        }

        const listSummary = lists
          .map((list) => {
            const attrs = list.attributes;
            const itemCount = list.relationships?.list_items?.data?.length ?? 0;
            const parts = [
              `- ${attrs.label}`,
              `  Type: ${attrs.kind === "shopping" ? "Shopping list" : attrs.kind === "to_do" ? "To-do list" : "Other"}`,
              `  Items: ${itemCount}`,
            ];

            if (attrs.default_grocery_list) {
              parts.push(`  (Default grocery list)`);
            }
            if (attrs.hide_on_device) parts.push("  (Hidden on the display)");

            return parts.join("\n");
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text" as const,
              text: `Available lists:\n\n${listSummary}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // get_list_items tool
  server.tool(
    "get_list_items",
    `Get items from a specific Skylight list.

Use this to answer:
- "What's on the grocery list?"
- "Show me my to-do list"
- "What items are on [list name]?"

Returns items organized by section with their completion status.`,
    {
      listName: z
        .string()
        .optional()
        .describe("List name to query (e.g., 'Grocery List'). If omitted, shows the default grocery list."),
      listType: z
        .enum(["shopping", "to_do", "other"])
        .optional()
        .describe("Type of list to query. Alternative to listName."),
      includeCompleted: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include completed/checked-off items"),
    },
    async ({ listName, listType, includeCompleted }) => {
      try {
        // Find the list
        let list;
        if (listName) {
          list = await findListByName(listName);
          if (!list) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: `Could not find a list named "${listName}". Use get_lists to see available lists.`,
                },
              ],
              isError: true,
            };
          }
        } else if (listType) {
          list = await findListByType(listType);
          if (!list) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: `No ${KIND_NAME[listType]} list found.`,
                },
              ],
              isError: true,
            };
          }
        } else {
          // Default to the default grocery list
          list = await findListByType("shopping", true);
          if (!list) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: "No default grocery list found. Use get_lists to see available lists.",
                },
              ],
              isError: true,
            };
          }
        }

        // Get list with items
        const result = await getListWithItems(list.id);
        let items = result.items;

        // Filter out completed items if requested
        if (!includeCompleted) {
          items = items.filter((item) => item.attributes.status === "pending");
        }

        if (items.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `${result.list.attributes.label} is empty${includeCompleted ? "" : " (no pending items)"}.`,
              },
            ],
          };
        }

        // Group items by section
        const sections = new Map<string, typeof items>();
        const noSection: typeof items = [];

        for (const item of items) {
          const section = item.attributes.section;
          if (section) {
            if (!sections.has(section)) {
              sections.set(section, []);
            }
            sections.get(section)!.push(item);
          } else {
            noSection.push(item);
          }
        }

        // Format output
        const output: string[] = [`${result.list.attributes.label} (list ID: ${result.list.id}):`];

        // Items without sections first
        if (noSection.length > 0) {
          for (const item of noSection) {
            const status = item.attributes.status === "completed" ? "[x]" : "[ ]";
            output.push(`${status} ${item.attributes.label} (ID: ${item.id})`);
          }
        }

        // Then items by section
        for (const [sectionName, sectionItems] of sections) {
          output.push(`\n${sectionName}:`);
          for (const item of sectionItems) {
            const status = item.attributes.status === "completed" ? "[x]" : "[ ]";
            output.push(`${status} ${item.attributes.label} (ID: ${item.id})`);
          }
        }

        return {
          content: [
            {
              type: "text" as const,
              text: output.join("\n"),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // create_list tool
  server.tool(
    "create_list",
    `Create a new list in Skylight.

Use this when:
- Creating a new shopping/grocery list
- Creating a new to-do list

Parameters:
- label (required): Name of the list (e.g., "Vacation Packing", "Weekly Groceries")
- kind (required): "shopping" for grocery/shopping lists, "to_do" for task lists, "other" for anything else
- color: Optional color for the list
- hidden: true keeps the list off the Skylight display; it still shows in the app

Returns: The created list details.`,
    {
      label: z.string().describe("Name of the list (e.g., 'Vacation Packing')"),
      kind: z.enum(["shopping", "to_do", "other"]).describe("Type of list: 'shopping', 'to_do' or 'other'"),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Optional color, as #rrggbb"),
      hidden: z.boolean().optional().default(false).describe("true to keep the list off the Skylight display"),
    },
    async ({ label, kind, color, hidden }) => {
      try {
        const list = await createList(label, kind, color, hidden);
        return {
          content: [
            {
              type: "text" as const,
              text: `Created ${KIND_NAME[kind]} list "${list.attributes.label}" (ID: ${list.id})${hidden ? ", hidden on the display" : ""}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // update_list tool
  server.tool(
    "update_list",
    `Update an existing list's name or settings.

Use this when:
- Renaming a list
- Changing a list's type or color
- Hiding a list on the Skylight display, or showing it again

Parameters:
- listId: ID of the list to update (use get_lists to find IDs)
- listName: Name of the list to update (alternative to listId)
- label: New name for the list
- kind: New type ("shopping", "to_do" or "other")
- color: New color for the list
- hidden: true hides it on the display, false shows it

Returns: The updated list details.`,
    {
      listId: z.string().optional().describe("ID of the list to update"),
      listName: z.string().optional().describe("Name of the list to update (alternative to listId; the exact name)"),
      label: z.string().optional().describe("New name for the list"),
      kind: z.enum(["shopping", "to_do", "other"]).optional().describe("New type for the list"),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("New color, as #rrggbb"),
      hidden: z.boolean().optional().describe("true hides the list on the Skylight display, false shows it"),
    },
    async ({ listId, listName, label, kind, color, hidden }) => {
      try {
        const resolved = await resolveListId(listId, listName, false, true);
        if (!resolved.success) {
          return {
            content: [{ type: "text" as const, text: resolved.error }],
            isError: true,
          };
        }

        const updates: ListChanges = {};
        if (label !== undefined) updates.label = label;
        if (kind !== undefined) updates.kind = kind;
        if (color !== undefined) updates.color = color;
        if (hidden !== undefined) updates.hide_on_device = hidden;

        if (Object.keys(updates).length === 0) {
          return { content: [{ type: "text" as const, text: "Nothing to change: give a label, kind, color or hidden." }], isError: true };
        }

        // Skylight takes the whole form, so start from the list as it is now.
        const { list } = await getListWithItems(resolved.id);
        const updated = await updateList(list, updates);
        return {
          content: [
            {
              type: "text" as const,
              text: `Updated list: "${updated.attributes.label}"${hidden === undefined ? "" : updated.attributes.hide_on_device ? " (hidden on the display)" : " (shown on the display)"}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // delete_list tool
  server.tool(
    "delete_list",
    `Delete a list from Skylight.

Use this when:
- Removing an old or unused list
- Deleting a temporary list

Parameters:
- listId: ID of the list to delete (use get_lists to find IDs)
- listName: Name of the list to delete (alternative to listId)
- confirm: must be true to delete; without it nothing is deleted and a preview is returned.

Note: This permanently deletes the list and all its items.`,
    {
      listId: z.string().optional().describe("ID of the list to delete"),
      listName: z.string().optional().describe("Name of the list to delete (alternative to listId; the exact name)"),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ listId, listName, confirm }) => {
      try {
        const resolved = await resolveListId(listId, listName, false, true);
        if (!resolved.success) {
          return {
            content: [{ type: "text" as const, text: resolved.error }],
            isError: true,
          };
        }

        const { list, items } = await getListWithItems(resolved.id);
        const what = `the list "${list.attributes.label}" (ID: ${resolved.id})${list.attributes.default_grocery_list ? ", the default grocery list," : ""} and its ${plural(items.length)}`;
        if (!confirm) {
          return reply(`Preview only, nothing deleted. Would permanently delete ${what}${items.length ? `: ${naming(items)}` : ""}. Call again with confirm: true after the user says yes.`);
        }

        await deleteList(resolved.id);
        return reply(`Deleted ${what}.`);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // create_list_item tool
  server.tool(
    "create_list_item",
    `Add an item to a Skylight list.

Use this when:
- Adding something to the grocery list: "Add milk to the shopping list"
- Creating a to-do item: "Put 'call doctor' on my to-do list"
- Adding items to any list

Parameters:
- label (required): The item text (e.g., "Milk", "Call doctor")
- listId: ID of the list to add to
- listName: Name of the list to add to (e.g., "Grocery List")
- section: Category within the list (e.g., "Dairy", "Produce")

If no list is specified, adds to the default grocery list.

Returns: Confirmation of the added item.

Related: Use get_lists to see available lists and their IDs.`,
    {
      label: z.string().describe("The item text to add (e.g., 'Milk', 'Call doctor')"),
      listId: z.string().optional().describe("ID of the list to add to"),
      listName: z.string().optional().describe("Name of the list (e.g., 'Grocery List', 'To-Do')"),
      section: z.string().optional().describe("Section/category within the list (e.g., 'Dairy', 'Produce')"),
    },
    async ({ label, listId, listName, section }) => {
      try {
        const resolved = await resolveListId(listId, listName, true);
        if (!resolved.success) {
          return {
            content: [{ type: "text" as const, text: resolved.error }],
            isError: true,
          };
        }

        const item = await createListItem(resolved.id, label, section);
        const sectionText = section ? ` in section "${section}"` : "";
        return {
          content: [
            {
              type: "text" as const,
              text: `Added "${item.attributes.label}" to ${resolved.name}${sectionText}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // update_list_item tool
  server.tool(
    "update_list_item",
    `Update a list item (mark complete, rename, move to section).

Use this when:
- Marking an item as complete: "Check off milk from the list"
- Renaming an item: "Change 'milk' to '2% milk'"
- Moving an item to a different section

Parameters:
- itemId (required): ID of the item to update
- listId (required): ID of the list containing the item
- label: New text for the item
- status: "completed" to check off, "pending" to uncheck
- section: Move to a different section

Returns: The updated item details.`,
    {
      itemId: z.string().describe("ID of the item to update"),
      listId: z.string().describe("ID of the list containing the item"),
      label: z.string().optional().describe("New text for the item"),
      status: z.enum(["pending", "completed"]).optional().describe("'completed' to check off, 'pending' to uncheck"),
      section: z.string().nullable().optional().describe("Move to a different section (null to remove from section)"),
    },
    async ({ itemId, listId, label, status, section }) => {
      try {
        const updates: { label?: string; status?: "pending" | "completed"; section?: null } = {};
        if (label !== undefined) updates.label = label;
        if (status !== undefined) updates.status = status;
        if (section === null) updates.section = null;
        const moveTo = section?.trim();
        if (moveTo === "") return { content: [{ type: "text" as const, text: "section cannot be empty; pass null to take the item out of its section. Nothing was changed." }], isError: true };
        if (Object.keys(updates).length === 0 && moveTo === undefined) {
          return { content: [{ type: "text" as const, text: "Nothing to change: give a label, status or section." }], isError: true };
        }

        // Skylight takes the item's text, status and section together, so start from the item as it is now.
        const current = (await getListWithItems(listId)).items.find((i) => String(i.id) === itemId);
        if (!current) {
          return { content: [{ type: "text" as const, text: `Item ${itemId} is not on list ${listId}. Use get_list_items for the ids. Nothing was changed.` }], isError: true };
        }
        const done: string[] = [];
        if (Object.keys(updates).length > 0) {
          const item = await updateListItem(listId, current, updates);
          if (label !== undefined) done.push(`text is now "${item.attributes.label}"`);
          if (status !== undefined) done.push(`marked ${item.attributes.status}`);
          if (section === null) done.push("taken out of its section");
        }
        if (moveTo !== undefined) {
          try {
            await moveListItems(listId, [itemId], moveTo);
          } catch (error) {
            if (done.length === 0) throw error;
            return { content: [{ type: "text" as const, text: `Updated item "${current.attributes.label}": ${done.join(", ")}. Moving it to "${moveTo}" then failed: ${formatErrorForMcp(error)}` }], isError: true };
          }
          done.push(`moved to "${moveTo}"`);
        }
        return { content: [{ type: "text" as const, text: `Updated item "${current.attributes.label}": ${done.join(", ")}.` }] };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // delete_list_item tool
  server.tool(
    "delete_list_item",
    `Remove an item from a list.

Use this when:
- Removing an item that was added by mistake
- Deleting an item instead of marking it complete

Parameters:
- itemId (required): ID of the item to delete
- listId (required): ID of the list containing the item
- confirm: must be true to delete; without it nothing is deleted and a preview is returned.

Note: This permanently removes the item. Use update_list_item with status="completed" to check it off instead.`,
    {
      itemId: z.string().describe("ID of the item to delete"),
      listId: z.string().describe("ID of the list containing the item"),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ itemId, listId, confirm }) => {
      try {
        const { list, items } = await getListWithItems(listId);
        const item = items.find((i) => String(i.id) === itemId);
        if (!item) return fail(`Item ${itemId} is not on list ${listId}. Use get_list_items for the ids. Nothing was changed.`);
        const what = `"${item.attributes.label}" from the list "${list.attributes.label}"`;
        if (!confirm) return reply(`Preview only, nothing deleted. Would permanently delete ${what}. Call again with confirm: true after the user says yes.`);
        await deleteListItems(listId, [itemId]);
        return reply(`Deleted ${what}.`);
      } catch (error) {
        return fail(formatErrorForMcp(error));
      }
    }
  );

  // delete_completed_list_items tool
  server.tool(
    "delete_completed_list_items",
    `Delete every checked-off item from a list, like Clear Completed in the Skylight app. Items not checked off stay.

Without confirm: true nothing is deleted and the items that would go are named. Show them to the user and get an explicit yes first, then pass their ids back in itemIds: an item checked off after the preview is never deleted.`,
    {
      listId: z.string().optional().describe("ID of the list"),
      listName: z.string().optional().describe("Name of the list (alternative to listId; the exact name)"),
      itemIds: z.array(z.string()).optional().describe("The item ids the preview named. Required with confirm: true."),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ listId, listName, itemIds, confirm }) => {
      try {
        const resolved = await resolveListId(listId, listName, false, true);
        if (!resolved.success) return fail(resolved.error);
        const { list, items } = await getListWithItems(resolved.id);
        const done = items.filter((i) => i.attributes.status === "completed");
        const from = `the list "${list.attributes.label}"`;
        if (!confirm) {
          if (done.length === 0) return reply(`Nothing is checked off on ${from}. Nothing was changed.`);
          return reply(`Preview only, nothing deleted. Would permanently delete ${plural(done.length)} from ${from}: ${done.map((i) => `"${i.attributes.label}" (ID: ${i.id})`).join(", ")}. After the user says yes, call again with confirm: true and itemIds: ${JSON.stringify(done.map((i) => String(i.id)))}.`);
        }
        if (!itemIds?.length) return fail("confirm needs the itemIds the preview named. Nothing was changed.");
        const chosen = done.filter((i) => itemIds.includes(String(i.id)));
        if (chosen.length !== new Set(itemIds).size) return fail(`Some of those items are no longer checked off on ${from}. Run the preview again. Nothing was changed.`);
        await deleteListItems(resolved.id, chosen.map((i) => String(i.id)));
        return reply(`Deleted ${plural(chosen.length)} from ${from}: ${naming(chosen)}.`);
      } catch (error) {
        return fail(formatErrorForMcp(error));
      }
    }
  );

  // organize_grocery_list tool
  server.tool(
    "organize_grocery_list",
    `Sort a grocery list into sections (Produce, Dairy and so on), like the Organize button in the Skylight app. Skylight does the sorting itself and may move items that are already in a section.

Shopping lists only. Without confirm: true nothing changes. It shows on the family's display and there is no undo, so get an explicit yes first.`,
    {
      listId: z.string().optional().describe("ID of the list. Left out with listName: the default grocery list."),
      listName: z.string().optional().describe("Name of the list (alternative to listId; the exact name)"),
      confirm: z.boolean().optional().default(false).describe("Must be true to organize; otherwise only a preview is returned"),
    },
    async ({ listId, listName, confirm }) => {
      try {
        const resolved = await resolveListId(listId, listName, true, true);
        if (!resolved.success) return fail(resolved.error);
        const { list, items } = await getListWithItems(resolved.id);
        const what = `the list "${list.attributes.label}"`;
        if (list.attributes.kind !== "shopping") return fail(`Skylight organizes shopping lists only, and ${what} is not one. Nothing was changed.`);
        if (items.length === 0) return reply(`There is nothing on ${what} to organize. Nothing was changed.`);
        if (!confirm) return reply(`Preview only, nothing changed. Would have Skylight sort the ${plural(items.length)} on ${what} into sections. There is no undo. Call again with confirm: true after the user says yes.`);

        const job = await startOrganize(resolved.id);
        // The sort is started: from here on a failure must not read as "nothing happened".
        try {
          let status = job.status;
          for (let i = 0; i < ORGANIZE_CHECKS && status === "processing"; i++) {
            await new Promise((r) => setTimeout(r, ORGANIZE_WAIT_MS));
            status = (await getOrganizeJob(job.id)).status;
          }
          if (status === "processing") return reply(`Skylight is still sorting ${what}. Check get_list_items in a minute; do not start it again.`);
          const after = (await getListWithItems(resolved.id)).items;
          const sections = [...new Set(after.map((i) => i.attributes.section).filter(Boolean))];
          return reply(
            sectionsOf(after) === sectionsOf(items)
              ? `Skylight finished (status: ${status ?? "unknown"}), but no item on ${what} changed section. Check it in the app.`
              : `Organized ${what}. Sections: ${sections.join(", ") || "none"}.`
          );
        } catch {
          return reply(`Skylight started sorting ${what}, but its progress could not be read. Check get_list_items in a minute; do not start it again.`);
        }
      } catch (error) {
        return fail(formatErrorForMcp(error));
      }
    }
  );
}
