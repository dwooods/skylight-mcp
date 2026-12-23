// Probe, not a check: how soon after a recipe is saved or edited does Skylight find its ingredients?
// Run from the clone after `npm run build`:  node scripts/recipe-grocery-timing.mjs   (about a minute)
//
// Saves three recipes titled "Timing test ..." and deletes them at the end. Nothing goes on the grocery list:
// it only asks Skylight what it would add. Each ask leaves its picked items behind as drafts no list shows.
// Prints timings, statuses and the test's own ingredient words, so the output is safe to paste.
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";

const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sky = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });
const TITLES = ["A", "B", "C"].map((x) => `Timing test ${x}, delete me`);
const mine = async () => (await sky.meals.recipes()).filter((r) => TITLES.includes(r.title));
const wait = (s) => new Promise((resolve) => setTimeout(resolve, s * 1000));

const [category] = await sky.meals.categories();
if (!category) { console.error("Needs Skylight Plus."); process.exit(2); }
if ((await mine()).length) { console.error('Recipes titled "Timing test ..." are already there. Delete them in the Skylight app first. Nothing was written.'); process.exit(1); }

const save = (i, description) => sky.meals.createRecipe({ title: TITLES[i], category: category.id, description });
/** Ask what Skylight would add, `after` seconds from `since`, until `good` or the times run out. */
async function ask(name, recipe, since, times, good) {
  for (const after of times) {
    await wait(Math.max(0, after - (Date.now() - since) / 1000));
    const asked = ((Date.now() - since) / 1000).toFixed(1);
    const got = await sky.meals.previewRecipeGroceries({ id: recipe.id, version: recipe.version }).then((p) => p.items.map((i) => i.label), (e) => e.code ?? "error");
    console.log(`${name}, asked ${asked}s after: ${Array.isArray(got) ? got.join(" + ") : got}`);
    if (Array.isArray(got) && good(got.join(" ").toLowerCase())) return;
  }
}

const results = await Promise.allSettled([
  (async () => {
    let r = await save(0, "2 cans black beans\n1 cup white rice");
    await ask("A  new recipe, asked at once", r, Date.now(), [0, 4, 8, 12, 20, 30], (t) => t.includes("beans"));
    r = await sky.meals.updateRecipe({ id: r.id, version: r.version, description: "3 large eggs\n1 loaf sourdough bread" });
    await ask("A2 edited to eggs and bread ", r, Date.now(), [0, 4, 8, 12, 20, 30], (t) => t.includes("egg"));
  })(),
  (async () => {
    const r = await save(1, "2 cans black beans\n1 cup white rice");
    await ask("B  new recipe, left alone   ", r, Date.now(), [12], () => true);
  })(),
  (async () => {
    const r = await save(2, "zztest beans\nzztest rice");
    await ask("C  made-up words, left alone", r, Date.now(), [20], () => true);
  })(),
]);
for (const r of results) if (r.status === "rejected") console.log(`FAILED ${r.reason?.name ?? "Error"} ${r.reason?.code ?? ""}`);

for (const r of await mine()) await sky.meals.deleteRecipe({ id: r.id, version: r.version }).catch((e) => console.log(`could not delete "${r.title}": ${e?.code ?? "error"}`));
const left = (await mine()).length;
console.log(left === 0 ? "DONE, test recipes deleted" : `DONE, but ${left} "Timing test" recipes are left. Delete them in the Skylight app.`);
