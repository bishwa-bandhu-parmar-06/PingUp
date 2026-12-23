import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { relayMedia } from '../db/schema.js';
import { hmacHex, safeEqual } from '../utils/crypto.js';
import { AppError, badRequest, unavailable } from '../utils/errors.js';

const MB = 1024 * 1024;
export const ENC_MIME = 'application/octet-stream';

/** MIME allow-list → extension and size cap (keeps free-tier storage sane; no executables, no SVG). */
export const MEDIA_RULES: Record<string, { ext: string; max: number; kind: 'image' | 'video' | 'audio' | 'document' }> = {
  'image/jpeg': { ext: 'jpg', max: 16 * MB, kind: 'image' },
  'image/png': { ext: 'png', max: 16 * MB, kind: 'image' },
  'image/webp': { ext: 'webp', max: 16 * MB, kind: 'image' },
  'image/heic': { ext: 'heic', max: 16 * MB, kind: 'image' },
  'image/gif': { ext: 'gif', max: 16 * MB, kind: 'image' },
  'video/mp4': { ext: 'mp4', max: 64 * MB, kind: 'video' },
  'video/quicktime': { ext: 'mov', max: 64 * MB, kind: 'video' },
  'audio/mpeg': { ext: 'mp3', max: 16 * MB, kind: 'audio' },
  'audio/mp4': { ext: 'm4a', max: 16 * MB, kind: 'audio' },
  'audio/x-m4a': { ext: 'm4a', max: 16 * MB, kind: 'audio' },
  'audio/aac': { ext: 'aac', max: 16 * MB, kind: 'audio' },
  'audio/ogg': { ext: 'ogg', max: 16 * MB, kind: 'audio' },
  'audio/webm': { ext: 'webm', max: 16 * MB, kind: 'audio' },
  'application/pdf': { ext: 'pdf', max: 100 * MB, kind: 'document' },
  'application/msword': { ext: 'doc', max: 100 * MB, kind: 'document' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: 'docx', max: 100 * MB, kind: 'document' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: 'xlsx', max: 100 * MB, kind: 'document' },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { ext: 'pptx', max: 100 * MB, kind: 'document' },
  'text/plain': { ext: 'txt', max: 10 * MB, kind: 'document' },
  'application/zip': { ext: 'zip', max: 100 * MB, kind: 'document' },
  /**
   * end-to-end encrypted attachment: the storage only ever sees an opaque .enc blob. Phones encrypt at
   * most 32 MB (MAX_ENCRYPTED_MEDIA_BYTES in the app); AES-GCM adds a 16-byte tag — 1 KB of slack.
   */
  [ENC_MIME]: { ext: 'enc', max: 32 * MB + 1024, kind: 'document' },
};
const AVATAR_MAX = 5 * MB;
export const UPLOAD_URL_TTL_SECONDS = 300;

export interface UploadTicket {
  provider: 'local' | 'cloudinary';
  /** PUT the raw bytes (local) or POST multipart with `fields` + a `file` part (cloudinary) */
  method: 'PUT' | 'POST';
  uploadUrl: string;
  headers: Record<string, string>;
  fields?: Record<string, string>;
  key: string;
  /** where the file is readable once uploaded — send this in the message / status */
  publicUrl: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  expiresIn: number;
}

/** Local uploads: purpose/user/yyyy/mm/uuid.ext — the only shape the PUT route accepts (no traversal). */
export const LOCAL_KEY = /^(message|status|avatar)\/[0-9a-f-]{36}\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/;
const localSig = (secret: string, key: string, mime: string, size: number, exp: number) => hmacHex(secret, `${key}|${mime}|${size}|${exp}`);

/**
 * A one-time upload ticket for a file the phone is about to send.
 *  - cloudinary: signed direct upload (25 credits/month free), public id fixed by the server.
 *  - local (development, no keys needed): a signed PUT to this server, stored under MEDIA_DIR and served
 *    from /media. `origin` is the address the phone used to reach the API, so the URL works in Expo Go.
 * With cloudinary the bytes go phone → storage directly and never pass through the Node server.
 */
export async function createUploadUrl(ctx: AppContext, me: string, input: { purpose: 'message' | 'status' | 'avatar'; mimeType: string; size: number }, origin = `http://localhost:${ctx.config.port}`): Promise<UploadTicket> {
  const rule = MEDIA_RULES[input.mimeType];
  if (!rule) throw badRequest('unsupported_type', 'This file type isn’t supported');
  if (input.mimeType === ENC_MIME && input.purpose !== 'message') throw badRequest('unsupported_type', 'This file type isn’t supported');
  // chat files must be encrypted on the phone first (unless the legacy plaintext mode is on)
  if (input.purpose === 'message' && input.mimeType !== ENC_MIME && !ctx.config.e2ee.allowPlaintext) {
    throw badRequest('e2ee_required', 'Chat files must be end-to-end encrypted — update PingUp');
  }
  if (input.purpose === 'avatar' && rule.kind !== 'image') throw badRequest('unsupported_type', 'Profile photos must be images');
  if (input.purpose === 'status' && rule.kind === 'document') throw badRequest('unsupported_type', 'Status updates can be photos, videos or voice notes');
  const max = input.purpose === 'avatar' ? AVATAR_MAX : rule.max;
  if (input.size > max) throw badRequest('file_too_large', `Max size is ${Math.round(max / MB)} MB`, { maxBytes: max });

  const now = new Date();
  const key = `${input.purpose}/${me}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${rule.ext}`;
  // encrypted chat files are tracked from the moment they're issued, so one that is uploaded but never
  // sent (app killed, send failed) is still deleted by the TTL sweep
  if (input.mimeType === ENC_MIME) await ctx.db.insert(relayMedia).values({ key, uploaderId: me, createdAt: now }).onConflictDoNothing();
  const { provider } = ctx.config.storage;

  if (provider === 'local') {
    const exp = Math.floor(Date.now() / 1000) + UPLOAD_URL_TTL_SECONDS;
    const sig = localSig(ctx.config.storage.localSecret, key, input.mimeType, input.size, exp);
    const base = origin.replace(/\/+$/, '');
    const qs = new URLSearchParams({ mime: input.mimeType, size: String(input.size), exp: String(exp), sig });
    return {
      provider, method: 'PUT', uploadUrl: `${base}/api/v1/media/local/${key}?${qs}`,
      headers: { 'Content-Type': input.mimeType }, key, publicUrl: `${base}/media/${key}`, kind: rule.kind, expiresIn: UPLOAD_URL_TTL_SECONDS,
    };
  }

  const c = ctx.config.cloudinary;
  if (!c) throw unavailable('media_not_configured', 'Media storage isn’t configured on this server yet');
  // audio is a "video" resource on Cloudinary; documents are "raw" (and keep their extension in the id)
  const resource = rule.kind === 'image' ? 'image' : rule.kind === 'document' ? 'raw' : 'video';
  const publicId = resource === 'raw' ? key : key.replace(/\.[a-z0-9]+$/, '');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHash('sha1').update(`public_id=${publicId}&timestamp=${timestamp}${c.apiSecret}`).digest('hex');
  return {
    provider, method: 'POST', uploadUrl: `https://api.cloudinary.com/v1_1/${c.cloudName}/${resource}/upload`,
    headers: {}, fields: { api_key: c.apiKey, timestamp, public_id: publicId, signature },
    key, publicUrl: `https://res.cloudinary.com/${c.cloudName}/${resource}/upload/${resource === 'raw' ? publicId : `${publicId}.${rule.ext}`}`,
    kind: rule.kind, expiresIn: UPLOAD_URL_TTL_SECONDS,
  };
}

/** Receives a local-provider upload (signed URL from createUploadUrl). */
/** Is this a valid, unexpired upload link for this key and type? Needs no body, so it runs before one is read. */
export function checkLocalUpload(ctx: AppContext, key: string, q: Record<string, unknown>, contentType: string | undefined) {
  if (ctx.config.storage.provider !== 'local') throw new AppError(404, 'not_found', 'Not found');
  const mime = String(q.mime ?? '');
  const size = Number(q.size);
  const exp = Number(q.exp);
  const sig = String(q.sig ?? '');
  if (!LOCAL_KEY.test(key) || !MEDIA_RULES[mime] || !Number.isInteger(size) || !Number.isInteger(exp)) throw badRequest('invalid_upload', 'Invalid upload link');
  if (!safeEqual(sig, localSig(ctx.config.storage.localSecret, key, mime, size, exp))) throw new AppError(403, 'invalid_signature', 'Invalid upload link');
  if (exp < Date.now() / 1000) throw new AppError(403, 'upload_expired', 'This upload link has expired — try again');
  if ((contentType ?? '').split(';')[0].trim() !== mime) throw badRequest('media_mismatch', 'Content-Type doesn’t match the upload');
  return { size };
}

export async function storeLocalUpload(ctx: AppContext, key: string, q: Record<string, unknown>, contentType: string | undefined, body: Buffer) {
  const { size } = checkLocalUpload(ctx, key, q, contentType);
  if (body.length !== size) throw badRequest('size_mismatch', 'File size doesn’t match the upload');
  const file = path.join(path.resolve(ctx.config.storage.mediaDir), key);
  if (existsSync(file)) throw new AppError(409, 'already_uploaded', 'This file was already uploaded');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body, { flag: 'wx' });
  return { key, size };
}

/** Is this URL a file uploaded through PingUp's storage? (messages/statuses can't point anywhere else) */
export function isOwnMediaUrl(ctx: AppContext, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const { provider } = ctx.config.storage;
  if (provider === 'local') {
    const key = decodeURIComponent(u.pathname).replace(/^\/media\//, '');
    return /^https?:$/.test(u.protocol) && u.pathname.startsWith('/media/') && LOCAL_KEY.test(key) && existsSync(path.join(path.resolve(ctx.config.storage.mediaDir), key));
  }
  if (u.protocol !== 'https:') return false;
  return !!ctx.config.cloudinary && url.startsWith(`https://res.cloudinary.com/${ctx.config.cloudinary.cloudName}/`);
}

/** Cloudinary "destroy" call for a stored key (signed like the upload). Pure — unit-tested. */
export function cloudinaryDestroyRequest(c: { cloudName: string; apiKey: string; apiSecret: string }, key: string, mimeType: string, timestamp: number) {
  const kind = MEDIA_RULES[mimeType]?.kind ?? 'document';
  const resource = kind === 'image' ? 'image' : kind === 'document' ? 'raw' : 'video';
  const publicId = resource === 'raw' ? key : key.replace(/\.[a-z0-9]+$/, '');
  const ts = String(Math.floor(timestamp / 1000));
  const signature = createHash('sha1').update(`invalidate=true&public_id=${publicId}&timestamp=${ts}${c.apiSecret}`).digest('hex');
  return {
    url: `https://api.cloudinary.com/v1_1/${c.cloudName}/${resource}/destroy`,
    fields: { public_id: publicId, timestamp: ts, invalidate: 'true', api_key: c.apiKey, signature },
  };
}

/**
 * Delete one uploaded message file from storage (Cloudinary or the dev server's disk).
 * "Already gone" counts as success. Only message files — statuses and avatars have their own lifecycle.
 */
export async function deleteStoredObject(ctx: AppContext, key: string, mimeType: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!key.startsWith('message/') || key.includes('..')) return false;
  return destroyObject(ctx, key, mimeType, fetchImpl);
}

/**
 * Account deletion: remove any file this user uploaded (chat blob, status, avatar). Only keys under the
 * user's own folder (`<purpose>/<ownerId>/…`) are accepted, so one account can never delete another's.
 */
export async function deleteOwnedObject(ctx: AppContext, ownerId: string, key: string, mimeType: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!LOCAL_KEY.test(key) || key.split('/')[1] !== ownerId) return false;
  return destroyObject(ctx, key, mimeType, fetchImpl);
}

/** The storage key behind one of our own media URLs (local `/media/<key>` or Cloudinary `/upload/<key>`). */
export function keyFromMediaUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const m = decodeURIComponent(u.pathname).match(/\/(?:media|upload)\/(?:v\d+\/)?(.+)$/);
  return m && LOCAL_KEY.test(m[1]) ? m[1] : undefined;
}

async function destroyObject(ctx: AppContext, key: string, mimeType: string, fetchImpl: typeof fetch): Promise<boolean> {
  const { provider } = ctx.config.storage;
  if (provider === 'local') {
    if (!LOCAL_KEY.test(key)) return false;
    await unlink(path.join(path.resolve(ctx.config.storage.mediaDir), key)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    return true;
  }
  const c = ctx.config.cloudinary;
  if (!c) return false;
  const r = cloudinaryDestroyRequest(c, key, mimeType, Date.now());
  const res = await fetchImpl(r.url, { method: 'POST', body: new URLSearchParams(r.fields) });
  if (!res.ok) throw new Error(`cloudinary destroy failed (${res.status})`);
  const body = (await res.json().catch(() => ({}))) as { result?: string };
  return body.result === 'ok' || body.result === 'not found';
}
