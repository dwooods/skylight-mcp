import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { addToAlbum, createAlbum, deleteAlbum, deletePhotos, findPhotos, getAlbums, removeFromAlbum, renameAlbum, setCaption, type Album } from "../api/endpoints/photos.js";
import { fetchFeedPage, FIRST_PAGE_TOKEN, type FeedItem } from "../api/endpoints/photo-feed.js";
import { uploadPhoto } from "../api/endpoints/photo-upload.js";
import { getConfig } from "../config.js";
import { formatErrorForMcp } from "../utils/errors.js";
import { dateInZone } from "../utils/schedule.js";

/** Reads a photo from this computer. Only the local server has one, so only it gets upload_photo. */
export type PhotoReader = (path: string) => Promise<{ name: string; data: Uint8Array }>;

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(`${text} Nothing was changed.`), isError: true as const });
const failed = (error: unknown) => ({ ...reply(formatErrorForMcp(error)), isError: true as const });

const photoId = z.string().regex(/^\d{1,20}$/, "a photo id from get_photos");
const albumId = z.string().regex(/^\d{1,20}$/, "an album id from get_albums").describe("ID of the album, from get_albums");
const captionText = z.string().max(500);

const day = (item: FeedItem): string => (item.createdAt ? dateInZone(Date.parse(item.createdAt), getConfig().timezone) : "an unknown day");
/** Never the download link: it opens the photo for anyone who has it. */
const photoLine = (item: FeedItem): string => `${item.kind} ${item.id}, added ${day(item)}, ${item.caption ? `caption "${item.caption}"` : "no caption"}`;
const size = (a: Album): string => [a.photos !== null && `${a.photos} photo${a.photos === 1 ? "" : "s"}`, a.videos !== null && `${a.videos} video${a.videos === 1 ? "" : "s"}`].filter(Boolean).join(", ") || "size unknown";

async function loadAlbum(id: string): Promise<Album | string> {
  const album = (await getAlbums()).find((a) => a.id === id);
  if (!album) return `No album with id ${id} was found. Take the id from get_albums.`;
  if (!album.editable) return `"${album.title}" is an album Skylight keeps itself, so it cannot be changed.`;
  return album;
}

/** The photos, or what to say when one of them is not there. */
async function loadPhotos(ids: string[]): Promise<FeedItem[] | string> {
  const unique = [...new Set(ids)];
  const found = await findPhotos(unique);
  const missing = unique.filter((id) => !found.some((f) => f.id === id));
  return missing.length ? `Not found among the frame's photos: ${missing.join(", ")}. Take the ids from get_photos.` : found;
}

export function registerPhotoTools(server: McpServer, readPhoto?: PhotoReader): void {
  server.tool(
    "get_photos",
    `List the photos and videos on the Skylight frame: id, kind, day added and caption - Plus subscription required.

About 30 a page, in the order Skylight gives them. Use it to find the id of a photo for its caption, an album or a delete. It cannot show the pictures themselves, so check with the user which one is meant when the day and caption do not settle it.`,
    { page: z.string().regex(/^\d{1,30}$/).optional().describe("The page number a previous call gave, for the next page") },
    async ({ page }) => {
      try {
        const { items, next } = await fetchFeedPage(page ?? FIRST_PAGE_TOKEN);
        if (items.length === 0) return reply("No photos found.");
        return reply(`Photos:\n\n${items.map((i) => `- ${photoLine(i)}`).join("\n")}${next ? `\n\nThere are more: call again with page "${next}".` : ""}`);
      } catch (error) {
        return failed(error);
      }
    }
  );

  server.tool(
    "get_albums",
    `List the photo albums on Skylight, with their ids and sizes - Plus subscription required.`,
    {},
    async () => {
      try {
        const albums = await getAlbums();
        if (albums.length === 0) return reply("No photo albums found.");
        return reply(`Photo albums:\n\n${albums.map((a) => `- ${a.title || "Untitled album"} (ID: ${a.id}): ${size(a)}${a.inSlideshow ? "" : ", left out of the slideshow"}${a.editable ? "" : ", kept by Skylight"}`).join("\n")}`);
      } catch (error) {
        return failed(error);
      }
    }
  );

  if (readPhoto) {
    server.tool(
      "upload_photo",
      `Put a photo from this computer on the Skylight frame - Plus subscription required.

One JPEG file at a time, up to 25 MB, named by its full path. The user has to say which file; never pick one. It shows on the family's display, and the file is sent as it is, including any place and camera data saved in it.

Without confirm: true nothing is sent and a preview names the file and caption. Show it to the user and get an explicit yes before calling again with confirm: true. Uploading the same file twice makes two photos.`,
      {
        path: z.string().min(1).describe("Full path of the JPEG on this computer, such as ~/Pictures/beach.jpg"),
        caption: captionText.optional().describe("Caption shown with the photo"),
        confirm: z.boolean().optional().default(false).describe("Must be true to upload; otherwise a preview is returned"),
      },
      async ({ path, caption, confirm }) => {
        try {
          let photo: Awaited<ReturnType<PhotoReader>>;
          try {
            photo = await readPhoto(path);
          } catch (error) {
            return refuse(error instanceof Error ? error.message : "That file cannot be read.");
          }
          const text = caption?.trim() ?? "";
          const what = `${photo.name} (${(photo.data.length / 1024 / 1024).toFixed(1)} MB) ${text ? `with the caption "${text}"` : "with no caption"}`;
          if (!confirm) return reply(`Preview only, nothing uploaded. Would put ${what} on the Skylight frame, for the whole family to see. Any place and camera data in the file goes with it.\nCall again with confirm: true after the user says yes.`);
          const id = await uploadPhoto(photo.data, text);
          return reply(`Uploaded ${what}.${id ? ` Photo ID: ${id}.` : " Skylight gave no id; look for it with get_photos."}`);
        } catch (error) {
          return failed(error);
        }
      }
    );
  }

  server.tool(
    "update_photo_caption",
    `Change or clear the caption of a photo on the Skylight frame - Plus subscription required.

The old caption is not kept. Without confirm: true this only previews, showing the old and new caption. Show it to the user and get an explicit yes before calling again with confirm: true.`,
    {
      photoId: photoId.describe("ID of the photo, from get_photos"),
      caption: captionText.describe("The new caption; an empty string clears it"),
      confirm: z.boolean().optional().default(false).describe("Must be true to make the change; otherwise a preview is returned"),
    },
    async ({ photoId: id, caption, confirm }) => {
      try {
        const loaded = await loadPhotos([id]);
        if (typeof loaded === "string") return refuse(loaded);
        const photo = loaded[0]!;
        const text = caption.trim();
        if (photo.caption.trim() === text) return reply(`The caption is already ${text ? `"${text}"` : "empty"}. Nothing was changed.`);
        if (!confirm) return reply(`Preview only, nothing changed. Would ${text ? `set the caption to "${text}"` : "clear the caption"} on ${photoLine(photo)}. It shows on the family's display.\nCall again with confirm: true after the user says yes.`);
        await setCaption(id, text);
        return reply(`${text ? `Set the caption of photo ${id} to "${text}"` : `Cleared the caption of photo ${id}`}. It was ${photo.caption ? `"${photo.caption}"` : "empty"}.`);
      } catch (error) {
        return failed(error);
      }
    }
  );

  server.tool(
    "create_album",
    `Create an empty photo album on Skylight - Plus subscription required. Fill it with update_album.`,
    { title: z.string().trim().min(1).max(100).describe("Name of the album") },
    async ({ title }) => {
      try {
        const album = await createAlbum(title);
        return reply(`Created the album "${album.title}" (ID: ${album.id}).`);
      } catch (error) {
        return failed(error);
      }
    }
  );

  server.tool(
    "update_album",
    `Rename a photo album, or put photos in it or take them out - Plus subscription required.

Taking a photo out of an album does not delete it: it stays on the frame. Give at least one change; several are made in the order name, add, remove.`,
    {
      albumId,
      title: z.string().trim().min(1).max(100).optional().describe("New name"),
      addPhotoIds: z.array(photoId).min(1).max(50).optional().describe("IDs of photos to put in, from get_photos"),
      removePhotoIds: z.array(photoId).min(1).max(50).optional().describe("IDs of photos to take out"),
    },
    async ({ albumId: id, title, addPhotoIds, removePhotoIds }) => {
      const done: string[] = [];
      try {
        if (title === undefined && !addPhotoIds && !removePhotoIds) return refuse("Nothing to change: give a title, addPhotoIds or removePhotoIds.");
        if (addPhotoIds?.some((p) => removePhotoIds?.includes(p))) return refuse("The same photo cannot be both added and removed.");
        const before = await loadAlbum(id);
        if (typeof before === "string") return refuse(before);
        if (title !== undefined) {
          await renameAlbum(id, title);
          done.push(`renamed it to "${title}"`);
        }
        if (addPhotoIds) {
          await addToAlbum(id, [...new Set(addPhotoIds)]);
          done.push("sent the photos to add");
        }
        if (removePhotoIds) {
          await removeFromAlbum(id, [...new Set(removePhotoIds)]);
          done.push("sent the photos to take out");
        }
        const after = await getAlbums().then((all) => all.find((a) => a.id === id)).catch(() => undefined);
        return reply(`Album "${before.title}": ${done.join(", ")}. ${after ? `It is now "${after.title}" with ${size(after)} (before: ${size(before)}).` : "It could not be read back; check get_albums."}`);
      } catch (error) {
        const r = failed(error);
        return done.length ? { ...r, content: [...r.content, { type: "text" as const, text: `Before that failed: ${done.join(", ")}.` }] } : r;
      }
    }
  );

  server.tool(
    "delete_album",
    `Permanently delete a photo album - Plus subscription required. The photos in it are not deleted: they stay on the frame.

Without confirm: true nothing is deleted and a preview names the album. Show it to the user and get an explicit yes first.`,
    { albumId, confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned") },
    async ({ albumId: id, confirm }) => {
      try {
        const album = await loadAlbum(id);
        if (typeof album === "string") return refuse(album);
        const what = `the album "${album.title}" (${size(album)})`;
        if (!confirm) return reply(`Preview only, nothing deleted. Would permanently delete ${what}. Its photos stay on the frame. Call again with confirm: true after the user says yes.`);
        await deleteAlbum(id);
        return reply(`Deleted ${what}. Its photos are still on the frame.`);
      } catch (error) {
        return failed(error);
      }
    }
  );

  server.tool(
    "delete_photos",
    `Permanently delete photos or videos from the Skylight frame and every album - Plus subscription required. This cannot be undone, and Skylight may hold the only copy.

To only take a photo out of an album, use update_album. Up to 20 at a time.

Without confirm: true nothing is deleted and a preview lists each photo by day and caption. Show it to the user and get an explicit yes to those photos first.`,
    {
      photoIds: z.array(photoId).min(1).max(20).describe("IDs of the photos, from get_photos"),
      confirm: z.boolean().optional().default(false).describe("Must be true to delete; otherwise only a preview is returned"),
    },
    async ({ photoIds, confirm }) => {
      try {
        const photos = await loadPhotos(photoIds);
        if (typeof photos === "string") return refuse(photos);
        const list = photos.map((p) => `- ${photoLine(p)}`).join("\n");
        if (!confirm) return reply(`Preview only, nothing deleted. Would permanently delete, from the frame and every album:\n${list}\nCall again with confirm: true after the user says yes.`);
        const gone = new Set(await deletePhotos(photos.map((p) => p.id)));
        const kept = photos.filter((p) => !gone.has(p.id));
        const lines = [`Deleted ${photos.length - kept.length} of ${photos.length}:`, list];
        if (kept.length) lines.push(`Skylight did not confirm ${kept.map((p) => p.id).join(", ")}. Photos sent by another account may need deleting from that account; check get_photos.`);
        return { ...reply(lines.join("\n")), ...(kept.length ? { isError: true as const } : {}) };
      } catch (error) {
        return failed(error);
      }
    }
  );
}
