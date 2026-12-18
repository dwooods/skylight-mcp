/**
 * `skylight-mcp photos export`: download every photo and video in the household's Skylight feed
 * to a folder, with a manifest and a local gallery page.
 *
 * CLI-only on purpose (decided 2026-12-18, an exception to issue #66 for the CLI only): no MCP
 * tool, nothing on the hosted Worker, nothing in the library entry. Read-only on Skylight.
 *
 * Safety properties, each covered by tests/photos-export.test.ts:
 * - The feed is read through the pinned-host client; the bearer token goes only to the Skylight
 *   API host. Asset downloads go out with no Authorization header and no cookies.
 * - Signed download links are never printed, logged or written to disk (manifest and gallery
 *   hold only ids, dates, captions and local file names).
 * - Re-running skips files already present, so an interrupted export resumes. A download is
 *   written to a temporary name and renamed only when complete.
 * - File names are built from Skylight's numeric id and a date, never from the server's text.
 */

import { homedir } from "node:os";
import path from "node:path";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { FIRST_PAGE_TOKEN, type FeedItem, type FeedPage } from "./api/endpoints/photo-feed.js";

export const DEFAULT_OUT_DIR = path.join(homedir(), "Pictures", "skylight-export");
/** Stops a cursor loop if Skylight ever hands back pages forever. ~50 items a page, so ~25k items. */
export const MAX_PAGES = 500;
const CONCURRENCY = 4;

export interface ManifestEntry {
  id: string;
  type: "photo" | "video";
  created_at: string;
  caption: string;
  file: string;
  bytes: number;
}

export interface DownloadResult {
  ok: boolean;
  /** HTTP status, or 0 when the request did not complete. */
  status: number;
  contentType: string;
  body?: AsyncIterable<Uint8Array> | null;
}

export interface PhotosDeps {
  out: (line: string) => void;
  fetchPage: (pageToken: string) => Promise<FeedPage>;
  download: (assetUrl: string) => Promise<DownloadResult>;
  /** Signals the CLI to load settings and the stored sign-in. Tests skip it. */
  init: () => Promise<void>;
}

/**
 * Fetch a signed asset link with no credentials: no Authorization header and no cookies, and only
 * over https. The link itself is the permission. Errors never carry the URL.
 */
export async function downloadAsset(assetUrl: string, fetchImpl: typeof fetch = fetch): Promise<DownloadResult> {
  let url: URL;
  try {
    url = new URL(assetUrl);
  } catch {
    return { ok: false, status: 0, contentType: "" };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, status: 0, contentType: "" };
  try {
    const response = await fetchImpl(url.toString(), { method: "GET", credentials: "omit", redirect: "follow" });
    return {
      ok: response.ok,
      status: response.status,
      contentType: response.headers.get("content-type") ?? "",
      body: response.body as unknown as AsyncIterable<Uint8Array> | null,
    };
  } catch {
    return { ok: false, status: 0, contentType: "" };
  }
}

async function defaultInit(): Promise<void> {
  const { setQuietRequestLog, initializeClient } = await import("./api/client.js");
  setQuietRequestLog(true);
  const { loadConfig } = await import("./config.js");
  const { defaultCredentialStore } = await import("./api/credential-store.js");
  await initializeClient(loadConfig(), defaultCredentialStore());
}

function defaultDeps(): PhotosDeps {
  return {
    out: (line) => console.log(line),
    fetchPage: async (token) => (await import("./api/endpoints/photo-feed.js")).fetchFeedPage(token),
    download: (assetUrl) => downloadAsset(assetUrl),
    init: defaultInit,
  };
}

const USAGE = `Usage: skylight-mcp photos export [--out <folder>]

  export   Download every photo and video in your Skylight feed (Plus) to a folder,
           with manifest.json and an index.html gallery. Read-only. Run it again to
           pick up new items; files already there are skipped.

  --out    Folder to write to. Default: ~/Pictures/skylight-export

Skylight keeps display copies (about 1200x1600), not your camera originals.`;

const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

function extensionFor(item: FeedItem, contentType: string): string {
  const fromType = EXT_BY_TYPE[contentType.split(";")[0].trim().toLowerCase()];
  if (fromType) return fromType;
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(item.assetUrl).pathname);
    if (m && Object.values(EXT_BY_TYPE).includes(m[1].toLowerCase())) return m[1].toLowerCase().replace("jpeg", "jpg");
  } catch {
    // fall through
  }
  return item.kind === "video" ? "mp4" : "jpg";
}

/** `YYYY-MM-DD_<id>`; the date is "undated" when Skylight gives none. Only digits, dashes and letters. */
export function baseName(item: Pick<FeedItem, "id" | "createdAt">): string {
  if (!/^\d{1,20}$/.test(item.id)) throw new Error("Refusing a non-numeric item id.");
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(item.createdAt)?.[1] ?? "undated";
  return `${date}_${item.id}`;
}

const KNOWN_EXTS = new Set(Object.values(EXT_BY_TYPE));

/**
 * Files already in the folder, by item id. Matched on the id alone (`*_<id>.<ext>`), so a file
 * from an earlier export whose date was written in another time zone is still recognised.
 */
async function existingById(filesDir: string): Promise<Map<string, { file: string; bytes: number }>> {
  const found = new Map<string, { file: string; bytes: number }>();
  for (const file of await readdir(filesDir)) {
    const m = /_(\d{1,20})\.([a-z0-9]{2,5})$/.exec(file);
    if (!m || !KNOWN_EXTS.has(m[2])) continue;
    const s = await stat(path.join(filesDir, file)).catch(() => null);
    if (s?.isFile() && s.size > 0) found.set(m[1], { file, bytes: s.size });
  }
  return found;
}

async function saveBody(body: AsyncIterable<Uint8Array>, target: string): Promise<number> {
  const partial = `${target}.part`;
  const handle = await open(partial, "w");
  let bytes = 0;
  try {
    for await (const chunk of body) {
      await handle.write(chunk);
      bytes += chunk.byteLength;
    }
  } catch (error) {
    await handle.close();
    await rm(partial, { force: true });
    throw error;
  }
  await handle.close();
  if (bytes === 0) {
    await rm(partial, { force: true });
    throw new Error("empty download");
  }
  await rename(partial, target);
  return bytes;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function galleryHtml(entries: readonly ManifestEntry[]): string {
  const tiles = entries
    .map((e) => {
      const src = `files/${encodeURIComponent(e.file)}`;
      const title = escapeHtml([e.created_at.slice(0, 10), e.caption].filter(Boolean).join(" · "));
      const media =
        e.type === "video"
          ? `<video src="${src}" controls preload="metadata"></video>`
          : `<img src="${src}" loading="lazy" alt="${title}">`;
      return `<figure><a href="${src}">${media}</a><figcaption>${title}</figcaption></figure>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'">
<title>Skylight photos (${entries.length})</title>
<style>body{font-family:system-ui,sans-serif;margin:16px;background:#111;color:#ddd}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}
figure{margin:0}img,video{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:4px;background:#222}
figcaption{font-size:12px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style></head>
<body><h1>Skylight photos (${entries.length})</h1><main>
${tiles}
</main></body></html>
`;
}

async function readManifest(file: string): Promise<ManifestEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as ManifestEntry[]) : [];
  } catch {
    return [];
  }
}

export interface ExportSummary {
  downloaded: number;
  skipped: number;
  failed: number;
  total: number;
}

export async function exportPhotos(outDir: string, deps: Pick<PhotosDeps, "out" | "fetchPage" | "download">): Promise<ExportSummary> {
  const filesDir = path.join(outDir, "files");
  await mkdir(filesDir, { recursive: true });
  const manifestFile = path.join(outDir, "manifest.json");

  // Keep entries from earlier runs (an item Skylight no longer lists stays in the gallery).
  const byId = new Map<string, ManifestEntry>();
  for (const entry of await readManifest(manifestFile)) if (entry && typeof entry.id === "string") byId.set(entry.id, entry);

  const existing = await existingById(filesDir);
  const summary: ExportSummary = { downloaded: 0, skipped: 0, failed: 0, total: 0 };
  const seenTokens = new Set<string>();
  let token: string | null = FIRST_PAGE_TOKEN;
  let pages = 0;

  while (token !== null) {
    if (seenTokens.has(token) || pages >= MAX_PAGES) {
      deps.out(pages >= MAX_PAGES ? `Stopped after ${MAX_PAGES} pages.` : "Skylight repeated a page; stopping.");
      break;
    }
    seenTokens.add(token);
    pages++;
    const page: FeedPage = await deps.fetchPage(token);
    if (page.skipped > 0) deps.out(`Page ${pages}: ${page.skipped} item(s) had no download link and were left out.`);

    // Download this page before reading the next: the signed links may expire.
    const queue = [...page.items];
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        summary.total++;
        const base = baseName(item);
        const have = existing.get(item.id);
        if (have) {
          summary.skipped++;
          byId.set(item.id, { id: item.id, type: item.kind, created_at: item.createdAt, caption: item.caption, file: have.file, bytes: have.bytes });
          continue;
        }
        const result = await deps.download(item.assetUrl);
        if (!result.ok || !result.body) {
          summary.failed++;
          deps.out(`  ${item.kind} ${item.id}: download failed${result.status ? ` (HTTP ${result.status})` : ""}.`);
          continue;
        }
        const file = `${base}.${extensionFor(item, result.contentType)}`;
        try {
          const bytes = await saveBody(result.body, path.join(filesDir, file));
          existing.set(item.id, { file, bytes });
          summary.downloaded++;
          byId.set(item.id, { id: item.id, type: item.kind, created_at: item.createdAt, caption: item.caption, file, bytes });
        } catch {
          summary.failed++;
          deps.out(`  ${item.kind} ${item.id}: could not save.`);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    deps.out(`Page ${pages}: ${summary.total} seen, ${summary.downloaded} new, ${summary.skipped} already here, ${summary.failed} failed.`);
    token = page.next;
  }

  const entries = [...byId.values()].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || "") || b.id.localeCompare(a.id));
  await writeFile(manifestFile, `${JSON.stringify(entries, null, 2)}\n`);
  await writeFile(path.join(outDir, "index.html"), galleryHtml(entries));
  return summary;
}

/**
 * `~` is expanded here because Windows shells (cmd, and PowerShell for programs it runs) pass it
 * through literally. Both `~/` and `~\` are accepted. `~user` forms are left alone.
 */
export function expandHome(p: string, home: string = homedir()): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(home, p.slice(2));
  return p;
}

export async function runPhotosCommand(args: readonly string[], overrides: Partial<PhotosDeps> = {}): Promise<number> {
  const deps = { ...defaultDeps(), ...overrides };
  const [command, ...rest] = args;
  if (command !== "export") {
    deps.out(USAGE);
    return command === undefined || command === "help" || command === "--help" ? 0 : 2;
  }

  let outDir = DEFAULT_OUT_DIR;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--out" && rest[i + 1]) {
      outDir = path.resolve(expandHome(rest[++i]));
    } else if (arg.startsWith("--out=") && arg.length > 6) {
      outDir = path.resolve(expandHome(arg.slice(6)));
    } else {
      deps.out(`Unknown option: ${arg.startsWith("-") ? arg : "(argument)"}`);
      deps.out(USAGE);
      return 2;
    }
  }

  try {
    await deps.init();
    deps.out(`Exporting Skylight photos to ${outDir}`);
    const s = await exportPhotos(outDir, deps);
    deps.out(`Done. ${s.downloaded} downloaded, ${s.skipped} already here, ${s.failed} failed. Open ${path.join(outDir, "index.html")} to browse.`);
    if (s.failed > 0) deps.out("Run the same command again to retry the failed ones.");
    return s.failed > 0 ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Never echo a URL from an error (a signed link could be in it).
    deps.out(`Export stopped: ${message.replace(/https?:\/\/\S+/g, "(link hidden)")}`);
    deps.out("Run the same command again to resume; files already downloaded are kept.");
    return 1;
  }
}
