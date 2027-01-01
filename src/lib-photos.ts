/**
 * Photos and albums for the library entry (experimental; Skylight Plus). Same contract as the other library
 * writes (src/lib-household.ts): one plan behind the preview and the commit, a `version` check, a read-back, and
 * SkylightWriteError with a stable `code`.
 *
 * A photo goes in as bytes, never as a path or a link, and no link to a picture ever comes out: Skylight's are
 * signed, and open the photo for anyone who has one. Photos are deleted one at a time.
 */
import { fetchFeedPage, FIRST_PAGE_TOKEN } from "./api/endpoints/photo-feed.js";
import { photoProblem, PhotoUploadError, uploadPhoto } from "./api/endpoints/photo-upload.js";
import { addToAlbum, createAlbum, deleteAlbum, deletePhotos, findInFeed, getAlbums, getPhotoPage, getPhotos, removeFromAlbum, renameAlbum, setCaption, type Album, type Photo } from "./api/endpoints/photos.js";
import { commitChange, commitCreate, type ChangePlan, type CreatePlan, type HouseholdChangePreview, type HouseholdCreatePreview, type ItemRef } from "./lib-household.js";
import { ids, noUnknown, obj, sameText, text, title } from "./lib-meal-writes.js";
import { asRead, fnv, writeError } from "./lib-writes.js";

export interface PhotoDto {
  id: string;
  kind: "photo" | "video";
  /** ISO instant it was added; null when Skylight gives none. */
  addedAt: string | null;
  caption: string | null;
  version: string;
}

export interface AlbumDto extends Album {
  /** Fingerprint of the title and sizes, for `updateAlbum` and `deleteAlbum`. */
  version: string;
}

export interface UploadPhotoInput {
  /** The bytes of a JPEG, up to 25 MB. Sent as given, any place and camera data inside included. */
  data: Uint8Array;
  caption?: string;
}

export interface SetCaptionInput extends ItemRef {
  /** An empty string clears it. */
  caption: string;
}

export interface UpdateAlbumInput extends ItemRef {
  title?: string;
  addPhotoIds?: string[];
  /** Takes them out of the album only: they stay on the frame. */
  removePhotoIds?: string[];
}

export interface PhotosApi {
  /** One page, about 30, one request for each photo on it. Pass `next` back as `page` for the following one; null on the last. */
  list(options?: { page?: string }): Promise<{ photos: PhotoDto[]; next: string | null }>;
  albums(): Promise<AlbumDto[]>;
  previewUpload(input: UploadPhotoInput): Promise<HouseholdCreatePreview>;
  /** Put a JPEG on the frame. `upload_failed` means nothing got there. Calling it twice makes two photos. */
  upload(input: UploadPhotoInput): Promise<PhotoDto>;
  previewSetCaption(input: SetCaptionInput): Promise<HouseholdChangePreview<PhotoDto>>;
  setCaption(input: SetCaptionInput): Promise<PhotoDto>;
  previewDelete(input: ItemRef): Promise<HouseholdChangePreview<PhotoDto>>;
  /** Permanently delete one photo or video from the frame and every album. */
  delete(input: ItemRef): Promise<{ deleted: true; id: string }>;
  previewCreateAlbum(input: { title: string }): Promise<HouseholdCreatePreview>;
  createAlbum(input: { title: string }): Promise<AlbumDto>;
  previewUpdateAlbum(input: UpdateAlbumInput): Promise<HouseholdChangePreview<AlbumDto>>;
  /** Rename it, add photos, remove photos, in that order. The title is read back; for photos, compare the sizes it resolves with. */
  updateAlbum(input: UpdateAlbumInput): Promise<AlbumDto>;
  previewDeleteAlbum(input: ItemRef): Promise<HouseholdChangePreview<AlbumDto>>;
  /** Delete the album. Its photos stay on the frame. */
  deleteAlbum(input: ItemRef): Promise<{ deleted: true; id: string }>;
}

const PHOTOS = "photos.list()";
const ALBUMS = "photos.albums()";
const ID = /^\d{1,20}$/;
const CAPTION_MAX = 500;

const print = (...parts: unknown[]): string => {
  const s = JSON.stringify(parts);
  return fnv(s, 0x811c9dc5) + fnv(s, 0x9747b28c);
};
const toPhoto = (i: Photo): PhotoDto => ({ id: i.id, kind: i.kind, addedAt: i.createdAt || null, caption: i.caption || null, version: print(i.id, i.caption.trim()) });
const toAlbumDto = (a: Album): AlbumDto => ({ ...a, version: print(a.id, a.title, a.photos, a.videos) });

function captionOf(value: unknown): string {
  const t = text(value, "caption");
  if (t.length > CAPTION_MAX) throw writeError("bad_input", `caption is over ${CAPTION_MAX} characters.`);
  return t;
}

function ref(raw: Record<string, unknown>, where: string): { id: string; version: string } {
  if (typeof raw.id !== "string" || !ID.test(raw.id)) throw writeError("bad_input", `id must be an id from ${where}.`);
  if (typeof raw.version !== "string" || !raw.version) throw writeError("bad_input", `version must be the version ${where} returned.`);
  return { id: raw.id, version: raw.version };
}

function fresh<T extends { version: string }>(dto: T | undefined, version: string, where: string): T {
  if (!dto) throw writeError("not_found", `It is not there any more. Read ${where} again.`);
  if (dto.version !== version) throw writeError("stale", `It changed since it was read. Read ${where} again before changing it.`);
  return dto;
}

async function loadPhoto(raw: Record<string, unknown>): Promise<PhotoDto> {
  const { id, version } = ref(raw, PHOTOS);
  return fresh((await getPhotos([id])).map(toPhoto)[0], version, PHOTOS);
}

async function loadAlbum(raw: Record<string, unknown>): Promise<AlbumDto> {
  const { id, version } = ref(raw, ALBUMS);
  const album = fresh((await getAlbums()).map(toAlbumDto).find((a) => a.id === id), version, ALBUMS);
  if (!album.editable) throw writeError("not_editable", "Skylight keeps that album itself, so it cannot be changed.");
  return album;
}

const onDay = (p: PhotoDto): string => `${p.kind}${p.caption ? ` "${p.caption}"` : ""} added ${p.addedAt?.slice(0, 10) ?? "on an unknown day"}`;

function planUpload(input: unknown): CreatePlan<Photo> {
  const raw = obj(input, "photos.upload");
  noUnknown(raw, new Set(["data", "caption"]));
  const { data } = raw;
  if (!(data instanceof Uint8Array)) throw writeError("bad_input", "data must be the photo's bytes, as a Uint8Array.");
  const problem = photoProblem(data);
  if (problem) throw writeError("bad_input", problem);
  const caption = raw.caption === undefined ? "" : captionOf(raw.caption);
  // The feed has no captions, so the photos that were not there on the first read are looked up one by one.
  let before: Set<string> | undefined;
  const read = async (): Promise<Photo[]> => {
    const { items } = await fetchFeedPage(FIRST_PAGE_TOKEN);
    if (before) return getPhotos(items.map((i) => i.id).filter((id) => !before!.has(id)));
    before = new Set(items.map((i) => i.id));
    return items;
  };
  return {
    preview: { action: "create", title: caption, profiles: [], effect: `Puts a photo on the frame ${caption ? `with the caption "${caption}"` : "with no caption"}. It shows on the family's displays.` },
    read,
    // Skylight makes its own copies of the picture first, and the feed skips one that has no copy yet.
    checks: 20,
    write: async () => {
      try {
        return [await uploadPhoto(data, caption)];
      } catch (error) {
        throw error instanceof PhotoUploadError ? writeError("upload_failed", error.message) : error;
      }
    },
    expect: [(i) => i.kind === "photo" && sameText(i.caption, caption)],
    where: PHOTOS,
  };
}

async function planCaption(input: unknown): Promise<ChangePlan<Photo[], PhotoDto>> {
  const raw = obj(input, "photos.setCaption");
  noUnknown(raw, new Set(["id", "version", "caption"]));
  const caption = captionOf(raw.caption);
  const photo = await loadPhoto(raw);
  const changes = !sameText(photo.caption, caption);
  return {
    preview: { action: "update", item: photo, changes, effect: changes ? `${caption ? `Sets the caption to "${caption}"` : "Clears the caption"} on the ${onDay(photo)}. The old one is not kept.` : "The caption is already like that. Nothing would change." },
    id: photo.id,
    read: () => getPhotos([photo.id]),
    write: () => setCaption(photo.id, caption),
    done: (items) => items.length === 1 && sameText(items[0]!.caption, caption),
    where: PHOTOS,
  };
}

async function planDeletePhoto(input: unknown): Promise<ChangePlan<Photo[], PhotoDto>> {
  const raw = obj(input, "photos.delete");
  noUnknown(raw, new Set(["id", "version"]));
  const photo = await loadPhoto(raw);
  return {
    preview: { action: "delete", item: photo, changes: true, effect: `Permanently deletes the ${onDay(photo)}, from the frame and every album.` },
    id: photo.id,
    read: () => findInFeed([photo.id]),
    write: () => deletePhotos([photo.id]),
    done: (items) => items.length === 0,
    where: PHOTOS,
  };
}

function planCreateAlbum(input: unknown): CreatePlan<Album> {
  const raw = obj(input, "photos.createAlbum");
  noUnknown(raw, new Set(["title"]));
  const name = title(raw.title);
  return {
    preview: { action: "create", title: name, profiles: [], effect: `Creates the empty album "${name}".` },
    read: getAlbums,
    write: async () => [(await createAlbum(name)).id],
    expect: [(a) => a.title === name],
    where: ALBUMS,
  };
}

async function planUpdateAlbum(input: unknown): Promise<ChangePlan<Album[], AlbumDto>> {
  const raw = obj(input, "photos.updateAlbum");
  noUnknown(raw, new Set(["id", "version", "title", "addPhotoIds", "removePhotoIds"]));
  const name = raw.title === undefined ? undefined : title(raw.title);
  const photoIds = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    const list = ids(value, field);
    if (list.length === 0 || list.length > 50 || !list.every((id) => ID.test(id))) throw writeError("bad_input", `${field} must hold 1 to 50 ids from ${PHOTOS}.`);
    return list;
  };
  const add = photoIds(raw.addPhotoIds, "addPhotoIds");
  const remove = photoIds(raw.removePhotoIds, "removePhotoIds");
  if (name === undefined && !add.length && !remove.length) throw writeError("bad_input", "Give at least one of title, addPhotoIds and removePhotoIds.");
  if (add.some((id) => remove.includes(id))) throw writeError("bad_input", "The same photo cannot be both added and removed.");
  const album = await loadAlbum(raw);
  const rename = name !== undefined && name !== album.title;
  const said = [rename && `renames it to "${name}"`, add.length && `adds ${add.length} photo(s)`, remove.length && `takes out ${remove.length} photo(s), which stay on the frame`].filter(Boolean);
  // The album list shows sizes, not which photos are in, so only an answered request proves the photos moved.
  let photosDone = add.length + remove.length === 0;
  return {
    preview: { action: "update", item: album, changes: said.length > 0, effect: said.length ? `The album "${album.title}": ${said.join(", ")}.` : `The album is already called "${album.title}". Nothing would change.` },
    id: album.id,
    read: getAlbums,
    write: async () => {
      if (rename) await renameAlbum(album.id, name);
      try {
        if (add.length) await addToAlbum(album.id, add);
        if (remove.length) await removeFromAlbum(album.id, remove);
        photosDone = true;
      } catch (error) {
        // An earlier step may have landed, so a refusal here must not read as "nothing was written".
        if ((rename || (add.length && remove.length)) && (error as { name?: string } | null)?.name !== "AuthenticationError") throw writeError("outcome_unknown", `Only part of the change may have been made. Read ${ALBUMS} before trying again.`);
        throw error;
      }
    },
    done: (albums) => photosDone && albums.some((a) => a.id === album.id && a.title === (name ?? album.title)),
    where: ALBUMS,
  };
}

async function planDeleteAlbum(input: unknown): Promise<ChangePlan<Album[], AlbumDto>> {
  const raw = obj(input, "photos.deleteAlbum");
  noUnknown(raw, new Set(["id", "version"]));
  const album = await loadAlbum(raw);
  return {
    preview: { action: "delete", item: album, changes: true, effect: `Permanently deletes the album "${album.title}". Its photos stay on the frame.` },
    id: album.id,
    read: getAlbums,
    write: () => deleteAlbum(album.id),
    done: (albums) => !albums.some((a) => a.id === album.id),
    where: ALBUMS,
  };
}

type Run = <T>(fn: () => Promise<T>) => Promise<T>;

export function photosApi(run: Run, runRead: Run, runCommit: Run): PhotosApi {
  /** Run a change and resolve with the record as it then is. */
  const changed = async <R extends { id: string }, T>(plan: ChangePlan<R[], T>, toDto: (r: R) => T): Promise<T> => {
    const after = (await commitChange(plan)).find((r) => r.id === plan.id);
    if (!after) throw writeError("not_found", `It is not there any more. Read ${plan.where} again.`);
    return toDto(after);
  };
  const removed = async <R, T>(plan: ChangePlan<R, T>) => {
    await commitChange(plan);
    return { deleted: true as const, id: plan.id };
  };
  return {
    list: (options) =>
      run(async () => {
        const o = (options ?? {}) as Record<string, unknown>;
        for (const key of Object.keys(o)) if (key !== "page") throw new Error(`Unknown option "${key}".`);
        if (o.page !== undefined && (typeof o.page !== "string" || !/^\d{1,30}$/.test(o.page))) throw new Error("page must be the `next` of an earlier call.");
        const { photos, next } = await getPhotoPage(o.page as string | undefined);
        return { photos: photos.map(toPhoto), next };
      }),
    albums: () => run(async () => (await getAlbums()).map(toAlbumDto)),
    previewUpload: (input) => runRead(async () => planUpload(input).preview),
    upload: (input) => runCommit(async () => toPhoto((await commitCreate(planUpload(input)))[0]!)),
    previewSetCaption: (input) => runRead(async () => (await planCaption(input)).preview),
    setCaption: (input) => runCommit(async () => changed(await asRead(() => planCaption(input)), toPhoto)),
    previewDelete: (input) => runRead(async () => (await planDeletePhoto(input)).preview),
    delete: (input) => runCommit(async () => removed(await asRead(() => planDeletePhoto(input)))),
    previewCreateAlbum: (input) => runRead(async () => planCreateAlbum(input).preview),
    createAlbum: (input) => runCommit(async () => toAlbumDto((await commitCreate(planCreateAlbum(input)))[0]!)),
    previewUpdateAlbum: (input) => runRead(async () => (await planUpdateAlbum(input)).preview),
    updateAlbum: (input) => runCommit(async () => changed(await asRead(() => planUpdateAlbum(input)), toAlbumDto)),
    previewDeleteAlbum: (input) => runRead(async () => (await planDeleteAlbum(input)).preview),
    deleteAlbum: (input) => runCommit(async () => removed(await asRead(() => planDeleteAlbum(input)))),
  };
}
