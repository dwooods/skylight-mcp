// Live check of a weekly event series on SEVERAL weekdays through the library, against your own frame. Run after `npm run build`:
//   node scripts/event-weekdays-live-check.mjs
// WRITES to the frame, then undoes itself. Creates ONE throwaway series on Skylight's own calendar (not Google):
// "ZZ weekdays series", Mon, Wed and Fri 7 to 8 PM, 2027-04-05 to 2027-04-23 (9 occurrences), unassigned. Then:
// changes the time of the whole series (scope all), edits one Wednesday (scope one), deletes another Wednesday
// (scope one), deletes from a later Wednesday on (scope future), and deletes the rest (scope all). Each step is read
// back and the other days are checked. A failure runs a cleanup that deletes whatever is left with that title in April
// 2027. Prints step results only: no ids, no stored text.
import { createSkylight } from "../dist/lib.js";
import { defaultCredentialStore } from "../dist/api/credential-store.js";
import { readConfigFile } from "../dist/config-file.js";

const TITLE = "ZZ weekdays series";
const MOVED = "ZZ weekdays series moved";
const FROM = "2027-04-01", TO = "2027-04-30";
const DAYS = ["2027-04-05", "2027-04-07", "2027-04-09", "2027-04-12", "2027-04-14", "2027-04-16", "2027-04-19", "2027-04-21", "2027-04-23"];
const cfg = await readConfigFile();
if (!cfg) { console.error("No settings file. Run `skylight-mcp init` first."); process.exit(2); }
const sk = createSkylight({ frameId: cfg.frameId, timezone: cfg.timezone, credential: defaultCredentialStore() });

let failed = 0;
const step = (name, ok, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ": " + extra : ""}`); if (!ok) failed++; return ok; };
const stop = () => { throw new Error("stop"); };
const must = (name, ok, extra) => { if (!step(name, ok, extra)) stop(); };
const errInfo = (e) => `${e?.name ?? "Error"}${e?.code ? " code=" + e.code : ""}`;
const rows = async () => (await sk.calendar.events({ from: FROM, to: TO })).filter((e) => e.title === TITLE || e.title === MOVED);
const dateOf = (e) => String(e.start).slice(0, 10);
const timeOf = (e) => String(e.start).slice(11, 16);
const at = (r, d) => r.find((e) => dateOf(e) === d);
const ref = (e) => ({ id: e.id, date: dateOf(e), version: e.version });
const dates = (r) => r.map(dateOf).sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const seriesOf = (r) => r.filter((e) => !e.detached);
const oneSeries = (r) => new Set(seriesOf(r).map((e) => e.seriesId)).size === 1 && seriesOf(r).every((e) => e.seriesId);
const rule = (e) => e.repeat && e.repeat.every === "week" && same(e.repeat.weekdays, ["MO", "WE", "FR"]) && e.repeat.interval === 1;

let started = false;
try {
  must("no event with the test titles in April 2027", (await rows()).length === 0);

  const input = { title: TITLE, start: `${DAYS[0]}T19:00`, end: `${DAYS[0]}T20:00`, calendar: "skylight", repeat: { every: "week", weekdays: ["MO", "WE", "FR"], until: DAYS[8] } };
  const p = await sk.calendar.previewCreate(input);
  must("preview: rule covers every day, dates are the 9 expected", p.repeat?.rule === `every week on Mon, Wed and Fri, last on ${DAYS[8]}` && same(p.repeat.first, DAYS), p.repeat?.rule);

  started = true;
  const created = await sk.calendar.create(input);
  step("create resolved with the rule on read", rule(created) && created.repeat.until === DAYS[8]);
  let r = await rows();
  must("read: 9 occurrences on exactly the previewed days (the 7 PM Friday the 23rd included)", same(dates(r), DAYS), `${r.length} found`);
  step("read: one seriesId across Mon, Wed and Fri", oneSeries(r));
  step("read: every occurrence shows weekdays MO,WE,FR and until the 23rd", r.every((e) => rule(e) && e.repeat.until === DAYS[8]));
  step("read: all at 19:00 local", r.every((e) => timeOf(e) === "19:00"));

  const ua = await sk.calendar.update({ ...ref(at(r, DAYS[3])), scope: "all", changes: { start: `${DAYS[3]}T18:00`, end: `${DAYS[3]}T19:00` } });
  r = await rows();
  step("update scope all (time 6 PM): resolved", !!ua);
  step("update scope all: still the same 9 days, all at 18:00, still MO,WE,FR", same(dates(r), DAYS) && r.every((e) => timeOf(e) === "18:00" && rule(e)), `${r.length} found`);

  await sk.calendar.update({ ...ref(at(r, DAYS[4])), scope: "one", changes: { title: MOVED } });
  r = await rows();
  const wed = at(r, DAYS[4]);
  step("update scope one on Wed 14th: that day detached, renamed, no rule", !!wed && wed.detached === true && wed.title === MOVED && wed.repeat === null);
  step("update scope one: the other 8 days unchanged in one series", same(dates(seriesOf(r)), DAYS.filter((d) => d !== DAYS[4])) && oneSeries(r) && seriesOf(r).every((e) => e.title === TITLE));

  await sk.calendar.delete({ ...ref(at(r, DAYS[1])), scope: "one" });
  r = await rows();
  step("delete scope one on Wed 7th: only that day gone", same(dates(r), DAYS.filter((d) => d !== DAYS[1])));

  await sk.calendar.delete({ ...ref(at(r, DAYS[7])), scope: "future" });
  r = await rows();
  step("delete scope future from Wed 21st: 21st and 23rd gone, Mon 19th and earlier stay", same(dates(r), DAYS.filter((d) => d !== DAYS[1] && d !== DAYS[7] && d !== DAYS[8])), `${r.length} left`);

  await sk.calendar.delete({ ...ref(at(r, DAYS[3])), scope: "all" });
  r = await rows();
  step("delete scope all from Mon 12th: nothing left (the detached 14th included)", r.length === 0, `${r.length} left`);
} catch (e) {
  if (e?.message !== "stop") step("unexpected error", false, errInfo(e));
} finally {
  if (started) {
    let left = [];
    try {
      for (let i = 0; i < 12; i++) {
        left = await rows();
        if (left.length === 0) break;
        const e = left[0];
        await sk.calendar.delete(e.detached || !e.recurring ? ref(e) : { ...ref(e), scope: "all" });
      }
      left = await rows();
      if (left.length > 0 || failed > 0) step("cleanup", left.length === 0, left.length ? `${left.length} event(s) left: delete "${TITLE}" in April 2027 in the app` : "nothing left");
    } catch (e) { step("cleanup", false, `${errInfo(e)}; delete "${TITLE}" in April 2027 in the app`); }
  }
}
console.log(failed === 0 ? "\nPASS: create, every scope and the read matched on independent reads." : `\nFAIL: ${failed} step(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
