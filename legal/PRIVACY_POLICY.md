# PingUp Privacy Policy

**Effective date:** {{EFFECTIVE_DATE}} · **Version:** {{TERMS_VERSION}}

> DRAFT — to be reviewed by a qualified Indian lawyer before launch. Every statement below describes
> how the current PingUp code behaves; if the code changes, update this policy and the Data safety form
> (PLAY_STORE_DATA_SAFETY_GUIDE.md) together.

This policy explains what personal data PingUp collects, why, where it is kept, for how long, and the rights you have. PingUp is provided by **{{COMPANY_NAME}}** ("PingUp", "we", "us"), {{COMPANY_ADDRESS}}. For the purposes of India's **Digital Personal Data Protection Act, 2023** ("DPDP Act") we are the **Data Fiduciary** for the data described here, and you are the **Data Principal**.

## 1. The short version

- Your **messages, photos, voice notes, documents, polls and reactions are end-to-end encrypted**. We cannot read them, and we delete our encrypted copy as soon as it is delivered.
- **Your chat history lives only on your phone.** We do not keep a copy and do not offer cloud backups.
- Your **address book never leaves your phone in readable form.** Phone numbers are hashed on your phone, and hashes that don't match a PingUp user are not stored.
- We **do not sell** your data, show ads, or use your data for advertising, profiling or tracking.
- You can **delete your account** at any time in the app (Settings › Account › Delete my account) or on the web at {{PUBLIC_BASE_URL}}/account/delete.

## 2. What we collect and why

| Data | Why we need it | Where it is kept and for how long |
|---|---|---|
| **Email address** | Your sign-in identity; one-time sign-in, password-reset and account-deletion codes; important account notices | Our server, while your account exists |
| **Name, username, profile photo, About** | Your profile, shown to people you chat with (photo and About follow your privacy settings) | Our server; photos in our file storage; while your account exists. Past About texts are kept until you delete them |
| **Mobile number** | Lets people who already have your number find you. We never send SMS codes to it | Our server, together with a one-way hash used for matching; while your account exists |
| **Password** | Signing in | Only as a salted Argon2id hash — we never store or see the password itself |
| **Google account details** (only if you choose "Continue with Google") | Signing in. Google gives us your Google account id, email, name and profile picture link | Our server, while your account exists |
| **Contacts** (only if you allow it) | Finding friends already on PingUp | Numbers are hashed (SHA-256) **on your phone**; only hashes are sent; hashes that don't match are **not stored or logged**. Names, emails and photos in your address book never leave your phone |
| **Messages and attachments** | Delivering them to the people you choose | **End-to-end encrypted** (section 3). We hold unreadable ciphertext only until it is delivered — at most 30 days for messages, 14 days for files |
| **Status updates** | Showing them to the audience you pick for 24 hours | Our server and file storage. Encrypted in transit but **not end-to-end encrypted**. Deleted after 24 hours |
| **Chat and group information** | Routing messages and showing your chat list: who is in which chat or group, group name, photo and description, admin roles, when a chat last had activity, and your chat settings (pinned, muted, archived, disappearing timer) | Our server, while the chat or group exists |
| **Public encryption keys** | Letting others start an encrypted chat with you | Our server. These are **public** keys; your **private** keys never leave your phone |
| **Call records** | Your call history: who called whom, when, how long, voice or video | Our server, until you clear call history or delete your account |
| **Device and session records** | Keeping you signed in and letting you sign devices out: device name, platform, a hashed sign-in token, and a notification token | Our server. Revoked sessions are deleted after 30 days; expired ones automatically |
| **Consent records** | Proving what you agreed to (DPDP Act s.6(10)): the version of these terms you accepted, when, and your age confirmation | Our server, while your account exists |
| **Abuse reports** | Handling complaints (section 8): the category, your optional description, and any messages **you chose to attach** | Our server; deleted 180 days after the report is closed |
| **Technical data** | Security and abuse prevention: your IP address is used in memory for rate limiting; our hosting provider keeps standard server access logs | Not stored by PingUp; hosting logs per the provider's retention (see section 6) |
| **Diagnostic logs** | Fixing problems | **Only on your phone** (section 5) |

We do not collect your location, contacts' names, browsing history, installed apps, advertising ID, financial information or health information.

**Legal basis.** We process your personal data on the basis of your **consent** (DPDP Act s.6), which you give when you create your account and when you allow optional features such as contact access, and for certain **legitimate uses** permitted by s.7 — for example, to comply with a law or a court order.

## 3. End-to-end encryption

- Personal and group messages — text, photos, videos, voice notes, documents, polls, reactions, edits, "delete for everyone" and receipts — are encrypted on the sender's phone with the Signal Protocol (X3DH key agreement and the Double Ratchet; Sender Keys for groups) and can only be decrypted on the recipients' phones. **We cannot read them, and neither can our hosting or storage providers.**
- **Private keys are created on your phone and never leave it.** They are kept in the Android Keystore, or sealed with a key held there.
- **Store and forward.** If a recipient is offline we keep the encrypted message in a queue. The moment their phone confirms it has decrypted and saved the message, **we delete our copy**. Anything undelivered is deleted after **30 days**.
- **Files** are encrypted on your phone with a fresh random key (AES-256-GCM) before upload. The key travels inside the encrypted message, so we cannot open the file. The encrypted copy is deleted once every recipient has downloaded it, or after **14 days** at the latest.
- **Security codes.** Each chat has a 60-digit security code (also a QR code) under Contact info › Encryption. If it matches on both phones, no one is intercepting your chat.
- **What is not end-to-end encrypted:** your profile, status updates, call history, and the information our server needs to route messages (who you chat with, group membership and when messages are sent). Notes you send to yourself in "Message yourself" never reach our server at all.
- **Calls** are encrypted between the two phones (DTLS-SRTP). If a direct connection isn't possible the encrypted call passes through a relay server that cannot decode it. The call set-up messages that pass through our server are not yet end-to-end encrypted.

## 4. Data on your phone

- **Chat history** is stored only in PingUp's private database on your phone. If you uninstall PingUp, clear its data or move to a new phone, **your past messages cannot be recovered** — we have no copy.
- **Media** you send or receive is saved in PingUp's private folder (`PingUp/Media`), which your Gallery and other apps cannot see. A photo goes to your Gallery only when you tap **Save to Gallery**.
- **Call recordings** (off by default) are saved only on the recorder's phone in `PingUp/Recordings` and are never uploaded. The other person is told immediately when a recording starts and can decline it. If you record a call you are responsible for having a lawful reason and for any consent the law requires.
- **App lock PIN** is stored only on your phone.
- **Settings › Storage and data** shows what PingUp keeps on your phone and lets you delete it.

## 5. Diagnostic logs

PingUp writes a small log on your phone (`PingUp/Logs`) containing only errors, warnings and failure codes. Passwords, codes, tokens, email addresses, phone numbers and message content are removed before anything is written. Logs are deleted after 7 days, are **never uploaded automatically**, and leave your phone only if you tap **Share log file** (Settings › Help › Diagnostics & error logs).

Our server keeps operational logs that identify accounts only by their random internal id (never your name, email, number, message content, codes or keys). These record security events — sign-ins, failed sign-ins and lockouts, password resets, device sign-outs, account deletions and abuse reports — and are kept for up to 180 days.

## 6. Who we share data with

We do **not** sell or rent personal data. We share it only with service providers ("Data Processors") who run PingUp for us, under contract and only for that purpose:

| Provider | What they do | What they can see |
|---|---|---|
| Database hosting (Neon) | Stores our database | The server-side data in section 2 — never message content |
| File storage (Cloudinary) | Stores profile photos, status media and encrypted chat files | Profile and status media; chat files only as unreadable encrypted blobs |
| Email delivery (Google Gmail SMTP) | Sends sign-in, reset and deletion codes | Your email address and the code |
| Google Sign-In | Verifies "Continue with Google" | Whatever you share with Google when you sign in |
| Application hosting provider | Runs our servers | Network traffic metadata such as IP addresses in access logs |
| Push notification service (when enabled) | Wakes your phone for new messages and calls | Your device's notification token; no message content |

Some providers may store data outside India. The DPDP Act permits this except to countries the Government of India restricts; we will not transfer data to such countries.

We disclose data to Government agencies or courts **only when Indian law requires it** and the request is lawful. Because messages are end-to-end encrypted, we **cannot** provide message content — only the limited server-side data described in section 2 that still exists at the time of the request.

## 7. How long we keep data

| Data | Kept until |
|---|---|
| Account, profile, consent records | You delete your account |
| Encrypted messages in the delivery queue | Delivered, or 30 days |
| Encrypted chat files | Downloaded by everyone, or 14 days |
| Status updates | 24 hours |
| One-time codes | A few minutes (only a keyed hash is stored; deleted a day after expiry) |
| Signed-out device sessions | 30 days |
| Closed abuse reports | 180 days after closing |
| Server security logs | Up to 180 days |
| Chats, media, recordings and logs on your phone | You delete them or uninstall PingUp |

## 8. Your rights

Under the DPDP Act you have the right to:

- **Access** a summary of your personal data and how it is processed — your profile, settings, blocked list and linked devices are all visible in the app; for a full summary, write to the Grievance Officer.
- **Correct and update** your data — edit your name, photo, About and privacy settings in the app (Settings › profile).
- **Erase** your data — delete chats, media, recordings and logs in the app, or **delete your account** (Settings › Account › Delete my account, or {{PUBLIC_BASE_URL}}/account/delete). Deletion is immediate; section 9 explains exactly what is removed.
- **Withdraw consent** at any time — turn off contact access in Android settings, stop using optional features, or delete your account. Withdrawal does not affect processing that already happened.
- **Nominate** another person to exercise these rights if you die or become incapacitated — write to the Grievance Officer with the nominee's name and contact details.
- **Grievance redressal** — contact our Grievance Officer (section 11). If you are not satisfied with our response you may complain to the **Data Protection Board of India**.

We will not ask you for more information than we need to verify your request.

## 9. Account deletion

When you delete your account we immediately and permanently delete: your profile (name, username, email, mobile number and its hash, photo, About history), password hash and Google link, every signed-in device and notification token, your public encryption keys, encrypted messages and files waiting for delivery, your status updates and their media, your call history, blocked list, settings and consent records. If you were the last admin of a group, the longest-standing member becomes admin.

We cannot delete messages that were already delivered to other people's phones — they are stored only on those phones. Abuse reports that involve your account are kept without your profile for the period in section 7, because the law requires us to preserve them. Full details: ACCOUNT_DELETION.md / {{PUBLIC_BASE_URL}}/legal/account-deletion.

## 10. Children

PingUp is only for people aged **{{MIN_AGE}} or older**. You must confirm your age when you sign up. We do not knowingly process the personal data of children (under 18, as defined by the DPDP Act), and we do not track, monitor the behaviour of, or target advertising at children. If you believe a child is using PingUp, tell the Grievance Officer and we will delete the account.

## 11. Grievance Officer

In line with the DPDP Act, the Information Technology Act, 2000 and the Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021:

- **Name:** {{GRIEVANCE_OFFICER_NAME}}
- **Designation:** {{GRIEVANCE_OFFICER_DESIGNATION}}
- **Email:** {{GRIEVANCE_EMAIL}}
- **Phone:** {{GRIEVANCE_PHONE}} ({{GRIEVANCE_HOURS}})
- **Address:** {{COMPANY_NAME}}, {{COMPANY_ADDRESS}}

We **acknowledge complaints within 24 hours** and aim to **resolve them within 15 days**. You can also report a person, message or group directly in the app; each report gets a reference number you can quote.

## 12. Security

End-to-end encryption for messages and files, private keys in the Android Keystore, TLS for all network traffic, Argon2id password hashing, hashed sign-in tokens and one-time codes, an optional app lock, and rate limiting against abuse. No system is perfectly secure. If a personal data breach affects you, we will inform you and the Data Protection Board of India, and report to CERT-In, as the law requires.

## 13. Changes

When we change this policy we will update the effective date and version above. If the change is material, the app will ask you to review and accept the new version before you continue.

## 14. Contact

Questions: {{SUPPORT_EMAIL}}. Complaints: the Grievance Officer in section 11.
