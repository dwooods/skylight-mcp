// Live check of the library's calendar feed functions (1.30.0) against your own frame, on a PUBLIC test feed
// (a holidays calendar, for example) that is NOT already synced. Run from the clone after `npm run build`:
//   node scripts/library-feeds-live-check.mjs
// It asks for the address in a hidden prompt (never on the command line, never printed).
//
// WRITES, each read back, all undone by the end: adds the feed linked to one profile, tries the other scheme form
// of the same link (must be "already synced", nothing added), links a second profile, then removes the feed.
// While it runs (about two minutes) the test feed's events show on the family's devices under those profiles.
// If the address is already synced it stops before writing anything, so it can never remove a real feed.
// Uses the stored sign-in (macOS Keychain) and the settings file written by `init`.
// Prints booleans, counts, timings and pass/fail only: no address, id or name, so the output is safe to paste.
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";
import { promptHidden } from "../dist/prompt-hidden.js";

const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sky = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });

let failures = 0;
const check = (ok, text) => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); return ok; };
const info = (text) => console.log(`info ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const address = (await promptHidden("Paste the public test feed's address, then press Enter: ")).trim();
process.stderr.write("\n");
// Parts of the address that must never come back: the path and query, and the address itself.
const rest = address.replace(/^[a-z]+:\/\/[^/?#]+/i, "");
const leaks = (value) => { const s = JSON.stringify(value); return s.includes(address) || (rest.length > 3 && s.includes(rest)); };
const other = /^webcals?:/i.test(address) ? address.replace(/^webcals?:/i, "https:") : address.replace(/^https?:/i, "webcal:");

const profiles = await sky.profiles.list();
if (profiles.length < 2) { console.error("Needs at least two profiles."); process.exit(2); }
const [p1, p2] = [profiles[0].label, profiles[1].label];
const before = await sky.calendar.sources();
info(`sources before: ${before.length} (${before.filter((s) => s.kind === "feed").length} feeds)`);

// 1. Preview: reads only.
const preview = await sky.calendar.previewAddFeed(address, { people: [p1] });
check(!leaks(preview), "previewAddFeed returns no part of the address");
check(/^[a-z]+:\/\/[^/]+$/.test(preview.host), "previewAddFeed returns scheme and host only");
if (preview.alreadySynced) {
  console.log("STOP this link is already synced on the frame. Nothing was written. Pick a feed that is not on the calendar.");
  process.exit(1);
}
check((await sky.calendar.sources()).length === before.length, "the preview added nothing");

let id = null;
try {
  // 2. Add with one person.
  const t0 = Date.now();
  const added = await sky.calendar.addFeed(address, { people: [p1] });
  info(`addFeed took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  id = added.id;
  check(added.status === "added", `addFeed status is "added" (got ${added.status})`);
  check(!leaks(added), "addFeed returns no part of the address");
  check(added.people.length === 1 && added.people[0] === p1, "addFeed linked exactly the one person asked for");
  check(typeof added.name === "string" && added.name.length > 0, "Skylight named the feed");
  const listed = (await sky.calendar.sources()).find((s) => s.id === id);
  check(listed?.kind === "feed" && listed.people.length === 1 && listed.people[0] === p1, "sources() shows the new feed with that person");
  check(listed?.host === added.host && !leaks(await sky.calendar.sources()), "sources() shows the same host and no part of the address");

  // 3. The other scheme form of the same link is the same feed.
  const otherPreview = await sky.calendar.previewAddFeed(other, { people: [p2] });
  check(otherPreview.alreadySynced === true, "the other scheme form previews as already synced");
  const again = await sky.calendar.addFeed(other, { people: [p2] });
  check(again.status === "already_synced" && again.id === id, "the other scheme form returns already_synced with the same id");
  check(again.people.length === 1 && again.people[0] === p1, "already_synced left the people unchanged");
  check((await sky.calendar.sources()).length === before.length + 1, "no second calendar was added");

  // 4. When do the feed's events show? Read-only polling, up to two minutes.
  const from = new Date().toLocaleDateString("en-CA", { timeZone: cfg.timezone });
  const to = new Date(Date.now() + 365 * 86_400_000).toLocaleDateString("en-CA", { timeZone: cfg.timezone });
  const tAdd = Date.now();
  let seen = 0;
  while (Date.now() - tAdd < 120_000) {
    const events = await sky.calendar.events({ from, to });
    seen = events.filter((e) => e.source === "feed" && e.labels.includes(added.name)).length;
    if (seen > 0) break;
    await sleep(15_000);
  }
  info(seen > 0 ? `the feed's events showed within ${Math.round((Date.now() - t0) / 1000)} s of the add (${seen} in the next year)` : "no events from the feed in the next year within about 2 minutes of the add");

  // 5. Change the people: both.
  const setPreview = await sky.calendar.previewSetFeedPeople(id, [p1, p2]);
  check(setPreview.changes === true && !leaks(setPreview), "previewSetFeedPeople shows a change and no address");
  const set = await sky.calendar.setFeedPeople(id, [p1, p2]);
  check(set.people.length === 2 && set.people.includes(p1) && set.people.includes(p2), "setFeedPeople linked both people (read back)");
  const same = await sky.calendar.previewSetFeedPeople(id, [p1, p2]);
  check(same.changes === false, "asking for the same people again is no change");
} catch (error) {
  failures++;
  console.log(`FAIL unexpected error: ${error?.name ?? "Error"} ${error?.code ?? ""}`);
  check(!leaks(String(error?.message ?? "")), "the error message carries no part of the address");
} finally {
  // 6. Remove (always, if it was added).
  if (id === null) {
    const found = (await sky.calendar.sources()).filter((s) => s.kind === "feed" && !before.some((b) => b.id === s.id));
    if (found.length === 1) id = found[0].id;
    if (found.length > 1) console.log("FAIL more than one new feed appeared; remove the test feed in the Skylight app.");
  }
  if (id !== null) {
    const rp = await sky.calendar.previewRemoveFeed(id);
    check(rp.feed.id === id && !leaks(rp), "previewRemoveFeed names the test feed and no address");
    const removed = await sky.calendar.removeFeed(id);
    check(removed.removed === true, "removeFeed read the feed back gone");
    const after = await sky.calendar.sources();
    check(after.length === before.length && !after.some((s) => s.id === id), "sources are back to what they were");
  }
}

console.log(failures === 0 ? "PASS" : `FAILED ${failures}`);
process.exit(failures === 0 ? 0 : 1);
