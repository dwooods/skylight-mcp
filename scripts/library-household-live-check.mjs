// Live check of the library's chores, rewards, Task Box and message functions against your own frame.
// Run from the clone after `npm run build`:
//   node scripts/library-household-live-check.mjs              everything except messages
//   node scripts/library-household-live-check.mjs --message    also sends one message, which SHOWS ON EVERY DEVICE
//
// WRITES, each read back, all undone by the end: one chore and one weekly routine about 60 days ahead (one day of
// the routine is marked done, then not done), one reward and one Task Box template, all for the first profile and
// all titled "Live check, delete me". Nothing that was there before is changed.
// Uses the stored sign-in (macOS Keychain) and the settings file written by `init`.
// Prints pass/fail, counts and error codes only: no id, name or text of yours, so the output is safe to paste.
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
  try { return await fn(); } catch (error) { check(false, `${name}: ${error?.name ?? "Error"} ${error?.code ?? ""} ${error?.status ?? ""}`); return undefined; }
};
const dateIn = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: cfg.timezone });
const date = dateIn(60);
const end = dateIn(66);

const profile = (await sky.profiles.list())[0];
if (!profile) { console.error("Needs at least one profile."); process.exit(2); }
const profileIds = [profile.id];
const chores = () => sky.chores.list({ from: date, to: end });
const mine = async () => (await chores()).filter((c) => c.title === TITLE);
if ((await mine()).length || (await sky.rewards.list()).some((r) => r.title === TITLE) || (await sky.taskBox.list()).some((t) => t.title === TITLE)) {
  console.error(`Something titled "${TITLE}" is already there. Delete it in the Skylight app first. Nothing was written.`);
  process.exit(1);
}
const choresBefore = (await chores()).length;

await step("one-off chore", async () => {
  const [c] = await sky.chores.create({ title: TITLE, date, time: "17:30", profileIds, points: 2 });
  check(c.date === date && c.points === 2 && c.profile === profile.label, "chores.create stored the date, stars and person");
  const code = await sky.chores.delete({ id: c.id, date, version: "0" }).then(() => "deleted", (e) => e.code);
  check(code === "stale", `a wrong version is refused as stale (got ${code})`);
  if (code !== "deleted") check((await sky.chores.delete({ id: c.id, date, version: c.version })).deleted, "chores.delete read back gone");
});

await step("routine", async () => {
  const [r] = await sky.chores.createRoutine({ title: TITLE, date, profileIds, days: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"], timeOfDay: "morning", points: 1 });
  check(r.routine && r.recurring && r.date === date, "chores.createRoutine stored a routine from the first day");
  let day = r;
  await step("setDone", async () => {
    day = await sky.chores.setDone({ id: r.id, date: r.date, version: r.version, done: true });
    check(day.done, "chores.setDone marked one day done");
    day = await sky.chores.setDone({ id: day.id, date: r.date, version: day.version, done: false });
    check(!day.done, "chores.setDone marked it not done again");
  });
  const now = (await mine()).find((c) => c.id === day.id);
  check(now !== undefined && (await sky.chores.delete({ id: now.id, date: now.date, version: now.version, scope: "all" })).deleted, "chores.delete with scope all read back gone");
});

await step("reward", async () => {
  const [r] = await sky.rewards.create({ title: TITLE, points: 100, profileIds });
  check(r.points === 100 && r.profileId === profile.id, "rewards.create stored the cost and the person");
  check((await sky.rewards.delete({ id: r.id, version: r.version })).deleted, "rewards.delete read back gone");
});

await step("Task Box", async () => {
  const t = await sky.taskBox.create({ title: TITLE, points: 1 });
  check(t.points === 1 && !t.routine, "taskBox.create stored the template");
  check((await sky.taskBox.delete({ id: t.id, version: t.version })).deleted, "taskBox.delete read back gone");
});

await step("reads", async () => {
  check(Array.isArray(await sky.rewards.balances()), "rewards.balances answered");
  check(Array.isArray(await sky.messages.list({ from: dateIn(-30), to: dateIn(0) })), "messages.list answered");
  const recipe = (await sky.meals.recipes())[0];
  if (recipe) check((await sky.meals.recipe(recipe.id)).id === recipe.id, "meals.recipe returned the recipe asked for");
  else console.log("info no recipes on this frame, so meals.recipe was not checked");
});

if (process.argv.includes("--message")) {
  await step("message", async () => {
    const m = await sky.messages.create({ text: TITLE });
    check(m.toEveryone && m.text === TITLE, "messages.create stored the text for everyone");
    const u = await sky.messages.update({ id: m.id, version: m.version, text: `${TITLE} (edited)` });
    check(u.text.endsWith("(edited)"), "messages.update changed the text");
    check((await sky.messages.delete({ id: u.id, version: u.version })).deleted, "messages.delete read back gone");
  });
} else console.log("info messages were not sent; add --message to check them (it shows on every device)");

// Whatever a failed step left behind, by the one title this script uses (checked absent at the start).
await step("clean-up", async () => {
  const seen = new Set();
  for (const c of await mine()) {
    const series = c.id.split("-")[0];
    if (seen.has(series)) continue;
    seen.add(series);
    await sky.chores.delete({ id: c.id, date: c.date, version: c.version, ...(c.id.includes("-") ? { scope: "all" } : {}) });
  }
  for (const r of await sky.rewards.list()) if (r.title === TITLE) await sky.rewards.delete({ id: r.id, version: r.version });
  for (const t of await sky.taskBox.list()) if (t.title === TITLE) await sky.taskBox.delete({ id: t.id, version: t.version });
  if (process.argv.includes("--message")) {
    for (const m of await sky.messages.list({ from: dateIn(-1), to: dateIn(0) })) if (m.text.startsWith(TITLE)) await sky.messages.delete({ id: m.id, version: m.version });
  }
  check((await chores()).length === choresBefore, "the chore count is back to what it was");
});

console.log(failures === 0 ? "PASS" : `FAILED ${failures}`);
process.exit(failures === 0 ? 0 : 1);
