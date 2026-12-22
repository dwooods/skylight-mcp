// Live check of the library's chores, lists, rewards, Task Box and message functions against your own frame.
// Run from the clone after `npm run build`:
//   node scripts/library-household-live-check.mjs              everything except messages
//   node scripts/library-household-live-check.mjs --later-message   also schedules a weekly message 60 days ahead, edits and deletes it
//   node scripts/library-household-live-check.mjs --event      also makes a one-off and a weekly event on Skylight's own calendar 60 days ahead
//   node scripts/library-household-live-check.mjs --message    also sends one message, which SHOWS ON EVERY DEVICE
//
// WRITES, each read back, all undone by the end: chores about 60 days ahead (a one-off, an Up for Grabs, a daily
// and a weekly one with an end, and a weekly routine; days are marked done and not done, edited and skipped), one
// reward and one Task Box template, all for the first profile and all titled "Live check, delete me". Nothing that
// was there before is changed. With --list it also makes a list of that name with one item, and deletes both.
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
// A write that did not show in a read: the clean-up only deletes what a read shows, so it may be left behind.
let unseen = false;
const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); return ok; };
const step = async (name, fn) => {
  try { return await fn(); } catch (error) { check(false, `${name}: ${error?.name ?? "Error"} ${error?.code ?? ""} ${error?.status ?? ""}`);
    if (error?.code === "not_confirmed" || error?.code === "outcome_unknown") { unseen = true; }
    return undefined;
  }
};
const dateIn = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: cfg.timezone });
const date = dateIn(60);
const end = dateIn(66);

const profile = (await sky.profiles.list())[0];
if (!profile) { console.error("Needs at least one profile."); process.exit(2); }
const profileIds = [profile.id];
const chores = () => sky.chores.list({ from: date, to: end });
const mine = async () => (await chores()).filter((c) => c.title === TITLE);
if ((await mine()).length || (await sky.rewards.list()).some((r) => r.title === TITLE) || (await sky.taskBox.list()).some((t) => t.title === TITLE) || (await sky.lists.list()).some((l) => l.label === TITLE)) {
  console.error(`Something titled "${TITLE}" is already there. Delete it in the Skylight app first. Nothing was written.`);
  process.exit(1);
}
const choresBefore = (await chores()).length;

await step("one-off chore", async () => {
  const [c] = await sky.chores.create({ title: TITLE, date, time: "17:30", profileIds, points: 2 });
  check(c.date === date && c.points === 2 && c.profile === profile.label, "chores.create stored the date, stars and person");
  let now = await sky.chores.setDone({ id: c.id, date, version: c.version, done: true });
  check(now.done && now.id === c.id, "chores.setDone marked a one-off done");
  now = await sky.chores.setDone({ id: c.id, date, version: now.version, done: false });
  now = await sky.chores.update({ id: c.id, date, version: now.version, points: 3, newDate: dateIn(61) });
  check(now.id === c.id && now.points === 3 && now.date === dateIn(61), "chores.update moved a one-off and changed its stars");
  now = await sky.chores.update({ id: c.id, date: now.date, version: now.version, newDate: date });
  const code = await sky.chores.delete({ id: c.id, date, version: "0" }).then(() => "deleted", (e) => e.code);
  check(code === "stale", `a wrong version is refused as stale (got ${code})`);
  if (code !== "deleted") check((await sky.chores.delete({ id: c.id, date, version: now.version })).deleted, "chores.delete read back gone");
});

await step("Up for Grabs", async () => {
  const [c] = await sky.chores.create({ title: TITLE, date, upForGrabs: true, description: "Live check", emoji: "🧪" });
  check(c.upForGrabs && c.profile === null && c.description === "Live check" && c.emoji === "🧪", "chores.create stored an Up for Grabs chore with notes and an emoji");
  check((await sky.chores.delete({ id: c.id, date, version: c.version })).deleted, "it was deleted");
});

await step("daily chore", async () => {
  // Days 60 to 63. The last day is the one that proves the end date is not off by one.
  const days = async () => (await mine()).map((c) => c.date).sort().join(" ");
  const [first] = await sky.chores.create({ title: TITLE, date, profileIds, points: 1, repeat: { every: "day", until: dateIn(63) } });
  check(first.recurring && (await days()) === [60, 61, 62, 63].map(dateIn).join(" "), "a daily chore falls on its first to its last day, and no later");
  const refused = await sky.chores.delete({ id: first.id, date, version: first.version }).then(() => "deleted", (e) => e.code);
  check(refused === "scope_required", `the first day is not deleted without a scope (got ${refused})`);
  if (refused === "deleted") return;
  const skipped = await sky.chores.skip({ id: first.id, date, version: first.version });
  check(skipped.skipped, "chores.skip skipped one day");
  const on = async (day) => (await mine()).find((c) => c.date === day);
  const third = await on(dateIn(62));
  const edited = await sky.chores.update({ id: third.id, date: third.date, version: third.version, points: 4 });
  check(edited.points === 4 && (await on(dateIn(61)))?.points === 1 && (await on(dateIn(63)))?.points === 4, "chores.update changed that day and later ones, and no earlier one");
  const last = await on(dateIn(63));
  await sky.chores.delete({ id: last.id, date: last.date, version: last.version, scope: "one" });
  check((await days()) === [60, 61, 62].map(dateIn).join(" "), "scope one deleted that day only");
  for (const day of [62, 60]) {
    const c = await on(dateIn(day));
    if (c) await sky.chores.delete({ id: c.id, date: c.date, version: c.version, scope: "all" });
  }
  check((await mine()).length === 0, "scope all deleted both halves of the series");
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
  const e = await sky.rewards.update({ id: r.id, version: r.version, points: 1, description: "Live check" });
  check(e.points === 1 && e.description === "Live check" && e.title === TITLE && e.profileId === profile.id, "rewards.update changed the cost and kept the rest");
  // One star in, one star out: the balance and the lifetime count end where they started.
  const stars = async () => (await sky.rewards.balances()).find((b) => b.profileId === profile.id);
  const before = await stars();
  const given = await sky.rewards.adjustStars({ profileId: profile.id, by: 1, balance: before.balance });
  check(given.balance === before.balance + 1, "rewards.adjustStars gave one star");
  let open = e;
  await step("redeem", async () => {
    const done = await sky.rewards.redeem({ id: e.id, version: e.version });
    check(done.redeemedAt !== null && (await stars()).balance === before.balance, "rewards.redeem spent it");
    open = await sky.rewards.unredeem({ id: done.id, version: done.version });
    check(open.redeemedAt === null && (await stars()).balance === before.balance + 1, "rewards.unredeem gave it back");
  });
  const now = await stars();
  if (now.balance === before.balance + 1) await sky.rewards.adjustStars({ profileId: profile.id, by: -1, balance: now.balance });
  const after = await stars();
  check(after.balance === before.balance && after.lifetime === before.lifetime, "the star balance and lifetime count are back to what they were");
  check((await sky.rewards.delete({ id: open.id, version: open.version })).deleted, "rewards.delete read back gone");
});

await step("weekly chore", async () => {
  let [c] = await sky.chores.create({ title: TITLE, date, profileIds, repeat: { every: "week", until: dateIn(66) } });
  check(c.recurring && (await mine()).length === 1, "a weekly chore falls once in its first week");
  c = await sky.chores.update({ id: c.id, date, version: c.version, time: "10:00" });
  check(c.time?.slice(0, 5) === "10:00", "chores.update changed its time");
  check((await sky.chores.delete({ id: c.id, date, version: c.version, scope: "future" })).deleted, "scope future read back gone");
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

if (process.argv.includes("--list")) {
  await step("list", async () => {
    let l = await sky.lists.create({ label: TITLE, kind: "to_do" });
    l = await sky.lists.update({ id: l.id, version: l.version, color: "#2178af" });
    check(l.label === TITLE && l.kind === "to_do" && l.color?.toLowerCase() === "#2178af", "lists.update changed the color and kept the rest");
    let i = await sky.lists.createItem({ listId: l.id, label: "One" });
    i = await sky.lists.updateItem({ listId: l.id, id: i.id, version: i.version, label: "Two", done: true });
    check(i.done && i.label === "Two", "lists.updateItem renamed and checked off");
    i = await sky.lists.updateItem({ listId: l.id, id: i.id, version: i.version, section: "Live check" });
    check(i.done && i.section === "Live check", "lists.updateItem moved it to a section");
    check((await sky.lists.deleteItems({ listId: l.id, items: [{ id: i.id, version: i.version }] })).deleted && (await sky.lists.items(l.id)).length === 0, "lists.deleteItems read back gone");
    l = await sky.lists.update({ id: l.id, version: l.version, kind: "other", hidden: true });
    check(l.kind === "other" && l.hidden, "lists.update hid the list and made it type Other");
    check((await sky.lists.delete({ id: l.id, version: l.version })).deleted, "lists.delete read back gone");
  });
} else console.log("info lists were not written; add --list to check them (the test list is deleted again)");

const LATER = process.argv.includes("--later-message");
if (LATER) {
  await step("later message", async () => {
    // In the evening, where the last day is the one a wrong end date would lose.
    const days = async () => (await sky.messages.list({ from: date, to: dateIn(82) })).filter((m) => m.text.startsWith(TITLE)).map((m) => `${m.text.length} ${new Date(m.deliverAt).toLocaleDateString("en-CA", { timeZone: cfg.timezone })}`).sort().join(" ");
    const want = (text) => [60, 67, 74].map((d) => `${text.length} ${dateIn(d)}`).join(" ");
    const m = await sky.messages.create({ text: TITLE, profileIds, sendAt: `${date}T19:30`, repeatWeeklyUntil: dateIn(74) });
    check(m.recurring && (await days()) === want(TITLE), "a weekly message shows on its first to its last day, and no later");
    const edited = `${TITLE} (edited)`;
    const second = (await sky.messages.list({ from: dateIn(67), to: dateIn(67) })).find((x) => x.id === m.id);
    const u = await sky.messages.update({ id: second.id, version: second.version, date: dateIn(67), text: edited });
    check(u.text === edited && (await days()) === want(edited), "messages.update from the second day changed every day and moved none");
    check((await sky.messages.delete({ id: u.id, version: u.version, date: dateIn(67) })).deleted && (await days()) === "", "messages.delete read back gone on every day");
  });
} else console.log("info no message was scheduled; add --later-message to check that (60 days ahead, deleted again)");

const EVENT = process.argv.includes("--event");
const events = async () => (await sky.calendar.events({ from: date, to: dateIn(75) })).filter((e) => e.title === TITLE);
if (EVENT) {
  await step("event", async () => {
    let e = await sky.calendar.create({ title: TITLE, start: `${date}T10:00`, end: `${date}T11:00`, calendar: "skylight", profileIds, countdown: true });
    check(e.countdown === true, "calendar.create turned a countdown on");
    e = await sky.calendar.update({ id: e.id, date, version: e.version, changes: { countdown: false } });
    check(e.countdown === false, "calendar.update turned it off");
    await sky.calendar.delete({ id: e.id, date, version: e.version });
  });
  await step("series notes", async () => {
    let e = await sky.calendar.create({ title: TITLE, start: `${date}T10:00`, end: `${date}T11:00`, calendar: "skylight", profileIds, repeat: { every: "week", until: dateIn(74) } });
    // Notes are not part of the read, but each day's version covers them.
    const old = new Set((await events()).map((x) => x.version));
    e = await sky.calendar.update({ id: e.id, date, version: e.version, scope: "all", changes: { notes: "Live check" } });
    const all = await events();
    check(old.size === 3 && all.length === 3 && all.every((x) => !old.has(x.version)), "calendar.update changed the notes on every day of a series");
    await sky.calendar.delete({ id: e.id, date, version: e.version, scope: "all" });
    check((await events()).length === 0, "both test events read back gone");
  });
} else console.log("info no event was written; add --event to check countdowns and series notes (60 days ahead, deleted again)");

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
  // One at a time with a fresh read: a series goes in one delete, and an edited one is two series.
  for (let left = await mine(), tries = 0; left.length && tries < 10; left = await mine(), tries++) {
    const c = left[0];
    await sky.chores.delete({ id: c.id, date: c.date, version: c.version, ...(c.recurring ? { scope: "all" } : {}) });
  }
  for (const r of await sky.rewards.list()) if (r.title === TITLE) await sky.rewards.delete({ id: r.id, version: r.version });
  for (const t of await sky.taskBox.list()) if (t.title === TITLE) await sky.taskBox.delete({ id: t.id, version: t.version });
  if (LATER) {
    for (const d of [60, 67, 74]) for (const m of await sky.messages.list({ from: dateIn(d), to: dateIn(d) })) if (m.text.startsWith(TITLE)) await sky.messages.delete({ id: m.id, version: m.version, date: dateIn(d) });
  }
  if (EVENT) {
    for (let left = await events(), tries = 0; left.length && tries < 6; left = await events(), tries++) {
      const e = left[0];
      await sky.calendar.delete({ id: e.id, date: e.start.slice(0, 10), version: e.version, ...(e.recurring ? { scope: "all" } : {}) });
    }
  }
  if (process.argv.includes("--message")) {
    for (const m of await sky.messages.list({ from: dateIn(-1), to: dateIn(0) })) if (m.text.startsWith(TITLE)) await sky.messages.delete({ id: m.id, version: m.version });
  }
  if (process.argv.includes("--list")) {
    for (const l of await sky.lists.list()) if (l.label === TITLE) await sky.lists.delete({ id: l.id, version: l.version });
  }
  check((await chores()).length === choresBefore, "the chore count is back to what it was");
});

if (unseen) console.log(`info a write could not be read back, so something titled "${TITLE}" may still be saved where the clean-up cannot see it`);
console.log(failures === 0 ? "PASS" : `FAILED ${failures}`);
process.exit(failures === 0 ? 0 : 1);
