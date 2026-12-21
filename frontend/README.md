# PingUp — mobile app (Expo)

Expo SDK 58 · React Native 0.88 · Expo Router · TypeScript. Runs in **Expo Go**.

```powershell
cd frontend
npm install
npx expo start
```

Scan the QR code with Expo Go on your Android phone. Phone and PC must be on the same Wi-Fi; if they aren't, use `npx expo start --tunnel`. Add `--clear` if Metro serves an old bundle after pulling changes.

## Connect to the backend
Without configuration the app runs as an offline demo with sample data. To use the real API (`../backend`):

```powershell
Copy-Item .env.example .env
```

Set `EXPO_PUBLIC_API_URL` in `.env`:
- Android emulator: `http://10.0.2.2:4000`
- Expo Go on a phone: `http://<PC-LAN-IP>:4000`
- Deployed: your Render URL

Then restart `npx expo start --clear`.

- **Sign up** asks for name, username (checked live against the server), email, mobile number and password. The mobile number is how contacts find you; there is **no SMS OTP**.
- **Log in** accepts a username, email or mobile number with a password. **Login with Email OTP** emails a 6-digit code to the account's address. **Forgot password?** works the same way: email code, then a new password, which signs out every other device.
- **You stay signed in:** the refresh token lives in `expo-secure-store` and the short-lived access token in memory. When the access token expires the app refreshes it silently (`src/services/api/client.ts`; concurrent refreshes are coalesced into one). Only an explicit **Log out** (Settings), a password reset, or the server revoking the device returns you to Log in. Being offline never does.
- `src/services/socket` opens the Socket.io connection with a fresh token on every reconnect.
- **Chats are live** (`src/store/live.ts`). The app starts with no sample data. Signing in loads your profile, blocked list and chats. Opening a chat loads its history. Socket events then keep everything current: new messages, ✓/✓✓/read ticks, reactions, edits, deletes, polls, typing, online and last seen, and chat changes from your other devices.
- **Sending is offline-safe.** A message shows 🕓 immediately and goes out over the socket with a `clientMessageId`. If you're offline it waits and is re-sent on reconnect, then `/sync` fetches anything you missed. The server deduplicates on that id, so a resend never doubles a message.
- **List actions are saved on the server.** Pin, mute, archive, favourites, read/unread, delete, clear and exit all persist, and so does Undo. New chat and New group search PingUp users by name or @username.
- Demo-only extras are hidden in live mode (fake typing, *Simulate offline*, the scripted status reaction).
- `npm run test:e2e` runs the real sync layer for two users against `../backend`, which must have its dependencies installed. The backend runs on an in-memory database.

## Demo notes
- **Login / sign-up (demo mode)** start empty; no credentials ship in the bundle. Any valid username with a password signs you in, and any 6-digit code works on the OTP screens.
- **Send flow:** the app starts **offline**, so a message you send sits on the 🕓 clock. Tap **Reconnect** (or chat ⋮ → *Go online*) and watch it go ✓ → ✓✓ → read. The queue lives in the store, so it keeps going while you switch chats or leave the screen. Deleting a queued message cancels its delivery.
- **Chat list:** long-press a chat to select it (tap to add more; Back or X exits). The top bar offers Pin (max 3), Delete, Mute and Archive, and the ⋮ menu has Mark read/unread, Favorites, Select all, Exit group and Contact/Group info. Archiving shows an **Undo** snackbar. The **Archived** row (Tanvi and Arjun in the demo data) opens the Archived screen; its ⋮ menu has *Keep chats archived*. Filter pills: All, Unread, Favorites, Groups.
- **Inside a chat:** ⋮ has Archive, Clear chat (keep starred), Delete chat, and Exit group for groups. After you exit a group it becomes read-only and can be deleted.
- **Long-press** a bubble for reactions (tap **+** for more), reply, edit (within 15 min), copy, star, info and delete.
- **Status:** tap ♥ to like (with an animated burst) or ⌄ for emoji reactions. Long-press a status row to mute it; muted ones collapse into *Muted updates*. About 12 s after launch, Meera reacts to your status: a banner drops in, and **My status** shows who liked or reacted, with which emoji.
- **Calls:** Calls ⋮ → *Simulate incoming call* opens the ringing screen. Minimise an active call and a green "Tap to return" pill follows you around the app.
- **New screens:** New chat, Starred messages, Blocked contacts, Incoming call, Muted updates, plus the notification and active-call banners.
- **App lock:** on first run the PIN is `1234` (shown only in dev builds). It is stored as a salted SHA-256 hash in `expo-secure-store`. After 5 wrong tries the keypad locks for 30 s, and each further miss doubles that (capped at 1 h). The lockout survives app restarts; a successful fingerprint unlock resets it.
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

## Checks
```powershell
npx tsc --noEmit
npx expo lint
npm test
npx expo-doctor
```
