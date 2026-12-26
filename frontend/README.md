# Vaanio — mobile app (Expo)

Expo SDK 58 · React Native 0.88 · Expo Router · TypeScript · Android only. It has its own native code, so it runs in a **development build**, not in Expo Go.

## Commands: where to run what

Open PowerShell in the project folder (the one that contains `backend`, `frontend` and `frontend-website`). Every block below starts from there: `cd` first, then the command.

| I want to… | Folder | Command |
| --- | --- | --- |
| Start the server | `backend` | `npm run dev` |
| Start the app (already installed on the phone) | `frontend` | `npx expo start` |
| Install the app on a phone or emulator | `frontend` | `npx expo run:android` |
| Start the website | `frontend-website` | `npm run dev` |
| Make an **APK** (to test or share) | `frontend` | `npm run apk` |
| Make an **AAB** (for Google Play) | `frontend` | `npm run aab` |

### 1. Set up once

Install [Node.js 22](https://nodejs.org), JDK 17 and [Android Studio](https://developer.android.com/studio) (with the Android SDK). Set `ANDROID_HOME` to the SDK folder. On the phone, turn on Developer options › USB debugging.

```powershell
cd backend
npm install
Copy-Item .env.example .env.development
```

```powershell
cd frontend
npm install
Copy-Item .env.example .env
```

```powershell
cd frontend-website
npm install
```

Skip `Copy-Item` if the file already exists, because it would overwrite your values. For push notifications, download `google-services.json` from the Firebase console into `frontend`. It is git-ignored, and it must list the app `app.vaanio.mobile`.

If you built the app before it was called Vaanio, run `npx expo prebuild --platform android --clean` once: the old `android` folder still has the old app ID.

### 2. Develop every day

Use one terminal for each, and leave them open.

**Terminal 1: server.** It is ready when http://localhost:4000/health opens.

```powershell
cd backend
npm run dev
```

**Terminal 2: app.** The first time, connect the phone by USB (or start an emulator). This builds the app, installs it and starts Expo:

```powershell
cd frontend
npx expo run:android
```

After that, this is enough. Open Vaanio on the phone and pick the server, or scan the QR code:

```powershell
cd frontend
npx expo start
```

Run `npx expo run:android` again only after adding a native package or changing `app.json`, `plugins` or `modules`.

**Terminal 3: website (optional).** It opens at http://localhost:3000.

```powershell
cd frontend-website
npm run dev
```

### 3. Make an APK (to test or share)

An APK installs directly on a phone and uses the **live** server. It is built on your PC, without Expo's servers:

```powershell
cd frontend
npm run apk
```

The file is saved as `apk\Vaanio.apk` in the project folder and replaces the previous one. Open it on the phone, or install it over USB with `adb install -r`. Without your signing key (below) it is signed with a test key, and Google Sign-In may not work in it.

### 4. Make an AAB (for Google Play)

**Get your signing key (once).** Expo holds the app's upload key. Download it:

```powershell
cd frontend
npx eas-cli@latest credentials --platform android
```

Choose **production**, then **credentials.json**, then **Download credentials from EAS to credentials.json**. This creates `credentials.json` and a `credentials` folder. Both are git-ignored: keep a private backup and never share them.

**Build it.** Raise the version first (`patch`, `minor` or `major`):

```powershell
cd frontend
npm run bump -- patch
npm run aab
```

The `.aab` and its mapping file are saved in `release\<version>` in the project folder, and older ones are kept. In Play Console, upload the mapping file with the `.aab` if crash reports aren't readable. Git ignores `release` and `apk`. The build number goes up by itself (`versionCode` in `app.json`).

To build on Expo's servers instead, use `npx eas-cli@latest build --platform android --profile production` (or `preview` for an APK).

### 5. Check before you push

```powershell
cd frontend
npx tsc --noEmit
npx expo lint
npm test
```

```powershell
cd backend
npm run typecheck
npm test
npm run build
```

```powershell
cd frontend-website
npm run lint
npm run build
```

### If something goes wrong

| Problem | Fix |
| --- | --- |
| The app shows old code | In `frontend`: `npx expo start --clear` |
| The app can't reach the server | Phone and PC on the same Wi-Fi, `npm run dev` running in `backend`, and Node.js allowed through Windows Firewall |
| Connected by USB with a `localhost` address | `adb reverse tcp:4000 tcp:4000`, each time you connect the phone |
| The phone isn't found | `adb devices`, then accept the prompt on the phone |
| Windows build fails: path longer than 260 characters | Keep the project in a short folder such as `D:\PingUp`, and install CMake 4.0.2 or newer (Android Studio › SDK Manager › SDK Tools). `npm run apk` and `npm run aab` then use it by themselves |
| Packages don't match the Expo version | In `frontend`: `npx expo install --fix` |

## Connect to the backend
In development the app finds the backend by itself: it uses port 4000 on the PC that runs Expo, whatever that PC's address is today. Leave `EXPO_PUBLIC_API_URL` empty in `.env`. Set it only to use another development server, or to `demo` for the offline demo with sample data.
- The Expo terminal shows the server in use: `[api] using http://…:4000`.
- After changing Wi-Fi, restart `npx expo start` and open the app again from the new address.
- `npx expo start --tunnel` reaches only Expo, not the backend, so set the address yourself in that case.

Release builds (APK and AAB) use the live server set in `src/lib/apiUrl.ts` and `eas.json`. Development never connects to it.

- **Sign up** asks for name, username (checked live against the server), email, mobile number and password. The mobile number is how contacts find you; there is **no SMS OTP**.
- **Log in** accepts a username, email or mobile number with a password. **Login with Email OTP** emails a 6-digit code to the account's address. **Forgot password?** works the same way: email code, then a new password, which signs out every other device.
- **You stay signed in:** the refresh token lives in `expo-secure-store` and the short-lived access token in memory. When the access token expires the app refreshes it silently (`src/services/api/client.ts`; concurrent refreshes are coalesced into one). Only an explicit **Log out** (Settings), a password reset, or the server revoking the device returns you to Log in. Being offline never does.
- `src/services/socket` opens the Socket.io connection with a fresh token on every reconnect.
- **Chats are live** (`src/store/live.ts`). The app starts with no sample data. Signing in loads your profile, blocked list and chats. Opening a chat loads its history. Socket events then keep everything current: new messages, ✓/✓✓/read ticks, reactions, edits, deletes, polls, typing, online and last seen, and chat changes from your other devices.
- **Sending is offline-safe.** A message shows 🕓 immediately and goes out over the socket with a `clientMessageId`. If you're offline it waits and is re-sent on reconnect, then `/sync` fetches anything you missed. The server deduplicates on that id, so a resend never doubles a message.
- **List actions are saved on the server.** Pin, mute, archive, favourites, read/unread, delete, clear and exit all persist, and so does Undo. New chat and New group search Vaanio users by name or @username.
- Demo-only extras are hidden in live mode (fake typing, *Simulate offline*, the scripted status reaction).
- `npm run test:e2e` runs the real sync layer for two users against `../backend`, which must have its dependencies installed. The backend runs on an in-memory database.

## App versions and updates
The version is shown in Settings and in Settings › Help, where tapping it checks for an update.

1. `npm run bump -- patch` (or `minor`, `major`, `1.2.0`) raises the version in `app.json`, `package.json` and the lock file. `npm run aab` raises the Play build number itself.
2. Build it and publish it on Google Play.
3. **Once it is live on Google Play**, set these on Render (Environment):
   - `APP_LATEST_VERSION=1.1.0`: older apps show "Update available", with **Later** (asks again after 3 days).
   - `APP_MIN_VERSION=1.1.0`: only when older versions must stop working. They show "Update required" until updated.
   - `APP_UPDATE_NOTES`: optional "What's new" line.

Left blank, no prompt appears. The app checks at launch and at most every 6 hours when you come back to it. If the server can't be reached, the app carries on as usual.

## Demo notes
- **Login / sign-up (demo mode)** start empty; no credentials ship in the bundle. Any valid username with a password signs you in, and any 6-digit code works on the OTP screens.
- **Send flow:** the app starts **offline**, so a message you send sits on the 🕓 clock. Tap **Reconnect** (or chat ⋮ → *Go online*) and watch it go ✓ → ✓✓ → read. The queue lives in the store, so it keeps going while you switch chats or leave the screen. Deleting a queued message cancels its delivery.
- **Chat list:** long-press a chat to select it (tap to add more; Back or X exits). The top bar offers Pin (max 3), Delete, Mute and Archive, and the ⋮ menu has Mark read/unread, Favorites, Select all, Exit group and Contact/Group info. Archiving shows an **Undo** snackbar. The **Archived** row (Tanvi and Arjun in the demo data) opens the Archived screen; its ⋮ menu has *Keep chats archived*. Filter pills: All, Unread, Favorites, Groups.
- **Inside a chat:** ⋮ has Archive, Clear chat (keep starred), Delete chat, and Exit group for groups. After you exit a group it becomes read-only and can be deleted.
- **Long-press** a bubble for reactions (tap **+** for more), reply, edit (within 15 min), copy, star, info and delete.
- **Status:** tap ♥ to like (with an animated burst) or ⌄ for emoji reactions. Long-press a status row to mute it; muted ones collapse into *Muted updates*. About 12 s after launch, Meera reacts to your status: a banner drops in, and **My status** shows who liked or reacted, with which emoji.
- **Calls:** Calls ⋮ → *Simulate incoming call* opens the ringing screen. Minimise an active call and a green "Tap to return" pill follows you around the app.
- **New screens:** New chat, Starred messages, Blocked contacts, Incoming call, Muted updates, plus the notification and active-call banners.
- **App lock:** off until you turn it on in Settings › Privacy › App lock and choose your own 4-digit PIN (there is no default PIN and no fingerprint/face unlock). The PIN is stored as a salted SHA-256 hash in `expo-secure-store`. Auto-lock: immediately, after 1 min or after 30 min in the background. After 5 wrong tries the keypad locks for 30 s, and each further miss doubles that (capped at 1 h). The lockout survives app restarts; a correct PIN resets it. *Forgot PIN* logs you out.
- **Chat lock:** locked chats open with the phone's own screen lock (fingerprint / face / PIN), or Vaanio's secret code on a phone without one. Wrong secret codes get the same persisted cooldown.
- **Read tick colour** (cyan / rose), theme and wallpaper: Settings → Chats.

## Structure
```
src/
  app/          routes (Expo Router) + +native-intent.tsx (deep-link allow-list)
  components/   Avatar, MessageBubble, InputBar, BottomNav, Sheets, Banners, Motion, Controls, Feedback, …
  theme/        colour, typography, spacing tokens
  data/         typed mock data (people, chats, messages, calls, statuses)
  store/        reducer.ts (pure, unit-tested) + AppStore.tsx (Context, offline queue, rate limiting)
  services/     api/ (REST client, silent refresh, auth endpoints) · socket/ (Socket.io) · MessageTransport · pinVault (SecureStore)
  lib/          validation, rateLimit, pinLockout, deepLinks, nav (double-tap guard), call session helpers
tests/          core.test.ts (state & security logic) · api.test.ts (session refresh/logout, auth validation)
assets/         icon, adaptive icon, splash, favicon + brand SVG sources in assets/brand/
```
