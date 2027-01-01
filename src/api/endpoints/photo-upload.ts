/**
 * Put a photo on the frame, in the web app's three steps (captured 2027-01-01, one JPEG):
 *
 * 1. Ask Skylight for short-lived storage credentials.
 * 2. PUT the file to Skylight's storage bucket on Amazon S3, signed with them (AWS Signature Version 4).
 * 3. Tell Skylight about the file. Only now does it reach the frame.
 *
 * Secrets: the storage credentials live in this module's memory for one upload and are never logged, returned
 * or put in an error. The Skylight sign-in is never sent to S3: step 2 is a bare fetch with its own headers,
 * to a host built from a checked bucket and region, always on amazonaws.com, and it follows no redirect.
 *
 * The names of the fields inside `credentials` could not be read during the capture, so the usual spellings
 * are accepted and anything else is refused, naming the fields (never their values).
 */
import { getClient } from "../client.js";

export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

/** Nothing reached the frame. The message is safe to show. */
export class PhotoUploadError extends Error {
  constructor(message: string) {
    super(`${message} Nothing was put on the frame.`);
    this.name = "PhotoUploadError";
  }
}

export const isJpeg = (data: Uint8Array): boolean => data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;

/** Why this cannot be uploaded, or null. */
export function photoProblem(data: Uint8Array): string | null {
  if (!isJpeg(data)) return "Only a JPEG photo can be uploaded: it is the one kind that has been captured.";
  if (data.length > MAX_PHOTO_BYTES) return `The photo is over ${MAX_PHOTO_BYTES / 1024 / 1024} MB.`;
  return null;
}

interface StorageTarget {
  bucket: string;
  region: string;
  keyPrefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Exported for tests. Throws PhotoUploadError on anything unexpected, without repeating any value. */
export function parseStorageTarget(raw: unknown): StorageTarget {
  const body = record(raw);
  const data = record(body.data);
  const { bucket, region, key_prefix: keyPrefix } = data;
  // No dots: a dotted bucket would change which host the certificate is checked against.
  if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new PhotoUploadError("Skylight named a storage bucket in an unexpected form.");
  if (typeof region !== "string" || !/^[a-z]{2}(-[a-z]+){1,2}-\d$/.test(region)) throw new PhotoUploadError("Skylight named a storage region in an unexpected form.");
  if (typeof keyPrefix !== "string" || !/^uploads\/[A-Za-z0-9-]{1,64}\/$/.test(keyPrefix)) throw new PhotoUploadError("Skylight named a storage folder in an unexpected form.");
  const credentials = record(data.credentials);
  const byName = new Map(Object.entries(credentials).map(([k, v]) => [k.toLowerCase().replaceAll("_", ""), v]));
  const pick = (name: string): string | undefined => {
    const v = byName.get(name);
    return typeof v === "string" && /^[\x21-\x7e]{8,4096}$/.test(v) ? v : undefined;
  };
  const accessKeyId = pick("accesskeyid");
  const secretAccessKey = pick("secretaccesskey");
  const sessionToken = pick("sessiontoken");
  if (!accessKeyId || !secretAccessKey || !sessionToken) {
    const names = Object.keys(credentials).filter((k) => /^[A-Za-z_]{1,40}$/.test(k));
    throw new PhotoUploadError(`Skylight's storage credentials have an unexpected shape (fields: ${names.join(", ") || "none"}).`);
  }
  return { bucket, region, keyPrefix, accessKeyId, secretAccessKey, sessionToken };
}

/** Plain bytes: what the crypto and fetch types ask for. */
type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = new TextEncoder();
const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (data: Uint8Array): Promise<string> => hex(await crypto.subtle.digest("SHA-256", data as Bytes));
async function hmac(key: Uint8Array, text: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as Bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, utf8.encode(text)));
}

/**
 * The Authorization header for an S3 request, per AWS Signature Version 4. `path` must need no escaping.
 * `headers` are lowercase, must include host and x-amz-date, and are all signed.
 */
export async function signS3(
  request: { method: string; path: string; headers: Record<string, string>; payloadHash: string },
  auth: { region: string; accessKeyId: string; secretAccessKey: string }
): Promise<string> {
  const names = Object.keys(request.headers).sort();
  const signed = names.join(";");
  const canonical = [request.method, request.path, "", ...names.map((n) => `${n}:${request.headers[n]!.trim()}`), "", signed, request.payloadHash].join("\n");
  const stamp = request.headers["x-amz-date"]!;
  const scope = `${stamp.slice(0, 8)}/${auth.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, await sha256(utf8.encode(canonical))].join("\n");
  let key = utf8.encode(`AWS4${auth.secretAccessKey}`) as Uint8Array;
  for (const part of [stamp.slice(0, 8), auth.region, "s3", "aws4_request"]) key = await hmac(key, part);
  return `AWS4-HMAC-SHA256 Credential=${auth.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${hex((await hmac(key, toSign)).buffer as ArrayBuffer)}`;
}

async function storeFile(target: StorageTarget, data: Uint8Array): Promise<{ key: string; etag: string }> {
  const key = `${target.keyPrefix}${crypto.randomUUID()}.jpg`;
  const host = `${target.bucket}.s3.${target.region}.amazonaws.com`;
  const payloadHash = await sha256(data);
  const headers: Record<string, string> = {
    "content-type": "image/jpeg",
    // Never replace a file that is already there.
    "if-none-match": "*",
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": new Date().toISOString().replace(/[-:]|\.\d{3}/g, ""),
    "x-amz-security-token": target.sessionToken,
  };
  const authorization = await signS3({ method: "PUT", path: `/${key}`, headers: { ...headers, host }, payloadHash }, target);
  let response: Response;
  try {
    response = await fetch(`https://${host}/${key}`, { method: "PUT", headers: { ...headers, authorization }, body: data as Bytes, redirect: "manual" });
  } catch {
    throw new PhotoUploadError("The photo could not be sent to Skylight's storage (a network error).");
  }
  if (!response.ok) {
    // S3's error code is a fixed word such as AccessDenied. The rest of its answer can repeat the signed request.
    const code = /<Code>([A-Za-z]{1,60})<\/Code>/.exec(await response.text().catch(() => ""))?.[1];
    throw new PhotoUploadError(`Skylight's storage refused the photo (HTTP ${response.status}${code ? `, ${code}` : ""}).`);
  }
  const etag = response.headers.get("etag") ?? "";
  if (!/^"[\x21\x23-\x7e]{1,200}"$/.test(etag)) throw new PhotoUploadError("Skylight's storage did not confirm the photo.");
  return { key, etag };
}

/**
 * Upload one JPEG, sent exactly as given (any place and camera data inside it included). Resolves with the new
 * photo's id, or null when Skylight accepted it without naming one. A PhotoUploadError means nothing reached the
 * frame; any other error came from the last step.
 */
export async function uploadPhoto(data: Uint8Array, caption: string): Promise<string | null> {
  const problem = photoProblem(data);
  if (problem) throw new PhotoUploadError(problem);
  const client = getClient();
  const target = parseStorageTarget(await client.get<unknown>("/api/messages/cloud_upload_credentials"));
  const { key, etag } = await storeFile(target, data);
  const res = await client.post<{ data?: { message_ids?: Array<string | number> } }>("/api/messages/uploads", {
    file_upload: { bucket: target.bucket, etag, key },
    frame_ids: [client.frameId],
    caption,
    ext: "jpg",
  });
  const id = res.data?.message_ids?.[0];
  return id === undefined ? null : String(id);
}
