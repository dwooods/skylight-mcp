import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SkylightClient } from "../src/api/client.js";
import { runWithContext } from "../src/context.js";
import { fetchFeedPage, parseFeedPage, type FeedPage } from "../src/api/endpoints/photo-feed.js";
import { baseName, downloadAsset, galleryHtml, runPhotosCommand, type DownloadResult } from "../src/photos-cli.js";

const SIGNED = "https://media.example.com/photos/750743644.jpg?X-Amz-Signature=SIGNEDSECRET123&X-Amz-Expires=3600";
const TOKEN = "test-access-PHOTOS";

afterEach(() => vi.unstubAllGlobals());

function item(id: string, over: Record<string, unknown> = {}) {
  return { id, type: "message", attributes: { created_at: "2024-08-15T10:00:00.000Z", caption: "", asset_url: `${SIGNED}&i=${id}`, ...over } };
}

function body(...chunks: string[]): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (const c of chunks) yield new TextEncoder().encode(c);
  })();
}

function okDownload(contentType = "image/jpeg"): DownloadResult {
  return { ok: true, status: 200, contentType, body: body("JPEGDATA") };
}

async function tempDir() {
  return mkdtemp(path.join(tmpdir(), "photos-"));
}

describe("parseFeedPage", () => {
  it("reads items, kinds and the next cursor", () => {
    const page = parseFeedPage({
      data: [item("1"), item("2", { asset_url: "https://media.example.com/v/2.mp4?sig=x" }), item("3", { media_type: "video" })],
      meta: { next_page_token: "1786033354973287" },
    });
    expect(page.items.map((i) => [i.id, i.kind])).toEqual([["1", "photo"], ["2", "video"], ["3", "video"]]);
    expect(page.next).toBe("1786033354973287");
  });

  it("reads a next link with page_token in it, and ends with no cursor", () => {
    expect(parseFeedPage({ data: [], links: { next: "/api/frames/x/messages?page_token=99" } }).next).toBe("99");
    expect(parseFeedPage({ data: [] }).next).toBeNull();
  });

  it("drops items with a non-numeric id or no https link", () => {
    const page = parseFeedPage({ data: [item("../etc"), item("5", { asset_url: "http://media.example.com/a.jpg" }), item("6", { asset_url: null })] });
    expect(page.items).toEqual([]);
    expect(page.skipped).toBe(3);
  });

  it("throws on an unexpected shape", () => {
    expect(() => parseFeedPage({})).toThrow(/unexpected shape/);
  });
});

describe("the feed request", () => {
  it("goes only to the pinned Skylight host, with the page token", async () => {
    const calls: Array<{ url: string; auth: string | undefined }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    const config = { frameId: "your_frame_id", timezone: "UTC", token: TOKEN, authType: "bearer" as const };
    await runWithContext({ client: new SkylightClient(config, null), config }, () => fetchFeedPage("__START__"));
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin).toBe("https://app.ourskylight.com");
    expect(url.searchParams.get("page_token")).toBe("__START__");
    expect(calls[0].auth).toBe(`Bearer ${TOKEN}`);
  });
});

describe("downloadAsset", () => {
  it("never sends the Skylight token or cookies to the asset host", async () => {
    const seen: RequestInit[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return new Response("x", { status: 200, headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const r = await downloadAsset(SIGNED, fetchImpl);
    expect(r.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen[0])).not.toContain("Bearer");
    expect(seen[0].headers).toBeUndefined();
    expect(seen[0].credentials).toBe("omit");
  });

  it("refuses non-https links and links with credentials, without fetching", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    for (const u of ["http://media.example.com/a.jpg", "file:///etc/passwd", "https://u:p@media.example.com/a.jpg", "not a url"]) {
      expect((await downloadAsset(u, fetchImpl)).ok).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("baseName", () => {
  it("is date_id and refuses anything but digits for the id", () => {
    expect(baseName({ id: "750743644", createdAt: "2024-08-15T10:00:00Z" })).toBe("2024-08-15_750743644");
    expect(baseName({ id: "7", createdAt: "" })).toBe("undated_7");
    expect(() => baseName({ id: "../../x", createdAt: "" })).toThrow();
  });
});

describe("photos export", () => {
  function deps(pages: Record<string, FeedPage>, download = vi.fn(async () => okDownload())) {
    const out: string[] = [];
    return {
      out,
      download,
      d: { out: (l: string) => out.push(l), init: async () => {}, fetchPage: async (t: string) => pages[t], download },
    };
  }

  const twoPages = () => ({
    __START__: parseFeedPage({ data: [item("1"), item("2", { caption: "<script>alert(1)</script>" })], meta: { next_page_token: "p2" } }),
    p2: parseFeedPage({ data: [item("3", { asset_url: "https://media.example.com/v/3.mp4?sig=SIGNEDSECRET123", created_at: "2025-01-02T00:00:00Z" })] }),
  });

  it("follows the cursor, writes files, a manifest and a gallery, and prints no link", async () => {
    const dir = await tempDir();
    const { d, out } = deps(twoPages(), vi.fn(async (u: string) => okDownload(u.includes(".mp4") ? "video/mp4" : "image/jpeg")));
    expect(await runPhotosCommand(["export", "--out", dir], d)).toBe(0);
    expect((await readdir(path.join(dir, "files"))).sort()).toEqual(["2024-08-15_1.jpg", "2024-08-15_2.jpg", "2025-01-02_3.mp4"]);
    const manifest = await readFile(path.join(dir, "manifest.json"), "utf8");
    const html = await readFile(path.join(dir, "index.html"), "utf8");
    expect(JSON.parse(manifest)).toHaveLength(3);
    for (const text of [manifest, html, out.join("\n")]) {
      expect(text).not.toContain("SIGNEDSECRET123");
      expect(text).not.toContain("media.example.com");
      expect(text).not.toContain(TOKEN);
    }
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });

  it("skips files already there, so a second run downloads nothing", async () => {
    const dir = await tempDir();
    const first = deps(twoPages());
    await runPhotosCommand(["export", `--out=${dir}`], first.d);
    const second = deps(twoPages());
    expect(await runPhotosCommand(["export", "--out", dir], second.d)).toBe(0);
    expect(second.download).not.toHaveBeenCalled();
    expect(second.out.join("\n")).toMatch(/0 downloaded, 3 already here/);
  });

  it("resumes from the old export's file names (date_id.ext)", async () => {
    const dir = await tempDir();
    await mkdir(path.join(dir, "files"), { recursive: true });
    await writeFile(path.join(dir, "files", "2024-08-15_1.jpg"), "old");
    const { d, download } = deps(twoPages());
    await runPhotosCommand(["export", "--out", dir], d);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("matches an existing file by id even when its date differs (another time zone)", async () => {
    const dir = await tempDir();
    await mkdir(path.join(dir, "files"), { recursive: true });
    await writeFile(path.join(dir, "files", "2024-08-14_1.jpg"), "old");
    await writeFile(path.join(dir, "files", "2024-08-15_2.jpg.part"), "half");
    const { d, download } = deps(twoPages());
    await runPhotosCommand(["export", "--out", dir], d);
    expect(download).toHaveBeenCalledTimes(2); // 2 (only a .part) and 3
  });

  it("reports a failed download by id and status only, leaves no partial file, and exits 1", async () => {
    const dir = await tempDir();
    const download = vi.fn(async (u: string) =>
      u.includes("i=2") ? { ok: false, status: 403, contentType: "" } : okDownload()
    );
    const { d, out } = deps(twoPages(), download);
    expect(await runPhotosCommand(["export", "--out", dir], d)).toBe(1);
    expect(out.join("\n")).toContain("photo 2: download failed (HTTP 403)");
    expect(out.join("\n")).not.toContain("SIGNEDSECRET123");
    const files = await readdir(path.join(dir, "files"));
    expect(files.some((f) => f.includes("_2."))).toBe(false);
    expect(files.some((f) => f.endsWith(".part"))).toBe(false);
  });

  it("a download that breaks midway leaves no file, so the next run retries it", async () => {
    const dir = await tempDir();
    const broken: DownloadResult = {
      ok: true, status: 200, contentType: "image/jpeg",
      body: (async function* () { yield new TextEncoder().encode("half"); throw new Error("reset"); })(),
    };
    const { d } = deps({ __START__: parseFeedPage({ data: [item("1")] }) }, vi.fn(async () => broken));
    expect(await runPhotosCommand(["export", "--out", dir], d)).toBe(1);
    expect(await readdir(path.join(dir, "files"))).toEqual([]);
  });

  it("stops when Skylight repeats a cursor", async () => {
    const dir = await tempDir();
    const loop = { __START__: parseFeedPage({ data: [item("1")], meta: { next_page_token: "__START__" } }) };
    const { d, out } = deps(loop);
    expect(await runPhotosCommand(["export", "--out", dir], d)).toBe(0);
    expect(out.join("\n")).toContain("repeated a page");
  });

  it("hides any link in an error message", async () => {
    const dir = await tempDir();
    const out: string[] = [];
    const code = await runPhotosCommand(["export", "--out", dir], {
      out: (l) => out.push(l), init: async () => {}, download: vi.fn(),
      fetchPage: async () => { throw new Error(`HTTP 500: see ${SIGNED}`); },
    });
    expect(code).toBe(1);
    expect(out.join("\n")).not.toContain("SIGNEDSECRET123");
    expect(out.join("\n")).toContain("(link hidden)");
  });

  it("prints usage, and refuses unknown options without echoing a stray argument", async () => {
    const out: string[] = [];
    const d = { out: (l: string) => out.push(l), init: async () => {}, fetchPage: vi.fn(), download: vi.fn() };
    expect(await runPhotosCommand([], d)).toBe(0);
    expect(await runPhotosCommand(["export", "https://x.example.com/secret"], d)).toBe(2);
    expect(out.join("\n")).not.toContain("x.example.com");
    expect(d.fetchPage).not.toHaveBeenCalled();
  });
});

describe("gallery", () => {
  it("escapes captions and allows no scripts or remote loads", () => {
    const html = galleryHtml([{ id: "1", type: "photo", created_at: "2024-01-01", caption: `"><img src=x onerror=alert(1)>`, file: "2024-01-01_1.jpg", bytes: 1 }]);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("default-src 'none'");
  });
});

describe("not an MCP tool", () => {
  it("no tool and no library export mentions the photo feed", async () => {
    const { TOOL_EFFECTS } = await import("../src/tools/registry.js");
    expect(Object.keys(TOOL_EFFECTS).filter((n) => /photo|export/.test(n))).toEqual([]);
    const lib = await import("../src/lib.js");
    expect(JSON.stringify(Object.keys(lib))).not.toMatch(/photo|Photo/);
  });
});
