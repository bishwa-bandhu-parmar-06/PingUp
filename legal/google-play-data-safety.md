# Google Play — Data safety form answers (PingUp)

_Prepared 19 December 2026, updated 20 December 2026 (end-to-end encryption) for Play Console → App content → Data safety. Keep in step with
`privacy-policy.md` and re-check whenever a feature changes._

## Overview questions

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** (HTTPS/TLS for the API and file storage; WebSocket over TLS; calls DTLS-SRTP; messages and media additionally end-to-end encrypted) |
| Do you provide a way for users to request that their data is deleted? | **Yes** — in-app deletion of chats, media, recordings and logs; account deletion on request (link the web form/email in the listing) |
| Data shared with third parties? | **No** "sharing" in Play's sense — processors (Neon database, Cloudinary file storage, email delivery, push service) act on our behalf, which Play does not count as sharing |

## Data types

| Category → type | Collected | Shared | Optional? | Purposes | Notes |
|---|---|---|---|---|---|
| Personal info → **Name** | Yes | No | Required | App functionality, Account management | Profile name |
| Personal info → **Email address** | Yes | No | Required | Account management, App functionality (sign-in codes) | No SMS OTP |
| Personal info → **User IDs** | Yes | No | Required | Account management | PingUp user id; Google account id if Google sign-in is used |
| Personal info → **Phone number** | Yes | No | **Optional** | App functionality (friend discovery) | Stored with a hash for matching |
| Messages → **Other in-app messages** | Yes | No | Optional | App functionality | **Status updates only** (24 h, not end-to-end encrypted). Chat messages are end-to-end encrypted — see below |
| Photos and videos → **Photos** | Yes | No | Optional | App functionality | **Status photos and profile photos only.** Photos sent in chats are end-to-end encrypted — see below |
| Audio → **Voice or sound recordings** | **No** | No | — | — | Voice notes are end-to-end encrypted (see below). **Call recordings stay on the device** |
| Files and docs → **Files and docs** | **No** | No | — | — | Documents in chats are end-to-end encrypted (see below) |
| Contacts → **Contacts** | Yes | No | **Optional** | App functionality | Only hashed numbers leave the phone; non-matches aren't stored |
| App activity → **Other user-generated content** | Yes | No | Optional | App functionality | Profile photo, "About", group info |
| App info and performance → **Crash logs / Diagnostics** | **No** | No | — | — | Logs stay on the device; sent only if the user taps "Share log file" (user-initiated sharing is not collection) |
| Device or other IDs | Yes | No | Required | App functionality (push notifications), Account management | Push token, device name for "Linked devices", public encryption keys |

Not collected: location, financial info, health, web browsing, calendar, installed apps, advertising ID.

## End-to-end encrypted data

Chat messages, photos, voice notes, documents, polls, reactions, edits and receipts are **end-to-end
encrypted** (Signal Protocol: X3DH + Double Ratchet, Sender Keys for groups; files AES-256-GCM with a
fresh key per file). The server only relays ciphertext, deletes each message as soon as the recipient's
phone confirms it (undelivered: 30 days) and deletes encrypted file blobs once downloaded (≤14 days).
Private keys never leave the phone.

Play's Data safety guidance treats data sent with end-to-end encryption, which the developer cannot read,
as not collected. **Before submitting, re-check this against the current Play Console help page.** If
in doubt, the conservative choice is to declare **Messages → Other in-app messages**, **Photos**,
**Voice or sound recordings** and **Files and docs** as collected for App functionality and note in the
listing that they are end-to-end encrypted. Either way, also tick **"Data is encrypted in transit"**.

Still visible to the server (and declared above): profile, contacts hashes, who is in which chat or
group, when messages are sent, status updates, public encryption keys (Device or other IDs).

## Data processed only on the device (declare as "not collected")

Play treats data that never leaves the device as not collected. Mention these in the listing/policy:

- **Call recordings** — saved only in the app's private folder `PingUp/Recordings`; never uploaded.
- **Diagnostic logs** — `PingUp/Logs`, redacted (no passwords, codes, tokens, emails, phone numbers or
  message text), deleted after 7 days.
- **Local media copies and the media catalogue (SQLite)** — `PingUp/Media/...`, not visible to the
  Gallery; "Save to Gallery" only on explicit user action.
- **Chat history** — kept only in the app's private database. No cloud backup: uninstalling, clearing
  data or switching phones loses past messages (say this in the listing and policy).
- **Private encryption keys** — Android Keystore (secure storage, this device only); never uploaded.

## Call recording — Play policy checklist

- [x] Off by default; user turns on Manual or Auto-record in Settings → Calls.
- [x] No hidden recording: the other participant is notified in real time; both screens show a red
      "Recording" indicator and a chime plays.
- [x] The other participant can decline (recording stops and the file is deleted) or end the call.
- [x] Uses the microphone only during an active call the user is in; no Accessibility API, no call
      recording of the phone's native dialer calls.
- [x] Recordings stored privately on device; user can play, rename, share, delete.

## Permissions to justify in the Console

| Permission | Why |
|---|---|
| `RECORD_AUDIO` | Calls, voice notes, call recordings the user starts |
| `CAMERA` | Video calls, taking photos to send |
| `READ_CONTACTS` | Optional friend discovery (hashed on device) |
| `FOREGROUND_SERVICE_MEDIA_PROJECTION` + `FOREGROUND_SERVICE` | Screen sharing during a video call, started by the user after Android's system consent dialog |
| `POST_NOTIFICATIONS` | Message/call notifications; the screen-share foreground notification |
| `READ_MEDIA_IMAGES` / photo picker, `WRITE_EXTERNAL_STORAGE` (Android ≤ 9) | Choosing photos to send; "Save to Gallery" on explicit tap |
| `BLUETOOTH_CONNECT`, `MODIFY_AUDIO_SETTINGS` | Routing call audio to headsets |
