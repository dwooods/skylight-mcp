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
 * is `page_token=__START__`, and each page names the next one until there is none.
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
  const declared = `${str(attributes.media_type)} ${str(attributes.content_type)} ${str(attributes.kind)}`.toLowerCase();
  if (declared.includes("video")) return "video";
  if (attributes.video === true || attributes.is_video === true) return "video";
  try {
    if (VIDEO_EXT.test(new URL(assetUrl).pathname)) return "video";
  } catch {
    // not a URL; the caller drops it
  }
  return "photo";
}

const ASSET_KEYS = ["asset_url", "original_url", "url", "download_url", "file_url"] as const;

function assetUrlOf(attributes: Json): string {
  for (const key of ASSET_KEYS) {
    const value = attributes[key];
    if (typeof value === "string" && value.startsWith("https://")) return value;
  }
  return "";
}

/**
 * Next-page cursor. Skylight's JSON:API responses carry it in `meta` or `links`; accept the
 * cursor itself or a link whose query holds `page_token`. Anything else is treated as the end.
 */
function nextTokenOf(body: Json): string | null {
  const meta = asObject(body.meta) ?? {};
  const links = asObject(body.links) ?? {};
  for (const candidate of [meta.next_page_token, meta.page_token_next, meta.next, links.next]) {
    const value = str(candidate);
    if (!value) continue;
    if (value.includes("page_token=")) {
      try {
        const token = new URL(value, "https://app.ourskylight.com").searchParams.get("page_token");
        if (token) return token;
      } catch {
        continue;
      }
      continue;
    }
    return value;
  }
  return null;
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
