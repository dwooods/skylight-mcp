import { getClient } from "../client.js";
import { NotFoundError } from "../../utils/errors.js";
import { fetchFeedPage, FIRST_PAGE_TOKEN, type FeedItem } from "./photo-feed.js";

/**
 * Albums, captions and photo deletes, as captured from the web app on 2027-01-01. Skylight calls a photo a
 * "message". Uploads are in photo-upload.ts.
 *
 * An album's `thumbnails` are signed links, so they are never passed on: callers get `toAlbum`'s fields only.
 */
export interface AlbumResource {
  type: "album";
  id: string;
  attributes: {
    title?: string | null;
    kind?: string;
    editable?: boolean;
    exclude_from_slideshow?: boolean;
    photos_count?: number;
    videos_count?: number;
    [key: string]: unknown;
  };
}

export interface Album {
  id: string;
  title: string;
  /** False for an album Skylight itself keeps. */
  editable: boolean;
  inSlideshow: boolean;
  photos: number | null;
  videos: number | null;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function toAlbum(album: AlbumResource): Album {
  const a = album.attributes;
  return {
    id: String(album.id),
    title: typeof a.title === "string" ? a.title : "",
    editable: a.editable !== false,
    inSlideshow: a.exclude_from_slideshow !== true,
    photos: count(a.photos_count),
    videos: count(a.videos_count),
  };
}

const ALBUMS = "/api/frames/{frameId}/albums";
const digits = (id: string, what: string): string => {
  if (!/^\d{1,20}$/.test(id)) throw new Error(`${what} must be numeric.`);
  return id;
};
const messageIds = (ids: readonly string[]): string[] => {
  if (ids.length === 0) throw new Error("No photo ids given.");
  return ids.map((id) => digits(id, "A photo id"));
};

export async function getAlbums(): Promise<Album[]> {
  return ((await getClient().get<{ data?: AlbumResource[] }>(ALBUMS)).data ?? []).map(toAlbum);
}

export async function createAlbum(title: string): Promise<Album> {
  return toAlbum((await getClient().post<{ data: AlbumResource }>(ALBUMS, { title })).data);
}

export async function renameAlbum(albumId: string, title: string): Promise<void> {
  await getClient().request(`${ALBUMS}/${digits(albumId, "The album id")}`, { method: "PATCH", body: { title } });
}

/** Deletes the album only. Its photos stay on the frame and in other albums (seen 2027-01-01). */
export async function deleteAlbum(albumId: string): Promise<void> {
  await getClient().request(`${ALBUMS}/${digits(albumId, "The album id")}`, { method: "DELETE" });
}

export async function addToAlbum(albumId: string, photoIds: readonly string[]): Promise<void> {
  await getClient().post(`${ALBUMS}/add_to`, { album_ids: [digits(albumId, "The album id")], message_ids: messageIds(photoIds) });
}

/** Takes photos out of the album. They stay on the frame. */
export async function removeFromAlbum(albumId: string, photoIds: readonly string[]): Promise<void> {
  await getClient().post(`${ALBUMS}/remove_from`, { album_ids: [digits(albumId, "The album id")], message_ids: messageIds(photoIds) });
}

export async function setCaption(photoId: string, caption: string): Promise<void> {
  await getClient().request(`/api/frames/{frameId}/messages/${digits(photoId, "The photo id")}/caption`, { method: "PUT", body: { caption } });
}

/** Permanently deletes photos or videos from the frame and every album. Resolves with the ids Skylight says it deleted. */
export async function deletePhotos(photoIds: readonly string[]): Promise<string[]> {
  const res = await getClient().request<unknown>("/api/frames/{frameId}/messages/destroy_multiple", {
    method: "DELETE",
    params: { "message_ids[]": messageIds(photoIds) },
  });
  return Array.isArray(res) ? res.map(String) : [];
}

/** About 30 photos a page, so this looks through some 1,200 before giving up. */
const FIND_PAGES = 40;

/** A photo without its download link. */
export type Photo = Omit<FeedItem, "assetUrl">;

/**
 * One photo, or null when Skylight has none by that id. The only read that has the caption: the feed leaves it out
 * (seen 2027-01-01). The answer also holds signed links, a download token and the sender's email address, so only
 * these fields leave here.
 */
export async function getPhoto(id: string): Promise<Photo | null> {
  let res: { data?: { attributes?: { asset_type?: unknown; created_at?: unknown; caption?: unknown } } };
  try {
    res = await getClient().get(`/api/frames/{frameId}/messages/${digits(id, "The photo id")}`);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
  const a = res.data?.attributes;
  if (!a) throw new Error("Skylight described the photo in an unexpected shape.");
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  return { id, kind: text(a.asset_type).toLowerCase().includes("video") ? "video" : "photo", createdAt: text(a.created_at), caption: text(a.caption) };
}

/** How many photos to ask about at once. */
const AT_ONCE = 6;

/** These photos in the order asked, leaving out any that are not there. One request each. */
export async function getPhotos(ids: readonly string[]): Promise<Photo[]> {
  const found: Array<Photo | null> = [];
  for (let i = 0; i < ids.length; i += AT_ONCE) found.push(...(await Promise.all(ids.slice(i, i + AT_ONCE).map(getPhoto))));
  return found.filter((p): p is Photo => p !== null);
}

/** One page of the feed with captions: one request for the page and one for each photo on it. */
export async function getPhotoPage(token: string = FIRST_PAGE_TOKEN): Promise<{ photos: Photo[]; next: string | null }> {
  const { items, next } = await fetchFeedPage(token);
  return { photos: await getPhotos(items.map((i) => i.id)), next };
}

/** Which of these are in the feed, for checking that a delete took. Without captions, see getPhoto. */
export async function findInFeed(ids: readonly string[]): Promise<FeedItem[]> {
  const wanted = new Set(ids);
  const found = new Map<string, FeedItem>();
  let token: string | null = FIRST_PAGE_TOKEN;
  for (let page = 0; token !== null && page < FIND_PAGES && found.size < wanted.size; page++) {
    const { items, next } = await fetchFeedPage(token);
    for (const item of items) if (wanted.has(item.id)) found.set(item.id, item);
    token = next;
  }
  return ids.flatMap((id) => found.get(id) ?? []);
}
