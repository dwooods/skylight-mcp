/**
 * The library's chores, rewards, Task Box and message functions, against a small stateful stand-in for
 * Skylight: writes change what the next read returns, so a read-back that is not really checked shows.
 * Request bodies are compared with the captured ones. The packed-package checks (surface, pinned host)
 * are in library-importer.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groceryDraftPolicy } from "../src/api/endpoints/meals.js";
import { readBackPolicy } from "../src/api/endpoints/source-calendars.js";
import { createSkylight, type Skylight } from "../src/lib.js";
import { addDays } from "../src/utils/schedule.js";

readBackPolicy.delayMs = 0;
groceryDraftPolicy.delayMs = groceryDraftPolicy.retryDelayMs = 0;

type Rec = { id: string; type: string; attributes: Record<string, any>; relationships?: Record<string, any> };
type Call = { method: string; path: string; query: string; body: any };
const SECRET = "SKYLIGHT-SAYS-person.one@example.com";

let calls: Call[];
let stars: Record<string, number>;
let db: { lists: Rec[]; listItems: Record<string, Rec[]>; chores: Rec[]; rewards: Rec[]; items: Rec[]; nudges: Rec[]; recipes: Rec[]; categories: Rec[] };
/** What happens to the next writes: "ok", a status, "lost" (written, then the connection drops), "dropped" (never written) or "ignored" (accepted, not stored). */
let mode: "ok" | number | "lost" | "dropped" | "ignored";
let nextId: number;
let failReads: string | null;
/** Set to make Skylight store another last day than the one sent. */
let storedEnd: string | null;
/** Set to make Skylight show a new list that was asked to be hidden. */
let showsHidden: boolean;
/** The one grocery draft: how many reads still say "processing", and its items (never in a list read until approved). */
let draft: { reads: number; items: Rec[]; list: string | null; busyAs?: string; emptyReads?: number; doneAs?: string; missFirst?: boolean };
/** Set to make Skylight file a new recipe under another category than the one sent. */
let filedUnder: string | null;
let sittings: Rec[];
/** Set to make Skylight delete a recipe and leave the meals it was asked to delete. */
let keepsMeals: boolean;
let sky: Skylight;

const cat = (id: string) => ({ category: { data: { type: "category", id } } });
const chore = (id: string, over: Record<string, unknown> = {}, who: string | null = "11"): Rec => ({
  id,
  type: "chore",
  attributes: { summary: "Dishes", status: "pending", start: "2037-03-02", start_time: null, recurring: id.includes("-"), routine: false, reward_points: 2, up_for_grabs: false, ...over },
  relationships: who ? cat(who) : { category: { data: null } },
});
const recipe = (id: string, form: { summary: string; description: string; meal_category_id: string }): Rec => ({ id, type: "meal_recipe", attributes: { summary: form.summary, description: form.description }, relationships: { meal_category: { data: { id: form.meal_category_id, type: "meal_category" } } } });
const nudge = (id: string, over: Record<string, unknown> = {}, rel: Record<string, unknown> = {}): Rec => ({
  id,
  type: "nudge",
  attributes: { body: "Dinner at six", deliver_at: new Date().toISOString(), rrule: null, voice_kind: "silent", recurring: false, all_profiles: true, all_devices: true, audio_url: "https://storage.example.com/signed?secret=1", ...over },
  relationships: { categories: { data: [] }, sender_category: { data: null }, ...rel },
});

function apply(method: string, path: string, query: URLSearchParams, body: any): unknown {
  const id = () => String(nextId++);
  if (method === "POST" && path === "/chores/create_multiple") {
    const made = (body.up_for_grabs ? [null] : body.category_ids).map((c: string | null) => chore(id(), { up_for_grabs: body.up_for_grabs, description: body.description ?? null, emoji_icon: body.emoji_icon ?? null, recurring_until: storedEnd ?? body.recurring_until?.slice(0, 10) ?? null, renewal_interval: body.renewal_interval, renewal_unit: body.renewal_unit, summary: body.summary, start: body.start, start_time: body.start_time, routine: body.routine, reward_points: body.reward_points ?? null, recurring: Boolean(body.recurrence_set) }, c));
    for (const m of made) {
      if (!body.recurrence_set) db.chores.push(m);
      // As seen live: a repeating chore that is no routine has the plain series id on its first day, then {series}-{day}.
      else if (!body.routine) db.chores.push(m, { ...m, id: `${m.id}-2037-03-03`, attributes: { ...m.attributes, start: "2037-03-03" } });
      // A series is listed by occurrence, latest first here, to prove the earliest is picked.
      else for (const day of ["2037-03-06", "2037-03-04"]) db.chores.push({ ...m, id: `${m.id}-${day}-0600`, attributes: { ...m.attributes, start: day } });
    }
    return { data: made };
  }
  if (method === "PUT" && path.endsWith("/completions")) {
    const series = path.split("/")[2]!;
    const c = db.chores.find((x) => x.id.split("-")[0] === series && (body.instance_date === undefined ? !x.attributes.recurring : x.attributes.start === body.instance_date))!;
    c.attributes.status = body.status;
    // As captured: completing a renewing chore gives it a dated id and a next day; undoing takes that day away.
    if (c.attributes.renewal_unit) {
      if (body.instance_date === undefined) throw new Error("the app names the day of a renewing chore");
      db.chores = db.chores.filter((x) => x === c || x.id.split("-")[0] !== series);
      c.id = body.status === "complete" ? `${series}-${c.attributes.start}` : series;
      if (body.status === "complete") {
        const start = addDays(c.attributes.start, c.attributes.renewal_interval);
        db.chores.push({ ...c, id: `${series}-${start}`, attributes: { ...c.attributes, start, status: "pending" } });
      }
    }
    // As seen live: the answer names who did an Up for Grabs chore, and the list never does.
    return { data: body.category_id ? { ...c, relationships: cat(body.category_id) } : c };
  }
  if (method === "PUT" && path.startsWith("/chores/")) {
    const target = db.chores.find((x) => x.id === path.split("/")[2])!;
    const { start: _s, category_id, ...rest } = body;
    const rel = category_id ? { relationships: cat(category_id) } : {};
    if (!target.attributes.recurring) {
      Object.assign(target.attributes, body.start ? { start: body.start } : {}, rest);
      Object.assign(target, rel);
      return { data: target };
    }
    // As captured: the old series ends the day before, a new one starts here with the plain new id. An edit on
    // the first day (a plain id) leaves nothing before it, and the series keeps its id.
    const series = target.id.split("-")[0];
    const fresh = target.id === series ? series : id();
    db.chores = db.chores.map((c) => (c.id.split("-")[0] === series && c.attributes.start >= target.attributes.start ? { ...c, id: c === target ? fresh : `${fresh}-${c.attributes.start}`, attributes: { ...c.attributes, ...rest }, ...rel } : c));
    return { data: { id: fresh, type: "chore", attributes: { ...target.attributes, ...rest } } };
  }
  if (method === "POST" && path === "/lists") {
    const made = { id: id(), type: "list", attributes: { ...body, ...(showsHidden ? { hide_on_device: false } : {}) } };
    db.lists.push(made);
    db.listItems[made.id] = [];
    return { data: made };
  }
  if (method === "PUT" && /^\/lists\/\d+$/.test(path)) {
    const l = db.lists.find((x) => x.id === path.split("/")[2])!;
    l.attributes = { ...body };
    return { data: l };
  }
  if (method === "DELETE" && /^\/lists\/\d+$/.test(path)) {
    db.lists = db.lists.filter((x) => x.id !== path.split("/")[2]);
    return {};
  }
  if (path.includes("/list_items")) {
    const items = db.listItems[path.split("/")[2]!]!;
    if (method === "DELETE") {
      if (!path.endsWith("/bulk_destroy")) throw new Error("the app deletes items with bulk_destroy only");
      db.listItems[path.split("/")[2]!] = items.filter((i) => !body.ids.includes(i.id));
      return {};
    }
    if (method === "POST") {
      const made = { id: id(), type: "list_item", attributes: { status: "pending", ...body } };
      items.push(made);
      return { data: made };
    }
    if (path.endsWith("/bulk_update_section")) {
      for (const i of items) if (body.item_ids.includes(i.id)) i.attributes.section = body.section;
      return { data: db.lists[0], meta: { sections: [body.section] } };
    }
    const i = items.find((x) => x.id === path.split("/")[4])!;
    i.attributes = { ...body };
    return { data: i };
  }
  if (method === "DELETE" && path.startsWith("/chores/")) {
    const target = path.split("/")[2]!;
    const [series, ...rest] = target.split("-");
    const day = rest.slice(0, 3).join("-");
    const scope = query.get("apply_to");
    const renews = db.chores.find((c) => c.id === target)?.attributes.renewal_unit;
    if (renews && scope !== null) throw new Error("the app deletes a renewing chore without a scope");
    if (renews) db.chores = db.chores.filter((c) => c.id.split("-")[0] !== series);
    if (scope === null && db.chores.find((c) => c.id === target)?.attributes.recurring) throw new Error("a repeating chore was deleted without a scope");
    db.chores = db.chores.filter((c) => (scope === null || scope === "one" ? c.id !== target : c.id.split("-")[0] !== series || (scope === "future" && c.attributes.start < day)));
    return {};
  }
  if (method === "POST" && path === "/meals/recipes/8/add_to_grocery_list") {
    if (body.draft !== true) throw new Error("the app asks for a draft");
    draft.items = db.recipes[0]!.attributes.description.split("\n").map((label: string) => ({ id: id(), type: "list_item", attributes: { label, status: "pending", section: "Dairy", draft: true } }));
    if (draft.missFirst !== undefined) Object.assign(draft, { doneAs: draft.missFirst ? "no_results" : undefined, missFirst: false });
    return { data: db.recipes[0], meta: { auto_creation_intent_id: 77 } };
  }
  if (method === "POST" && path === "/auto_creation_intents/77/created_list_items/bulk_approve") {
    const wanted = draft.items.filter((i) => body.ids.includes(i.id));
    for (const i of wanted) i.attributes.draft = false;
    db.listItems["5"]!.push(...wanted);
    return { data: wanted };
  }
  if (method === "POST" && path === "/meals/recipes") {
    db.recipes.push(recipe(id(), { ...body, ...(filedUnder ? { meal_category_id: filedUnder } : {}) }));
    return { data: db.recipes.at(-1) };
  }
  if (path.startsWith("/meals/recipes/") && method !== "GET") {
    const at = db.recipes.findIndex((r) => r.id === path.split("/")[3]);
    // The app's form is stored whole: a field left out would be lost.
    if (method === "PATCH") return { data: (db.recipes[at] = recipe(db.recipes[at]!.id, body)) };
    const meals = query.get("apply_to_sittings");
    if (meals !== "" && meals !== "true") throw new Error("the app says with apply_to_sittings what happens to planned meals");
    const [gone] = db.recipes.splice(at, 1);
    const planned = meals === "true" && !keepsMeals ? sittings.filter((s) => s.relationships!.meal_recipe.data.id === gone!.id) : [];
    sittings = sittings.filter((s) => !planned.includes(s));
    return { meta: { deleted_sitting_ids: planned.map((s) => Number(s.id)) } };
  }
  if (method === "POST" && path === "/rewards") {
    const made = body.category_ids.map((c: string) => ({ id: id(), type: "reward", attributes: { name: body.name, point_value: body.point_value, respawn_on_redemption: body.respawn_on_redemption, description: body.description ?? null, emoji_icon: body.emoji_icon ?? null, redeemed_at: null }, relationships: cat(c) }));
    db.rewards.push(...made);
    return { data: made };
  }
  if (method === "PATCH" && path.startsWith("/rewards/")) {
    // The app sends the whole form; a field left out would be lost.
    const { category_id, ...form } = body;
    const r = db.rewards.find((x) => x.id === path.split("/")[2])!;
    r.attributes = { ...form, redeemed_at: null };
    r.relationships = cat(category_id);
    return { data: r };
  }
  if (method === "POST" && path === "/reward_points") {
    for (const c of body.category_ids) stars[c] = (stars[c] ?? 0) + body.points;
    return [];
  }
  if (method === "POST" && /^\/rewards\/\d+\/(un)?redeem$/.test(path)) {
    if (body != null) throw new Error("the app sends no body here");
    const r = db.rewards.find((x) => x.id === path.split("/")[2])!;
    const undo = path.endsWith("unredeem");
    r.attributes.redeemed_at = undo ? null : new Date().toISOString();
    stars[r.relationships!.category.data.id] += (undo ? 1 : -1) * r.attributes.point_value;
    if (!undo && r.attributes.respawn_on_redemption) db.rewards.push({ ...r, id: id(), attributes: { ...r.attributes, redeemed_at: null } });
    return { data: r };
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
    const showings = db.nudges.filter((x) => x.id === path.split("/")[2]);
    // Every showing of a repeating message shares one id; the form's time is the first one's.
    if (body.rrule) {
      for (const s of showings) s.attributes.body = body.body;
      return { data: showings[0] };
    }
    const n = showings[0]!;
    n.attributes.body = body.body;
    n.attributes.deliver_at = body.deliver_at;
    n.attributes.all_profiles = body.all_profiles;
    n.relationships!.categories = { data: (body.category_ids ?? []).map((c: string) => ({ type: "category", id: c })) };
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
  // Seen live: without the app's filter, a profile with no chore-chart mark has its chores left out.
  const listed = (c: Rec) => q.get("filter") === "linked_to_profile" || c.relationships?.category?.data?.id !== "14";
  if (path === "/chores") return { data: db.chores.filter((c) => listed(c) && c.attributes.start >= q.get("after")! && c.attributes.start <= q.get("before")!), included: db.categories };
  if (path === "/lists") return { data: db.lists };
  if (/^\/lists\/\d+$/.test(path)) return { data: db.lists.find((l) => l.id === path.split("/")[2]), included: db.listItems[path.split("/")[2]!] };
  if (path === "/categories") return { data: db.categories };
  // Seen live: without redeemed_at_min only open rewards are listed, with it only redeemed ones.
  if (path === "/rewards") return { data: db.rewards.filter((r) => Boolean(r.attributes.redeemed_at) === q.has("redeemed_at_min")) };
  if (path === "/reward_points") return [{ category_id: 11, current_point_balance: stars["11"], lifetime_points_earned: 40 }, { category_id: 13, current_point_balance: 0, lifetime_points_earned: 0 }];
  if (path === "/task_box/items") return { data: db.items };
  if (path === "/nudges") return { data: db.nudges.filter((n) => Date.parse(n.attributes.deliver_at) >= Date.parse(q.get("after")!) && Date.parse(n.attributes.deliver_at) <= Date.parse(q.get("before")!)) };
  if (path === "/auto_creation_intents/77") return { data: { id: "77", attributes: { status: draft.reads-- > 0 ? (draft.busyAs ?? "processing") : (draft.doneAs ?? "ready_for_draft_review") }, relationships: { list: { data: draft.list && { id: draft.list, type: "list" } } } } };
  if (path === "/auto_creation_intents/77/created_list_items") return { data: (draft.emptyReads ?? 0) > 0 && draft.emptyReads!-- ? [] : draft.items };
  if (path === "/meals/sittings") return { data: sittings.filter((s) => s.attributes.instances.some((d: string) => d >= q.get("date_min")! && d < q.get("date_max")!)) };
  if (path === "/meals/recipes") return { data: db.recipes };
  if (path === "/meals/recipes/8") return { data: db.recipes.find((r) => r.id === "8") };
  if (path === "/meals/categories") return { data: [["3", "Dinner"], ["4", "Lunch"]].map(([id, label]) => ({ id, type: "meal_category", attributes: { label } })) };
  throw new Error(`the stand-in has no GET ${path}`);
}

beforeEach(() => {
  calls = [];
  stars = { "11": 12 };
  mode = "ok";
  nextId = 900;
  failReads = null;
  storedEnd = null;
  showsHidden = false;
  filedUnder = null;
  keepsMeals = false;
  sittings = [["71", "8", 3], ["72", "8", 9], ["73", "9", 3]].map(([id, r, ahead]) => ({ id: String(id), type: "meal_sitting", attributes: { instances: [addDays(today(), Number(ahead))] }, relationships: { meal_recipe: { data: { id: String(r), type: "meal_recipe" } } } }));
  draft = { reads: 2, items: [], list: "5" };
  const profile = (id: string, label: string, linked = true): Rec => ({ id, type: "category", attributes: { label, color: "#fff", linked_to_profile: linked } });
  db = {
    lists: [{ id: "5", type: "list", attributes: { label: "Groceries", color: "#2178af", kind: "shopping", hide_on_device: true, draft: false, default_grocery_list: true } }],
    listItems: { "5": [{ id: "51", type: "list_item", attributes: { label: "Milk", status: "pending", section: "Dairy" } }] },
    chores: [chore("7"), chore("8-2037-03-02-0600", { summary: "Teeth", routine: true, reward_points: 1 }), chore("8-2037-03-03-0600", { summary: "Teeth", routine: true, reward_points: 1, start: "2037-03-03" })],
    rewards: [{ id: "21", type: "reward", attributes: { name: "Movie night", point_value: 50, respawn_on_redemption: true }, relationships: cat("11") }],
    items: [{ id: "31", type: "task_box_item", attributes: { summary: "Feed the cat", emoji_icon: "🐈", routine: false, reward_points: null } }],
    nudges: [nudge("41")],
    recipes: [recipe("8", { summary: "Soup", description: "Boil.\nServe.", meal_category_id: "3" })],
    categories: [profile("11", "Alex"), profile("12", "Sam"), profile("13", "person.two@example.com"), profile("90", "Team", false), { id: "14", type: "category", attributes: { label: "Offchart", color: "#fff", linked_to_profile: true, selected_for_chore_chart: null } }],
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
const ref = async (id: string, date = day) => {
  const c = (await sky.chores.list({ date })).find((x) => x.id === id)!;
  return { id, date, version: c.version };
};
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

// Lists say "label" where everything else says "title".
const asLabel = ({ title, ...rest }: any): any => ({ ...rest, label: title });
const titled = <T extends { label: string }>(made: T) => ({ ...made, title: made.label });

/** Every create, with valid input, so one test covers what all of them must do. */
const creates: Array<[string, (s: Skylight, input: any) => Promise<unknown>, (s: Skylight, input: any) => Promise<unknown>, Record<string, unknown>]> = [
  ["chores.create", (s, i) => s.chores.previewCreate(i), (s, i) => s.chores.create(i), { title: "Sweep", date: day, profileIds: ["11"] }],
  ["chores.create, up for grabs", (s, i) => s.chores.previewCreate(i), (s, i) => s.chores.create(i), { title: "Rake", date: day, upForGrabs: true }],
  ["chores.create, repeating", (s, i) => s.chores.previewCreate(i), (s, i) => s.chores.create(i), { title: "Water", date: day, profileIds: ["11"], repeat: { every: "day", until: "2037-03-05" } }],
  ["chores.createRoutine", (s, i) => s.chores.previewCreateRoutine(i), (s, i) => s.chores.createRoutine(i), { title: "Stretch", date: day, profileIds: ["11"], days: ["WE", "FR"], timeOfDay: "morning" }],
  ["lists.create", (s, i) => s.lists.previewCreate(asLabel(i)), async (s, i) => titled(await s.lists.create(asLabel(i))), { title: "Packing", kind: "to_do" }],
  ["lists.createItem", (s, i) => s.lists.previewCreateItem(asLabel(i)), async (s, i) => titled(await s.lists.createItem(asLabel(i))), { listId: "5", title: "Eggs" }],
  ["rewards.create", (s, i) => s.rewards.previewCreate(i), (s, i) => s.rewards.create(i), { title: "Ice cream", points: 20, profileIds: ["11"] }],
  ["taskBox.create", (s, i) => s.taskBox.previewCreate(i), (s, i) => s.taskBox.create(i), { title: "Water plants" }],
  ["meals.createRecipe", (s, i) => s.meals.previewCreateRecipe(i), (s, i) => s.meals.createRecipe(i), { title: "Toast", category: "4", description: "bread\nbutter" }],
  ["messages.create", (s, i) => s.messages.previewCreate(i), (s, i) => s.messages.create(i), { text: "Shoes on" }],
];

/** Every delete, on a record that exists. */
const deletes: Array<[string, (s: Skylight) => Promise<any>, (s: Skylight, ref: any) => Promise<unknown>, (s: Skylight, ref: any) => Promise<unknown>]> = [
  ["chores.delete", async (s) => { const c = (await s.chores.list({ date: day })).find((x) => x.id === "7")!; return { id: c.id, date: day, version: c.version }; }, (s, r) => s.chores.previewDelete(r), (s, r) => s.chores.delete(r)],
  ["rewards.delete", async (s) => { const r = (await s.rewards.list())[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.rewards.previewDelete(r), (s, r) => s.rewards.delete(r)],
  ["taskBox.delete", async (s) => { const r = (await s.taskBox.list())[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.taskBox.previewDelete(r), (s, r) => s.taskBox.delete(r)],
  ["meals.deleteRecipe", async (s) => { const r = (await s.meals.recipes())[0]!; return { id: r.id, version: r.version }; }, (s, r) => s.meals.previewDeleteRecipe(r), (s, r) => s.meals.deleteRecipe(r)],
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
    expect(all.rewards).toEqual([{ id: "21", title: "Movie night", points: 50, profile: "Alex", profileId: "11", respawns: true, description: null, emoji: null, redeemedAt: null, version: expect.any(String) }]);
    expect(all.balances).toEqual([{ profileId: "11", profile: "Alex", balance: 12, lifetime: 40 }, { profileId: "13", profile: "Calendar", balance: 0, lifetime: 0 }]);
    expect(all.items).toEqual([{ id: "31", title: "Feed the cat", emoji: "🐈", routine: false, points: null, version: expect.any(String) }]);
    expect(all.messages[1]).toMatchObject({ id: "42", toEveryone: false, profiles: ["Sam", "Calendar"], profileIds: ["12", "13"], from: "Alex", readAloud: true, recurring: true });
    expect(all.recipe).toEqual({ id: "8", title: "Soup", description: "Boil.\nServe.", category: "Dinner", categoryId: "3", version: (await sky.meals.recipes())[0]!.version });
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

  it("a chore for a profile without the chore-chart mark is listed, changed and deleted like any other", async () => {
    const [c] = await sky.chores.create({ title: "Bake", date: day, profileIds: ["14"] });
    expect(c!.profile).toBe("Offchart");
    expect((await sky.chores.list({ date: day })).map((x) => x.id)).toContain(c!.id);
    expect((await sky.chores.delete({ id: c!.id, date: day, version: c!.version })).deleted).toBe(true);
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
    db.recipes[0]!.attributes.description = "Boil.";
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
    expect((await fail(() => sky.chores.delete({ ...ref, scope: "one" }))).code).toBe("scope_not_allowed");
    expect((await fail(() => sky.chores.delete({ ...ref, scope: "some" } as any))).code).toBe("bad_input");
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
    expect(writes()[0]).toMatchObject({ path: "/chores/8/completions", body: { status: "complete", instance_date: day, instance_time: "06:00", completed_on: day } });
    expect((await sky.chores.list({ date: "2037-03-03" }))[0]!.done).toBe(false);
    // The version moved with the state, so a second screen's tap on the old copy is refused.
    expect((await fail(() => sky.chores.setDone({ ...ref, done: false }))).code).toBe("stale");
    expect(await sky.chores.setDone({ ...ref, version: done.version, done: false })).toMatchObject({ done: false });
    expect(writes()[1]!.body).toEqual({ status: "pending", instance_date: day, instance_time: "06:00" });
  });

  it("writes nothing when it is already so", async () => {
    const t = await teeth();
    expect(await sky.chores.setDone({ id: t.id, date: day, version: t.version, done: false })).toMatchObject({ done: false });
    expect(writes()).toEqual([]);
  });

  it("a one-off chore sends no instance fields, and a chore dated ahead is completed on its own day", async () => {
    const one = await ref("7");
    const done = await sky.chores.setDone({ ...one, done: true });
    expect(writes()[0]).toMatchObject({ path: "/chores/7/completions" });
    expect(writes()[0]!.body).toEqual({ status: "complete", completed_on: day });
    await sky.chores.setDone({ ...one, version: done.version, done: false });
    expect(writes()[1]!.body).toEqual({ status: "pending" });
  });

  it("an overdue chore is completed today, not on the day it was due", async () => {
    db.chores = [chore("7", { start: "2020-01-02" })];
    await sky.chores.setDone({ ...(await ref("7", "2020-01-02")), done: true });
    expect(writes()[0]!.body.completed_on).toBe(today());
  });

  it("refuses a skipped day and an Up for Grabs chore that repeats", async () => {
    db.chores = [chore("7", { up_for_grabs: true, recurring: true }, null), chore("60", { recurring: true, status: "skipped" })];
    for (const id of ["7", "60"]) for (const done of [true, false]) expect((await fail(async () => sky.chores.setDone({ ...(await ref(id)), done, ...(id === "7" && done ? { doneBy: "12" } : {}) }))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
  });

  it("an Up for Grabs chore needs who did it, is confirmed though the list names nobody, and goes back when undone", async () => {
    db.chores = [chore("7", { up_for_grabs: true }, null), chore("9")];
    const open = await ref("7");
    for (const bad of [{ ...open, done: true }, { ...open, done: false, doneBy: "12" }, { ...(await ref("9")), done: true, doneBy: "12" }]) expect((await fail(() => sky.chores.setDone(bad))).code).toBe("bad_input");
    expect((await fail(() => sky.chores.setDone({ ...open, done: true, doneBy: "404" }))).code).toBe("unknown_profile");
    expect(writes()).toEqual([]);
    expect((await sky.chores.previewSetDone({ ...open, done: true, doneBy: "12" })).effect).toContain("by Sam");
    const done = await sky.chores.setDone({ ...open, done: true, doneBy: "12" });
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/chores/7/completions" });
    expect(writes()[0]!.body).toEqual({ status: "complete", category_id: "12", completed_on: day });
    expect(done).toMatchObject({ done: true, profile: null, upForGrabs: true });
    expect(await sky.chores.setDone({ ...open, version: done.version, done: false })).toMatchObject({ done: false, profile: null, upForGrabs: true });
    expect(writes()[1]!.body).toEqual({ status: "pending" });
  });

  it.each(["the list", "the answer"])("an Up for Grabs chore done but credited to someone else in %s is not_confirmed", async (where) => {
    db.chores = [chore("7", { up_for_grabs: true }, null)];
    const r = await ref("7");
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      const answer = await real(u, init);
      if (init?.method !== "PUT") return answer;
      if (where === "the answer") return new Response(JSON.stringify({ data: { ...db.chores[0], relationships: cat("11") } }));
      db.chores[0]!.relationships = cat("11");
      return answer;
    });
    expect((await fail(() => sky.chores.setDone({ ...r, done: true, doneBy: "12" }))).code).toBe("not_confirmed");
  });

  it("accepted but not shown done is not_confirmed", async () => {
    const t = await teeth();
    mode = "ignored";
    expect((await fail(() => sky.chores.setDone({ id: t.id, date: day, version: t.version, done: true }))).code).toBe("not_confirmed");
  });
});

/**
 * A repeating chore that is not a routine. Its ids are a plain number on the first day and {series}-{day} after
 * (seen live 2026-12-22), so nothing may be decided from the id's shape.
 */
describe("repeating chores that are not routines", () => {
  const next = "2037-03-03";
  beforeEach(() => {
    db.chores = [chore("60", { summary: "Water", recurring: true }), chore("60-2037-03-03", { summary: "Water", start: next }), chore("7")];
  });

  it("the first day's plain id still counts as repeating: no scope, no delete", async () => {
    expect((await sky.chores.list({ date: day })).find((c) => c.id === "60")).toMatchObject({ recurring: true, date: day });
    for (const r of [await ref("60"), await ref("60-2037-03-03", next)]) {
      expect((await fail(() => sky.chores.previewDelete(r))).code).toBe("scope_required");
      expect((await fail(() => sky.chores.delete(r))).code).toBe("scope_required");
    }
    expect(writes()).toEqual([]);
  });

  it.each([["one", 1], ["future", 0], ["all", 0]] as const)("scope %s is sent and leaves the right days", async (scope, left) => {
    await sky.chores.delete({ ...(await ref("60")), scope });
    expect(writes()).toMatchObject([{ method: "DELETE", path: "/chores/60", query: `?apply_to=${scope}` }]);
    expect(db.chores.filter((c) => c.id.startsWith("60"))).toHaveLength(left);
  });

  it("setDone and skip send the day without a time", async () => {
    await sky.chores.setDone({ ...(await ref("60-2037-03-03", next)), done: true });
    expect(writes()[0]).toMatchObject({ path: "/chores/60/completions" });
    expect(writes()[0]!.body).toEqual({ status: "complete", instance_date: next, completed_on: next });
    const r = await ref("60");
    expect(await sky.chores.previewSkip(r)).toMatchObject({ changes: true, effect: expect.stringContaining("no stars") });
    expect(await sky.chores.skip(r)).toMatchObject({ id: "60", status: "skipped", skipped: true, done: false });
    expect(writes()[1]!.body).toEqual({ status: "skipped", instance_date: day, completed_on: day });
    // A day skipped elsewhere makes the old copy stale, and a second skip writes nothing.
    expect((await fail(() => sky.chores.skip(r))).code).toBe("stale");
    await sky.chores.skip(await ref("60"));
    expect(writes()).toHaveLength(2);
  });

  it("unskip makes the day due again, and refuses a routine; a day that is not skipped writes nothing", async () => {
    db.chores.push(chore("8-2037-03-02-0600", { routine: true, status: "skipped" }));
    const r = await ref("60");
    expect(await sky.chores.previewUnskip(r)).toMatchObject({ changes: false });
    await sky.chores.unskip(r);
    expect((await fail(async () => sky.chores.unskip(await ref("8-2037-03-02-0600")))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
    const skipped = await sky.chores.skip(r);
    expect(await sky.chores.unskip({ ...r, version: skipped.version })).toMatchObject({ id: "60", status: "pending", skipped: false, done: false });
    expect(writes()[1]).toMatchObject({ method: "PUT", path: "/chores/60/completions" });
    expect(writes()[1]!.body).toEqual({ status: "pending", instance_date: day });
    mode = "ignored";
    db.chores[0]!.attributes.status = "skipped";
    expect((await fail(async () => sky.chores.unskip(await ref("60")))).code).toBe("not_confirmed");
  });

  it("skip refuses a routine, a one-off and a day already done", async () => {
    db.chores.push(chore("8-2037-03-02-0600", { routine: true }), chore("61", { recurring: true, status: "complete" }));
    for (const id of ["8-2037-03-02-0600", "7", "61"]) expect((await fail(async () => sky.chores.skip(await ref(id)))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
  });

  it("an update sends only what changes, returns the new id, and leaves earlier days alone", async () => {
    const r = await ref("60-2037-03-03", next);
    expect((await sky.chores.previewUpdate({ ...r, points: 3 })).effect).toMatch(/every later one.*new id/);
    const changed = await sky.chores.update({ ...r, title: "Water", points: 3 });
    expect(writes()).toMatchObject([{ method: "PUT", path: "/chores/60-2037-03-03" }]);
    expect(writes()[0]!.body).toEqual({ reward_points: 3 });
    expect(changed).toMatchObject({ id: "900", date: next, points: 3, recurring: true });
    expect((await sky.chores.list({ date: day })).find((c) => c.id === "60")!.points).toBe(2);
  });

  it("an update whose answer is lost is recognised by its new series, never by another chore", async () => {
    mode = "lost";
    expect(await sky.chores.update({ ...(await ref("60-2037-03-03", next)), points: 3 })).toMatchObject({ id: "900", points: 3 });
    // On the first day the series keeps its id, so "a new series" is not the only sign of success.
    expect(await sky.chores.update({ ...(await ref("60")), points: 4 })).toMatchObject({ id: "60", points: 4 });
    db.chores = [chore("60", { summary: "Water", recurring: true }), chore("70", { summary: "Water", recurring: true, reward_points: 3 })];
    mode = "dropped";
    expect((await fail(async () => sky.chores.update({ ...(await ref("60")), points: 3 }))).code).toBe("outcome_unknown");
  });
});

describe("chores.update: time and person", () => {
  it("sends the captured fields and reads them back", async () => {
    db.chores = [chore("60", { summary: "Water", recurring: true })];
    const r = await ref("60");
    expect((await sky.chores.previewUpdate({ ...r, time: "10:00", profileId: "12" })).effect).toMatch(/time to 10:00.*person to Sam/);
    expect(await sky.chores.update({ ...r, time: "10:00", profileId: "12" })).toMatchObject({ id: "60", time: "10:00", profile: "Sam" });
    expect(writes()).toMatchObject([{ method: "PUT", path: "/chores/60" }]);
    expect(writes()[0]!.body).toEqual({ start_time: "10:00", category_id: "12" });
    // The same values again write nothing.
    await sky.chores.update({ ...(await ref("60")), time: "10:00", profileId: "12" });
    expect(writes()).toHaveLength(1);
  });

  it.each([{ time: "10:00" }, { profileId: "12" }])("accepted but not stored is not_confirmed: %o", async (change) => {
    const r = await ref("7");
    mode = "ignored";
    expect((await fail(() => sky.chores.update({ ...r, ...change }))).code).toBe("not_confirmed");
  });

  it("refuses a routine, an Up for Grabs chore's person, an unknown person and a bad time", async () => {
    db.chores.push(chore("9", { up_for_grabs: true }, null));
    for (const [id, change, code] of [
      ["8-2037-03-02-0600", { time: "10:00" }, "unsupported"],
      ["8-2037-03-02-0600", { profileId: "12" }, "unsupported"],
      ["9", { profileId: "12" }, "unsupported"],
      ["7", { profileId: "90" }, "unknown_profile"],
      ["7", { time: "9am" }, "invalid_time"],
      ["7", { time: null }, "invalid_time"],
    ] as Array<[string, any, string]>) expect((await fail(async () => sky.chores.update({ ...(await ref(id)), ...change }))).code).toBe(code);
    expect(writes()).toEqual([]);
  });
});

describe("chores.update on a one-off, and chores.create's new shapes", () => {
  it("sends the changed fields flat, follows the chore to its new day, and keeps its id", async () => {
    const moved = await sky.chores.update({ ...(await ref("7")), title: "Pans", points: 3, newDate: "2037-03-09" });
    expect(writes()).toMatchObject([{ method: "PUT", path: "/chores/7" }]);
    expect(writes()[0]!.body).toEqual({ summary: "Pans", reward_points: 3, start: "2037-03-09" });
    expect(moved).toMatchObject({ id: "7", title: "Pans", points: 3, date: "2037-03-09" });
  });

  it("writes nothing when nothing differs, and refuses no change, a moved series, and an accepted change that does not show", async () => {
    await sky.chores.update({ ...(await ref("7")), title: "Dishes", points: 2, newDate: day });
    expect((await fail(async () => sky.chores.update(await ref("7")))).code).toBe("bad_input");
    expect((await fail(async () => sky.chores.update({ ...(await ref("8-2037-03-02-0600")), newDate: "2037-03-09" }))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
    mode = "ignored";
    expect((await fail(async () => sky.chores.update({ ...(await ref("7")), points: 9 }))).code).toBe("not_confirmed");
  });

  it("Up for Grabs goes without category_ids; notes and emoji are stored", async () => {
    const [c] = await sky.chores.create({ title: "Rake", date: day, upForGrabs: true, description: "Front yard", emoji: "🍂" });
    expect(writes()[0]!.body).toMatchObject({ up_for_grabs: true, timer_seconds: null, description: "Front yard", emoji_icon: "🍂" });
    expect(writes()[0]!.body).not.toHaveProperty("category_ids");
    expect(c).toMatchObject({ upForGrabs: true, profile: null, description: "Front yard", emoji: "🍂", recurring: false });
  });

  it("daily, weekly and monthly repeats send the captured rules, ending on the day asked for", async () => {
    const [c] = await sky.chores.create({ title: "Water", date: day, profileIds: ["11"], repeat: { every: "day", until: "2037-03-05" } });
    expect(writes()[0]!.body).toMatchObject({ routine: false, recurrence_set: ["RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=20370305T235959Z"], recurring_until: "2037-03-05T23:59:59.999Z" });
    expect(c).toMatchObject({ id: "900", recurring: true, routine: false });
    await sky.chores.create({ title: "Filter", date: day, profileIds: ["11"], repeat: { every: "month" } });
    expect(writes()[1]!.body).toMatchObject({ recurrence_set: ["RRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=2"], recurring_until: null });
    // 2037-03-02 is a Monday.
    await sky.chores.create({ title: "Bins", date: day, profileIds: ["11"], repeat: { every: "week" } });
    expect(writes()[2]!.body).toMatchObject({ routine: false, recurrence_set: ["RRULE:FREQ=WEEKLY;INTERVAL=1;WKST=SU;BYDAY=MO"], recurring_until: null });
  });

  it("the same weekday every month takes its place from the date, 1st to 4th only", async () => {
    // 2037-03-27 is the 4th Friday of its month; 2037-03-30 a 5th Monday.
    const at = { title: "Bins", profileIds: ["11"], repeat: { every: "month", on: "weekday" } as const };
    await sky.chores.create({ ...at, date: day });
    expect(writes()[0]!.body.recurrence_set).toEqual(["RRULE:FREQ=MONTHLY;INTERVAL=1;BYSETPOS=1;BYDAY=MO"]);
    await sky.chores.create({ ...at, date: "2037-03-27" }).catch(() => {});
    expect(writes()[1]!.body.recurrence_set).toEqual(["RRULE:FREQ=MONTHLY;INTERVAL=1;BYSETPOS=4;BYDAY=FR"]);
    expect((await fail(() => sky.chores.create({ ...at, date: "2037-03-30" }))).code).toBe("invalid_repeat");
  });

  it("a last day stored a day late is not_confirmed, not success", async () => {
    storedEnd = "2037-03-06";
    expect((await fail(() => sky.chores.create({ title: "Water", date: day, profileIds: ["11"], repeat: { every: "day", until: "2037-03-05" } }))).code).toBe("not_confirmed");
  });

  it("refuses mixed or unproven shapes before any write", async () => {
    const c = { title: "x", date: day };
    for (const [input, code] of [
      [{ ...c }, "bad_input"],
      [{ ...c, profileIds: ["11"], upForGrabs: true }, "bad_input"],
      [{ ...c, upForGrabs: true, repeat: { every: "day" } }, "unsupported"],
      [{ ...c, profileIds: ["11"], repeat: { every: "year" } }, "invalid_repeat"],
      [{ ...c, profileIds: ["11"], repeat: { every: "day", until: "2037-03-01" } }, "invalid_repeat"],
      [{ ...c, profileIds: ["11"], repeat: { every: "week", on: "weekday" } }, "invalid_repeat"],
      [{ ...c, profileIds: ["11"], repeat: { every: "day", afterDays: 2 } }, "invalid_repeat"],
      [{ ...c, profileIds: ["11"], repeat: { afterDays: 1.5 } }, "invalid_repeat"],
      [{ ...c, upForGrabs: true, repeat: { afterDays: 2 } }, "unsupported"],
      [{ ...c, profileIds: ["11"], description: "a\u0007b" }, "bad_input"],
    ] as Array<[any, string]>) expect((await fail(() => sky.chores.create(input))).code).toBe(code);
    expect(writes()).toEqual([]);
  });
});

/** "Completed Date" in the app. Captured 2027-01-01: no schedule, a dated id once done, and no scope on a delete. */
describe("chores that come back after they are done", () => {
  const make = async () => (await sky.chores.create({ title: "Filter", date: day, profileIds: ["11"], repeat: { afterDays: 2 } }))[0]!;
  const at = (c: { id: string; date: string | null; version: string }) => ({ id: c.id, date: c.date!, version: c.version });

  it("is created with the captured fields and is not called a scheduled repeat", async () => {
    const c = await make();
    expect(writes()[0]!.body).toMatchObject({ recurrence_set: null, recurring_until: null, renewal_interval: 2, renewal_unit: "day" });
    expect(c).toMatchObject({ id: "900", recurring: false, renews: { every: 2, unit: "day" } });
  });

  it("setDone names the day, follows the changed id, and undoing takes the next day away", async () => {
    const c = await make();
    expect((await sky.chores.previewSetDone({ ...at(c), done: true })).effect).toContain("due again 2 days after it is done");
    const done = await sky.chores.setDone({ ...at(c), done: true });
    expect(writes()[1]!.body).toEqual({ status: "complete", instance_date: day, completed_on: day });
    expect(done).toMatchObject({ id: `900-${day}`, done: true, recurring: false, renews: { every: 2, unit: "day" } });
    expect((await sky.chores.list({ date: "2037-03-04" })).map((x) => x.id)).toEqual(["900-2037-03-04"]);
    expect(await sky.chores.setDone({ ...at(done), done: false })).toMatchObject({ done: false });
    expect(writes()[2]!.body).toEqual({ status: "pending", instance_date: day });
    expect(await sky.chores.list({ date: "2037-03-04" })).toEqual([]);
  });

  it("a delete takes no scope, whatever the id looks like, and says it takes all of it", async () => {
    const done = await sky.chores.setDone({ ...at(await make()), done: true });
    expect((await fail(() => sky.chores.delete({ ...at(done), scope: "one" }))).code).toBe("scope_not_allowed");
    expect((await sky.chores.previewDelete(at(done))).effect).toContain("completely");
    await sky.chores.delete(at(done));
    expect(writes()[2]).toMatchObject({ method: "DELETE", path: `/chores/900-${day}`, query: "" });
    expect(db.chores.some((c) => c.id.startsWith("900"))).toBe(false);
  });

  it("a scheduled repeat that also carries renewal fields still needs a scope", async () => {
    db.chores = [chore("60", { recurring: true, renewal_interval: 2, renewal_unit: "day" })];
    expect((await fail(async () => sky.chores.delete(await ref("60")))).code).toBe("scope_required");
    expect((await sky.chores.list({ date: day }))[0]).toMatchObject({ recurring: true, renews: null });
  });

  it("skipping and editing one were not captured, so they are refused", async () => {
    const c = at(await make());
    for (const run of [() => sky.chores.skip(c), () => sky.chores.unskip(c), () => sky.chores.update({ ...c, points: 3 })]) expect((await fail(run)).code).toBe("unsupported");
    expect(writes()).toHaveLength(1);
  });

  it("stored with another interval is not_confirmed", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      const r = await real(u, init);
      for (const c of db.chores) if (c.attributes.renewal_interval) c.attributes.renewal_interval = 3;
      return r;
    });
    expect((await fail(make)).code).toBe("not_confirmed");
  });
});

describe("deleting a recipe with its planned meals", () => {
  const soup = async (more = {}) => { const r = (await sky.meals.recipes())[0]!; return { id: r.id, version: r.version, ...more }; };

  it("leaves the meals unless asked, and the preview names the days when it is asked", async () => {
    expect(await sky.meals.previewDeleteRecipe(await soup())).toMatchObject({ meals: [], effect: expect.stringContaining("not deleted with it") });
    const p = await sky.meals.previewDeleteRecipe(await soup({ withMeals: true }));
    expect(p.meals.map((m) => m.id)).toEqual(["71", "72"]);
    expect(p.effect).toContain(addDays(today(), 3));
    expect((await fail(async () => sky.meals.deleteRecipe(await soup({ withMeals: "yes" }) as any))).code).toBe("bad_input");
    expect(writes()).toEqual([]);
    await sky.meals.deleteRecipe(await soup({ withMeals: true }));
    expect(writes()).toMatchObject([{ method: "DELETE", path: "/meals/recipes/8", query: "?apply_to_sittings=true" }]);
    expect(sittings.map((s) => s.id)).toEqual(["73"]);
  });

  it("meals still planned afterwards are not_confirmed", async () => {
    keepsMeals = true;
    expect((await fail(async () => sky.meals.deleteRecipe(await soup({ withMeals: true })))).code).toBe("not_confirmed");
  });
});

describe("lists", () => {
  const list = async () => (await sky.lists.list())[0]!;
  const item = async () => (await sky.lists.items("5"))[0]!;

  it("creates send the app's flat bodies", async () => {
    await sky.lists.create({ label: "Packing", kind: "to_do" });
    await sky.lists.createItem({ listId: "5", label: "Eggs" });
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", "/lists", { label: "Packing", color: "#00526d", kind: "to_do", default_grocery_list: false, hide_on_device: false, draft: false }],
      ["POST", "/lists/5/list_items", { label: "Eggs", section: null }],
    ]);
  });

  it("an update sends the whole form, so renaming never unhides a list or drops it as the default", async () => {
    const l = await list();
    expect(await sky.lists.update({ id: l.id, version: l.version, label: "Food" })).toMatchObject({ id: "5", label: "Food", kind: "shopping" });
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/lists/5" });
    expect(writes()[0]!.body).toEqual({ label: "Food", color: "#2178af", kind: "shopping", hide_on_device: true, draft: false, default_grocery_list: true });
    expect((await fail(() => sky.lists.update({ id: l.id, version: l.version, label: "Other" }))).code).toBe("stale");
  });

  it("checking off keeps the text and section; a move uses the app's own request", async () => {
    let i = await item();
    i = await sky.lists.updateItem({ listId: "5", id: i.id, version: i.version, done: true });
    expect(i).toMatchObject({ done: true, label: "Milk", section: "Dairy" });
    expect(writes()[0]).toMatchObject({ method: "PUT", path: "/lists/5/list_items/51" });
    expect(writes()[0]!.body).toEqual({ label: "Milk", status: "completed", section: "Dairy" });
    i = await sky.lists.updateItem({ listId: "5", id: i.id, version: i.version, section: "Fridge" });
    expect(i.section).toBe("Fridge");
    expect(writes()[1]).toMatchObject({ method: "PUT", path: "/lists/5/list_items/bulk_update_section", body: { item_ids: ["51"], section: "Fridge" } });
  });

  it("writes nothing when nothing differs; refuses stale, missing, mixed and malformed input", async () => {
    const l = await list();
    const i = await item();
    const at = { listId: "5", id: i.id, version: i.version };
    await sky.lists.update({ id: l.id, version: l.version, color: "#2178AF" });
    await sky.lists.updateItem({ ...at, label: "Milk", done: false });
    for (const [run, code] of [
      [() => sky.lists.updateItem({ ...at, version: "0", done: true }), "stale"],
      [() => sky.lists.updateItem({ ...at, id: "404", done: true }), "not_found"],
      [() => sky.lists.updateItem({ ...at, listId: "404", done: true }), "not_found"],
      [() => sky.lists.createItem({ listId: "404", label: "x" }), "not_found"],
      [() => sky.lists.updateItem({ ...at, done: true, section: "Fridge" }), "bad_input"],
      [() => sky.lists.updateItem(at), "bad_input"],
      [() => sky.lists.update({ id: l.id, version: l.version }), "bad_input"],
      [() => sky.lists.create({ label: "x", kind: "grocery" } as any), "bad_input"],
      [() => sky.lists.create({ label: "x", kind: "to_do", color: "red" }), "bad_input"],
      [() => sky.lists.createItem({ listId: "5/../6", label: "x" }), "bad_input"],
      [() => sky.lists.createItem({ listId: "5", label: "a\nb" }), "bad_input"],
    ] as Array<[() => Promise<unknown>, string]>) expect((await fail(run)).code).toBe(code);
    expect(writes()).toEqual([]);
  });

  it("hides and shows a list, and makes one of type Other", async () => {
    let l = await list();
    expect(l.hidden).toBe(true);
    l = await sky.lists.update({ id: l.id, version: l.version, hidden: false });
    expect(l.hidden).toBe(false);
    expect(writes()[0]!.body).toMatchObject({ hide_on_device: false, label: "Groceries", default_grocery_list: true });
    expect(await sky.lists.create({ label: "Ideas", kind: "other", hidden: true })).toMatchObject({ kind: "other", hidden: true });
    expect(writes()[1]!.body).toMatchObject({ kind: "other", hide_on_device: true });
    // Hidden by someone else since the read: the old copy is stale.
    db.lists[0]!.attributes.hide_on_device = true;
    expect((await fail(() => sky.lists.update({ id: l.id, version: l.version, label: "Food" }))).code).toBe("stale");
    showsHidden = true;
    expect((await fail(() => sky.lists.create({ label: "Gifts", kind: "other", hidden: true }))).code).toBe("not_confirmed");
  });

  it("deletes items together in the app's one request, all or nothing", async () => {
    db.listItems["5"]!.push({ id: "52", type: "list_item", attributes: { label: "Eggs", status: "completed", section: null } }, { id: "53", type: "list_item", attributes: { label: "Tea", status: "completed", section: null } });
    const refs = (await sky.lists.items("5")).filter((i) => i.done).map(({ id, version }) => ({ id, version }));
    expect(await sky.lists.previewDeleteItems({ listId: "5", items: refs })).toMatchObject({ action: "delete", items: [{ label: "Eggs" }, { label: "Tea" }], effect: expect.stringMatching(/"Eggs", "Tea".*Groceries/) });
    for (const [items, code] of [
      [[refs[0], { ...refs[1], version: "0" }], "stale"],
      [[refs[0], { id: "404", version: "x" }], "not_found"],
      [[refs[0], refs[0]], "bad_input"],
      [[], "bad_input"],
      [[{ id: "5/../6", version: "x" }], "bad_input"],
    ] as Array<[any, string]>) expect((await fail(() => sky.lists.deleteItems({ listId: "5", items }))).code).toBe(code);
    expect(writes()).toEqual([]);
    expect(await sky.lists.deleteItems({ listId: "5", items: refs })).toEqual({ deleted: true, ids: ["52", "53"] });
    expect(writes()).toMatchObject([{ method: "DELETE", path: "/lists/5/list_items/bulk_destroy", body: { ids: ["52", "53"] } }]);
    expect((await sky.lists.items("5")).map((i) => i.id)).toEqual(["51"]);
  });

  it("deletes a list after saying how much goes with it; a changed list is stale", async () => {
    const l = await list();
    const r = { id: l.id, version: l.version };
    expect((await sky.lists.previewDelete(r)).effect).toMatch(/default grocery list "Groceries".*1 item\)/);
    expect((await fail(() => sky.lists.delete({ ...r, version: "0" }))).code).toBe("stale");
    expect(writes()).toEqual([]);
    expect(await sky.lists.delete(r)).toEqual({ deleted: true, id: "5" });
    expect(writes()).toMatchObject([{ method: "DELETE", path: "/lists/5" }]);
    expect((await fail(() => sky.lists.delete(r))).code).toBe("not_found");
  });

  it("accepted but not stored is not_confirmed", async () => {
    const l = await list();
    const i = await item();
    mode = "ignored";
    expect((await fail(() => sky.lists.update({ id: l.id, version: l.version, label: "Food" }))).code).toBe("not_confirmed");
    expect((await fail(() => sky.lists.updateItem({ listId: "5", id: i.id, version: i.version, done: true }))).code).toBe("not_confirmed");
    expect((await fail(() => sky.lists.update({ id: l.id, version: l.version, hidden: false }))).code).toBe("not_confirmed");
    expect((await fail(() => sky.lists.create({ label: "Food", kind: "other", hidden: true }))).code).toBe("not_confirmed");
    expect((await fail(() => sky.lists.deleteItems({ listId: "5", items: [{ id: i.id, version: i.version }] }))).code).toBe("not_confirmed");
    expect((await fail(() => sky.lists.delete({ id: l.id, version: l.version }))).code).toBe("not_confirmed");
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

  it("refuses the shapes never captured: some devices, repeating", async () => {
    for (const over of [{ all_devices: false }, { recurring: true }, { rrule: "FREQ=DAILY" }]) {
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

describe("messages: a set time, repeats, and messages far from today", () => {
  const local = (days: number) => addDays(today(), days);

  it("schedules at the asked local time and sends the app's weekly rule", async () => {
    const sendAt = `${local(40)}T19:30`;
    const input = { text: "Bins out", profileIds: ["12"], sendAt, repeatWeeklyUntil: local(54) };
    expect((await sky.messages.previewCreate(input)).effect).toContain("3 times in all");
    expect(writes()).toEqual([]);
    const m = await sky.messages.create(input);
    expect(m).toMatchObject({ text: "Bins out", profileIds: ["12"], recurring: true });
    const sent = writes()[0]!.body;
    expect(sent.deliver_at.slice(0, 16)).toBe(sendAt);
    expect(sent.rrule).toMatch(/^FREQ=WEEKLY;INTERVAL=1;UNTIL=\d{8}T235959Z;WKST=SU;BYDAY=(SU|MO|TU|WE|TH|FR|SA)$/);
    // Out of reach without its day, reachable with it.
    expect((await fail(() => sky.messages.delete({ id: m.id, version: m.version }))).code).toBe("not_found");
    expect(await sky.messages.delete({ id: m.id, version: m.version, date: local(40) })).toEqual({ deleted: true, id: m.id });
  });

  it("refuses a past, far-off or malformed time and a repeat that cannot repeat, before any write", async () => {
    const at = `${local(3)}T09:00`;
    const bad: Array<[object, string]> = [
      [{ sendAt: `${local(-1)}T09:00` }, "invalid_time"],
      [{ sendAt: `${local(400)}T09:00` }, "invalid_time"],
      [{ sendAt: `${at}Z` }, "invalid_time"],
      [{ repeatWeeklyUntil: local(30) }, "invalid_repeat"],
      [{ sendAt: at, repeatWeeklyUntil: local(9) }, "invalid_repeat"],
      [{ sendAt: at, repeatWeeklyUntil: "2027-02-30" }, "invalid_repeat"],
    ];
    for (const [extra, code] of bad) expect((await fail(() => sky.messages.create({ text: "x", ...extra }))).code, JSON.stringify(extra)).toBe(code);
    expect(writes()).toEqual([]);
  });

  it("edits a message to one person without widening who sees it, and can move it", async () => {
    db.nudges = [nudge("41", { all_profiles: false }, { categories: { data: [{ type: "category", id: "12" }] } })];
    const m = (await sky.messages.list({ from: today(), to: today() }))[0]!;
    const moved = await sky.messages.update({ id: m.id, version: m.version, text: "Moved", sendAt: `${local(5)}T08:00` });
    expect(moved).toMatchObject({ text: "Moved", toEveryone: false, profileIds: ["12"] });
    expect(writes()[0]!.body).toMatchObject({ all_profiles: false, category_ids: ["12"] });
    expect(writes()[0]!.body.deliver_at.slice(0, 16)).toBe(`${local(5)}T08:00`);
  });
});

describe("messages: editing a weekly one", () => {
  const RULE = "FREQ=WEEKLY;INTERVAL=1;UNTIL=20991231T235959Z;WKST=SU;BYDAY=TU";
  const at = (days: number) => `${addDays(today(), days)}T18:00:00.000Z`;
  beforeEach(() => {
    db.nudges = [-35, -28, -21, -14, -7, 0, 7].map((d) => nudge("41", { deliver_at: at(d), recurring: true, rrule: RULE }));
  });

  it("changes every showing, sending the first one's time and the rule back as it was", async () => {
    const m = (await sky.messages.list({ from: addDays(today(), 7), to: addDays(today(), 7) }))[0]!;
    const input = { id: m.id, version: m.version, date: addDays(today(), 7), text: "New" };
    expect((await sky.messages.previewUpdate(input)).effect).toContain("every day it shows");
    expect(writes()).toEqual([]);
    expect(await sky.messages.update(input)).toMatchObject({ text: "New", recurring: true });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]!.body.rrule).toBe(RULE);
    expect(Date.parse(writes()[0]!.body.deliver_at)).toBe(Date.parse(at(-35)));
  });

  it("does not move one", async () => {
    const m = (await sky.messages.list({ from: today(), to: today() }))[0]!;
    expect((await fail(() => sky.messages.update({ id: m.id, version: m.version, date: today(), text: "New", sendAt: `${addDays(today(), 3)}T09:00` }))).code).toBe("unsupported");
    expect(writes()).toEqual([]);
  });
});

describe("rewards: edit, redeem, undo, stars", () => {
  const open = async () => (await sky.rewards.list())[0]!;
  const pick = ({ id, version }: { id: string; version: string }) => ({ id, version });

  it("update sends the whole form, so nothing left out of the change is lost", async () => {
    Object.assign(db.rewards[0]!.attributes, { description: "With popcorn", emoji_icon: "🍿" });
    const r = await open();
    expect(await sky.rewards.update({ ...pick(r), points: 8 })).toMatchObject({ points: 8, title: "Movie night", description: "With popcorn", emoji: "🍿", respawns: true, profileId: "11" });
    expect(writes()[0]).toMatchObject({ method: "PATCH", path: "/rewards/21", body: { name: "Movie night", description: "With popcorn", point_value: 8, emoji_icon: "🍿", respawn_on_redemption: true, category_id: "11" } });
    expect((await fail(() => sky.rewards.update({ ...pick(r), points: 9 }))).code).toBe("stale");
    expect((await fail(() => sky.rewards.update(pick(r)))).code).toBe("bad_input");
    expect(writes()).toHaveLength(1);
  });

  it("redeem spends the owner's stars, refuses too few, and unredeem gives them back", async () => {
    expect((await fail(async () => sky.rewards.redeem(pick(await open())))).code).toBe("not_enough_stars");
    expect(writes()).toEqual([]);
    db.rewards[0]!.attributes.point_value = 10;
    const done = await sky.rewards.redeem(pick(await open()));
    expect(done).toMatchObject({ id: "21", redeemedAt: expect.any(String) });
    expect(stars["11"]).toBe(2);
    // It renews under a new id, and the redeemed one is listed only when asked for.
    expect((await open()).id).not.toBe("21");
    expect((await sky.rewards.list({ redeemedSince: today() })).map((r) => r.id)).toEqual(["21"]);
    expect(await sky.rewards.unredeem(pick(done))).toMatchObject({ id: "21", redeemedAt: null });
    expect(stars["11"]).toBe(12);
  });

  it("adjustStars checks the balance it was given, so a retry cannot count twice", async () => {
    const input = { profileId: "11", by: 3, balance: 12 };
    expect((await sky.rewards.previewAdjustStars(input)).effect).toContain("12 now, 15 after");
    expect(await sky.rewards.adjustStars(input)).toMatchObject({ profileId: "11", balance: 15 });
    expect(writes()[0]).toMatchObject({ method: "POST", path: "/reward_points", body: { category_ids: ["11"], points: 3 } });
    expect((await fail(() => sky.rewards.adjustStars(input))).code).toBe("stale");
    expect((await fail(() => sky.rewards.adjustStars({ profileId: "11", by: -16, balance: 15 }))).code).toBe("not_enough_stars");
    expect((await fail(() => sky.rewards.adjustStars({ profileId: "11", by: 0, balance: 15 }))).code).toBe("bad_input");
    expect(writes()).toHaveLength(1);
  });
});

describe("library recipes", () => {
  const soup = async () => (await sky.meals.recipes()).find((r) => r.id === "8")!;

  it("a create sends the app's form and answers with the category's name", async () => {
    const p = await sky.meals.previewCreateRecipe({ title: " Toast ", category: "4", description: "bread\nbutter" });
    expect(p).toMatchObject({ title: "Toast", category: { id: "4", name: "Lunch" }, description: "bread\nbutter", warnings: [] });
    const made = await sky.meals.createRecipe({ title: " Toast ", category: "4", description: "bread\nbutter" });
    expect(writes()).toEqual([{ method: "POST", path: "/meals/recipes", query: "?include=meal_category", body: { meal_category_id: "4", summary: "Toast", description: "bread\nbutter" } }]);
    expect(made).toMatchObject({ title: "Toast", category: "Lunch", categoryId: "4", description: "bread\nbutter" });
  });

  it.each([
    [{ title: "Stew" }, { summary: "Stew", description: "Boil.\nServe.", meal_category_id: "3" }],
    [{ category: "4" }, { summary: "Soup", description: "Boil.\nServe.", meal_category_id: "4" }],
    [{ description: "" }, { summary: "Soup", description: "", meal_category_id: "3" }],
  ])("an update of %j keeps what it does not name, and moves the version", async (change, body) => {
    const { id, version } = await soup();
    const p = await sky.meals.previewUpdateRecipe({ id, version, ...change });
    expect(p).toMatchObject({ action: "update", changes: true, item: { title: "Soup", category: "Dinner" } });
    expect(writes()).toEqual([]);
    const after = await sky.meals.updateRecipe({ id, version, ...change });
    expect(writes()).toEqual([{ method: "PATCH", path: "/meals/recipes/8", query: "?include=meal_category", body }]);
    expect(after.version).not.toBe(version);
    expect(after.version).toBe((await soup()).version);
  });

  it("an update that changes nothing writes nothing; one that is stale, empty, lost or not stored says so", async () => {
    const { id, version } = await soup();
    expect(await sky.meals.updateRecipe({ id, version, title: "Soup" })).toMatchObject({ title: "Soup", version });
    expect(await sky.meals.previewUpdateRecipe({ id, version, title: "Soup" })).toMatchObject({ changes: false });
    expect((await fail(() => sky.meals.updateRecipe({ id, version }))).code).toBe("bad_input");
    expect((await fail(() => sky.meals.updateRecipe({ id, version: "0", title: "Stew" }))).code).toBe("stale");
    expect((await fail(() => sky.meals.updateRecipe({ id: "404", version, title: "Stew" }))).code).toBe("not_found");
    expect(writes()).toEqual([]);
    mode = "ignored";
    expect(await fail(() => sky.meals.updateRecipe({ id, version, category: "4" }))).toMatchObject({ code: "not_confirmed", eventId: "8" });
    mode = "lost";
    expect(await sky.meals.updateRecipe({ id, version, title: "Stew" })).toMatchObject({ title: "Stew" });
  });

  it("a new recipe stored under another category is not_confirmed, with its id", async () => {
    filedUnder = "3";
    expect(await fail(() => sky.meals.createRecipe({ title: "Toast", category: "4" }))).toMatchObject({ code: "not_confirmed", eventId: "900" });
  });

  it("refuses an unknown category, a placeholder and a bad id before any write", async () => {
    const { version } = await soup();
    expect(await fail(() => sky.meals.createRecipe({ title: "x", category: "77" }))).toMatchObject({ code: "unknown_meal_category", ids: ["77"] });
    expect((await fail(() => sky.meals.createRecipe({ title: "x" } as any))).code).toBe("bad_input");
    expect((await fail(() => sky.meals.createRecipe({ title: "x", category: "3", description: "[recipe link]" }))).code).toBe("bad_input");
    for (const id of ["8/../../x", "x/../8", "8\n"]) {
      expect((await fail(() => sky.meals.updateRecipe({ id, version, title: "x" }))).code).toBe("bad_input");
      expect((await fail(() => sky.meals.deleteRecipe({ id, version }))).code).toBe("bad_input");
    }
    expect(writes()).toEqual([]);
  });
});

describe("library recipe groceries", () => {
  const preview = async () => {
    db.recipes[0]!.attributes.description = "milk\nbread";
    const { id, version } = (await sky.meals.recipes())[0]!;
    return sky.meals.previewRecipeGroceries({ id, version });
  };

  it("the preview waits for Skylight, names the items and what is on the list already, and puts nothing on it", async () => {
    const p = await preview();
    expect(p).toMatchObject({ action: "create", draftId: "77", list: { id: "5", label: "Groceries" } });
    expect(p.items).toEqual([
      { id: "900", label: "milk", section: "Dairy", onList: true },
      { id: "901", label: "bread", section: "Dairy", onList: false },
    ]);
    expect(writes().map((w) => [w.path, w.body])).toEqual([["/meals/recipes/8/add_to_grocery_list", { draft: true }]]);
    expect(await sky.lists.items("5")).toHaveLength(1);
  });

  it("an item already checked off does not count as on the list", async () => {
    db.listItems["5"]![0]!.attributes.status = "completed";
    expect((await preview()).items[0]).toMatchObject({ label: "milk", onList: false });
  });

  it("the commit adds only the chosen items, and the rest can still be added later", async () => {
    const p = await preview();
    const added = await sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds: ["901"] });
    expect(added).toEqual([expect.objectContaining({ id: "901", label: "bread", section: "Dairy" })]);
    expect(writes().at(-1)).toMatchObject({ path: "/auto_creation_intents/77/created_list_items/bulk_approve", body: { ids: ["901"] } });
    expect((await sky.lists.items("5")).map((i) => i.label)).toEqual(["Milk", "bread"]);
    // The draft changed, so the old preview no longer holds.
    expect((await fail(() => sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds: ["901"] }))).code).toBe("stale");
    expect(writes()).toHaveLength(2);
  });

  it("refuses bad input, items not in the draft and an unusable draft before adding anything", async () => {
    const p = await preview();
    const ok = { draftId: p.draftId, version: p.version, itemIds: ["901"] };
    for (const bad of [{ itemIds: [] }, { itemIds: ["901", "51"] }, { itemIds: ["../9"] }, { draftId: "77/../../lists/5" }, { url: "https://evil.example" }]) expect((await fail(() => sky.meals.addRecipeGroceries({ ...ok, ...bad } as any))).code).toBe("bad_input");
    draft.list = null;
    expect((await fail(() => sky.meals.addRecipeGroceries(ok))).code).toBe("unsupported");
    draft.reads = 1000;
    expect((await fail(() => sky.meals.addRecipeGroceries(ok))).code).toBe("draft_not_ready");
    expect(writes()).toHaveLength(1);
    db.recipes[0]!.attributes.description = " ";
    const { id, version } = (await sky.meals.recipes())[0]!;
    expect((await fail(() => sky.meals.previewRecipeGroceries({ id, version }))).code).toBe("bad_input");
    expect((await fail(() => sky.meals.previewRecipeGroceries({ id, version: "0" }))).code).toBe("stale");
    expect(writes()).toHaveLength(1);
  });

  it("waits through a status it does not know, and for items that lag the status", async () => {
    Object.assign(draft, { reads: 3, busyAs: "queued" });
    expect((await preview()).items).toHaveLength(2);
    draft.emptyReads = 2;
    expect((await preview()).items).toHaveLength(2);
    draft.reads = 1000;
    expect((await fail(preview)).code).toBe("draft_not_ready");
  });

  it("asks a second time when Skylight finds nothing the first time", async () => {
    draft.missFirst = true;
    expect((await preview()).items).toHaveLength(2);
    expect(writes()).toHaveLength(2);
  });

  it("a recipe Skylight finds nothing in is no_items, not a missing recipe", async () => {
    // Seen live 2026-12-22: it ends as no_results. That is an answer, not a reason to keep waiting.
    Object.assign(draft, { doneAs: "no_results", list: null });
    expect((await fail(preview)).code).toBe("no_items");
    Object.assign(draft, { doneAs: undefined, list: "5", emptyReads: 1000 });
    expect((await fail(preview)).code).toBe("no_items");
    expect(await sky.lists.items("5")).toHaveLength(1);
  });

  it("a lost answer resolves when the items are there; not stored and refused are told apart", async () => {
    const p = await preview();
    const add = (itemIds: string[]) => sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds });
    mode = 422;
    expect(await fail(() => add(["901"]))).toMatchObject({ code: "skylight_refused", status: 422 });
    mode = "dropped";
    expect((await fail(() => add(["901"]))).code).toBe("outcome_unknown");
    mode = "lost";
    expect(await add(["900", "901"])).toHaveLength(2);
  });

  it("accepted but not on the list is not_confirmed", async () => {
    const p = await preview();
    mode = "ignored";
    expect(await fail(() => sky.meals.addRecipeGroceries({ draftId: p.draftId, version: p.version, itemIds: ["901"] }))).toMatchObject({ code: "not_confirmed", eventId: "901" });
  });
});
