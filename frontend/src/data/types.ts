import type { SharedContact, SharedLocation } from '@/lib/shareCards';
/** Domain types shared by mock data, the store and (later) the Socket.io / SQLite layer. Keep these stable — the
 *  real API should return the same shapes. */
export type UserId = string;
export type ChatId = string;
export type MessageId = string;

export interface Person {
  id: UserId;
  name: string;
  username: string;
  about: string;
  gradient: readonly [string, string];
  emoji?: string; // groups/special avatars use an emoji instead of initials
  initials?: string;
  online?: boolean;
  /** epoch ms (live mode, from presence events) */
  lastSeenAt?: number;
  /** the name they chose on Vaanio, when `name` is how I saved them in my phonebook */
  profileName?: string;
  /** profile photo (null/undefined → gradient + initials) */
  avatarUrl?: string | null;
}

/** Offline queue → server ack → device ack → opened */
export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read';
/** call: a call shown in the chat (derived from the call log, never stored or sent) */
export type MessageKind = 'text' | 'image' | 'video' | 'voice' | 'document' | 'viewOnce' | 'poll' | 'contact' | 'location' | 'system' | 'call';

export interface Reaction {
  emoji: string;
  count: number;
  mine?: boolean;
  /** who reacted ('me' for the current user) — live mode, lets server events update counts exactly */
  userIds?: UserId[];
}

export interface PollOption {
  id: string;
  text: string;
  votes: number;
  voters: UserId[];
}
export interface Poll {
  question: string;
  options: PollOption[];
  /** single-answer polls: my pick (multi-answer polls: the options whose voters include 'me') */
  myVote?: string;
  /** "Allow multiple answers" */
  multi?: boolean;
}

export interface QuotedMessage {
  id: MessageId;
  senderId: UserId;
  text: string;
  kind: MessageKind;
  /** "Reply privately": the group the quoted message came from */
  fromChatId?: ChatId;
  fromTitle?: string;
}

export interface Message {
  id: MessageId;
  chatId: ChatId;
  senderId: UserId; // 'me' for the current user
  kind: MessageKind;
  text?: string;
  caption?: string;
  durationSec?: number;
  poll?: Poll;
  /** kind 'contact': a phone-book card */
  contact?: SharedContact;
  /** kind 'location': a one-time pin */
  location?: SharedLocation;
  replyTo?: QuotedMessage;
  reactions?: Reaction[];
  createdAt: number; // epoch ms
  /** disappearing messages: epoch ms after which it's hidden and deleted from this phone (unset = never) */
  expiresAt?: number;
  status?: MessageStatus; // only for my messages
  starred?: boolean;
  edited?: boolean;
  /** edits: when the current text was written, and the versions before it (oldest first, this phone only) */
  editedAt?: number;
  editHistory?: { text: string; at: number }[];
  /** "Keep in chat": doesn't disappear while kept; `expiresAt` is restored when un-kept */
  kept?: { by: UserId; at: number; expiresAt: number };
  /** an admin's @everyone (only honoured from admins) */
  everyone?: boolean;
  deleted?: boolean;
  /** Render a "Today"/"Yesterday" divider before this message */
  dayLabel?: string;
  /** Created on this device during the session (vs. seeded history) */
  local?: boolean;
  /** Photo / voice note file. `localUri` = on this phone (shown while uploading); `url` = uploaded */
  media?: MessageMedia;
  /** Came from the Vaanio API (real timestamps) */
  server?: boolean;
  /** shows a subtle "Forwarded" label above the bubble */
  forwarded?: boolean;
  /** photo that can be opened once (by the receiver), then is gone from their phone */
  viewOnce?: boolean;
  /** view once: the receiver has opened it */
  opened?: boolean;
  /** kind 'call': the call this row stands for */
  call?: import('@/lib/callEvents').CallEvent;
  /** Idempotency key sent with message:send; matches the optimistic bubble to the server's copy */
  clientId?: string;
  /** System messages: who did it ("Aditya added Priya") — the text is the rest of the sentence */
  actorId?: UserId;
  /** E2EE groups: who has received / read it (my messages) — the ticks move once everyone has */
  receipts?: { delivered: UserId[]; read: UserId[] };
  /** my messages: when the ticks moved on this phone (Message info) */
  statusAt?: { sent?: number; delivered?: number; read?: number };
  /** my media message couldn't be encrypted/uploaded — the bubble shows Retry (the local copy is kept) */
  failed?: boolean;
  /** my photo still has to be resized (which also cuts out its location) before it may be sent */
  prepare?: 'standard' | 'hd' | 'original';
  /** a security notice in the thread ("Your security code with … changed") — tap to verify */
  notice?: 'security_code_changed' | 'undecryptable' | 'timer' | 'calls_deleted';
  /** the person a notice is about (opens their security code) */
  noticeFor?: UserId;
  /** voice note: its on-device transcript (this phone only, kept with the message) */
  transcript?: { text: string; lang: string; at: number };
  /** a link's card, made on the sender's phone (travels inside the encryption) */
  linkPreview?: LinkPreview;
  /** kind 'image' shown as a sticker (no bubble); `pack` names the pack it came from */
  sticker?: { pack?: string };
  /** my copy of a broadcast: which list it went out to */
  broadcastId?: string;
}

export interface LinkPreview {
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  /** small JPEG thumbnail (data: URI) */
  image?: string;
}

export interface Chat {
  id: ChatId;
  type: 'direct' | 'group';
  /** "Message yourself" — notes to self (avatarId 'me', no calls / presence / receipts) */
  isSelf?: boolean;
  /** For direct chats this is the other person's id; for groups the group "person" id */
  avatarId: UserId;
  title: string;
  memberIds: UserId[];
  adminIds?: UserId[];
  /** group moderators: remove members, delete messages for everyone, answer join requests */
  moderatorIds?: UserId[];
  description?: string;
  createdBy?: UserId;
  createdOn?: string;
  inviteLink?: string;
  /** group: only admins can send messages (enforced on every phone, since the server can't read them) */
  adminOnlyMessages?: boolean;
  /** Group permissions (WhatsApp): true = only admins may … */
  adminOnlyEdit?: boolean;
  adminOnlyAdd?: boolean;
  adminOnlyInvite?: boolean;
  /** people joining by invite wait for an admin */
  approvalRequired?: boolean;
  /** group slow mode: seconds non-admins wait between messages (0 / unset = off) */
  slowModeSeconds?: number;
  /** false = created without a name (title shows the members) — "Name this group" */
  named?: boolean;
  /** disappearing-messages timer in seconds, 1-to-1 and groups (0 / unset = off) */
  disappearingSeconds?: number;
  /** group: member labels ("Teacher"), by member id */
  memberTags?: Record<UserId, string>;
  /** group: when each member joined (ms); later joiners never get older messages */
  memberJoinedAt?: Record<UserId, number>;
  /** group: people waiting for admin approval (admins only) */
  joinRequests?: { id: UserId; at: number }[];
  /** group: when it was created (ms) */
  createdAtMs?: number;
  pinned?: boolean;
  muted?: boolean;
  /** while muted: when the mute ends (epoch ms), or null for "Always" (see lib/muteUntil.ts) */
  mutedUntil?: number | null;
  archived?: boolean;
  /** "Mark as unread" with no actual unread messages — shows a dot badge */
  markedUnread?: boolean;
  /** In the Favorites filter */
  favorite?: boolean;
  /** I exited this group (read-only, can be deleted) */
  left?: boolean;
  unread: number;
  /** Fallback preview used until the chat has messages loaded */
  preview: string;
  previewKind?: 'text' | 'photo' | 'voice';
  previewFromMe?: boolean;
  previewStatus?: MessageStatus;
  previewSender?: string;
  time: string;
  typing?: boolean;
  /** who is typing (groups show their name) */
  typingUserId?: UserId;
  /** epoch ms of the latest activity created on this device — used to bubble chats to the top */
  lastActivity?: number;
  /** the newest reaction here, shown in the chat list while it's newer than the last message (like WhatsApp) */
  lastReaction?: { by: UserId; emoji: string; msgId: MessageId; at: number };
  /** live: messages in this chat are end-to-end encrypted on this phone (drives the lock labels) */
  e2ee?: boolean;
  /** false = a message request (a stranger started it); see lib/messageRequests.ts */
  accepted?: boolean;
  /** group in a community ("Part of …"); announcement = that community's announcement group */
  communityId?: string;
  communityName?: string;
  announcement?: boolean;
}

export type CallDirection = 'incoming' | 'outgoing' | 'missed';
export interface CallLog {
  id: string;
  personId: UserId;
  chatId?: ChatId;
  direction: CallDirection;
  media: 'voice' | 'video';
  when: string;
  count?: number;
  /** live: when it started (ms), how long it lasted, who rang whom and how it ended */
  at?: number;
  durationSec?: number;
  outgoing?: boolean;
  state?: string;
  isGroup?: boolean;
  /** Silence unknown callers: it didn't ring here */
  silenced?: boolean;
  /** group calls: everyone else in it */
  participants?: UserId[];
}

export interface StatusUpdate {
  id: string;
  personId: UserId;
  time: string;
  segments: number;
  viewed: boolean;
  caption: string;
  place?: string;
  scene: 'marine-drive' | 'park' | 'text';
  /** live: the real updates, oldest first (the viewer steps through them) */
  items?: StatusItem[];
}

/** One 24-hour update (live mode). */
export interface StatusItem {
  id: string;
  kind: 'text' | 'image' | 'video' | 'voice';
  text?: string;
  caption?: string;
  mediaUrl?: string;
  /** video and voice statuses: length in seconds */
  durationSec?: number;
  /** text and voice statuses: background colour */
  background?: string;
  /** text statuses: typeface key (lib/statusStyle.ts) */
  font?: string;
  /** text statuses: gradient + alignment (checked by cleanStatusStyle) */
  style?: { gradient?: [string, string]; align?: 'center' | 'left' | 'right' };
  /** my own statuses: the phone's post id (matches the archive) */
  clientId?: string;
  /** a song that plays with the status */
  music?: { url: string; title: string; artist?: string; startSec: number; durationSec: number };
  /** video statuses: stickers / text / drawing drawn over the video (PNG) */
  overlayUrl?: string;
  /** the owner lets viewers share it */
  allowShare?: boolean;
  /** posted to close friends only */
  closeFriends?: boolean;
  /** my own statuses: who I mentioned */
  mentions?: UserId[];
  /** someone else's status that mentions me */
  mentionedMe?: boolean;
  at: number;
  viewed: boolean;
  myReaction?: string;
}

/** One of my own updates, with its counts (live mode). */
export interface MyStatusItem extends Omit<StatusItem, 'viewed' | 'myReaction'> {
  viewCount: number;
  reactionCount: number;
}

export interface StatusViewer {
  personId: UserId;
  time: string;
  reaction?: string;
}

export type PrivacyLevel = 'everyone' | 'contacts' | 'nobody';
export type PrivacyKey = 'lastSeen' | 'photo' | 'about' | 'status';

export interface ActiveCall {
  personId: UserId;
  media: 'voice' | 'video' | 'group';
  startedAt: number;
  /** live: the server's call id */
  callId?: string;
  /** I placed this call (my phone sends the WebRTC offer) */
  outgoing?: boolean;
  /** live 1-to-1: calling (invite sent) → ringing (their phone is ringing) → connected */
  phase?: 'calling' | 'ringing' | 'connected';
  /** I'm calling someone who is already on another call (their call-waiting rings) */
  peerOnCall?: boolean;
  /** consented recording in progress — who's recording (always shown to both sides) */
  recording?: { by: 'me' | 'peer'; mode: 'manual' | 'auto'; startedAt: number };
  /** someone is sharing their screen */
  screenShare?: 'me' | 'peer';
  /** live link quality from WebRTC stats */
  quality?: 'good' | 'fair' | 'poor';
  /** low data / audio-only mode on this phone */
  lowData?: boolean;
  /** the other side paused video (low data mode / camera off) */
  peerVideoPaused?: boolean;
  /** why the last recording ended — "declined" means the other person said no (the partial file is discarded) */
  recordingEnded?: 'stopped' | 'declined';
  /** call waiting: I put this call on hold / the other person did */
  heldByMe?: boolean;
  heldByPeer?: boolean;
}

/** Live: someone is calling me right now. */
export interface IncomingCall {
  callId: string;
  personId: UserId;
  chatId: ChatId;
  media: 'voice' | 'video';
  /** decline token: Decline on the call notification works while the app is in the background */
  dt?: string;
  /** it rang while I was already on a call (the call-waiting sheet, not the ringing screen) */
  waiting?: boolean;
}

/** In-app notification banner (status reactions, incoming calls, …). */
export interface Banner {
  id: string;
  personId: UserId;
  title: string;
  body: string;
  /** Route to open when tapped — always an internal path built by the app, never user input */
  href?: string;
  /** The chat it's about (a new message): a locked chat's banner hides who and what (lib/chatLockCore) */
  chatId?: ChatId;
}

export interface MessageMedia {
  url?: string;
  localUri?: string;
  mimeType: string;
  size?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  key?: string;
  /** documents: the original file name */
  fileName?: string;
  /** the cloud copy was cleaned up after everyone downloaded it — only a saved copy can be shown */
  expired?: boolean;
  /** E2EE: the blob in storage is encrypted; these open it (kept only on the phones in the chat) */
  enc?: { key: string; iv: string; sha256: string; parts?: { url: string; storageKey?: string }[] };
  /** video: a tiny first-frame JPEG (data: URI) that travels inside the encrypted message */
  thumb?: string;
  /** video sent as a GIF: no sound, loops */
  gif?: boolean;
}
