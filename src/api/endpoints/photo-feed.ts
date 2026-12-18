import { getClient } from "../client.js";

/**
 * The household's photo and video feed, as the Skylight web app's Photos page reads it.
 *
 * Read-only, and used only by the `skylight-mcp photos export` CLI command: photos are out of
 * scope for the MCP tools (issue #66), so nothing here is registered as a tool or reachable from
 * the hosted Worker or the library entry.
 *
 * The frame's own feed (`/hq/messages`) needs a device-scoped token and answers 403 to a user
 * sign-in, so this is the user-scoped route the web app uses. It is cursor-paged: the first page
 * is `page_token=__START__`, and each page names the next one until there is none. Shape captured
 * from the web app's Photos page on 2026-12-18 (`message_status` records, about 30 a page).
 *
 * Each item carries a signed download link. Those links are secrets for as long as they are
 * valid: they are parsed out here and never logged, printed or written to disk.
 */
export const PHOTO_FEED_PATH = "/api/frames/{frameId}/messages";
export const FIRST_PAGE_TOKEN = "__START__";

export type FeedItemKind = "photo" | "video";

export interface FeedItem {
  /** Skylight's id for the item (digits). */
  id: string;
  kind: FeedItemKind;
  /** ISO timestamp the item was added, or "" when Skylight gives none. */
  createdAt: string;
  caption: string;
  /** Signed https link to the display copy. Never log or print this. */
  assetUrl: string;
}

export interface FeedPage {
  items: FeedItem[];
  /** Cursor for the next page, or null on the last page. */
  next: string | null;
  /** Items Skylight returned that had no usable id or download link. */
  skipped: number;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;

function kindOf(attributes: Json, assetUrl: string): FeedItemKind {
  // Captured 2026-12-18: `asset_type` is "photo" on photos. "video" is assumed for videos (not
  // captured); the file extension is the fallback.
  if (str(attributes.asset_type).toLowerCase().includes("video")) return "video";
  try {
    if (VIDEO_EXT.test(new URL(assetUrl).pathname)) return "video";
  } catch {
    // not a URL; the caller drops it
  }
  return "photo";
}

/** `asset_url` is the full display copy; `thumbnail_url` (330x330) is ignored. */
function assetUrlOf(attributes: Json): string {
  const value = attributes.asset_url;
  return typeof value === "string" && value.startsWith("https://") ? value : "";
}

/**
 * Next-page cursor, captured 2026-12-18: `meta.has_next` and `meta.next_page_token` (digits).
 * `meta.next_sync_token` is for polling new items, not paging, and is ignored. A missing or
 * non-numeric token, or `has_next: false`, ends the export.
 */
function nextTokenOf(body: Json): string | null {
  const meta = asObject(body.meta) ?? {};
  if (meta.has_next === false) return null;
  const token = str(meta.next_page_token);
  return /^\d{1,30}$/.test(token) ? token : null;
}

/** Parse one page of the feed. Pure, so the shape can be tested without the network. */
export function parseFeedPage(raw: unknown): FeedPage {
  const body = asObject(raw);
  if (!body || !Array.isArray(body.data)) {
    throw new Error("The photo feed answered in an unexpected shape (no data list).");
  }
  const items: FeedItem[] = [];
  let skipped = 0;
  for (const entry of body.data) {
    const record = asObject(entry);
    const attributes = asObject(record?.attributes) ?? {};
    const id = str(record?.id);
    const assetUrl = assetUrlOf(attributes);
    if (!/^\d{1,20}$/.test(id) || !assetUrl) {
      skipped++;
      continue;
    }
    // A deleted item can still be listed with `destroyed_at` set.
    if (attributes.destroyed_at) continue;
    items.push({
      id,
      kind: kindOf(attributes, assetUrl),
      createdAt: str(attributes.created_at),
      caption: str(attributes.caption),
      assetUrl,
    });
  }
  const next = nextTokenOf(body);
  return { items, next, skipped };
}

/** Read one page of the feed through the pinned-host client. */
export async function fetchFeedPage(pageToken: string): Promise<FeedPage> {
  const raw = await getClient().request<unknown>(PHOTO_FEED_PATH, { params: { page_token: pageToken } });
  return parseFeedPage(raw);
}
