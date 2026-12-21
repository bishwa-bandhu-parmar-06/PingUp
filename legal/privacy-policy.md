# PingUp Privacy Policy

_Last updated: 20 December 2026_

This policy explains what PingUp ("we", "us") collects, where it is kept, how long, and the choices you
have. It is written to meet India's **Digital Personal Data Protection Act, 2023 (DPDP Act)** and Google
Play's User Data policy. PingUp is the **Data Fiduciary** for the personal data described here.

> Replace the bracketed placeholders (company name, address, grievance officer, support email) before
> publishing. Keep this file in step with `google-play-data-safety.md`.

## 1. What we collect and why

| Data | Why | Where it is kept |
|---|---|---|
| **Email address** | Sign-in with a one-time code sent by email (we do not use SMS codes), security notices | Our server |
| **Google account id** (only if you use "Continue with Google") | Sign-in | Our server |
| **Name, username, profile photo, "About"** | Your profile, shown to people you chat with | Our server; photos in our cloud file storage |
| **Mobile number** (optional) | Lets friends who have your number find you | Our server, plus a one-way hash used for matching |
| **Contacts** (only if you tap "Sync contacts") | Finding friends already on PingUp | Numbers are hashed **on your phone**; only hashes are sent; numbers that don't match a PingUp user are not stored |
| **Messages, polls, reactions, edits, read receipts** | Delivering them to the people you choose | **End-to-end encrypted** — see §2. We hold only unreadable ciphertext, and only until it is delivered (at most 30 days). Your chat history is kept **only on your phone** |
| **Photos, voice notes, documents you send** | Delivering them | **Encrypted on your phone before upload** — see §2 and §3. We hold an unreadable blob until it's downloaded (at most 14 days) |
| **Status updates** | Showing them to your contacts for 24 hours | Our server and file storage, encrypted in transit (TLS) but **not end-to-end encrypted**; deleted after 24 hours |
| **Chat and group details** (who is in which chat or group, group name, photo and description, when a chat last had activity) | Routing messages, showing your chat list | Our server |
| **Public encryption keys** (identity key, signed pre-key, one-time pre-keys) | Letting others start an encrypted chat with you | Our server. These are **public** keys; your **private** keys never leave your phone |
| **Call records** (who, when, duration, voice/video) | Your call history | Our server |
| **Device sign-in records** (device name, platform, a hashed refresh token, push token) | Keeping you signed in, notifications, signing a device out | Our server |
| **Diagnostic logs** (errors and failure codes only) | Fixing problems | **Only on your phone** — see §4 |

We do **not** sell personal data, show ads, or use your data for advertising or profiling. We **cannot**
read your messages: they are end-to-end encrypted, and we never have the keys.

## 2. End-to-end encryption — our server is only a relay

- Personal and group messages (text, photos, voice notes, documents, polls, reactions, edits, deletes,
  delivery and read receipts) are **end-to-end encrypted** with the Signal Protocol (X3DH key agreement
  and the Double Ratchet; Sender Keys for groups). They are encrypted on the sender's phone and can only
  be decrypted on the recipients' phones. **PingUp cannot read them**, and neither can our hosting
  providers.
- **Your private keys are created on your phone and never leave it.** They are kept in the Android
  Keystore (via secure storage, "this device only") or sealed with a key held there. Only your **public**
  keys are uploaded so others can start a chat with you.
- **Store-and-forward:** if a recipient is offline, our server keeps the **encrypted** message in a
  queue. As soon as the recipient's phone has decrypted and saved it, the phone confirms delivery and
  **the server deletes its copy immediately**. Undelivered messages are deleted after **30 days**.
- **Your chat history lives only on your phone** (in PingUp's private database). We do not keep a
  copy. **If you uninstall PingUp, clear its data, or move to a new phone, your past messages cannot be
  recovered** — PingUp does not currently offer chat backups.
- **Security codes:** each chat has a 60-digit security code (also shown as a QR code) under
  **Contact info → Encryption**. If it matches on both phones, nobody is intercepting your chat. When a
  contact reinstalls PingUp or changes phone, their code changes and you'll see
  *"Your security code with [name] changed"* in the chat.
- **What is not end-to-end encrypted:** status updates (see §1), your profile, and the information our
  server needs to route messages — who you chat with, group membership, and when messages are sent.
  Notes you send to yourself in "Message yourself" are never sent to our server at all.
- One phone per account: signing in on a new phone creates new keys and the old phone stops receiving
  messages.

## 3. Media: encrypted, private on your phone, temporary in the cloud

- Everything PingUp saves on your phone lives in its **private app folder** (`PingUp/Media/Sent`,
  `PingUp/Media/Received`, `PingUp/Recordings`, `PingUp/Logs`). Other apps and your **Gallery cannot see
  it**. A photo goes to your Gallery only if you tap **Save to Gallery** in the photo viewer.
- Before a file leaves your phone it is **encrypted with a new random key** (AES-256-GCM). Only the
  encrypted blob is uploaded to our cloud file storage; the key travels inside the end-to-end encrypted
  message, so **we cannot open the file**. The recipient's phone checks the file's fingerprint (SHA-256),
  decrypts it and saves it in `PingUp/Media/Received`.
- The recipient's phone tells our server when it has downloaded a file. **The encrypted cloud copy is
  deleted once every recipient has downloaded it, or after 14 days at the latest.** Files in "Message
  yourself" are never uploaded.
- Forwarding encrypts and uploads the file again with a fresh key.
- **Delete for everyone** sends an encrypted instruction to the other phones to remove the message and
  their saved copy of the file.
- **Settings → Storage and data** shows how much space PingUp uses and lets you delete single files or
  clear whole folders at any time.

## 4. Call recording — only with notice and consent

- Call recording is **off by default**. In **Settings → Calls** you can choose **Manual** (a Record
  button during a call) or **Auto-record calls**. Either way, nothing is ever recorded secretly.
- The moment a recording starts, the **other person is notified immediately**: both phones show a red
  **"Recording"** label and play a short chime. The other person can tap **Decline**, which stops the
  recording and **deletes it** — or end the call.
- Recordings are saved **only on the recorder's phone**, in `PingUp/Recordings` (never the Gallery,
  never uploaded to us). You can play, rename, share or delete them in **Call recordings**.
- If you record a call, **you** are responsible for having a lawful purpose and for how you use or
  share the recording, including any consent required by law where the other person is.

## 5. Diagnostic logs

PingUp writes a small log on your phone (`PingUp/Logs/pingup-YYYY-MM-DD.log`) containing only errors,
warnings, connection drops and failure codes. Passwords, one-time codes, tokens, email addresses, phone
numbers and message content are **automatically removed** before anything is written. Logs are deleted
after 7 days, never uploaded automatically, and leave your phone only if you tap **Share log file**
(Settings → Help → Diagnostics & error logs). You can clear them at any time.

## 6. Calls

Voice and video calls are connected directly between the two phones where possible and are encrypted
(DTLS-SRTP). When a direct path isn't possible, the encrypted call is relayed through a TURN server; the
relay cannot decode it. Our server passes the connection set-up messages; these are **not yet
end-to-end encrypted**, so the app describes calls as "encrypted" rather than "end-to-end encrypted".

## 7. Sharing

We share personal data only with service providers that run PingUp for us, under contract and only for
that purpose: database hosting (e.g. Neon), file storage (e.g. Cloudinary), email delivery for sign-in
codes, and push notification services. We disclose data when Indian law requires it.

## 8. Retention

- Account data: while your account exists. Deleting your account removes your profile, sessions,
  public keys and contact-match data.
- Messages: on our server only as encrypted ciphertext until delivered — deleted the moment the
  recipient's phone confirms it, at most 30 days. On phones: until you delete them, clear the chat,
  their disappearing timer ends, or PingUp is uninstalled.
- Encrypted media blobs: until downloaded by everyone, at most 14 days (see §3).
- Status updates: 24 hours.
- One-time sign-in codes: a few minutes (only a hash is stored).
- Logs and recordings: only on your phone, as described above.

## 9. Your rights (DPDP Act 2023)

You can: access a summary of your personal data; correct or update it (Settings → profile); erase it
(delete chats, media, recordings, logs in the app, or ask us to delete your account); withdraw consent
(e.g. stop contact sync, turn off recording); nominate another person to exercise these rights; and
raise a grievance. Contact our Grievance Officer: **[name, support email, postal address]**. We reply
within the time the law requires. You may also complain to the Data Protection Board of India.

## 10. Children

PingUp is not for children under 18 without verifiable consent of a parent or guardian, as the DPDP Act
requires. We do not knowingly process children's data for tracking, behavioural monitoring or targeted
advertising.

## 11. Security

End-to-end encryption for messages and media (§2), keys stored in the Android Keystore, TLS for all
traffic, hashed passwords, hashed refresh tokens and sign-in codes, app lock with
fingerprint/PIN, and rate limiting. No system is perfectly secure; we will notify you and the Data
Protection Board of a personal data breach as the law requires.

## 12. Changes

We will update this page and the date above, and tell you in the app about material changes.
