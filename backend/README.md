# PingUp API

Real-time chat backend for the PingUp app: **Node 22 · Express 5 · Socket.io 4 · TypeScript · PostgreSQL (Drizzle ORM)**.
Built for the Android app, on free tiers: Neon Postgres, Render/Railway hosting, Brevo SMTP for email codes, Cloudinary for media and Google Sign-In. 1-to-1 calls are WebRTC with Socket.io signalling.

```
src/
  index.ts            entry: config → startServer → graceful shutdown
  server.ts           HTTP + Socket.io + migrations + cleanup job (also used by tests)
  app.ts              Express: helmet, CORS, compression, 100 kb JSON, rate limits, /health, /api/v1
  config/env.ts       zod-validated env (production refuses weak/missing secrets)
  db/                 schema.ts (20 tables) · index.ts (pg Pool or embedded PGlite) · migrate.ts
  routes/ controllers/ validators/   REST surface (zod on every input)
  services/           auth, token, user, chat, message, group, status, call, media, mail, push, presence, realtime
  sockets/index.ts    JWT handshake, rooms, per-socket rate limit, events with acks
  middleware/         requireAuth, rate limiters, error handler
drizzle/              SQL migrations (generated)
tests/                46 integration tests (real server + in-memory Postgres)
scripts/load-test.ts  100+ concurrent Socket.io clients
```

## Run it locally (no database install needed)

All commands for the app, the APK / AAB and the website are in [`frontend/README.md`](../frontend/README.md).

```powershell
cd backend
npm install
Copy-Item .env.example .env.development
npm run dev
```

With `DATABASE_URL` empty the server starts an embedded PostgreSQL (PGlite) in `.data/pglite`, runs the migrations, and prints email OTP codes to the console (`MAIL_PROVIDER=console`). Check it at http://localhost:4000/health.

The development app finds this server by itself, on the PC that runs Expo. Keep `PORT=4000`.

| Script | What it does |
| --- | --- |
| `npm run dev` | watch mode (tsx), loads `.env.development` |
| `npm run build` / `npm start` | compile to `dist/`, run compiled in production mode, loads `.env.production` if present |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | integration tests (auth, messaging, chats, groups, polls, status, calls, media) |
| `npm run check:env-keys` | warn if a variable is missing from one of the env files (names only, never values). When you add a variable, add it to all three |
| `npm run load-test` | 120 concurrent sockets (env: `USERS`, `MESSAGES`, `LOAD_TEST_URL`) |
| `npm run db:generate` | new SQL migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | apply migrations to the development database (the server also does this on boot) |
| `npm run db:seed-reviewer` | create or restore the Google Play review account from `REVIEW_TEST_EMAIL` and `REVIEW_TEST_PASSWORD` (safe to rerun). For its fixed login code, also set `REVIEW_TEST_EMAIL` and `REVIEW_TEST_OTP` on Render |

Variables that are already set (the Render dashboard, your shell) always win over the env files, `NODE_ENV` included. The logic is in `src/config/load-env.ts`.

## Free-tier deployment

### 1. Database: Neon
1. Create a project at **neon.tech** (free: 0.5 GB, autosuspend). Create a database named `pingup`.
2. Copy the **pooled** connection string (host contains `-pooler`), which includes `?sslmode=require`. Set it as `DATABASE_URL`.
3. Migrations run automatically at startup, or you can run `npm run db:migrate` with `DATABASE_URL` set.

### 2. Email OTP: Brevo SMTP
Render's **free** instances block SMTP ports 25, 465 and 587, so production sends through Brevo on port 2525.

1. Sign up at **brevo.com**, then add and verify your sender address (Settings → *Senders, Domains & Dedicated IPs*). A domain you own, authenticated in Brevo, delivers far better than a gmail.com address. Brevo replaces free addresses such as gmail.com with one of its own.
2. Settings → *SMTP & API* → **SMTP** tab: copy the **Login** and generate an **SMTP key** (not an API key).
3. Set these on Render:
   - `EMAIL_PROVIDER=smtp`
   - `EMAIL_FROM=PingUp <your-verified-sender>`
   - `SMTP_HOST=smtp-relay.brevo.com`
   - `SMTP_PORT=2525`
   - `SMTP_USER=<Login>`
   - `SMTP_PASS=<SMTP key>`
4. If codes don't arrive, look at Transactional → *Logs* in Brevo, and at Security → *Authorized IPs*: Render's addresses must not be blocked. A new account may need transactional email activated first (a support ticket from your Brevo account).

Local development can keep using Gmail (`smtp.gmail.com`, port 465, an App Password), or `EMAIL_PROVIDER=console`.

### 3. API host: Render (or Railway)
1. Push the repo to GitHub. On **render.com** → New → *Web Service* → pick the repo, **Root directory** `backend`.
2. Build command: `npm ci --include=dev && npm run build` (TypeScript is a dev dependency, and `NODE_ENV=production` would otherwise skip it). Start command: `npm start`. Health check path: `/health`. Set `NODE_VERSION=22`, the version CI tests with.
3. Environment variables:
   - `.env.example` lists them all and marks the ones production requires
   - `NODE_ENV=production`; leave `PORT` unset (Render injects it)
   - `DATABASE_URL`
   - `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `OTP_SECRET`: generate each with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
   - the mail settings
   - the Cloudinary and Google keys below
   - push: paste the Firebase key JSON into `FIREBASE_SERVICE_ACCOUNT`, or add it as a Secret File and set `FIREBASE_SERVICE_ACCOUNT_FILE=/etc/secrets/firebase-service-account.json`
4. Render's free instances sleep after 15 minutes idle, and the first request after that takes about 30 s. Railway's trial and Fly.io's free allowance stay warm. WebSockets work on all three.

### 4. Media: Cloudinary
1. Sign up at **cloudinary.com** (free plan: 25 credits a month).
2. Console → Dashboard → *API Keys*. Set `STORAGE_PROVIDER=cloudinary`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`.

The app calls `POST /api/v1/media/upload-url`, then uploads the file straight to Cloudinary with the returned signed fields (the server fixes the public id). It then sends the message with `media.url = publicUrl`. Allowed types are images, videos, audio and documents (no executables or SVG). Size caps: 16 MB images and audio, 64 MB video, 100 MB documents, 5 MB avatars.

### 5. GIF and sticker search (optional)
The app's GIF tab is hidden until a key is set. Requests go through `/api/v1/gifs/*`, so the provider sees the server, never a phone's IP; results are cached for 10 minutes and filtered to G/PG.
- `GIF_PROVIDER`: `giphy` (default) or `klipy`
- `GIF_API_KEY`: the provider's API key (GIPHY: developers.giphy.com; Klipy: klipy.com/api). Tenor's public API closed on 30 June 2026.

### 6. Google Sign-In (Android)
Google Cloud Console → APIs & Services → Credentials. Create a **Web application** client and an **Android** client (package `app.pingup.mobile` plus your signing SHA-1). Set `GOOGLE_CLIENT_ID` to both ids, comma-separated.

### 7. Passkeys (optional)
Passkey sign-in (Settings › Account › Sign-in methods) is hidden until `PASSKEY_RP_ID` is set.
- `PASSKEY_RP_ID`: the website domain that serves `/.well-known/assetlinks.json`, e.g. `ping-up-five-psi.vercel.app` (no scheme, no path).
- `PASSKEY_RP_NAME`: the name shown in the passkey prompt (default `PingUp`).
- `ANDROID_CERT_SHA256`: the SHA-256 fingerprints of every key that signs the app, comma-separated (`AA:BB:…`): the Play app-signing key, the upload key and the debug key. Each becomes an accepted `android:apk-key-hash:` origin.
- `PASSKEY_ORIGINS`: optional extra origins, comma-separated (`https://<PASSKEY_RP_ID>` is always accepted).

The website must list the same fingerprints in its `ANDROID_CERT_SHA256` (see frontend-website/README.md), so Android trusts the app for that domain.

### Two-step verification
No setup. The PIN is stored as an argon2id hash. Wrong PINs are counted per account in the database (5 tries, then 5 min, 30 min, 1 h, 4 h, 12 h and 24 h waits), and the owner is emailed on changes and lockouts.

### Not set up yet
- **Push notifications (FCM):** switched off until before the Play Store launch. `ctx.push` is a silent no-op; the app's device tokens are still saved via `PUT /api/v1/users/me/push-token`.
- **Group calls:** removed for now. 1-to-1 voice and video calls use WebRTC peer-to-peer with signalling over Socket.io and need no extra service.

## Security model

- **Passwords:** argon2id (19 MiB, t=2), with a constant-time dummy verify for unknown users. Logins don't reveal whether an account exists.
- **Email OTP only, no SMS:** 6 digits, stored as an HMAC, valid 10 minutes, 5 attempts, 60 s resend cooldown. Each new code invalidates the old ones. The same generic response is given whether or not the account exists.
- **Persistent sessions ("never auto-logout"):**
  - The access JWT lasts 30 minutes (HS256; claims `sub`, `did` = device, `tv` = token version).
  - The refresh token is 384 bits of randomness, stored only as a SHA-256 hash, **rotated on every use** with a rolling 365-day expiry. An app opened at least once a year stays signed in until the user logs out.
  - A rotated token gets a 30 s grace window so parallel refreshes don't log anyone out. After that, reusing it revokes the whole device session, which catches stolen tokens.
  - Logout revokes that device's token family and disconnects its sockets. A password reset revokes every device and bumps the token version.
- **Every request** checks that the device session is still live, so logout takes effect immediately and not 30 minutes later.
- **Input checking:** zod on every body, query and socket payload. Text is sanitised (control, bidi and zero-width characters stripped; NFC normalised; length capped). Bodies are limited to 100 kb and socket frames to 256 kb.
- **Rate limits:**
  - per IP on signup, login and OTP routes, plus a per-user API limit
  - per socket: a 20 events/s token bucket, and 3/s for typing
- **Privacy and blocking:**
  - last seen, profile photo and about can each be set to everyone, contacts or nobody; read receipts follow WhatsApp rules
  - blocking hides presence and profile; the blocked person's messages stay at one tick and are never delivered
  - status audience can be contacts, "contacts except…" or "only share with…"
- helmet headers, `x-powered-by` off, internal errors never leaked, no secrets in logs.

## REST API (`/api/v1`, JSON, `Authorization: Bearer <accessToken>`)

Errors always have the shape `{ "error": { "code", "message", "details?" } }`. A validation error returns `400 validation_failed` with `details.fields`.

**Auth:**
- `POST /auth/signup {name, username, email, mobile, password}`: the session is issued right away and a 6-digit **email verification** code is emailed (`POST /auth/email/verify {code}`; resend with `POST /auth/email/verify/request`)
- `GET /auth/availability?username=&email=&mobile=`
- `POST /auth/login {identifier, password}`, where identifier is a username, email or mobile number
- `POST /auth/otp/request {identifier}`, then `POST /auth/otp/verify {identifier, code}`
- `POST /auth/password/forgot {identifier}`, then `POST /auth/password/verify {identifier, code}` (returns `{resetToken}`), then `POST /auth/password/reset {resetToken, newPassword}`. With a two-step PIN on, nothing changes until `POST /auth/two-step/verify {challengeToken, pin, newPassword}` (the same holds for a code login or Google link)
- `POST /auth/refresh {refreshToken}`
- `POST /auth/logout {refreshToken}`, `POST /auth/logout-all`
- `GET /auth/devices`, `DELETE /auth/devices/:deviceId`
- `POST /auth/google {idToken}`: an existing account is linked only when **both** Google and the account have a verified email. Otherwise `409 google_link_requires_verification`, then `POST /auth/google/link {idToken, password | code}` (the code is an emailed login code, sent by `POST /auth/google/link/code {idToken}`; linking by code removes the old password and signs out every device)
- **Single-device login** (`SINGLE_DEVICE_LOGIN=true`, the default): every successful sign-in revokes the account's other device sessions. Their sockets get `force_logout {reason: 'signed_in_elsewhere', message}`, and their refresh tokens answer `401 signed_in_elsewhere`
- **Sign-in methods** (Settings › Account): `GET /auth/methods`, `POST /auth/methods/google {idToken}`, `POST /auth/password/code`, `POST /auth/password/set {newPassword, currentPassword | code}`, `PUT /auth/username {username}`, `PUT /auth/mobile {mobile}`
- Failed password logins always answer `401 invalid_credentials` / "Invalid credentials". Password logins and OTP checks lock a normalised identifier after `LOGIN_MAX_FAILURES` failures, whether or not it exists

**Users:**
- `GET|PATCH /users/me`, `PATCH /users/me/settings`, `PUT /users/me/push-token`
- `GET /users/search?q=`: matches mobile (any format), `@username` prefix, or name
- `POST /contacts/sync {hashes[]}`: contact sync (SHA-256 of each number, at most 500 a request)
- `GET /users/:id`
- `PUT|DELETE /users/:id/block`, `GET /users/me/blocked`

**Chats:**
- `GET /chats`: pinned first; per-user unread count, mute, archive, favourite, marked unread
- `POST /chats/direct {userId}`
- `POST /chats/actions {chatIds[], action: pin|unpin|mute|unmute|archive|unarchive|read|unread|favorite|unfavorite, muteSeconds?}`, with at most 3 pins
- `GET /chats/:id`
- `GET /chats/:id/messages?before=&limit=`
- `POST /chats/:id/messages`: REST fallback for `message:send`
- `POST /chats/:id/read`
- `POST /chats/:id/clear {keepStarred}`
- `PUT /chats/:id/disappearing {seconds: 0|86400|604800|7776000}`
- `DELETE /chats/:id`: groups must be exited first

**Messages:**
- `PATCH /messages/:id {text}`: within 15 minutes
- `DELETE /messages/:id?forEveryone=true`: within 60 h, or by a group admin
- `POST /messages/hide {messageIds}`: delete for me
- `PUT /messages/:id/reaction {emoji|null}`
- `PUT /messages/:id/star {starred}`, `GET /messages/starred`
- `POST /messages/forward {messageIds, chatIds}`
- `POST /messages/:id/vote {optionIds}`
- `POST /messages/delivered {messageIds}`
- `GET /sync?since=`: offline catch-up (new, edited and deleted messages)

**Groups:**
- `POST /groups {title, memberIds}`, `GET|PATCH /groups/:id` (title, description, avatar, `adminOnlyMessages`, `adminOnlyEdit`)
- `POST /groups/:id/members {userIds}`, `DELETE /groups/:id/members/:userId`
- `PUT|DELETE /groups/:id/admins/:userId`
- `POST /groups/:id/invite`: rotate the invite link
- `POST /groups/join {code}`
- `POST /groups/:id/exit`: the oldest member inherits admin if no admin is left

**Status:**
- `GET /statuses`: feed plus my statuses with view and reaction counts
- `POST /statuses {kind: text|image|video, ...}`, `DELETE /statuses/:id`
- `POST /statuses/:id/view`
- `PUT /statuses/:id/reaction {emoji|null}`: notifies the owner and lands in their chat as a reply quoting the status
- `GET /statuses/:id/viewers`: owner only
- `PUT|DELETE /statuses/mutes/:userId`
- `PUT /statuses/audience {audience, userIds}`

**Calls and media:**
- `GET|DELETE /calls`: call log
- `POST /media/upload-url {purpose, mimeType, size}`

`GET /health` returns status, database state, uptime, online users, active calls, and which integrations are on.

## Socket events

Connect with `io(API_URL, { auth: { token: accessToken }, transports: ['websocket'] })`. Client → server events take an ack callback and receive `{ ok: true, data } | { ok: false, error: { code, message } }`.

| Client → server | Payload |
| --- | --- |
| `message:send` | `{chatId, clientMessageId, kind?, text?, media?, replyToId?, poll?}`. Idempotent per `clientMessageId`, so replays return `{duplicate: true}` |
| `message:delivered` | `{messageIds}`, batched server-side |
| `message:read` | `{chatId, upToMessageId?}` |
| `typing` | `{chatId, isTyping}` |
| `sync` | `{since?}` |
| `heartbeat` | returns `{serverTime}` |
| `call:invite` | `{toUserId, media}`, returns `{callId}` (or error `busy` / `user_unavailable`) |
| `call:ringing` / `call:accept` / `call:decline` / `call:end` | `{callId}` |
| `call:offer` / `call:answer` | `{callId, sdp}`, relayed only to the other participant |
| `call:ice-candidate` | `{callId, candidate}` |

Server → client events:
- **Messages:** `message:new`, `message:status` `{chatId, status: delivered|read, messageIds}` (ticks only ever move forward), `message:updated`, `message:deleted`, `message:reaction`, `message:hidden`, `message:starred`, `poll:updated`
- **Chats and presence:** `typing`, `presence` `{userId, online, lastSeenAt}`, `chat:added`, `chat:removed`, `chat:left`, `chat:cleared`, `chat:deleted`, `chat:read`, `chat:settings`, `chat:member`, `chats:updated` (keeps your other devices in sync)
- **Status:** `status:new`, `status:viewed`, `status:reaction`
- **Calls:** `call:incoming`, `call:ringing`, `call:accepted`, `call:declined`, `call:ended` `{reason, durationSec}`, `call:missed`, plus the relayed `call:offer`, `call:answer` and `call:ice-candidate`
- **Session:** `force_logout` `{reason, message}` (signed in on another device), `session:revoked`

## Scaling notes

A single instance comfortably serves 100+ concurrent users (see `npm run load-test`). To run several instances, add `@socket.io/redis-adapter` (Upstash Redis has a free tier). Then move `PresenceStore`, the `CallManager` live-call map and the rate-limit store to Redis. All three sit behind small interfaces built for that swap.
