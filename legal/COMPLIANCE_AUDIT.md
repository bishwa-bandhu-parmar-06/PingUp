# PingUp — Play Store, DPDP and IT Rules launch-readiness audit

_Audit date: 20 December 2026. Scope: `backend/`, `frontend/`, `legal/`. This is an engineering audit, not legal advice — have a qualified Indian lawyer review the drafts in this folder before launch._

## 1. Checklist (priority order)

| # | Requirement | Source |
|---|---|---|
| 1 | In-app **and** web account deletion that removes server data; explain what's kept | Google Play User Data policy (account deletion) |
| 2 | Public privacy policy URL, in-app access, accurate to the code | Play User Data policy; DPDP s.5 notice |
| 3 | Report user / message / group, block, Community Guidelines, moderation workflow | Play UGC policy; IT Rules 3(1)(b), 3(2) |
| 4 | Grievance Officer name, contact, 24 h acknowledgement / 15-day resolution | IT Rules 3(2); DPDP s.8(10) |
| 5 | Consent notice at signup with proof of consent; withdrawal path | DPDP s.5, s.6(4), s.6(10) |
| 6 | Age gate (18+, no verifiable-parental-consent flow) | DPDP s.9; Play Families / target audience |
| 7 | Prominent disclosure before `READ_CONTACTS` | Play User Data policy (prominent disclosure) |
| 8 | Data Safety form matches actual collection | Play Data safety |
| 9 | Terms / AUP with Rule 3(1)(b) prohibited content; E2EE limits on law-enforcement access | IT Rules 3(1)(a)–(b), 3(1)(g) |
| 10 | Data principal rights: access, correction, erasure, nomination, grievance | DPDP s.11–14 |
| 11 | Security-event logs, no plaintext / secrets; 180-day retention | CERT-In Directions 2022; IT Rules 3(1)(g) |
| 12 | Retention windows documented and enforced | DPDP s.8(7) |
| 13 | Target API level; permissions justified | Play target API policy; permissions policy |
| 14 | Third-party licences / no undisclosed SDKs | Play Malware/Device & Network Abuse; licence terms |

## 2. Gap matrix

Status is what existed **before** this audit; "Done" says what was added or fixed.

| Requirement | Status before | Where checked | Severity | Done |
|---|---|---|---|---|
| Account deletion API | **Missing** | `backend/src/routes/index.ts` | Critical | `DELETE /api/v1/users/me` (password or emailed code), `POST /users/me/delete-code`; `services/account.service.ts` leaves groups (admin hand-over), deletes avatar / status media / undelivered encrypted blobs from storage, cascades all rows, kills sockets, logs a PII-free security event |
| Web account deletion (Play "delete account URL") | **Missing** | — | Critical | `GET /account/delete` → email → code → delete (`backend/src/web/accountDeletion.ts`, no JS, no enumeration) |
| In-app delete account | **Missing** (Settings › Account was "coming soon") | `frontend/src/app/(tabs)/settings.tsx` | Critical | `app/account.tsx`, `app/delete-account.tsx`; local wipe of SQLite, Keystore keys, PIN, `PingUp/` folder, cache (`lib/accountWipe.ts`) |
| Privacy policy reachable in app | **Exists — Needs improvement** (Help showed a toast) | `frontend/src/app/help.tsx` | Critical | Settings › Legal & policies (`app/legal.tsx`), Help rows, signup links |
| Public privacy policy URL | **Missing** | — | Critical | API serves `/legal/privacy`, `/legal/terms`, `/legal/community-guidelines`, `/legal/grievance`, `/legal/account-deletion` |
| Privacy policy content | **Exists — Needs improvement** (`legal/privacy-policy.md`: mobile called optional, no reports/consent/logs, placeholder grievance) | `legal/` | High | `legal/PRIVACY_POLICY.md` rewritten against the code |
| Terms of Service / AUP | **Missing** | — | Critical | `legal/TERMS_OF_SERVICE.md` (Rule 3(1)(b) list, E2EE & law-enforcement limits, enforcement, appeals) |
| Community Guidelines | **Missing** | — | High | `legal/COMMUNITY_GUIDELINES.md` (CSAM, NCII, scams, hate, 112 / 1930) |
| Grievance Officer details | **Missing** (placeholder line only) | `legal/privacy-policy.md` | Critical | `legal/GRIEVANCE_REDRESSAL.md`, in-app Help › Grievance Officer; values in `legal/legal.config.json` |
| Report user / message / group | **Missing** — "Report group" was a fake toast | `frontend/src/app/group-info/[id].tsx` | Critical | `POST /api/v1/reports` (rate-limited 20/h, membership-checked, evidence only what the reporter attaches), `GET /reports/mine`; `components/ReportSheet.tsx` wired into chat ⋮ menu, message selection menu, contact info, group info; Help › My reports |
| Moderation / escalation workflow | **Missing** | — | High | `reports` table with status, reference `PU-XXXXXX`, urgent categories flagged, Grievance Officer email on each report (`GRIEVANCE_EMAIL`), 180-day retention sweep after closing |
| Block user | **Exists & OK** | `user.service.ts`, `message.service.ts`, `relay.service.ts`, `call.service.ts`, `keys.service.ts`, `status.service.ts`, `group.service.ts` | — | Verified enforcement on messages, E2EE relay, calls, key bundles, status, group adds and search; "Also block" option in reports |
| Consent at signup + proof | **Exists — Needs improvement** (unlinked checkbox, nothing stored, no age) | `frontend/src/app/signup.tsx`, `users` table | Critical | Signup requires `consent { termsVersion, ageConfirmed }`; stored as `terms_version`, `terms_accepted_at`, `age_confirmed_at` (migration `0007_compliance.sql`); tappable Terms / Guidelines / Privacy links |
| Consent for Google sign-ups and re-consent on new terms | **Missing** | `components/GoogleSignIn.tsx` | High | `/users/me/consent`, `me.consent.needsConsent`, `app/consent.tsx` + `ConsentWatcher` gate |
| Age gate | **Missing** | — | High | 18+ confirmation at signup and consent screen; policy §10 |
| Contacts prominent disclosure | **Exists & OK** | `components/ContactsAccess.tsx` | — | Verified: in-app sheet before Android's prompt; hashes only |
| Contacts not stored raw | **Exists & OK** | `user.service.ts` `syncContacts` | — | Verified: only SHA-256 hashes received; non-matches neither stored nor logged |
| Data Safety answers | **Exists — Needs improvement** (mobile "optional"; no account-deletion URL; no report data) | `legal/google-play-data-safety.md` | High | `legal/PLAY_STORE_DATA_SAFETY_GUIDE.md` |
| Security event logging (CERT-In) | **Missing** (no sign-in / failure / reset events) | `backend/src/utils/logger.ts` | Medium | `logger.security(...)`: session_created, login_failed (+lockout), refresh_token_reuse, password_reset, logout_all, device_revoked, account_deleted, account_delete_denied, report_filed — ids only |
| Error responses leak internals | **Exists & OK** | `middleware/errors.ts` | — | Verified: generic 500 body; web pages escape all input |
| Retention jobs | **Exists & OK** (relay 30 d, media 14 d, OTP, sessions) | `server.ts` cleanup | — | Added closed-report sweep (180 d) |
| Target API level | **Exists & OK** | RN version catalog `targetSdk = 36` | — | — |
| Licences / trackers | **Exists & OK** | `package.json` (both) | Low | All direct deps MIT / Apache-2.0 / ISC / BSD / OFL fonts; no ads, analytics or tracking SDKs |

## 3. Things found but deliberately not changed

| Finding | Severity | Why not changed / what to do |
|---|---|---|
| `SYSTEM_ALERT_WINDOW` in `app.json` | Medium | Draws extra Play review. Remove it if the call UI doesn't need an overlay |
| `READ_EXTERNAL_STORAGE` / `WRITE_EXTERNAL_STORAGE` without `maxSdkVersion` | Low | Only needed on Android ≤ 9; cap them at API 28 in a config plugin |
| `EXPO_PUBLIC_TURN_CREDENTIAL` in `frontend/.env` | Medium | `EXPO_PUBLIC_*` values are compiled into the app, so the TURN password is extractable. Serve short-lived TURN credentials from `/calls/ice-servers` instead |
| `DEMO_SEED_PIN = '1234'` in `services/pinVault.ts` | Medium | Make sure no release build seeds a known app-lock PIN |
| `frontend/LICENSE` is Expo's template MIT notice | Low | Replace with your own licence or remove it |
| No "Open-source licences" screen | Low | MIT / Apache attribution is good practice in a distributed app |
| Push notifications not implemented (FCM stubbed) | — | When added, keep payloads free of message content and update the Data safety form |
| Older drafts `legal/privacy-policy.md`, `legal/google-play-data-safety.md` | — | Superseded by the new files; delete them |

## 4. Manual steps before submission

1. **Fill in `legal/legal.config.json`** (company legal name, registered address, jurisdiction city, support email, Grievance Officer name / email / phone, public API base URL), then run `node legal/build.mjs --release`. It refuses while any `[placeholder]` remains and strips the "DRAFT" notes.
2. **Lawyer review** of `PRIVACY_POLICY.md`, `TERMS_OF_SERVICE.md`, `COMMUNITY_GUIDELINES.md`, `GRIEVANCE_REDRESSAL.md`, `ACCOUNT_DELETION.md` — in particular the 18+ age decision, liability cap, jurisdiction, cross-border transfer wording, DPDP Rules timelines, and the 180-day retention of reports.
3. **Deploy the backend** and run `npm run db:migrate` (adds migration `0007_compliance`). Set `GRIEVANCE_EMAIL` in production.
4. **Check the public URLs** work over HTTPS: `<api>/legal/privacy` and `<api>/account/delete`. Optionally host the same pages on your own domain too.
5. **Play Console:** privacy policy URL, Data safety (per `PLAY_STORE_DATA_SAFETY_GUIDE.md`), delete-account URL, target audience 18+, content rating questionnaire, foreground-service declarations with videos, App access test account, UGC notes.
6. **Operations:** a monitored Grievance Officer inbox; a written process to triage reports within 24 hours (urgent categories first) and close within 15 days; somewhere to view and update the `reports` table (no admin UI exists yet — use SQL until one is built).
7. **Logs:** configure your host's log drain to keep `security` log lines for 180 days (CERT-In); check where Neon and Cloudinary store data and note it in the policy if your lawyer asks.
8. **Release build:** remove or cap the permissions in section 3, and confirm `targetSdkVersion` in the built AAB.
