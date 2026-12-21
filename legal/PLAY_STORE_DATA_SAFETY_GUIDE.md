# Google Play Console — Data safety, permissions and policy answers

**Prepared:** {{EFFECTIVE_DATE}} · keep in step with PRIVACY_POLICY.md. Re-check every answer against the current Play Console help pages when you submit, and whenever a feature changes.

> Internal guide — not shown to users.

## App content › Privacy policy

- **Privacy policy URL:** {{PUBLIC_BASE_URL}}/legal/privacy (served by the PingUp API from legal/PRIVACY_POLICY.md). It must be public, not a PDF, not geo-blocked, and must name {{COMPANY_NAME}}.

## App content › Data safety › Data collection and security

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** — HTTPS/TLS for the API and file storage, WebSocket over TLS, calls DTLS-SRTP; messages and files are additionally end-to-end encrypted |
| Which account creation methods does your app support? | **Username and password**, **OAuth (Google)**, and **email OTP sign-in** |
| Do you provide a way for users to request that their data is deleted? | **Yes** |
| Delete account URL | **{{PUBLIC_BASE_URL}}/account/delete** (works without the app) |
| Can users request that some data be deleted without deleting their account? | **Yes** — chats, media, recordings, logs, call history, status updates, About history |
| Has your app undergone independent security review (MASA)? | **No** (optional) |
| Is your app's data collection compliant with the Families policy? | Not applicable — target audience 18+ |

## Data types

"Collected" = leaves the device and reaches our servers in a form we can read. "Shared" = transferred to a third party other than a service provider acting on our behalf — PingUp shares **nothing**. None of the data is used for advertising, marketing or analytics.

| Play category › type | Collected | Shared | Required or optional | Processed ephemerally? | Purposes |
|---|---|---|---|---|---|
| Personal info › **Name** | Yes | No | Required | No | App functionality, Account management |
| Personal info › **Email address** | Yes | No | Required | No | App functionality, Account management, Fraud prevention, security and compliance |
| Personal info › **User IDs** | Yes | No | Required | No | App functionality, Account management (PingUp user id, username, Google account id if used) |
| Personal info › **Phone number** | Yes | No | **Required** (sign-up and Google profile completion both ask for it) | No | App functionality (friends who have your number can find you) |
| Photos and videos › **Photos** | Yes | No | Optional | No | App functionality — **profile photos and status photos only** |
| Photos and videos › **Videos** | Yes | No | Optional | No | App functionality — **status videos only** |
| Messages › **Other in-app messages** | Yes | No | Optional | No | App functionality (status text, group name and description); Fraud prevention, security and compliance (messages a user chooses to attach to an abuse report) |
| Contacts › **Contacts** | Yes | No | Optional | **Yes** — hashes are matched in memory and not stored | App functionality (find friends). Only SHA-256 hashes of numbers leave the phone |
| App activity › **Other user-generated content** | Yes | No | Optional | No | App functionality (About text, group photos), Fraud prevention, security and compliance (abuse report descriptions) |
| App activity › **Other actions** | Yes | No | Required | No | App functionality (call history: who, when, duration) |
| Device or other IDs | Yes | No | Required | No | App functionality (notification token, device sign-in records), Account management, Fraud prevention, security and compliance |

**Not collected:** location (precise or approximate), financial info, health and fitness, web browsing, calendar, installed apps, search history, audio files, files and docs, crash logs, diagnostics, advertising ID.

### End-to-end encrypted chat content

Chat messages, photos, videos, voice notes, documents, polls, reactions, edits and receipts are end-to-end encrypted (Signal Protocol; files AES-256-GCM with a fresh key per file). PingUp's servers only relay ciphertext and delete it once delivered (≤30 days; files ≤14 days). Private keys never leave the phone.

Play's guidance says data sent with end-to-end encryption that the developer cannot read **does not need to be declared as collected**. That is why voice notes, chat photos and documents are not listed above. **Re-check this on the current Play help page before submitting.** If in doubt, the conservative choice is to also declare Audio › Voice or sound recordings, Files and docs, and Messages › Other in-app messages for App functionality, and to say in the description that chats are end-to-end encrypted.

### Data that stays on the device (not collected)

Chat history (local SQLite), private keys (Android Keystore), media copies (`PingUp/Media`), call recordings (`PingUp/Recordings`), diagnostic logs (`PingUp/Logs`, shared only when the user taps Share), app-lock PIN.

### IP addresses

The API uses the client IP in memory for rate limiting and does not store it; the hosting provider's access logs may contain it. Play does not ask about IP addresses unless they are used to derive location — PingUp does not.

## Permissions declaration (App content › Sensitive permissions, and the store listing)

| Permission | Why PingUp needs it | Prominent disclosure in the app |
|---|---|---|
| `READ_CONTACTS` | Optional friend discovery; numbers hashed on the phone | Yes — "Find friends on PingUp" sheet before Android's prompt (components/ContactsAccess.tsx) |
| `CAMERA` | Video calls; taking photos to send | Android prompt in context |
| `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS` | Calls, voice notes, call recordings the user starts | Android prompt in context; recording notice to both parties |
| `READ_MEDIA_IMAGES`, `READ_MEDIA_VISUAL_USER_SELECTED` | Picking photos to send (Android photo picker where available) | Android prompt |
| `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` | Android 9 and lower only: picking photos and "Save to Gallery" | Android prompt |
| `POST_NOTIFICATIONS` | Message and call notifications; screen-share notification | Android prompt |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `FOREGROUND_SERVICE_MEDIA_PROJECTION` | Keeping an ongoing call alive; screen sharing during a video call (user starts it, Android shows its own consent dialog) | **Declare the foreground service types in Play Console** with a short video of each use |
| `SYSTEM_ALERT_WINDOW` | Showing the incoming-call / in-call overlay | Review whether this is still needed before launch; remove it if not — it attracts extra review |
| `BLUETOOTH`, `BLUETOOTH_CONNECT` | Routing call audio to headsets | Android prompt |
| `WAKE_LOCK`, `INTERNET`, `ACCESS_NETWORK_STATE` | Normal operation | None needed |

`WRITE_CONTACTS` is explicitly blocked in app.json. PingUp does **not** request `READ_CALL_LOG`, `READ_SMS`, `ACCESS_FINE_LOCATION`, `QUERY_ALL_PACKAGES` or the Accessibility API.

## Other App content declarations

| Declaration | Answer |
|---|---|
| Target audience and content | **18 and over** only. Not designed for children |
| Ads | **No ads** |
| Content rating (IARC) | Answer "Yes" to: users can interact/communicate, users can share content (photos), unrestricted internet. Expect a Teen/16+ or Mature rating |
| News app | No |
| Government app | No |
| Financial features | None |
| Health | None |
| Data safety | As above |
| User-generated content | Yes — the app has in-app reporting (person, message, group), blocking, Community Guidelines and Terms that prohibit objectionable content, and a Grievance Officer. Describe this in the review notes |
| Account deletion | In-app (Settings › Account › Delete my account) and web ({{PUBLIC_BASE_URL}}/account/delete) |
| App access (review credentials) | Provide a working test account (email + password) for reviewers in "App access" — create one on the production server just for review |

## Call recording checklist

- [x] Off by default; user turns it on in Settings › Calls.
- [x] Both parties are notified in real time (label + chime); the other party can decline, which stops and deletes the recording.
- [x] Records only PingUp's own VoIP calls, never the phone's dialler calls; no Accessibility API.
- [x] Stored only on the recorder's device.

## Target API level

Google Play requires new apps and updates to target Android 15 (API 35) or higher from 31 August 2025; check the current requirement on the day you submit. PingUp (Expo SDK 58 / React Native 0.88) currently resolves `targetSdkVersion` to **36** from React Native's version catalog, which meets the requirement — re-confirm in the built AAB (`aapt dump badging`) before release.
