// Probe, not a check: when does Skylight fail to find a recipe's ingredients?
// Run from the clone after `npm run build`:  node scripts/recipe-grocery-timing.mjs   (one to two minutes)
//
// Saves 15 recipes titled "Timing test ..." in five ways, asks for the ingredients of each, and deletes them all.
// Every recipe ends with the same two real ingredients, so every answer should be "found".
// Nothing goes on the grocery list: it only asks what Skylight would add. The picked items stay behind as drafts no list shows.
// Prints results and timings only, so the output is safe to paste.
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";

const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sky = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });
const PREFIX = "Timing test ";
const mine = async () => (await sky.meals.recipes()).filter((r) => r.title?.startsWith(PREFIX) && r.title.endsWith(", delete me"));
const wait = (s) => new Promise((resolve) => setTimeout(resolve, s * 1000));
const FOOD = "2 cans black beans\n1 cup white rice";
const RUNS = 3;

const [one, two] = await sky.meals.categories();
if (!two) { console.error("Needs Skylight Plus and two meal categories."); process.exit(2); }
if ((await mine()).length) { console.error('Recipes titled "Timing test ..." are already there. Delete them in the Skylight app first. Nothing was written.'); process.exit(1); }

const edit = (r, change) => sky.meals.updateRecipe({ id: r.id, version: r.version, ...change });
const withText = (title) => sky.meals.createRecipe({ title, category: one.id, description: FOOD });
const empty = (title) => sky.meals.createRecipe({ title, category: one.id });
const likeTheCheck = async (title) => {
  let r = await edit(await empty(title), { description: "zztest beans\nzztest rice" });
  r = await edit(r, { category: two.id });
  return edit(r, { description: FOOD });
};
const WAYS = [
  ["A saved with ingredients             ", withText, 0],
  ["B saved empty, then ingredients added", async (t) => edit(await empty(t), { description: FOOD }), 0],
  ["C saved, then moved to another meal  ", async (t) => edit(await withText(t), { category: two.id }), 0],
  ["D same steps as the live check       ", likeTheCheck, 0],
  ["E same as D, then 15 s wait          ", likeTheCheck, 15],
];
const ask = async (r) => {
  const t = Date.now();
  const got = await sky.meals.previewRecipeGroceries({ id: r.id, version: r.version }).then((p) => (p.items.length === 2 ? "found" : `${p.items.length} items`), (e) => e?.code ?? "error");
  return `${got} (${((Date.now() - t) / 1000).toFixed(1)}s)`;
};

await Promise.all(WAYS.map(async ([name, make, pause], w) => {
  const line = [];
  for (let n = 1; n <= RUNS; n++) {
    try {
      const r = await make(`${PREFIX}${"ABCDE"[w]}${n}, delete me`);
      await wait(pause);
      let got = await ask(r);
      if (!got.startsWith("found")) { await wait(10); got += ` then, 10 s later, ${await ask(r)}`; }
      line.push(got);
    } catch (e) { line.push(`FAILED ${e?.code ?? e?.name ?? "error"}`); }
  }
  console.log(`${name}: ${line.join(" | ")}`);
}));

for (const r of await mine()) await sky.meals.deleteRecipe({ id: r.id, version: r.version }).catch((e) => console.log(`could not delete "${r.title}": ${e?.code ?? "error"}`));
const left = (await mine()).length;
console.log(left === 0 ? "DONE, test recipes deleted" : `DONE, but ${left} "Timing test" recipes are left. Delete them in the Skylight app.`);
