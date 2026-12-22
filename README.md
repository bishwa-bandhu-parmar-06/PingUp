# PingUp

**A privacy-first, offline-first, end-to-end encrypted (E2EE) messaging and calling app for Android.**

PingUp is a full-stack mobile messenger: a React Native (Expo) Android app, a Node.js / Express / Socket.io API, and native Kotlin modules for notifications and calls. It is built to be ready for Google Play and compliant with India's DPDP Act 2023 and IT Rules 2021.

---

## Table of contents

- [Key features](#key-features)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Backend](#1-backend-api)
  - [Frontend (Android app)](#2-frontend-android-app)
- [Environment variables](#environment-variables)
- [Testing and checks](#testing-and-checks)
- [CI/CD](#cicd)
- [Security notes](#security-notes)
- [Legal and compliance](#legal-and-compliance)
- [License](#license)

---

## Key features

### E2EE messaging and groups
- 1-to-1 and group chats with end-to-end encryption (`@noble/curves`, `@noble/ciphers`, `@noble/hashes`)
- Reactions, replies, editing, deleting, starring and pinning
- Disappearing messages: `24h` / `7d` / `90d` / `Off`
- Read receipts (✓ / ✓✓ / read) and typing / online indicators

### Voice and video calls
- 1-to-1 and group voice and video calls over WebRTC, signalled through Socket.io (STUN/TURN supported)
- **New Call** screen with auto-focused search and a text / numeric keypad toggle
- **Silence unknown callers**
- Full-screen incoming call notifications, including when the app is in the background

### Offline-first UX
- Chats, contacts and messages cached in local SQLite (`expo-sqlite`)
- Navigation never blocks on the network; connectivity is checked only for the final action (send, call, save)
- Outgoing messages are queued offline and sent on reconnect, deduplicated by a client message id

### Security and privacy
- Per-owner SQLite isolation: each signed-in account gets its own local database
- 4-digit PIN **App Lock** (no biometrics) with escalating lockout
- **Chat Lock** with masked notifications for locked chats
- Encrypted local backups
- Granular privacy controls: `Last seen & online`, `Profile photo`, `About`, `Status`, `Groups`
- Single-device session enforcement: a new login signs the previous device out
- Secrets and tokens kept in `expo-secure-store`

### Media and status
- In-app camera with Photo / Video modes
- Media preview and editor (crop, trim)
- Upload quality: **Standard** / **HD** / **Original**
- Status updates with reactions and replies
- QR code profile sharing

### Notifications
- Native Kotlin FCM push module (`frontend/modules/pingup-notify`)
- Custom and device notification tones, vibrate and light controls
- Background call handling with notification actions

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Mobile app | React Native (Expo, Expo Router), TypeScript |
| Local storage | SQLite (`expo-sqlite`), Expo SecureStore |
| Crypto | `@noble/curves`, `@noble/ciphers`, `@noble/hashes` |
| Calls | WebRTC (`react-native-webrtc`), Socket.io signalling |
| Native modules | Kotlin (Expo Modules API): notifications, contacts, app icon |
| Push | Firebase Cloud Messaging (FCM) |
| Backend | Node.js 22, Express 5, Socket.io 4, TypeScript |
| Database | PostgreSQL via Drizzle ORM (Neon in production, embedded PGlite for local dev) |
| Auth | JWT access + rotating refresh tokens, Argon2 password hashing, email OTP, Google Sign-In |
| Media | Cloudinary (production), local disk (development) |

---

## Project structure

```
PingUp/
├── backend/                  Node.js / Express / Socket.io API
│   ├── src/
│   │   ├── config/           zod-validated environment config
│   │   ├── controllers/      REST controllers
│   │   ├── db/               Drizzle schema, connection, migrations runner
│   │   ├── middleware/       auth, rate limiting, error handling
│   │   ├── routes/           /api/v1 routes
│   │   ├── services/         auth, messages, groups, calls, media, push, presence…
│   │   └── sockets/          real-time events
│   ├── drizzle/              SQL migrations
│   ├── tests/                integration tests
│   └── .env.example
├── frontend/                 React Native (Expo) Android app
│   ├── src/
│   │   ├── app/              screens (Expo Router)
│   │   ├── components/       UI components
│   │   ├── lib/              crypto, validation, helpers
│   │   ├── services/         API client, socket, storage
│   │   ├── store/            app state
│   │   └── theme/            design tokens
│   ├── modules/
│   │   ├── pingup-notify/    Kotlin FCM push & call notification module
│   │   ├── pingup-contacts/  Kotlin contacts module
│   │   └── pingup-app-icon/  Kotlin alternate app icon module
│   ├── plugins/              Expo config plugins
│   ├── tests/                unit and e2e tests
│   └── .env.example
└── legal/                    Privacy policy, terms, grievance & Play Store data-safety docs
```

---

## Getting started

### Prerequisites

- Node.js 22+
- Android Studio with an Android SDK and an emulator, or a physical Android device
- JDK 17
- A Firebase project, if you want push notifications

### 1. Backend (API)

```bash
cd backend
npm install
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run dev                 # http://localhost:4000/health
```

With `DATABASE_URL` empty, the server starts an embedded PostgreSQL (PGlite) in `.data/pglite`, runs migrations automatically and prints email login codes to the console. No database install is needed.

Other scripts:

```bash
npm run typecheck           # tsc --noEmit
npm test                    # integration tests (real server + in-memory Postgres)
npm run build && npm start  # compile to dist/ and run
npm run db:generate         # new migration after editing src/db/schema.ts
```

See [`backend/README.md`](backend/README.md) for free-tier deployment (Neon, Render, Cloudinary, Gmail SMTP).

### 2. Frontend (Android app)

```bash
cd frontend
npm install
cp .env.example .env        # set EXPO_PUBLIC_API_URL, e.g. http://10.0.2.2:4000 for the emulator
```

**Firebase:** download `google-services.json` for the Android app (package `app.pingup.mobile`) from the Firebase console and place it at `frontend/google-services.json`. The file is git-ignored and never committed.

```bash
npx expo run:android        # builds the native dev client and installs it on the device/emulator
```

PingUp uses native modules (Kotlin, WebRTC), so it needs a development build (`expo run:android` or EAS), not Expo Go.

---

## Environment variables

Real values live only in local `.env` files, which are git-ignored. The committed `.env.example` files list every key with comments.

### `backend/.env`

| Group | Variables |
| --- | --- |
| Server | `NODE_ENV`, `PORT`, `CORS_ORIGIN`, `TRUST_PROXY`, `RATE_LIMIT_MULTIPLIER` |
| Database | `DATABASE_URL`, `DB_POOL_MAX`, `DB_SSL`, `PGLITE_DIR` |
| Auth | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET`, `JWT_ACCESS_EXPIRES`, `JWT_REFRESH_EXPIRES`, `OTP_TTL_MINUTES`, `OTP_MAX_ATTEMPTS`, `OTP_RESEND_COOLDOWN_SECONDS`, `LOGIN_MAX_FAILURES`, `LOGIN_LOCKOUT_MINUTES`, `SINGLE_DEVICE_LOGIN` |
| Email | `EMAIL_PROVIDER`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` |
| Trust & safety | `GRIEVANCE_EMAIL` |
| Media | `STORAGE_PROVIDER`, `MEDIA_DIR`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `MEDIA_DELETE_AFTER_DOWNLOAD`, `MEDIA_TTL_DAYS`, `MEDIA_KEEP_SELF_CHAT` |
| Google Sign-In | `GOOGLE_CLIENT_ID` |
| Calls | `CALL_RING_TIMEOUT_SECONDS`, `STUN_URLS`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` |
| Push (FCM) | `FIREBASE_SERVICE_ACCOUNT` or `FIREBASE_SERVICE_ACCOUNT_FILE` |
| Misc | `DEFAULT_COUNTRY` |

In production (`NODE_ENV=production`) the server refuses to start if required secrets are missing or weak.

### `frontend/.env`

| Variable | Purpose |
| --- | --- |
| `EXPO_PUBLIC_API_URL` | Base URL of the PingUp API |
| `EXPO_PUBLIC_GOOGLE_CLIENT_ID` | Google OAuth Web client id (public) |
| `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` | Google OAuth Android client id (public) |
| `EXPO_PUBLIC_STUN_URL`, `EXPO_PUBLIC_TURN_URL`, `EXPO_PUBLIC_TURN_USERNAME`, `EXPO_PUBLIC_TURN_CREDENTIAL` | Fallback ICE servers. Prefer the backend's ICE endpoint, since `EXPO_PUBLIC_*` values ship inside the app bundle. |

---

## Testing and checks

```bash
# frontend
cd frontend
npx tsc --noEmit
npm run lint
npm test

# backend
cd backend
npm run typecheck
npm test
```

---

## CI/CD

[`.github/workflows/backend-ci.yml`](.github/workflows/backend-ci.yml) runs on GitHub Actions (Ubuntu, Node.js 22) for:

- every push to `main`, `feature/**` or `fix/**`
- every pull request targeting `main`
- a manual run (Actions → Backend CI → *Run workflow*)

It only runs when something under `backend/` or the workflow file itself changes, so frontend-only commits skip it.

Steps, all inside `backend/`:

| Step | Command |
| --- | --- |
| Install | `npm ci` (npm cache keyed on `backend/package-lock.json`) |
| Type check | `npx tsc --noEmit` |
| Tests | `npm test`: integration tests against a real server on an in-memory PGlite database |
| Build | `npm run build` (`tsc -p tsconfig.build.json` → `dist/`) |

CI needs **no secrets**. The tests use their own throwaway values (`backend/tests/helpers.ts`), and the job's token is read-only. A newer push to the same branch cancels the older run. To block merging a red pull request, turn on branch protection for `main` (Settings → Branches) and make the **Typecheck, test, build** check required.

### Adding a deploy step later

The backend runs on Render (see [`backend/README.md`](backend/README.md)). The simplest CD is a Render **deploy hook** called after CI passes on `main`:

1. Render → your service → Settings → *Deploy Hook*: copy the URL.
2. GitHub → Settings → Secrets and variables → Actions → *New repository secret*: `RENDER_DEPLOY_HOOK_URL`.
3. Turn off Render's own auto-deploy, so only green commits ship. Then add a job to the workflow:

```yaml
  deploy:
    needs: check
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS -X POST "${{ secrets.RENDER_DEPLOY_HOOK_URL }}"
```

Runtime secrets (`DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET`, `SMTP_USER`, `SMTP_PASS`, `CLOUDINARY_*`, `GOOGLE_CLIENT_ID`, `FIREBASE_SERVICE_ACCOUNT`, `TURN_*`, `GRIEVANCE_EMAIL`) belong in the hosting provider's environment settings, not in GitHub. Add them as GitHub secrets only if a workflow itself needs them, for example to run `npm run db:migrate` from CI.

---

## Security notes

These files are **never** committed (see `.gitignore`):

- `.env`, `.env.*` (only `.env.example` is tracked)
- `frontend/google-services.json`
- `backend/firebase-service-account.json` and any `*service-account*.json` / `*firebase-adminsdk*.json`
- Keystores and signing keys (`*.jks`, `*.keystore`, `*.p8`, `*.p12`, `*.key`, `*.pem`)
- Local databases (`*.db`, `*.sqlite`, `backend/.data/`) and backups (`*.pubak`, `PingUpBackup/`)
- Build outputs (`node_modules/`, `dist/`, `.expo/`, `android/app/build/`, the generated `frontend/android/`)

To report a security issue, please open a private security advisory on this repository rather than a public issue.

---

## Legal and compliance

PingUp is designed for India's **Digital Personal Data Protection (DPDP) Act, 2023** and the **Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021**:

- Explicit consent screen and versioned Terms acceptance
- 18+ only
- In-app account deletion
- Abuse reporting and blocking, with a Grievance Officer mechanism
- Minimal data collection; message content is end-to-end encrypted and never sent in reports

The documents live in [`legal/`](legal/): privacy policy, terms of service, community guidelines, grievance redressal, account deletion and the Play Store data-safety guide. They are a single source rendered by `node legal/build.mjs`. Placeholders such as the company name and Grievance Officer details must be filled in before release.

---

## License

Copyright © 2026 the PingUp authors. All rights reserved.

No open-source license has been granted yet. The source is published for viewing and evaluation.
