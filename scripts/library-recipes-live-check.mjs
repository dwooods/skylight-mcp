// Live check of the library's recipe functions against your own frame. Needs Skylight Plus.
// Run from the clone after `npm run build`:
//   node scripts/library-recipes-live-check.mjs              saves, edits and deletes one recipe
//   node scripts/library-recipes-live-check.mjs --groceries  also puts one item on the grocery list, which SHOWS ON THE DISPLAY for a few seconds
//
// The recipe is titled "Beans and rice (live check, delete me)" and is gone by the end. Nothing that was there before is changed.
// --groceries leaves a few unapproved items behind in Skylight, on no list, as the app does when you uncheck an item.
// It also prints what Skylight answered while it read the recipe: request, HTTP status, job status and item counts.
// Uses the stored sign-in (macOS Keychain) and the settings file written by `init`.
// Prints pass/fail and error codes only: no id, name or text of yours, so the output is safe to paste.
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";

const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sky = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });
const TITLE = "Beans and rice (live check, delete me)";

// Follows the grocery draft's requests. Prints statuses and counts, never an id or a name.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const res = await realFetch(url, init);
  const path = new URL(typeof url === "string" || url instanceof URL ? url : url.url).pathname;
  if (/auto_creation_intents|add_to_grocery_list/.test(path)) {
    const body = await res.clone().json().catch(() => null);
    const step = path.split("/").pop().replace(/^\d+$/, "draft");
    const items = Array.isArray(body?.data) ? `, ${body.data.length} items, ${body.data.filter((i) => i.attributes?.draft === true).length} waiting` : "";
    console.log(`info   ${init?.method ?? "GET"} ${step}: HTTP ${res.status}${step === "draft" ? `, ${body?.data?.attributes?.status ?? "no status"}` : ""}${items}`);
  }
  return res;
};

let failures = 0;
const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); return ok; };
const step = async (name, fn) => {
  try { return await fn(); } catch (error) { check(false, `${name}: ${error?.name ?? "Error"} ${error?.code ?? ""} ${error?.status ?? ""}`); return undefined; }
};
const code = (promise) => promise.then(() => "accepted", (e) => e.code);
const mine = async () => (await sky.meals.recipes()).filter((r) => r.title === TITLE);

const categories = await sky.meals.categories();
if (categories.length < 2) { console.error("Needs Skylight Plus and at least two meal categories."); process.exit(2); }
if ((await mine()).length) {
  console.error(`A recipe titled "${TITLE}" is already there. Delete it in the Skylight app first. Nothing was written.`);
  process.exit(1);
}
const before = (await sky.meals.recipes()).length;
let added = null;

await step("recipe", async () => {
  const first = await sky.meals.createRecipe({ title: TITLE, category: categories[0].id });
  check(first.description === null && first.categoryId === categories[0].id, "meals.createRecipe saved a recipe with no text");
  let r = await sky.meals.updateRecipe({ id: first.id, version: first.version, description: "zztest beans\nzztest rice" });
  check(r.title === TITLE && r.categoryId === categories[0].id && r.description === "zztest beans\nzztest rice", "meals.updateRecipe set the text and kept the rest");
  r = await sky.meals.updateRecipe({ id: r.id, version: r.version, category: categories[1].id });
  check(r.categoryId === categories[1].id && r.description === "zztest beans\nzztest rice", "it moved to another category and kept its text");
  check((await sky.meals.recipe(r.id)).version === r.version, "one recipe read on its own has the version the list gives");
  const stale = await code(sky.meals.deleteRecipe({ id: r.id, version: first.version }));
  check(stale === "stale", `an old version is refused as stale (got ${stale})`);
});

if (process.argv.includes("--groceries")) {
  await step("groceries", async () => {
    let [r] = await mine();
    r = await sky.meals.updateRecipe({ id: r.id, version: r.version, description: "2 cans black beans\n1 cup white rice" });
    const p = await sky.meals.previewRecipeGroceries({ id: r.id, version: r.version }).catch((e) => { if (e.code === "no_items") return null; throw e; });
    // Skylight does this now and then (see CHANGELOG 1.38.0). It is Skylight's answer, not a fault here, so it does not fail the check.
    if (!p) return console.log("info Skylight found no ingredients in two tries, so adding to the grocery list was NOT checked");
    const had = (await sky.lists.items(p.list.id)).length;
    check(p.items.length === 2, `Skylight picked two items from two lines (got ${p.items.length})`);
    const rows = await sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds: [p.items[0].id] });
    added = { listId: p.list.id, items: rows.map((i) => ({ id: i.id, version: i.version })) };
    check(rows.length === 1 && (await sky.lists.items(p.list.id)).length === had + 1, "meals.addRecipeGroceries added the chosen item only");
    const again = await code(sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds: [p.items[0].id] }));
    check(again === "stale" || again === "not_found", `adding it a second time is refused (got ${again})`);
    r = await sky.meals.updateRecipe({ id: r.id, version: r.version, description: "zztest beans\nzztest rice" });
    const madeUp = await sky.meals.previewRecipeGroceries({ id: r.id, version: r.version }).then((p) => `${p.items.length} items`, (e) => e.code);
    check(madeUp === "no_items", `a recipe with no food in it is no_items (got ${madeUp})`);
  });
} else console.log("info the grocery list was not touched; add --groceries to check that (one item, deleted again)");

await step("clean-up", async () => {
  if (added) check((await sky.lists.deleteItems(added)).deleted, "the grocery item is gone again");
  for (const r of await mine()) await sky.meals.deleteRecipe({ id: r.id, version: r.version });
  check((await mine()).length === 0 && (await sky.meals.recipes()).length === before, "meals.deleteRecipe read back gone, and the recipe count is back to what it was");
});

console.log(failures === 0 ? "PASS" : `FAILED ${failures}`);
process.exit(failures === 0 ? 0 : 1);
