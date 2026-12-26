import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** Typed, validated configuration. Everything comes from environment variables (see load-env.ts and .env.example). */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');
const opt = z.string().trim().min(1).optional();
const appVersion = z.string().trim().regex(/^\d+\.\d+\.\d+$/, 'must look like 1.2.0').optional();

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  /** Comma-separated list. "*" allows any origin (fine for a mobile-only API in dev). */
  CORS_ORIGINS: z.string().default('*'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  /** Scales every rate limit (tests use a large value; 1 = production defaults) */
  RATE_LIMIT_MULTIPLIER: z.coerce.number().min(0.01).max(100_000).default(1),

  DATABASE_URL: opt,
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_SSL: bool.optional(),
  /** Local dev without Postgres: embedded PGlite data directory */
  PGLITE_DIR: z.string().default('.data/pglite'),

  JWT_ACCESS_SECRET: opt,
  /** Pepper for stored refresh-token hashes (a DB leak alone can't be used to forge or match sessions) */
  JWT_REFRESH_SECRET: opt,
  /** e.g. "30m" (or seconds). Wins over ACCESS_TOKEN_TTL_SECONDS. */
  JWT_ACCESS_EXPIRES: opt,
  /** e.g. "365d" — rolling: every refresh restarts it. Wins over REFRESH_TOKEN_TTL_DAYS. */
  JWT_REFRESH_EXPIRES: opt,
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(1800),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(730).default(365),
  OTP_SECRET: opt,
  OTP_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(600).default(60),
  /** Failed password logins per identifier (email / mobile / username) before it is locked for LOGIN_LOCKOUT_MINUTES */
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(1).max(100).default(10),
  LOGIN_LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  /** One signed-in device per account: a new login signs the previous device out (force_logout). 'false' = multi-device. */
  SINGLE_DEVICE_LOGIN: z.enum(['true', 'false']).default('true'),
  /** Google Play review account: "Email OTP" login with exactly this email accepts this fixed code, and nothing is
   *  emailed to the address. Both must be set, otherwise the feature is off. No other account is affected. */
  REVIEW_TEST_EMAIL: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  REVIEW_TEST_PASSWORD: opt,
  REVIEW_TEST_OTP: z.string().trim().regex(/^\d{6}$/, 'must be 6 digits').optional(),

  MAIL_PROVIDER: z.enum(['console', 'smtp']).default('console'),
  MAIL_FROM: z.string().default('PingUp <bikash101205@gmail.com>'),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().default(465),
  SMTP_USER: opt,
  SMTP_PASS: opt,
  /** IT Rules 2021 grievance mechanism: where new abuse reports are notified (the Grievance Officer's inbox). Unset
   *  = reports are only stored in the database. */
  GRIEVANCE_EMAIL: z.email().optional(),

  /** local = files on this server's disk (dev only) · cloudinary. Empty = cloudinary if its keys are set, else local. */
  STORAGE_PROVIDER: z.enum(['local', 'cloudinary']).optional(),
  /** where the local provider keeps files */
  MEDIA_DIR: z.string().default('.data/media'),
  CLOUDINARY_CLOUD_NAME: opt,
  CLOUDINARY_API_KEY: opt,
  CLOUDINARY_API_SECRET: opt,

  /** Google sign-in: OAuth client id(s), comma-separated (web, Android) — tokens must be issued for one of them */
  GOOGLE_CLIENT_ID: opt,

  /** Passkeys: relying-party id = the website domain serving /.well-known/assetlinks.json. Unset = passkeys off */
  PASSKEY_RP_ID: z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+$/, 'a bare domain, e.g. pingup.app').optional(),
  PASSKEY_RP_NAME: z.string().trim().min(1).max(64).default('PingUp'),
  /** extra accepted origins, comma-separated (https://<rp id> and the Android app's are always accepted) */
  PASSKEY_ORIGINS: opt,
  /** SHA-256 fingerprints of the app's signing certificates (AA:BB:…, comma-separated): the Android passkey origins */
  ANDROID_CERT_SHA256: opt,

  /** Push notifications (Firebase Cloud Messaging, HTTP v1). A Firebase service-account key: either the JSON itself
   *  (raw or base64) in FIREBASE_SERVICE_ACCOUNT, or a path to the .json file. Unset → push off. */
  FIREBASE_SERVICE_ACCOUNT: opt,
  FIREBASE_SERVICE_ACCOUNT_FILE: opt,

  /** Calls (WebRTC ICE): STUN list (comma-separated) + optional TURN relay for strict mobile NATs */
  STUN_URLS: z.string().default('stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302'),
  TURN_URL: opt,
  TURN_USERNAME: opt,
  TURN_CREDENTIAL: opt,
  /** coturn `use-auth-secret` / `static-auth-secret`: when set, each signed-in user gets a TURN password that
   *  expires (TURN_CREDENTIAL_TTL), instead of one shared TURN_USERNAME / TURN_CREDENTIAL */
  TURN_SECRET: opt,
  TURN_CREDENTIAL_TTL: z.string().default('24h'),

  /** Media retention in cloud storage: delete once every recipient downloaded it, and/or after N days (0 = never) */
  MEDIA_DELETE_AFTER_DOWNLOAD: z.enum(['true', 'false']).default('true'),
  MEDIA_TTL_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  /** keep "Message yourself" files in the cloud as a backup (no auto-delete) */
  MEDIA_KEEP_SELF_CHAT: z.enum(['true', 'false']).default('true'),

  /** End-to-end encryption: the server is a relay for ciphertext only. Plaintext messages are refused unless this
   *  is 'true' — only for the legacy test suites; never enable it in production. */
  ALLOW_PLAINTEXT_MESSAGES: z.enum(['true', 'false']).default('false'),
  /** undelivered encrypted envelopes are deleted after this many days */
  RELAY_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  /** control envelopes (receipts, reactions, edits) per sender per chat per minute; RESTRICTED: non-admins in
   *  admin-only or slow-mode groups */
  CONTROL_RATE_PER_MIN: z.coerce.number().int().min(10).max(100_000).default(300),
  CONTROL_RATE_RESTRICTED_PER_MIN: z.coerce.number().int().min(5).max(100_000).default(60),

  /** GIF and sticker search, proxied so the provider never sees phones' IPs. No key = the GIF tab is hidden */
  GIF_PROVIDER: z.enum(['giphy', 'klipy']).default('giphy'),
  GIF_API_KEY: opt,

  /** App updates (GET /app/version). LATEST = newest version people can install (older apps offer the update); MIN
   *  = oldest version still allowed (older apps must update). Unset = no prompts. */
  APP_LATEST_VERSION: appVersion,
  APP_MIN_VERSION: appVersion,
  APP_UPDATE_URL: z.url({ protocol: /^https$/ }).default('https://play.google.com/store/apps/details?id=app.pingup.mobile'),
  /** "What's new", one short line shown in the update prompt */
  APP_UPDATE_NOTES: z.string().trim().max(300).optional(),

  /** ISO country used to normalise mobile numbers typed without a country code */
  DEFAULT_COUNTRY: z.string().length(2).default('IN'),
  CALL_RING_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(30),
  /** a phone in a live call that loses its connection (Wi-Fi ↔ mobile data) gets this long to come back */
  CALL_RECONNECT_GRACE_SECONDS: z.coerce.number().int().min(0).max(120).default(20),
});

export type Env = z.infer<typeof schema>;

export interface Config {
  env: Env['NODE_ENV'];
  isProd: boolean;
  port: number;
  corsOrigins: string[] | '*';
  trustProxy: number;
  rateLimitMultiplier: number;
  db: { url?: string; poolMax: number; ssl?: boolean; pgliteDir: string };
  jwt: { accessSecret: string; accessTtlSeconds: number; refreshTtlDays: number };
  otp: { secret: string; ttlMinutes: number; maxAttempts: number; resendCooldownSeconds: number };
  /** Google Play review account (see REVIEW_TEST_EMAIL); undefined = off */
  review?: { email: string; otp: string; password?: string };
  /** per-account brute-force lockout for password login */
  login: { maxFailures: number; lockoutMinutes: number; singleDevice: boolean };
  mail: { provider: Env['MAIL_PROVIDER']; from: string; smtp: { host: string; port: number; user?: string; pass?: string } };
  /** Grievance Officer inbox for new-report notifications (optional) */
  grievanceEmail?: string;
  jwtRefreshSecret: string;
  storage: {
    provider: 'local' | 'cloudinary';
    mediaDir: string;
    /** signs local upload URLs */
    localSecret: string;
  };
  cloudinary?: { cloudName: string; apiKey: string; apiSecret: string };
  google?: { clientIds: string[] };
  /** WebAuthn relying party; undefined = passkeys off */
  passkeys?: { rpId: string; rpName: string; origins: string[] };
  /** FCM service account (never logged) */
  fcm?: { projectId: string; clientEmail: string; privateKey: string };
  defaultCountry: string;
  callRingTimeoutMs: number;
  callReconnectGraceMs: number;
  ice: {
    iceServers: { urls: string | string[]; username?: string; credential?: string }[];
    /** time-limited TURN passwords (coturn REST API) — wins over a static TURN entry */
    turnSecret?: { urls: string[]; secret: string; ttlSeconds: number };
  };
  mediaRetention: { deleteAfterDownload: boolean; ttlDays: number; keepSelfChat: boolean };
  e2ee: { allowPlaintext: boolean; relayTtlDays: number; controlPerMinute: number; controlPerMinuteRestricted: number };
  /** GIF search proxy; undefined = off */
  gifs?: { provider: 'giphy' | 'klipy'; apiKey: string };
  /** what GET /app/version answers; null = that prompt is off */
  appVersion: { latest: string | null; minimum: string | null; url: string; notes: string | null };
}

const DEV_SECRET = 'dev-only-insecure-secret-change-me-0123456789abcdef';

/** New name → old name it replaces. Either works; the new one wins when both are set. */
const ALIASES: Record<string, string> = {
  CORS_ORIGIN: 'CORS_ORIGINS',
  EMAIL_PROVIDER: 'MAIL_PROVIDER',
  EMAIL_FROM: 'MAIL_FROM',
};

/** "30m" · "12h" · "365d" · "90s" · plain seconds → seconds */
export function parseDuration(v: string, name: string): number {
  const m = /^(\d+)\s*([smhd]?)$/i.exec(v.trim());
  if (!m) throw new Error(`${name} must look like 30m, 12h, 365d or a number of seconds`);
  return Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600, d: 86_400 } as Record<string, number>)[m[2].toLowerCase()];
}

export function loadConfig(input: NodeJS.ProcessEnv = process.env): Config {
  const source: NodeJS.ProcessEnv = { ...input };
  for (const [now, old] of Object.entries(ALIASES)) {
    const v = source[now]?.trim();
    if (v) source[old] = v;
    delete source[now];
  }
  // empty strings in .env mean "not set"
  for (const k of Object.keys(source)) if (source[k] === '') delete source[k];
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${lines}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';

  const secret = (name: 'JWT_ACCESS_SECRET' | 'JWT_REFRESH_SECRET' | 'OTP_SECRET') => {
    const v = e[name];
    if (v && v.length >= 32) return v;
    if (isProd) throw new Error(`${name} must be set to at least 32 random characters in production`);
    return `${DEV_SECRET}-${name}`;
  };
  if (isProd && !e.DATABASE_URL) throw new Error('DATABASE_URL is required in production');
  if (isProd && e.MAIL_PROVIDER === 'console') throw new Error('MAIL_PROVIDER=console is not allowed in production (OTPs would only be logged)');
  if (e.MAIL_PROVIDER === 'smtp' && (!e.SMTP_USER || !e.SMTP_PASS)) throw new Error('MAIL_PROVIDER=smtp needs SMTP_USER and SMTP_PASS');

  const all = <T extends string | undefined>(...v: T[]) => v.every(Boolean);
  const accessTtl = e.JWT_ACCESS_EXPIRES ? parseDuration(e.JWT_ACCESS_EXPIRES, 'JWT_ACCESS_EXPIRES') : e.ACCESS_TOKEN_TTL_SECONDS;
  if (accessTtl < 60 || accessTtl > 3600) throw new Error('JWT_ACCESS_EXPIRES must be between 1m and 1h (it is refreshed silently)');
  const refreshDays = e.JWT_REFRESH_EXPIRES ? Math.ceil(parseDuration(e.JWT_REFRESH_EXPIRES, 'JWT_REFRESH_EXPIRES') / 86_400) : e.REFRESH_TOKEN_TTL_DAYS;
  if (refreshDays < 1 || refreshDays > 730) throw new Error('JWT_REFRESH_EXPIRES must be between 1d and 730d');

  // a minimum nobody can install would lock every user out of the app
  if (e.APP_MIN_VERSION && (!e.APP_LATEST_VERSION || newer(e.APP_MIN_VERSION, e.APP_LATEST_VERSION))) {
    throw new Error('APP_MIN_VERSION must not be higher than APP_LATEST_VERSION (set both)');
  }

  const hasCloudinary = all(e.CLOUDINARY_CLOUD_NAME, e.CLOUDINARY_API_KEY, e.CLOUDINARY_API_SECRET);
  const provider = e.STORAGE_PROVIDER ?? (hasCloudinary ? 'cloudinary' : 'local');
  if (provider === 'cloudinary' && !hasCloudinary) throw new Error('STORAGE_PROVIDER=cloudinary needs CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET');
  if (provider === 'local' && isProd) throw new Error('Set up Cloudinary for media in production (STORAGE_PROVIDER=local keeps files on the server disk, which free hosts wipe)');
  return {
    env: e.NODE_ENV,
    isProd,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS.trim() === '*' ? '*' : e.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: e.TRUST_PROXY,
    rateLimitMultiplier: e.RATE_LIMIT_MULTIPLIER,
    db: { url: e.DATABASE_URL, poolMax: e.DB_POOL_MAX, ssl: e.DB_SSL, pgliteDir: e.PGLITE_DIR },
    jwt: { accessSecret: secret('JWT_ACCESS_SECRET'), accessTtlSeconds: accessTtl, refreshTtlDays: refreshDays },
    jwtRefreshSecret: secret('JWT_REFRESH_SECRET'),
    storage: { provider, mediaDir: e.MEDIA_DIR, localSecret: `${secret('OTP_SECRET')}:media` },
    cloudinary: hasCloudinary ? { cloudName: e.CLOUDINARY_CLOUD_NAME!, apiKey: e.CLOUDINARY_API_KEY!, apiSecret: e.CLOUDINARY_API_SECRET! } : undefined,
    otp: { secret: secret('OTP_SECRET'), ttlMinutes: e.OTP_TTL_MINUTES, maxAttempts: e.OTP_MAX_ATTEMPTS, resendCooldownSeconds: e.OTP_RESEND_COOLDOWN_SECONDS },
    review: e.REVIEW_TEST_EMAIL && e.REVIEW_TEST_OTP ? { email: e.REVIEW_TEST_EMAIL, otp: e.REVIEW_TEST_OTP, password: e.REVIEW_TEST_PASSWORD } : undefined,
    login: { maxFailures: e.LOGIN_MAX_FAILURES, lockoutMinutes: e.LOGIN_LOCKOUT_MINUTES, singleDevice: e.SINGLE_DEVICE_LOGIN === 'true' },
    mail: { provider: e.MAIL_PROVIDER, from: e.MAIL_FROM, smtp: { host: e.SMTP_HOST, port: e.SMTP_PORT, user: e.SMTP_USER, pass: e.SMTP_PASS } },
    grievanceEmail: e.GRIEVANCE_EMAIL,
    google: e.GOOGLE_CLIENT_ID
      ? { clientIds: e.GOOGLE_CLIENT_ID.split(',').map((s) => s.trim()).filter(Boolean) }
      : undefined,
    fcm: fcmAccount(e),
    passkeys: passkeyConfig(e),
    defaultCountry: e.DEFAULT_COUNTRY.toUpperCase(),
    callRingTimeoutMs: e.CALL_RING_TIMEOUT_SECONDS * 1000,
    callReconnectGraceMs: e.CALL_RECONNECT_GRACE_SECONDS * 1000,
    ice: { iceServers: iceServers(e), turnSecret: turnSecret(e) },
    mediaRetention: { deleteAfterDownload: e.MEDIA_DELETE_AFTER_DOWNLOAD === 'true', ttlDays: e.MEDIA_TTL_DAYS, keepSelfChat: e.MEDIA_KEEP_SELF_CHAT === 'true' },
    e2ee: {
      allowPlaintext: e.ALLOW_PLAINTEXT_MESSAGES === 'true', relayTtlDays: e.RELAY_TTL_DAYS,
      controlPerMinute: e.CONTROL_RATE_PER_MIN, controlPerMinuteRestricted: e.CONTROL_RATE_RESTRICTED_PER_MIN,
    },
    gifs: e.GIF_API_KEY ? { provider: e.GIF_PROVIDER, apiKey: e.GIF_API_KEY } : undefined,
    appVersion: { latest: e.APP_LATEST_VERSION ?? null, minimum: e.APP_MIN_VERSION ?? null, url: e.APP_UPDATE_URL, notes: e.APP_UPDATE_NOTES ?? null },
  };
}

/** Android signs passkey requests with origin android:apk-key-hash:<base64url sha256 of the signing cert>. */
export function apkKeyHashOrigin(fingerprint: string): string {
  const hex = fingerprint.trim().replace(/:/g, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`ANDROID_CERT_SHA256: "${fingerprint}" is not a SHA-256 fingerprint`);
  return `android:apk-key-hash:${Buffer.from(hex, 'hex').toString('base64url')}`;
}

function passkeyConfig(e: Env): Config['passkeys'] {
  if (!e.PASSKEY_RP_ID) return undefined;
  const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const origins = [`https://${e.PASSKEY_RP_ID}`, ...list(e.PASSKEY_ORIGINS), ...list(e.ANDROID_CERT_SHA256).map(apkKeyHashOrigin)];
  return { rpId: e.PASSKEY_RP_ID, rpName: e.PASSKEY_RP_NAME, origins: [...new Set(origins)] };
}

/** a > b, for two x.y.z versions */
function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** The configured path, then the same file name in Render's Secret Files folder (the path may come from a local .env). */
function readKeyFile(file: string): string | undefined {
  for (const p of [file, path.posix.join('/etc/secrets', path.win32.basename(file))]) {
    try {
      return readFileSync(p, 'utf8').trim() || undefined;
    } catch {
      // try the next place
    }
  }
  return undefined;
}

/** The Firebase service account from FIREBASE_SERVICE_ACCOUNT (JSON / base64) or FIREBASE_SERVICE_ACCOUNT_FILE. */
export function fcmAccount(e: Pick<Env, 'FIREBASE_SERVICE_ACCOUNT' | 'FIREBASE_SERVICE_ACCOUNT_FILE'>): Config['fcm'] {
  let raw = e.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw && e.FIREBASE_SERVICE_ACCOUNT_FILE) {
    raw = readKeyFile(e.FIREBASE_SERVICE_ACCOUNT_FILE.trim());
    // push is optional: a missing key file must not take the whole API down
    if (!raw) console.warn('[env] FIREBASE_SERVICE_ACCOUNT_FILE: the file can’t be read, so push notifications are OFF. On Render, add it under Environment > Secret Files.');
  }
  if (!raw) return undefined;
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
  let j: { project_id?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    j = JSON.parse(raw) as typeof j;
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT must be the service-account JSON (or its base64)');
  }
  if (typeof j.project_id !== 'string' || typeof j.client_email !== 'string' || typeof j.private_key !== 'string' || !j.private_key.includes('PRIVATE KEY')) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is missing project_id, client_email or private_key');
  }
  return { projectId: j.project_id, clientEmail: j.client_email, privateKey: j.private_key.replace(/\\n/g, '\n') };
}

/** Comma-separated TURN list. "turn.example.com:3478" (how providers often show it) means "turn:turn.example.com:3478". */
/** A plain turn: URL also gets its ?transport=tcp twin, for networks that block UDP (never turns: on our own). */
export function turnUrls(list: string): string[] {
  const urls = list.split(',').map((s) => s.trim()).filter(Boolean)
    .map((u) => (/^[\w-]+(\.[\w-]+)+(:\d+)?(\?transport=(udp|tcp))?$/.test(u) ? `turn:${u}` : u));
  return [...new Set(urls.flatMap((u) => (/^turn:[^?\s]+$/.test(u) ? [u, `${u}?transport=tcp`] : [u])))];
}

/** STUN (free, public) + an optional TURN relay. Bad URLs fail at boot, not mid-call. */
function iceServers(e: Env): Config['ice']['iceServers'] {
  const stun = e.STUN_URLS.split(',').map((s) => s.trim()).filter(Boolean);
  for (const u of stun) if (!/^stuns?:[^\s]+$/.test(u)) throw new Error(`STUN_URLS: "${u}" must start with stun: or stuns:`);
  const out: Config['ice']['iceServers'] = stun.length ? [{ urls: stun }] : [];
  if (e.TURN_URL) {
    const turn = turnUrls(e.TURN_URL);
    for (const u of turn) if (!/^turns?:[^\s]+$/.test(u)) throw new Error(`TURN_URL: "${u}" must start with turn: or turns:`);
    if (e.TURN_SECRET) return out; // per-user, short-lived passwords instead (turnSecret)
    if (!e.TURN_USERNAME || !e.TURN_CREDENTIAL) throw new Error('TURN_URL needs TURN_USERNAME and TURN_CREDENTIAL (or TURN_SECRET)');
    out.push({ urls: turn, username: e.TURN_USERNAME, credential: e.TURN_CREDENTIAL });
  }
  return out;
}

function turnSecret(e: Env): Config['ice']['turnSecret'] {
  if (!e.TURN_SECRET) return undefined;
  if (!e.TURN_URL) throw new Error('TURN_SECRET needs TURN_URL');
  if (e.TURN_SECRET.length < 16) throw new Error('TURN_SECRET must be at least 16 characters');
  const ttlSeconds = parseDuration(e.TURN_CREDENTIAL_TTL, 'TURN_CREDENTIAL_TTL');
  if (!(ttlSeconds >= 600 && ttlSeconds <= 7 * 86_400)) throw new Error('TURN_CREDENTIAL_TTL must be between 10m and 7d');
  return { urls: turnUrls(e.TURN_URL), secret: e.TURN_SECRET, ttlSeconds };
}
