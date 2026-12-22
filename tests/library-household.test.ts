/**
 * The library's chores, rewards, Task Box and message functions, against a small stateful stand-in for
 * Skylight: writes change what the next read returns, so a read-back that is not really checked shows.
 * Request bodies are compared with the captured ones. The packed-package checks (surface, pinned host)
 * are in library-importer.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBackPolicy } from "../src/api/endpoints/source-calendars.js";
import { createSkylight, type Skylight } from "../src/lib.js";

readBackPolicy.delayMs = 0;

type Rec = { id: string; type: string; attributes: Record<string, any>; relationships?: Record<string, any> };
type Call = { method: string; path: string; query: string; body: any };
const SECRET = "SKYLIGHT-SAYS-person.one@example.com";

let calls: Call[];
let db: { chores: Rec[]; rewards: Rec[]; items: Rec[]; nudges: Rec[]; categories: Rec[] };
/** What happens to the next writes: "ok", a status, "lost" (written, then the connection drops), "dropped" (never written) or "ignored" (accepted, not stored). */
let mode: "ok" | number | "lost" | "dropped" | "ignored";
let nextId: number;
let failReads: string | null;
let sky: Skylight;

const cat = (id: string) => ({ category: { data: { type: "category", id } } });
const chore = (id: string, over: Record<string, unknown> = {}, who: string | null = "11"): Rec => ({
  id,
  type: "chore",
  attributes: { summary: "Dishes", status: "pending", start: "2037-03-02", start_time: null, recurring: id.includes("-"), routine: false, reward_points: 2, up_for_grabs: false, ...over },
  relationships: who ? cat(who) : { category: { data: null } },
});
const nudge = (id: string, over: Record<string, unknown> = {}, rel: Record<string, unknown> = {}): Rec => ({
  id,
  type: "nudge",
  attributes: { body: "Dinner at six", deliver_at: new Date().toISOString(), rrule: null, voice_kind: "silent", recurring: false, all_profiles: true, all_devices: true, audio_url: "https://storage.example.com/signed?secret=1", ...over },
  relationships: { categories: { data: [] }, sender_category: { data: null }, ...rel },
});

function apply(method: string, path: string, query: URLSearchParams, body: any): unknown {
  const id = () => String(nextId++);
  if (method === "POST" && path === "/chores/create_multiple") {
    const made = body.category_ids.map((c: string) => chore(id(), { summary: body.summary, start: body.start, start_time: body.start_time, routine: body.routine, reward_points: body.reward_points ?? null, recurring: Boolean(body.recurrence_set) }, c));
    for (const m of made) {
      if (!body.recurrence_set) db.chores.push(m);
      // A series is listed by occurrence, latest first here, to prove the earliest is picked.
      else for (const day of ["2037-03-06", "2037-03-04"]) db.chores.push({ ...m, id: `${m.id}-${day}-0600`, attributes: { ...m.attributes, start: day } });
    }
    return { data: made };
  }
  if (method === "PUT" && path.endsWith("/completions")) {
    const occ = `${path.split("/")[2]}-${body.instance_date}-${body.instance_time.replace(":", "")}`;
    const c = db.chores.find((x) => x.id === occ)!;
    c.attributes.status = body.status;
    return { data: c };
  }
  if (method === "DELETE" && path.startsWith("/chores/")) {
    const target = path.split("/")[2]!;
    const [series, ...rest] = target.split("-");
    const day = rest.slice(0, 3).join("-");
    const scope = query.get("apply_to");
    db.chores = db.chores.filter((c) => (scope === null ? c.id !== target : c.id.split("-")[0] !== series || (scope === "future" && c.attributes.start < day)));
    return {};
  }
  if (method === "POST" && path === "/rewards") {
    const made = body.category_ids.map((c: string) => ({ id: id(), type: "reward", attributes: { name: body.name, point_value: body.point_value, respawn_on_redemption: body.respawn_on_redemption }, relationships: cat(c) }));
    db.rewards.push(...made);
    return { data: made };
  }
  if (method === "POST" && path === "/task_box/items") {
    const made = { id: id(), type: "task_box_item", attributes: { ...body } };
    db.items.push(made);
    return { data: made };
  }
  if (method === "POST" && path === "/nudges") {
    const { category_ids, sender_category_id, ...attributes } = body;
    const made = nudge(id(), attributes, {
      categories: { data: (category_ids ?? []).map((c: string) => ({ type: "category", id: c })) },
      sender_category: { data: sender_category_id ? { type: "category", id: sender_category_id } : null },
    });
    db.nudges.push(made);
    return { data: made };
  }
  if (method === "PATCH" && path.startsWith("/nudges/")) {
    const n = db.nudges.find((x) => x.id === path.split("/")[2])!;
    n.attributes.body = body.body;
    if (body.sender_category_id) n.relationships!.sender_category = { data: { type: "category", id: body.sender_category_id } };
    return { data: n };
  }
  const target = path.split("/").pop();
  if (method === "DELETE" && path.startsWith("/rewards/")) db.rewards = db.rewards.filter((r) => r.id !== target);
  else if (method === "DELETE" && path.startsWith("/task_box/items/")) db.items = db.items.filter((r) => r.id !== target);
  else if (method === "DELETE" && path.startsWith("/nudges/")) db.nudges = db.nudges.filter((r) => r.id !== target);
  else throw new Error(`the stand-in has no ${method} ${path}`);
  return {};
}

function read(path: string, q: URLSearchParams): unknown {
  if (path === "/chores") return { data: db.chores.filter((c) => c.attributes.start >= q.get("after")! && c.attributes.start <= q.get("before")!), included: db.categories };
  if (path === "/categories") return { data: db.categories };
  if (path === "/rewards") return { data: db.rewards };
  if (path === "/reward_points") return [{ category_id: 11, current_point_balance: 12, lifetime_points_earned: 40 }, { category_id: 13, current_point_balance: 0, lifetime_points_earned: 0 }];
  if (path === "/task_box/items") return { data: db.items };
  if (path === "/nudges") return { data: db.nudges.filter((n) => Date.parse(n.attributes.deliver_at) >= Date.parse(q.get("after")!) && Date.parse(n.attributes.deliver_at) <= Date.parse(q.get("before")!)) };
  if (path === "/meals/recipes/8") return { data: { id: "8", type: "meal_recipe", attributes: { summary: "Soup", description: "Boil.\nServe." }, relationships: { meal_category: { data: { id: "3", type: "meal_category" } } } } };
  if (path === "/meals/categories") return { data: [{ id: "3", type: "meal_category", attributes: { label: "Dinner" } }] };
  throw new Error(`the stand-in has no GET ${path}`);
}

beforeEach(() => {
  calls = [];
  mode = "ok";
  nextId = 900;
  failReads = null;
  const profile = (id: string, label: string, linked = true): Rec => ({ id, type: "category", attributes: { label, color: "#fff", linked_to_profile: linked } });
  db = {
    chores: [chore("7"), chore("8-2037-03-02-0600", { summary: "Teeth", routine: true, reward_points: 1 }), chore("8-2037-03-03-0600", { summary: "Teeth", routine: true, reward_points: 1, start: "2037-03-03" })],
    rewards: [{ id: "21", type: "reward", attributes: { name: "Movie night", point_value: 50, respawn_on_redemption: true }, relationships: cat("11") }],
    items: [{ id: "31", type: "task_box_item", attributes: { summary: "Feed the cat", emoji_icon: "🐈", routine: false, reward_points: null } }],
    nudges: [nudge("41")],
    categories: [profile("11", "Alex"), profile("12", "Sam"), profile("13", "person.two@example.com"), profile("90", "Team", false)],
  };
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    expect(u.origin).toBe("https://app.ourskylight.com");
    const path = u.pathname.replace("/api/frames/123", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, path, query: u.search, body });
    if (method === "GET") {
      if (failReads === path) return new Response(SECRET, { status: 500 });
      return new Response(JSON.stringify(read(path, u.searchParams)), { status: 200 });
    }
    if (typeof mode === "number") return new Response(JSON.stringify({ errors: [SECRET] }), { status: mode });
    if (mode === "dropped") throw new TypeError("fetch failed");
    if (mode === "ignored") {
      const saved = structuredClone(db);
      const answer = apply(method, path, u.searchParams, body);
      db = saved;
      return new Response(JSON.stringify(answer), { status: 200 });
    }
    const answer = apply(method, path, u.searchParams, body);
    if (mode === "lost") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(answer), { status: 200 });
  });
  sky = createSkylight({ frameId: "123", timezone: "America/Los_Angeles", credential: { token: "tok-test-1" } });
});
afterEach(() => vi.unstubAllGlobals());

const writes = (): Call[] => calls.filter((c) => c.method !== "GET");
async function fail(fn: () => Promise<unknown>): Promise<{ name: string; code: string; message: string; ids?: string[]; eventId?: string; status?: number }> {
  try {
    await fn();
  } catch (error) {
    const e = error as any;
    expect(e.message).not.toContain(SECRET);
    return { name: e.name, code: e.code, message: e.message, ids: e.ids, eventId: e.eventId, status: e.status };
  }
  throw new Error("expected a refusal");
}
const day = "2037-03-02";
const teeth = async () => (await sky.chores.list({ date: day })).find((c) => c.title === "Teeth")!;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

/** Every create, with valid input, so one test covers what all of them must do. */
const creates: Array<[string, (s: Skylight, input: any) => Promise<unknown>, (s: Skylight, input: any) => Promise<unknown>, Record<string, unknown>]> = [
  ["chores.create", (s, i) => s.chores.previewCreate(i), (s, i) => s.chores.create(i), { title: "Sweep", date: day, profileIds: ["11"] }],
  ["chores.createRoutine", (s, i) => s.chores.previewCreateRoutine(i), (s, i) => s.chores.createRoutine(i), { title: "Stretch", date: day, profileIds: ["11"], days: ["WE", "FR"], timeOfDay: "morning" }],
  ["rewards.create", (s, i) => s.rewards.previewCreate(i), (s, i) => s.rewards.create(i), { title: "Ice cream", points: 20, profileIds: ["11"] }],
  ["taskBox.create", (s, i) => s.taskBox.previewCreate(i), (s, i) => s.taskBox.create(i), { title: "Water plants" }],
  ["messages.create", (s, i) => s.messages.previewCreate(i), (s, i) => s.messages.create(i), { text: "Shoes on" }],
];

/** Every delete, on a record that exists. */
const deletes: Array<[string, (s: Skylight) => Promise<any>, (s: Skylight, ref: any) => Promise<unknown>, (s: Skylight, ref: any) => Promise<unknown>]> = [
  ["chores.delete", async (s) => { const c = (await s.chores.list({ date: day })).find((x) => x.id === "7")!; return { id: c.id, date: day, version: c.version }; }, (s, r) => s.chores.previewDelete(r), (s, r) => s.chores.delete(r)],
  ["rewards.delete", async (s) => { const r = (await s.rewards.list())[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.rewards.previewDelete(r), (s, r) => s.rewards.delete(r)],
  ["taskBox.delete", async (s) => { const r = (await s.taskBox.list())[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.taskBox.previewDelete(r), (s, r) => s.taskBox.delete(r)],
  ["messages.delete", async (s) => { const r = (await s.messages.list({ from: today(), to: today() }))[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.messages.previewDelete(r), (s, r) => s.messages.delete(r)],
];

describe("library reads: rewards, stars, Task Box, messages, recipe text", () => {
  it("returns plain fields with names, and never the audio link or an email-shaped name", async () => {
    db.nudges.push(nudge("42", { all_profiles: false, recurring: true, rrule: "FREQ=DAILY", voice_kind: "kirk_voice" }, { categories: { data: [{ id: "12" }, { id: "13" }] }, sender_category: { data: { id: "11" } } }));
    const all = {
      rewards: await sky.rewards.list(),
      balances: await sky.rewards.balances(),
      items: await sky.taskBox.list(),
      messages: await sky.messages.list({ from: today(), to: today() }),
      recipe: await sky.meals.recipe("8"),
    };
    expect(all.rewards).toEqual([{ id: "21", title: "Movie night", points: 50, profile: "Alex", profileId: "11", respawns: true, version: expect.any(String) }]);
    expect(all.balances).toEqual([{ profileId: "11", profile: "Alex", balance: 12, lifetime: 40 }, { profileId: "13", profile: "Calendar", balance: 0, lifetime: 0 }]);
    expect(all.items).toEqual([{ id: "31", title: "Feed the cat", emoji: "🐈", routine: false, points: null, version: expect.any(String) }]);
    expect(all.messages[1]).toMatchObject({ id: "42", toEveryone: false, profiles: ["Sam", "Calendar"], profileIds: ["12", "13"], from: "Alex", readAloud: true, recurring: true });
    expect(all.recipe).toEqual({ id: "8", title: "Soup", description: "Boil.\nServe.", category: "Dinner" });
    const text = JSON.stringify(all);
    expect(text).not.toContain("storage.example.com");
    expect(text).not.toContain("person.two");
    expect(writes()).toEqual([]);
  });

  it("refuses a bad message range and a recipe id that is not a number, before any request", async () => {
    for (const range of [{ from: "2037-03-05", to: "2037-03-04" }, { from: "2037-01-01", to: "2037-02-01" }, { from: "https://x.example", to: "2037-02-01" }]) expect((await fail(() => sky.messages.list(range))).code).toBe("bad_input");
    await expect(sky.meals.recipe("8/../../x")).rejects.toThrow(/numeric/);
    expect(calls).toEqual([]);
  });
});

describe("library creates", () => {
  it.each(creates)("%s: the preview writes nothing; the commit writes once and returns what was stored", async (_n, preview, commit, input) => {
    const p = (await preview(sky, input)) as { action: string; effect: string };
    expect(p.action).toBe("create");
    expect(p.effect).toContain(String(input.title ?? input.text));
    expect(writes()).toEqual([]);
    const made = [await commit(sky, input)].flat() as Array<{ title?: string; text?: string; version: string }>;
    expect(writes()).toHaveLength(1);
    expect(made[0]!.title ?? made[0]!.text).toBe(input.title ?? input.text);
    expect(made[0]!.version).toBeTruthy();
  });

  it.each(creates)("%s: a lost answer resolves when the record is there, and is outcome_unknown when it is not", async (_n, _p, commit, input) => {
    mode = "lost";
    await expect(commit(sky, input)).resolves.toBeTruthy();
    mode = "dropped";
    expect((await fail(() => commit(sky, { ...input, ...(input.text ? { text: "Another" } : { title: "Another" }) }))).code).toBe("outcome_unknown");
    expect(writes()).toHaveLength(2); // never sent twice
  });

  it.each(creates)("%s: an identical record already there is not taken for the new one", async (_n, _p, commit, input) => {
    await commit(sky, input);
    mode = "dropped";
    expect((await fail(() => commit(sky, input))).code).toBe("outcome_unknown");
  });

  it.each(creates)("%s: accepted but not stored is not_confirmed with the id; a refusal is skylight_refused without Skylight's text", async (_n, _p, commit, input) => {
    mode = "ignored";
    expect(await fail(() => commit(sky, input))).toMatchObject({ code: "not_confirmed", eventId: "900" });
    mode = 422;
    expect(await fail(() => commit(sky, input))).toMatchObject({ code: "skylight_refused", status: 422 });
  });

  it.each(creates)("%s: an unknown field is refused before any request", async (_n, preview, commit, input) => {
    for (const run of [preview, commit]) expect((await fail(() => run(sky, { ...input, url: "https://evil.example" }))).code).toBe("bad_input");
    expect(calls).toEqual([]);
  });

  it("a chore for two people sends the captured body and returns one chore each, in the order asked", async () => {
    const made = await sky.chores.create({ title: " Sweep ", date: day, time: "17:30", profileIds: ["12", "11"], points: 3, emoji: "🧹" });
    expect(writes()[0]).toMatchObject({ path: "/chores/create_multiple", body: { summary: "Sweep", start: day, start_time: "17:30", category_ids: ["12", "11"], routine: false, up_for_grabs: false, recurrence_set: null, reward_points: 3, emoji_icon: "🧹" } });
    expect(made.map((c) => c.profile)).toEqual(["Sam", "Alex"]);
    expect(made[0]).toMatchObject({ title: "Sweep", date: day, time: "17:30", points: 3, done: false });
  });

  it("a routine sends the app's weekly rule and returns its first day", async () => {
    const [first] = await sky.chores.createRoutine({ title: "Stretch", date: day, profileIds: ["11"], days: ["FR", "WE"], timeOfDay: "morning", trackHabit: true });
    expect(writes()[0]!.body).toMatchObject({ routine: true, track_habit: true, recurrence_set: ["RRULE:FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYHOUR=6;BYDAY=WE,FR"], reward_points: null, emoji_icon: null });
    expect(first).toMatchObject({ id: "900-2037-03-04-0600", date: "2037-03-04", recurring: true, routine: true });
  });

  it("a message goes to everyone only when no one is named", async () => {
    await sky.messages.create({ text: "Hello all" });
    expect(writes()[0]!.body).toMatchObject({ body: "Hello all", all_profiles: true, all_devices: true, voice_kind: "silent" });
    expect(writes()[0]!.body).not.toHaveProperty("category_ids");
    const one = await sky.messages.create({ text: "Hello Sam", profileIds: ["12"], fromProfileId: "11", readAloud: true });
    expect(writes()[1]!.body).toMatchObject({ all_profiles: false, category_ids: ["12"], sender_category_id: "11", voice_kind: "kirk_voice" });
    expect(one).toMatchObject({ toEveryone: false, profiles: ["Sam"], from: "Alex", readAloud: true });
    // An empty list is a mistake, not "everyone".
    expect((await fail(() => sky.messages.create({ text: "Oops", profileIds: [] }))).code).toBe("bad_input");
    expect(writes()).toHaveLength(2);
  });

  it("ids that are not profiles are refused and named, labels included", async () => {
    for (const call of [
      () => sky.chores.create({ title: "x", date: day, profileIds: ["11", "90", "404"] }),
      () => sky.rewards.create({ title: "x", points: 1, profileIds: ["11", "90", "404"] }),
      () => sky.messages.create({ text: "x", profileIds: ["11", "90", "404"] }),
    ]) expect(await fail(call)).toMatchObject({ code: "unknown_profile", ids: ["90", "404"] });
    expect((await fail(() => sky.messages.create({ text: "x", fromProfileId: "90" }))).code).toBe("unknown_profile");
    expect(writes()).toEqual([]);
  });

  it("bad values are refused before any write", async () => {
    const chore = { title: "x", date: day, profileIds: ["11"] };
    const routine = { ...chore, days: ["MO"], timeOfDay: "morning" };
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => sky.chores.create({ ...chore, title: " " }), "invalid_title"],
      [() => sky.chores.create({ ...chore, date: "2037-02-30" }), "bad_input"],
      [() => sky.chores.create({ ...chore, time: "25:00" }), "invalid_time"],
      [() => sky.chores.create({ ...chore, points: 0 }), "bad_input"],
      [() => sky.chores.create({ ...chore, points: 1.5 }), "bad_input"],
      [() => sky.chores.create({ ...chore, emoji: "abc" }), "bad_input"],
      [() => sky.chores.create({ ...chore, profileIds: [] }), "bad_input"],
      [() => sky.chores.createRoutine({ ...routine, days: [] } as any), "invalid_repeat"],
      [() => sky.chores.createRoutine({ ...routine, days: ["XX"] } as any), "invalid_repeat"],
      [() => sky.chores.createRoutine({ ...routine, timeOfDay: "night" } as any), "invalid_time"],
      [() => sky.rewards.create({ title: "x", profileIds: ["11"] } as any), "bad_input"],
      [() => sky.taskBox.create({ title: "x", routine: "yes" } as any), "bad_input"],
      [() => sky.messages.create({ text: "x".repeat(301) }), "bad_input"],
      [() => sky.messages.create({ text: "a\u0007b" }), "bad_input"],
    ];
    for (const [call, code] of cases) expect((await fail(call)).code).toBe(code);
    expect(writes()).toEqual([]);
  });

  it("a read that fails before the write is read_failed, and nothing is sent", async () => {
    failReads = "/chores";
    expect((await fail(() => sky.chores.create({ title: "x", date: day, profileIds: ["11"] }))).code).toBe("read_failed");
    expect(writes()).toEqual([]);
  });
});

describe("library deletes", () => {
  it.each(deletes)("%s: previews, deletes once, and reads back gone", async (_n, ref, preview, commit) => {
    const r = await ref(sky);
    expect(await preview(sky, r)).toMatchObject({ action: "delete", changes: true, item: { id: r.id } });
    expect(writes()).toEqual([]);
    expect(await commit(sky, r)).toEqual({ deleted: true, id: r.id });
    expect(writes()).toHaveLength(1);
    expect((await fail(() => commit(sky, r))).code).toBe("not_found");
  });

  it.each(deletes)("%s: a changed record is stale, and still there after an accepted delete is not_confirmed", async (_n, ref, preview, commit) => {
    const r = await ref(sky);
    for (const run of [preview, commit]) expect((await fail(() => run(sky, { ...r, version: "0" }))).code).toBe("stale");
    expect(writes()).toEqual([]);
    mode = "ignored";
    expect(await fail(() => commit(sky, r))).toMatchObject({ code: "not_confirmed", eventId: r.id });
  });

  it("an edit made in the app after the read makes the version stale", async () => {
    const refs = await Promise.all(deletes.map(([, ref]) => ref(sky)));
    db.chores[0]!.attributes.summary = "Dishes and pans";
    db.rewards[0]!.attributes.point_value = 60;
    db.items[0]!.attributes.routine = true;
    db.nudges[0]!.attributes.body = "Dinner at seven";
    for (const [i, [name, , , commit]] of deletes.entries()) expect((await fail(() => commit(sky, refs[i]))).code, name).toBe("stale");
    expect(writes()).toEqual([]);
  });

  it("a repeating chore needs a scope, a one-off takes none, and the scope is what is sent", async () => {
    const t = await teeth();
    const ref = { id: t.id, date: day, version: t.version };
    expect((await fail(() => sky.chores.delete(ref))).code).toBe("scope_required");
    const one = (await sky.chores.list({ date: day })).find((c) => c.id === "7")!;
    expect((await fail(() => sky.chores.delete({ id: "7", date: day, version: one.version, scope: "all" }))).code).toBe("scope_not_allowed");
    expect((await fail(() => sky.chores.delete({ ...ref, scope: "one" } as any))).code).toBe("bad_input");
    expect(writes()).toEqual([]);
    expect((await sky.chores.previewDelete({ ...ref, scope: "all" })).effect).toMatch(/past and future.*streak/);
    await sky.chores.delete({ ...ref, scope: "future" });
    expect(writes()[0]).toMatchObject({ path: "/chores/8-2037-03-02-0600", query: "?apply_to=future" });
    expect(await sky.chores.list({ from: day, to: "2037-03-03" })).toHaveLength(1);
  });
});

describe("chores.setDone", () => {
  it("marks one day done and back, sending the captured body", async () => {
    const t = await teeth();
    const ref = { id: t.id, date: day, version: t.version };
    expect(await sky.chores.previewSetDone({ ...ref, done: true })).toMatchObject({ action: "update", changes: true });
    const done = await sky.chores.setDone({ ...ref, done: true });
    expect(done).toMatchObject({ id: t.id, done: true });
    expect(writes()[0]).toMatchObject({ path: "/chores/8/completions", body: { status: "complete", instance_date: day, instance_time: "06:00", completed_on: today() } });
    expect((await sky.chores.list({ date: "2037-03-03" }))[0]!.done).toBe(false);
    // The version moved with the state, so a second screen's tap on the old copy is refused.
    expect((await fail(() => sky.chores.setDone({ ...ref, done: false }))).code).toBe("stale");
    expect(await sky.chores.setDone({ ...ref, version: done.version, done: false })).toMatchObject({ done: false });
    expect(writes()[1]!.body).toEqual({ status: "pending", instance_date: day, instance_time: "06:00" });
  });

  it("writes nothing when it is already so, and refuses a one-off chore", async () => {
    const t = await teeth();
    expect(await sky.chores.setDone({ id: t.id, date: day, version: t.version, done: false })).toMatchObject({ done: false });
    const one = (await sky.chores.list({ date: day })).find((c) => c.id === "7")!;
    expect((await fail(() => sky.chores.setDone({ id: "7", date: day, version: one.version, done: true }))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
  });

  it("accepted but not shown done is not_confirmed", async () => {
    const t = await teeth();
    mode = "ignored";
    expect((await fail(() => sky.chores.setDone({ id: t.id, date: day, version: t.version, done: true }))).code).toBe("not_confirmed");
  });
});

describe("messages.update", () => {
  const first = async () => (await sky.messages.list({ from: today(), to: today() }))[0]!;

  it("changes the text and sender, and reads it back", async () => {
    const m = await first();
    const input = { id: m.id, version: m.version, text: "Dinner at seven", fromProfileId: "12" };
    expect(await sky.messages.previewUpdate(input)).toMatchObject({ action: "update", changes: true, item: { text: "Dinner at six" } });
    expect(writes()).toEqual([]);
    expect(await sky.messages.update(input)).toMatchObject({ text: "Dinner at seven", from: "Sam" });
    expect(writes()).toHaveLength(1);
  });

  it("refuses the shapes never captured: some people, some devices, repeating", async () => {
    for (const over of [{ all_profiles: false }, { all_devices: false }, { recurring: true }, { rrule: "FREQ=DAILY" }]) {
      db.nudges = [nudge("41", over)];
      const m = await first();
      expect((await fail(() => sky.messages.update({ id: m.id, version: m.version, text: "New" }))).code).toBe("unsupported");
    }
    expect(writes()).toEqual([]);
  });

  it("writes nothing when the text is the same", async () => {
    const m = await first();
    await sky.messages.update({ id: m.id, version: m.version, text: "Dinner at six" });
    expect(writes()).toEqual([]);
  });
});
