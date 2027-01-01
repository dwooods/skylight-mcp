import { getClient } from "../client.js";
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

/** The photos with these ids, newest pages first. One that is missing from the answer was not found. */
export async function findPhotos(ids: readonly string[]): Promise<FeedItem[]> {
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
