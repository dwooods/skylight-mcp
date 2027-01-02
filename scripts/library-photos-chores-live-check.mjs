// Live check of what 1.39.0 added, against your own frame. Run from the clone after `npm run build`:
//   node scripts/library-photos-chores-live-check.mjs            chores (and, with Plus, a recipe with a planned meal)
//   node scripts/library-photos-chores-live-check.mjs --photo    also uploads one small test picture, which SHOWS ON THE FRAME
//                                                                until the check deletes it, usually within a minute
//
// WRITES, all titled "Live check, delete me" and all undone by the end: chores about 60 days ahead for the first
// profile (4th weekday of the month, due again after it is done, a skip undone, an Up for Grabs chore done and undone),
// one recipe with one planned meal, and with --photo one picture, its caption and one album. Nothing that was there
// before is changed. Uses the stored sign-in (macOS Keychain) and the settings file written by `init`.
// Prints pass/fail and error codes only. If the upload fails it also prints the library's own message, which can name
// the FIELDS of Skylight's storage credentials, never their values. The output is safe to paste.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";

const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sky = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });
const TITLE = "Live check, delete me";

let failures = 0;
const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); return ok; };
const step = async (name, fn) => {
  try { return await fn(); } catch (error) {
    check(false, `${name}: ${error?.name ?? "Error"} ${error?.code ?? ""} ${error?.status ?? ""}${error?.code === "upload_failed" ? ` ${error.message}` : ""}`);
    return undefined;
  }
};
const code = (promise) => promise.then(() => "accepted", (e) => e.code ?? e.name);
const local = (time) => new Date(time).toLocaleDateString("en-CA", { timeZone: cfg.timezone });
const dateIn = (days) => local(Date.now() + days * 86_400_000);
const plus = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const profile = (await sky.profiles.list())[0];
if (!profile) { console.error("Needs at least one profile."); process.exit(2); }
const profileIds = [profile.id];

// The 22nd of a month about 60 days ahead: always the 4th of its weekday.
const fourth = `${dateIn(60).slice(0, 7)}-22`;
const from = plus(fourth, -2);
const mine = async (a = from, b = plus(fourth, 7)) => (await sky.chores.list({ from: a, to: b })).filter((c) => c.title === TITLE);
if ((await mine()).length || (await mine(dateIn(-1), dateIn(5))).length) {
  console.error(`A chore titled "${TITLE}" is already there. Delete it in the Skylight app first. Nothing was written.`);
  process.exit(1);
}

await step("4th weekday of the month", async () => {
  const [c] = await sky.chores.create({ title: TITLE, date: fourth, profileIds, repeat: { every: "month", on: "weekday", until: plus(fourth, 70) } });
  // The next month's 4th same weekday is 28 or 35 days later, and always between the 22nd and the 28th.
  const next = [28, 35].map((d) => plus(fourth, d)).find((d) => Number(d.slice(8)) >= 22 && Number(d.slice(8)) <= 28);
  const later = (await mine(plus(fourth, 20), plus(fourth, 40))).map((x) => x.date).join(" ");
  check(c.recurring && later === next, "it falls on the 4th same weekday of the next month, and on no other day");
});

await step("undo a skip", async () => {
  const [c] = (await mine()).filter((x) => x.date === fourth);
  const skipped = await sky.chores.skip({ id: c.id, date: c.date, version: c.version });
  check(skipped.skipped, "chores.skip skipped the day");
  const back = await sky.chores.unskip({ id: skipped.id, date: skipped.date, version: skipped.version });
  check(!back.skipped && !back.done && back.date === fourth, "chores.unskip put the day back, not done");
  check((await sky.chores.delete({ id: back.id, date: back.date, version: back.version, scope: "all" })).deleted, "the whole series was deleted");
});

await step("Up for Grabs", async () => {
  const [c] = await sky.chores.create({ title: TITLE, date: fourth, upForGrabs: true });
  const nobody = await code(sky.chores.setDone({ id: c.id, date: fourth, version: c.version, done: true }));
  check(nobody !== "accepted", `it is not marked done without saying who did it (got ${nobody})`);
  if (nobody === "accepted") return;
  const done = await sky.chores.setDone({ id: c.id, date: fourth, version: c.version, done: true, doneBy: profile.id }).catch(async (error) => {
    // What the list shows instead, now and a few seconds later. No names or ids.
    for (const wait of [0, 5000]) {
      await new Promise((r) => setTimeout(r, wait));
      const seen = (await mine(dateIn(-1), dateIn(1))).concat(await mine());
      console.log(`info after ${wait / 1000} s the list has ${seen.length}: ${seen.map((x) => `same id ${x.id === c.id}, dated id ${x.id.includes("-")}, same day ${x.date === fourth}, status ${x.status}, for that person ${x.profile === profile.label}, for anyone ${x.profile !== null}, up for grabs ${x.upForGrabs}, repeats ${x.recurring}`).join("; ") || "nothing"}`);
    }
    throw error;
  });
  check(done.done && done.upForGrabs, "chores.setDone with doneBy marked it done (Skylight's list does not show who did it)");
  const undone = await sky.chores.setDone({ id: done.id, date: fourth, version: done.version, done: false });
  check(!undone.done && undone.upForGrabs, "undoing it put the chore back up for grabs");
  check((await sky.chores.delete({ id: undone.id, date: fourth, version: undone.version })).deleted, "it was deleted");
});

await step("due again after it is done", async () => {
  const today = dateIn(0);
  const [c] = await sky.chores.create({ title: TITLE, date: today, profileIds, repeat: { afterDays: 3 } });
  check(!c.recurring && c.renews?.every === 3 && c.renews?.unit === "day", "it was stored as due again 3 days after it is done");
  const done = await sky.chores.setDone({ id: c.id, date: today, version: c.version, done: true });
  check(done.done, "chores.setDone marked it done");
  const next = (await mine(today, dateIn(5))).filter((x) => !x.done).map((x) => x.date).join(" ");
  check(next === dateIn(3), "the next one is due 3 days later");
  const undone = await sky.chores.setDone({ id: done.id, date: today, version: done.version, done: false });
  check(!undone.done, "it was marked not done again");
  check((await sky.chores.delete({ id: undone.id, date: today, version: undone.version })).deleted, "it was deleted without a scope");
  check((await mine(today, dateIn(5))).length === 0, "nothing of it is left");
});

// Whatever a failed step left behind.
await step("clean-up of chores", async () => {
  for (const [a, b] of [[from, plus(fourth, 7)], [dateIn(-1), dateIn(5)]]) {
    for (let n = 0; n < 5; n++) {
      const [c] = await mine(a, b);
      if (!c) break;
      await sky.chores.delete({ id: c.id, date: c.date, version: c.version, ...(c.recurring && { scope: "all" }) });
    }
  }
  check((await mine()).length + (await mine(dateIn(-1), dateIn(5))).length === 0, "no test chore is left");
});

if (process.argv.includes("--photo")) {
  const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABcQERQRDhcUEhQaGBcbIjklIh8fIkYyNSk5UkhXVVFIUE5bZoNvW2F8Yk5QcptzfIeLkpSSWG2grJ+OqoOPko3/wAALCAFAAeABAREA/8QAGgABAAMBAQEAAAAAAAAAAAAAAAMEBQIBBv/EAEEQAQACAgECAwMIBgYLAQAAAAABAgMEEQUSEyExIlFxBhQyQWGBkfAVIzVCc7EkcrLB0fElMzQ2Q1NVY5Oh4cL/2gAIAQEAAD8A2QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHGbJGHDfLaJmtKzaePXiIcam1Tc1658cWitueIt6+SZX19zFs582LH3d2G3bbmP5fgsAAKvUtm+poZM+OKzanHEW9POYhJqZbZ9TFlvERa9ItMR6JgAUek79uoa98l6RSa27eIn7F4BQ6xu5NDUrlxVpa03ivtRPHHE/4L1Z5rE++Hoz+j72Xf175M1aVmt+2O2J9zQEOfbwa18dM1+22WeKRxM8z+ZTAAAAAAAAAK/UP2ds/wrfylW6B+ycXxt/OWixdXPs5s/VKY7xW9LT4cxSvPMTPHPl5+nHmu9I27bmhXJknnJEzW88fX/lwj2drPbrGDUwX7axHfl8ony93597i+5tbm3k19CaUpini+W0c+fuiHN9rd6bmx/Pb0zYMk9viRXtmstZn9Q38mLPj1NSkX2Mnn5+lY98oM9uqaWKdi+bHsUr53p2ccR9jvqmemz8n8mbH9G8Vn4e1CHQnqG1pYvm+WmvipWK1ma902mPX7uU/TN7Pk2s2nuRXxsXn3V+uPzMPdrdz5Nz5loxXxIjm+S3pRFnzdR6dWM2fLTZw8xF4ivbNVvd6hj1dKNiPb7+PDiP3uVaMfWL4/F8fFS0xzGLs8vhysdM3p3cNu+vZlxz23r9qj8nL1x9Pz3vaK1reZmZ+ryhY09na6htzmx2nFp1niI7Y5yfi0yZ4jmfRkY9vd6llv8xtTBgpPHiWrzNp+Cj1q+5j164Nya5Im8WplrHHPETExMfe2t3dro6cZbR3WniK198q0Y+sZKeJOxix2nzjF2eXw5T9M3p3MV4yU7M2K3bkr9qn8mZ40csz6eJ/dDum1u9SyXnStTBr0ntjJavM2n4OsW5tam7j1t+aZK5f9XlrHHn7pVOu48/6Q1Z8aO29/wBVHbHsT7PPx82n4uTQ0smXez+NNZ5iYrFfhH4q2L9K7eOM9c2PXraOa07OfL7UvTt7LmzZdXarFdjF69vpaPf+fe0GHh3d/Y6htauLJX2bz22tWOKViZj759HuXqG703ajFtzXYrevNJrXief83e1fq2rgnatnxWivnbFFPKPvXf0hjjpkbt44rNee37fd+Kri/Su3jjPXNj162jmtOzny+1L07ey5s2XV2qxXYxevb6Wj3/n3tAAAAAAFfqH7O2f4Vv5SrdA/ZOL42/nLRY3Rv2p1L+JP9qXWj/Q+s7WrPlTLHi0/P4/g66PHzjZ2t63/ABL9lP6sfmPwUej4dzJjzfN9uMMxk9qs44tMz7/NY39PZtgiu91LHGObeXdjiPP7mzjr2461meeIiOfeyKTx8qsnf9eP2fwj/wCtfJalMdrZZiKRHtTb04Z3V7Y7dCy2wzWcc9vHb6fShZ6XEV6ZrRH/AC4lQwf71bP8OP5VV9XFtZOr71dfYjBfvmZ5pFuY5nj1WdvU3Z1rxtdSpGGfK3OKIVuo0jDg6XE3i+KlvO0ekx5f3PoUWDJr5LX8C1JmJ9vt9/2vk9eu1fp2Tsp3a1LxbJETxNvTyfVaOfDsalL6/EY+OIrH7v2J0O5EzpZ4r9Lw7cfHhS+T01npVYr6xaYn4oflNMfMcUfvTk5j4cT/APHHXot/QO23bHd9KY5iJ8uJWvmvVP8AqNf/AA1c9K1/C29nJO3TPkt5XiteOJ5+tU6LEz0Tciv0va4+PadIwb2TQrbW3a4qczHZ4cTxPxSbOnntn143Oo45mL846zjiJmeY9OHXXP8AbenfxJ/nV38pIn9Gxx6Rkjn4cS6x63U7Y6zXqNe2YiY/U19HOnq2p1e2TNu0zZ4pxakV4njy933NZjdHj/SvUp/7k/2pedZiJ6p06J+vJ/8AqF/qv7L2P6ksbai0/JbW49Iv5/DmzQx63U7Y6zXqNe2YiY/U19HOnq2p1e2TNu0zZ4pxakV4njy933NYAAAAAEW1jnNqZsVZiLXpasc+nMwy9XT6tqYK4cWXV7K88c8z/ctYKdVjNWc+TWnHz7UVieePweaGjl1d3bzZLUmua/dWKzPMecz5/i86p0/NtXxZda9aZaRNZm0zHMTH5/Fb09eNXUxYY49ivEzH1z9anm6dmx7V9np+auO2T6dLxzW0+9zHTdjZ2KZeo5qXrjnmuPHHs8tRR6h0751kpnw5PC2Mf0b+/wCKDJo9Q3Kxi3NnFXDz7UYo87LO9pTm6ZbU1+2nlWK93pHEx/gm1MVsGpixXmJtSkVmY9FXHo5aday7k2p4d6dsRzPPpH+Bt9Ovfajb08vg5+OLcxzFo+1Fk6du7tq139jH4VZ57MUT7S5uaOLc1PAtHbEfRmP3ZhTrqdWpi8GNvD2RHEXmJ7uFzQ0sejr+FSZtMzza0+syg6RoZNDWvjzTS02tz7MzMccOMPT82lv2y6t6RrX8747TMcfDyc9HyZdrNs7V8l5xWt246TaeIj4fh/7arKjpm1qZ736dnpWl55nHkjyhDudI3NzFFs2xjvn7o4jzita+fPHl8Glt6ePc1PAy+XpMWj6p96pGt1atPCrt4Zp6Reaz3cLXT9GmjhmlbTe1p5vefWZV+ldP2NC+SlsmO+C3nHHPdz/k5jp21qZb26dnpXHeeZxZI8on7HWv07Lbbrt72aMuSv0K1jitXfVen33a4rYckUy4rc1m3p+fJJTXzZ9O+HqE47zeeP1fpx9X38quPT6nrU8HX2sNsUeVZyVnurCx0/p8ac3yZMk5c+TzveV1n6Gjl1d3bzZLUmua/dWKzPMecz5/ib+jl2t3UzY7UiuG/daLTPM+cT5fgs7uG2xp5cNJiLXrxEz6IdfQiOlV09ni3lMW7Z+3nyV8en1PWp4OvtYbYo8qzkrPdWFjp/T405vkyZJy58nne8roAAAAAAAAAAAA8mItExMRMT5TEvMeOmKkUx0rSselaxxDoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//9k=", "base64");
  const find = async () => (await sky.photos.list()).photos.filter((p) => p.caption?.startsWith(TITLE));
  const albums = async () => (await sky.photos.albums()).filter((a) => a.title.startsWith(TITLE));
  // Ours from an earlier run that stopped halfway: the same title, and a picture this script made.
  for (const p of (await find()).filter((x) => x.caption === TITLE || x.caption === `${TITLE} 2`)) {
    await step("leftover", async () => { await sky.photos.delete({ id: p.id, version: p.version }); console.log("info deleted a test picture left by an earlier run"); });
  }
  if ((await find()).length || (await albums()).length) check(false, `a photo or album titled "${TITLE}" is already there, so photos were NOT checked. Delete it in the Skylight app first`);
  else {
    const photo = await step("upload", async () => {
      const p = await sky.photos.upload({ data: new Uint8Array(JPEG), caption: TITLE });
      check(p.kind === "photo" && p.caption === TITLE, "photos.upload put the picture on the frame with its caption");
      return p;
    });
    if (photo) await step("caption and album", async () => {
      const p = await sky.photos.setCaption({ id: photo.id, version: photo.version, caption: `${TITLE} 2` });
      check(p.caption === `${TITLE} 2`, "photos.setCaption changed the caption");
      let a = await sky.photos.createAlbum({ title: TITLE });
      check(a.photos === 0, "photos.createAlbum made an empty album");
      a = await sky.photos.updateAlbum({ id: a.id, version: a.version, title: `${TITLE} 2`, addPhotoIds: [p.id] });
      const size = async () => (await albums())[0]?.photos;
      check(a.title === `${TITLE} 2` && (await size()) === 1, "photos.updateAlbum renamed it and put the picture in");
      [a] = await albums();
      await sky.photos.updateAlbum({ id: a.id, version: a.version, removePhotoIds: [p.id] });
      check((await size()) === 0 && (await find()).length === 1, "it took the picture out again, and the picture stayed on the frame");
    });
    await step("clean-up of photos", async () => {
      for (const a of await albums()) await sky.photos.deleteAlbum({ id: a.id, version: a.version });
      for (const p of await find()) await sky.photos.delete({ id: p.id, version: p.version });
      check((await albums()).length + (await find()).length === 0, "the test album and picture are gone");
    });
  }
} else console.log("info photos were NOT checked (add --photo)");

// Last, because it starts the local server, which shares the stored sign-in. The library cannot plan a meal from a saved recipe; the tool can.
await step("recipe with its planned meal", async () => {
  const categories = await sky.meals.categories();
  if (!categories.length) return console.log("info no meal categories, so the recipe part was NOT checked");
  if ((await sky.meals.recipes()).some((r) => r.title === TITLE)) return check(false, `a recipe titled "${TITLE}" is already there. Delete it in the Skylight app first`);
  const recipe = await sky.meals.createRecipe({ title: TITLE, category: categories[0].id });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("SKYLIGHT_")) delete env[k];
  const server = new Client({ name: "live-check", version: "1" });
  const planned = async () => (await sky.meals.sittings({ from: fourth, to: fourth })).filter((m) => m.recipeId === recipe.id).length;
  try {
    await server.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "ignore" }));
    const call = (name, args) => server.callTool({ name, arguments: args });
    const made = await call("create_meal_sitting", { date: fourth, mealCategoryId: categories[0].id, recipeId: recipe.id });
    check(!made.isError, "create_meal_sitting planned a meal from the recipe");
    const preview = await call("delete_recipe_with_meals", { recipeId: recipe.id });
    const text = (preview.content ?? []).map((c) => c.text ?? "").join("\n");
    check(!preview.isError && text.includes(fourth) && (await sky.meals.recipes()).some((r) => r.id === recipe.id), "delete_recipe_with_meals previews the planned day and deletes nothing");
    const before = await planned();
    const gone = await call("delete_recipe_with_meals", { recipeId: recipe.id, confirm: true });
    check(!gone.isError && before === 1 && (await planned()) === 0, `confirmed, the planned meal is gone (${before} before)`);
  } finally {
    await server.close().catch(() => {});
    const left = (await sky.meals.recipes()).find((r) => r.id === recipe.id);
    if (left) await sky.meals.deleteRecipe({ id: left.id, version: left.version, withMeals: true });
    check(!left, "the recipe is gone");
  }
});

console.log(failures ? `\n${failures} check(s) failed. Look for "${TITLE}" in the Skylight app and delete what is left.` : "\nAll checks passed. Nothing was left behind.");
process.exit(failures ? 1 : 0);
