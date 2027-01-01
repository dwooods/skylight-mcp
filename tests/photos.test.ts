/**
 * Photos and albums, tools and library, against a stateful stand-in for Skylight and its storage.
 * The properties that matter: the sign-in never goes to storage, the storage credentials and picture links never
 * come out, nothing reaches the frame before the last step, and nothing is changed without confirm.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SkylightClient } from "../src/api/client.js";
import { MAX_PHOTO_BYTES, parseStorageTarget, signS3 } from "../src/api/endpoints/photo-upload.js";
import { readBackPolicy } from "../src/api/endpoints/source-calendars.js";
import { runWithContext } from "../src/context.js";
import { createSkylight, type Skylight } from "../src/lib.js";
import { readPhotoFile } from "../src/photo-file.js";
import { registerTools } from "../src/tools/registry.js";

readBackPolicy.delayMs = 0;
const TOKEN = "test-access-1";
const HIDDEN = "HIDDENVALUE";
const config = { frameId: "123", timezone: "America/Los_Angeles", token: TOKEN, authType: "bearer" as const };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

type Call = { method: string; origin: string; path: string; query: string; headers: Record<string, string>; body: any; redirect?: string };
let calls: Call[];
let photos: Array<{ id: string; caption: string | null }>;
let albums: Array<{ id: string; title: string; editable: boolean; has: string[] }>;
let target: Record<string, unknown>;
let storage: () => Response;
let status: Record<string, number>;
let logs: string;
let keeps: string[];
/** How many feed reads the newest photo stays out of, as while Skylight makes its copies. */
let lag: number;
let sky: Skylight;

const credentials = () => ({ access_key_id: `${HIDDEN}-id`, secret_access_key: `${HIDDEN}-secret`, session_token: `${HIDDEN}-session` });
const feedItem = (p: { id: string; caption: string | null }) => ({ id: p.id, type: "message_status", attributes: { asset_type: "photo", created_at: "2026-12-20T04:00:00Z", destroyed_at: null, asset_url: `https://media.example.com/${p.id}.jpg?Signature=${HIDDEN}` } });
// The feed has no caption; only the read of one photo does, next to things that must never come out.
const detail = (p: { id: string; caption: string | null }) => ({ id: p.id, type: "message_detail", attributes: { asset_type: "photo", created_at: "2026-12-20T04:00:00Z", caption: p.caption, download_token: HIDDEN, from_email: `${HIDDEN}@example.com`, asset_url: `https://media.example.com/${p.id}.jpg?Signature=${HIDDEN}` } });
const album = (a: (typeof albums)[number]) => ({ id: a.id, type: "album", attributes: { title: a.title, kind: "standard", editable: a.editable, exclude_from_slideshow: false, thumbnails: [`https://media.example.com/t.jpg?Signature=${HIDDEN}`], photos_count: a.has.length, videos_count: 0 } });

beforeEach(() => {
  calls = [];
  logs = "";
  status = {};
  keeps = [];
  lag = 0;
  photos = Array.from({ length: 5 }, (_, i) => ({ id: String(50 - i), caption: i === 0 ? "Beach" : null }));
  albums = [{ id: "7", title: "Trips", editable: true, has: ["50"] }, { id: "8", title: "Favorites", editable: false, has: [] }];
  target = { bucket: "example-bucket", region: "us-east-1", key_prefix: "uploads/42/", credentials_expire_at: "2037-01-01T00:00:00Z", credentials: credentials() };
  storage = () => new Response("", { status: 200, headers: { etag: '"abc123"' } });
  vi.spyOn(console, "error").mockImplementation((...a) => void (logs += a.join(" ")));
  vi.stubGlobal("fetch", vi.fn(async (u: string | URL, init?: RequestInit) => {
    const url = new URL(String(u));
    const method = init?.method ?? "GET";
    const route = url.pathname.replace("/api/frames/123", "");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, origin: url.origin, path: route, query: url.search, headers: init?.headers as Record<string, string>, body, redirect: init?.redirect });
    if (url.origin !== "https://app.ourskylight.com") return storage();
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    const code = status[`${method} ${route}`];
    if (code) return new Response(`{"error":"refused"}`, { status: code });
    if (route === "/api/messages/cloud_upload_credentials") return json({ data: target });
    if (route === "/api/messages/uploads") {
      photos.unshift({ id: "99", caption: body.caption });
      return json({ data: { message_ids: [99] } });
    }
    if (route === "/messages") {
      // Two a page, so finding an older one takes paging.
      const from = url.searchParams.get("page_token") === "__START__" ? 0 : Number(url.searchParams.get("page_token"));
      const shown = lag > 0 && lag-- ? photos.filter((p) => p.id !== "99") : photos;
      return json({ data: shown.slice(from, from + 2).map(feedItem), meta: { has_next: from + 2 < shown.length, next_page_token: String(from + 2) } });
    }
    if (method === "GET" && /^\/messages\/\d+$/.test(route)) {
      const one = photos.find((p) => p.id === route.split("/")[2]);
      return one ? json({ data: detail(one) }) : new Response("{}", { status: 404 });
    }
    if (route.endsWith("/caption")) {
      photos.find((p) => p.id === route.split("/")[2])!.caption = body.caption;
      return json({ data: {} });
    }
    if (route === "/messages/destroy_multiple") {
      const gone = url.searchParams.getAll("message_ids[]").filter((id) => !keeps.includes(id));
      photos = photos.filter((p) => !gone.includes(p.id));
      return json(gone);
    }
    if (route === "/albums" && method === "POST") albums.push({ id: "9", title: body.title, editable: true, has: [] });
    else if (route === "/albums/add_to") for (const a of albums) a.has.push(...(body.album_ids.includes(a.id) ? body.message_ids.filter((m: string) => !a.has.includes(m)) : []));
    else if (route === "/albums/remove_from") for (const a of albums) a.has = a.has.filter((m) => !(body.album_ids.includes(a.id) && body.message_ids.includes(m)));
    else if (method === "PATCH") albums.find((a) => a.id === route.split("/")[2])!.title = body.title;
    else if (method === "DELETE") albums = albums.filter((a) => a.id !== route.split("/")[2]);
    return json({ data: route === "/albums" && method === "POST" ? album(albums.at(-1)!) : albums.map(album) });
  }));
  sky = createSkylight({ frameId: "123", timezone: config.timezone, credential: { token: TOKEN } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const writes = () => calls.filter((c) => c.method !== "GET");
async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const server = new McpServer({ name: "skylight", version: "t" });
  registerTools(server, { hasPlus: true, readPhoto: readPhotoFile });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const req = new Request("https://w.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const res = await runWithContext({ client: new SkylightClient(config, null), config }, () => transport.handleRequest(req));
  const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  const text = json.result.content.map((c) => c.text).join("\n");
  // No signed link and no storage credential in any answer, ever.
  expect(text).not.toContain(HIDDEN);
  expect(text).not.toContain("media.example.com");
  return { text, isError: !!json.result.isError };
}
async function fail(fn: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await fn();
  } catch (error) {
    const e = error as { code: string; message: string };
    expect(e.message).not.toContain(HIDDEN);
    return e;
  }
  throw new Error("expected a refusal");
}
async function file(name: string, data: Uint8Array = JPEG): Promise<string> {
  const at = path.join(await mkdtemp(path.join(tmpdir(), "photo-")), name);
  await writeFile(at, data);
  return at;
}

describe("signing", () => {
  it("matches the worked example in Amazon's S3 documentation (PUT Object)", async () => {
    const payloadHash = "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072";
    const header = await signS3(
      {
        method: "PUT",
        path: "/test%24file.text",
        headers: { date: "Fri, 24 May 2013 00:00:00 GMT", host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": payloadHash, "x-amz-date": "20130524T000000Z", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
        payloadHash,
      },
      { region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" }
    );
    expect(header).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
    );
  });
});

describe("upload_photo", () => {
  it("sends nothing without confirm, then the three captured steps in order", async () => {
    const at = await file("beach.jpg");
    expect((await call("upload_photo", { path: at, caption: "Sunset" })).text).toMatch(/Preview only.*beach\.jpg.*"Sunset"/s);
    expect(calls).toEqual([]);
    const r = await call("upload_photo", { path: at, caption: " Sunset ", confirm: true });
    expect(r).toEqual({ isError: false, text: expect.stringContaining("Photo ID: 99") });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT", "POST"]);
    const [, put, post] = calls;
    expect(put!.origin).toBe("https://example-bucket.s3.us-east-1.amazonaws.com");
    expect(put!.path).toMatch(/^\/uploads\/42\/[0-9a-f-]{36}\.jpg$/);
    expect(Object.keys(put!.headers).sort()).toEqual(["authorization", "content-type", "if-none-match", "x-amz-content-sha256", "x-amz-date", "x-amz-security-token"]);
    expect(put!.headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(put!.headers.authorization).toContain("SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date;x-amz-security-token");
    expect([...put!.body]).toEqual([...JPEG]);
    // Followed, a redirect would take the signed headers to another host.
    expect(put!.redirect).toBe("manual");
    expect(post!.path).toBe("/api/messages/uploads");
    expect(post!.body).toEqual({ file_upload: { bucket: "example-bucket", etag: '"abc123"', key: put!.path.slice(1) }, frame_ids: ["123"], caption: "Sunset", ext: "jpg" });
  });

  it("the Skylight sign-in goes only to Skylight, the storage credentials only to storage, and neither is logged", async () => {
    await call("upload_photo", { path: await file("a.jpeg"), confirm: true });
    for (const c of calls) {
      const sent = JSON.stringify([c.headers, c.query, c.path, c.origin.includes("amazonaws") ? null : c.body]);
      expect(sent.includes(TOKEN)).toBe(c.origin === "https://app.ourskylight.com");
      expect(sent.includes(HIDDEN)).toBe(c.origin !== "https://app.ourskylight.com");
      expect(sent).not.toContain(`${HIDDEN}-secret`);
    }
    for (const secret of [HIDDEN, TOKEN, "AWS4"]) expect(logs).not.toContain(secret);
  });

  it("a hostile storage answer is refused before the file goes anywhere", async () => {
    const at = await file("a.jpg");
    for (const bad of [{ bucket: "evil.example/x" }, { bucket: "a.b" }, { bucket: "x@evil" }, { region: "evil.example/#" }, { region: "us-east-1.evil" }, { key_prefix: "../../x/" }, { key_prefix: "uploads/42/?x=" }]) {
      const saved = target;
      target = { ...target, ...bad };
      expect(await call("upload_photo", { path: at, confirm: true })).toEqual({ isError: true, text: expect.stringContaining("Nothing was put on the frame") });
      target = saved;
    }
    expect(writes()).toEqual([]);
  });

  it("accepts either spelling of the credential names, and names unknown ones without their values", async () => {
    expect(parseStorageTarget({ data: { ...target, credentials: { accessKeyId: "AAAAAAAA", secretAccessKey: "BBBBBBBB", sessionToken: "CCCCCCCC" } } })).toMatchObject({ accessKeyId: "AAAAAAAA", secretAccessKey: "BBBBBBBB", sessionToken: "CCCCCCCC" });
    target.credentials = { key_name: `${HIDDEN}-1`, secret_access_key: `${HIDDEN}-2` };
    const r = await call("upload_photo", { path: await file("a.jpg"), confirm: true });
    expect(r.text).toContain("fields: key_name, secret_access_key");
    expect(writes()).toEqual([]);
  });

  it("stops before the last step when storage refuses, redirects or does not confirm, and repeats only its error code", async () => {
    const at = await file("a.jpg");
    for (const answer of [
      () => new Response(`<Error><Code>AccessDenied</Code><Message>${HIDDEN}</Message></Error>`, { status: 403 }),
      () => new Response(null, { status: 307, headers: { location: "https://evil.example/" } }),
      () => new Response("", { status: 200 }),
      () => { throw new TypeError(`fetch failed ${HIDDEN}`); },
    ]) {
      storage = answer;
      expect(await call("upload_photo", { path: at, confirm: true })).toEqual({ isError: true, text: expect.stringContaining("Nothing was put on the frame") });
    }
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(calls.some((c) => c.origin.includes("evil"))).toBe(false);
  });

  it("refuses anything that is not a JPEG file at a full path, sending nothing", async () => {
    const big = new Uint8Array(MAX_PHOTO_BYTES + 1);
    big.set(JPEG);
    for (const at of ["beach.jpg", "/no/such/file.jpg", await file("notes.txt"), await file("fake.jpg", new TextEncoder().encode("secret text")), await file("big.jpg", big), path.dirname(await file("x.jpg"))]) {
      const r = await call("upload_photo", { path: at, confirm: true });
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain("secret text");
    }
    expect(calls).toEqual([]);
  });
});

describe("photo and album tools", () => {
  it("lists photos page by page and albums by their title, without links", async () => {
    const first = await call("get_photos", {});
    // 04:00 UTC on the 20th is still the 19th in Los Angeles.
    expect(first.text).toContain('photo 50, added 2026-12-19, caption "Beach"');
    expect(first.text).toContain('page "2"');
    expect((await call("get_photos", { page: "4" })).text).not.toContain("There are more");
    const a = (await call("get_albums", {})).text;
    expect(a).toContain("Trips (ID: 7): 1 photo, 0 videos");
    expect(a).toContain("Favorites (ID: 8): 0 photos, 0 videos, kept by Skylight");
  });

  it("changes a caption only after showing the old one, for a photo further back too", async () => {
    expect((await call("update_photo_caption", { photoId: "50", caption: "Sea" })).text).toMatch(/"Sea".*caption "Beach"/s);
    expect((await call("update_photo_caption", { photoId: "404", caption: "x", confirm: true })).isError).toBe(true);
    expect((await call("update_photo_caption", { photoId: "50", caption: "Beach", confirm: true })).text).toContain("already");
    expect(writes()).toEqual([]);
    await call("update_photo_caption", { photoId: "46", caption: "Dog", confirm: true });
    expect(writes()).toMatchObject([{ method: "PUT", path: "/messages/46/caption", body: { caption: "Dog" } }]);
  });

  it("creates, renames, fills and empties an album with the app's requests", async () => {
    await call("create_album", { title: "Pets" });
    const r = await call("update_album", { albumId: "7", title: "Travel", addPhotoIds: ["49", "48"], removePhotoIds: ["50"] });
    expect(r.text).toContain('now "Travel" with 2 photos');
    expect(writes().map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", "/albums", { title: "Pets" }],
      ["PATCH", "/albums/7", { title: "Travel" }],
      ["POST", "/albums/add_to", { album_ids: ["7"], message_ids: ["49", "48"] }],
      ["POST", "/albums/remove_from", { album_ids: ["7"], message_ids: ["50"] }],
    ]);
  });

  it("says what was done before a later step failed, and leaves Skylight's own albums alone", async () => {
    status["POST /albums/add_to"] = 500;
    expect(await call("update_album", { albumId: "7", title: "Travel", addPhotoIds: ["49"] })).toMatchObject({ isError: true, text: expect.stringContaining('renamed it to "Travel"') });
    const before = writes().length;
    for (const [tool, args] of [["update_album", { title: "x" }], ["delete_album", { confirm: true }]] as const) expect((await call(tool, { albumId: "8", ...args })).isError).toBe(true);
    expect((await call("update_album", { albumId: "7", addPhotoIds: ["49"], removePhotoIds: ["49"] })).isError).toBe(true);
    expect(writes()).toHaveLength(before);
  });

  it("deletes only after a preview that names each one; a missing id stops them all", async () => {
    expect((await call("delete_photos", { photoIds: ["50", "47"] })).text).toMatch(/Preview only.*photo 50.*photo 47/s);
    expect((await call("delete_photos", { photoIds: ["50", "404"], confirm: true })).isError).toBe(true);
    expect((await call("delete_album", { albumId: "7" })).text).toMatch(/Preview only.*"Trips".*stay on the frame/s);
    expect(writes()).toEqual([]);
    await call("delete_photos", { photoIds: ["50", "47"], confirm: true });
    await call("delete_album", { albumId: "7", confirm: true });
    expect(writes()).toMatchObject([{ method: "DELETE", path: "/messages/destroy_multiple", query: "?message_ids%5B%5D=50&message_ids%5B%5D=47" }, { method: "DELETE", path: "/albums/7" }]);
  });

  it("does not claim a photo Skylight kept", async () => {
    keeps = ["47"];
    expect(await call("delete_photos", { photoIds: ["50", "47"], confirm: true })).toMatchObject({ isError: true, text: expect.stringMatching(/Deleted 1 of 2.*did not confirm 47/s) });
  });
});

describe("library photos", () => {
  const photo = async (id = "50") => (await sky.photos.list()).photos.find((p) => p.id === id)!;
  const trips = async () => (await sky.photos.albums())[0]!;
  const at = (x: { id: string; version: string }) => ({ id: x.id, version: x.version });

  it("reads give no link to a picture", async () => {
    const all = JSON.stringify([await sky.photos.list(), await sky.photos.list({ page: "2" }), await sky.photos.albums()]);
    expect(all).not.toContain("http");
    expect(all).not.toContain(HIDDEN);
    expect(await photo()).toMatchObject({ id: "50", kind: "photo", caption: "Beach", addedAt: "2026-12-20T04:00:00Z" });
    await expect(sky.photos.list({ page: "https://evil.example" })).rejects.toThrow();
  });

  it("uploads bytes and reads the photo back; a failure before the last step is upload_failed", async () => {
    await sky.photos.previewUpload({ data: JPEG, caption: "Hi" });
    expect(calls).toEqual([]);
    lag = 9; // Skylight is still making its copies
    expect(await sky.photos.upload({ data: JPEG, caption: "Hi" })).toMatchObject({ id: "99", caption: "Hi" });
    storage = () => new Response("", { status: 403 });
    expect((await fail(() => sky.photos.upload({ data: JPEG }))).code).toBe("upload_failed");
    for (const data of ["/etc/passwd", "https://x.example/a.jpg", new Uint8Array([1, 2, 3, 4])]) expect((await fail(() => sky.photos.upload({ data } as any))).code).toBe("bad_input");
    status["POST /api/messages/uploads"] = 422;
    storage = () => new Response("", { status: 200, headers: { etag: '"x"' } });
    expect((await fail(() => sky.photos.upload({ data: JPEG }))).code).toBe("skylight_refused");
  });

  it("captions and deletes check the version and read back", async () => {
    const p = await photo();
    expect(await sky.photos.setCaption({ ...at(p), caption: "Sea" })).toMatchObject({ caption: "Sea" });
    expect((await fail(() => sky.photos.setCaption({ ...at(p), caption: "x" }))).code).toBe("stale");
    expect((await fail(() => sky.photos.delete(at(p)))).code).toBe("stale");
    keeps = ["50"];
    expect((await fail(async () => sky.photos.delete(at(await photo())))).code).toBe("not_confirmed");
    keeps = [];
    expect(await sky.photos.delete(at(await photo()))).toEqual({ deleted: true, id: "50" });
    expect((await fail(() => sky.photos.delete(at(p)))).code).toBe("not_found");
  });

  it("albums: create, update, delete; Skylight's own is not_editable", async () => {
    expect(await sky.photos.createAlbum({ title: "Pets" })).toMatchObject({ id: "9", title: "Pets", photos: 0 });
    const a = await sky.photos.updateAlbum({ ...at(await trips()), title: "Travel", addPhotoIds: ["49"] });
    expect(a).toMatchObject({ title: "Travel", photos: 2 });
    expect((await sky.photos.previewDeleteAlbum(at(a))).effect).toContain("stay on the frame");
    await sky.photos.deleteAlbum(at(a));
    expect((await sky.photos.albums()).map((x) => x.id)).toEqual(["8", "9"]);
    expect((await fail(async () => sky.photos.deleteAlbum(at(await trips())))).code).toBe("not_editable");
  });

  it("an album change refused halfway is outcome_unknown, never 'nothing was written'", async () => {
    status["POST /albums/add_to"] = 422;
    const a = await trips();
    expect((await fail(() => sky.photos.updateAlbum({ ...at(a), addPhotoIds: ["49"] }))).code).toBe("skylight_refused");
    expect((await fail(() => sky.photos.updateAlbum({ ...at(a), title: "Travel", addPhotoIds: ["49"] }))).code).toBe("outcome_unknown");
  });
});
