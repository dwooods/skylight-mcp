/**
 * Reads a photo from this computer for `upload_photo`. Only the local server hands this to the tools; the
 * hosted Worker never imports it, so it has no upload tool.
 */
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { MAX_PHOTO_BYTES, photoProblem } from "./api/endpoints/photo-upload.js";

export interface PhotoFile {
  name: string;
  data: Uint8Array;
}

/** Reads the file, or throws with a message that is safe to show. Only a real JPEG's bytes are ever returned. */
export async function readPhotoFile(given: string): Promise<PhotoFile> {
  const file = given.trim().replace(/^~(?=\/|$)/, homedir());
  if (!path.isAbsolute(file)) throw new Error("Give the photo's full path, such as /Users/you/Pictures/beach.jpg or ~/Pictures/beach.jpg.");
  if (!/\.jpe?g$/i.test(file)) {
    throw new Error("Only a .jpg or .jpeg file can be uploaded. On a Mac, an iPhone's HEIC photo converts with: sips -s format jpeg photo.heic --out photo.jpg");
  }
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    const code = (error as { code?: string }).code;
    throw new Error(code === "ENOENT" ? "There is no file at that path." : `That file cannot be opened${code ? ` (${code})` : ""}. On a Mac, the app may need permission for that folder in System Settings > Privacy & Security > Files and Folders.`);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("That path is not a file.");
    if (info.size > MAX_PHOTO_BYTES) throw new Error(`The photo is over ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`);
    const data = new Uint8Array(await handle.readFile());
    const problem = photoProblem(data);
    if (problem) throw new Error(problem);
    return { name: path.basename(file), data };
  } finally {
    await handle.close();
  }
}
