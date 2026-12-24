/** Settings › Storage and data — pure parts (tested): the saved settings, the auto-download rules and the network
 *  usage counters. `dataSettings.ts` / `netUsage.ts` add persistence and the phone's network. */
import { t } from '@/i18n/core';

export type MediaKind = 'photo' | 'audio' | 'video' | 'document';
export type NetworkKind = 'mobile' | 'wifi' | 'roaming';
export type UploadQuality = 'standard' | 'hd' | 'original';
export type DownloadQuality = 'auto' | 'standard' | 'hd' | 'original';

export const MEDIA_KINDS: { key: MediaKind; label: string }[] = [
  { key: 'photo', get label() { return t('storage.kindPhotos'); } },
  { key: 'audio', get label() { return t('storage.kindAudio'); } },
  { key: 'video', get label() { return t('storage.kindVideos'); } },
  { key: 'document', get label() { return t('storage.kindDocuments'); } },
];
export const NETWORKS: { key: NetworkKind; label: string }[] = [
  { key: 'mobile', get label() { return t('storage.netMobile'); } },
  { key: 'wifi', get label() { return t('storage.netWifi'); } },
  { key: 'roaming', get label() { return t('storage.netRoaming'); } },
];
export const UPLOAD_QUALITIES: { value: UploadQuality; label: string; sub: string }[] = [
  { value: 'standard', get label() { return t('storage.qStandard'); }, get sub() { return t('storage.qStandardSub'); } },
  { value: 'hd', get label() { return t('storage.qHd'); }, get sub() { return t('storage.qHdSub'); } },
  { value: 'original', get label() { return t('storage.qOriginal'); }, get sub() { return t('storage.qOriginalSub'); } },
];
/** The photo editor's quality button: Standard → HD → Original → Standard. */
export const nextUploadQuality = (q: UploadQuality): UploadQuality => (q === 'standard' ? 'hd' : q === 'hd' ? 'original' : 'standard');
export const DOWNLOAD_QUALITIES: { value: DownloadQuality; label: string; sub?: string }[] = [
  { value: 'auto', get label() { return t('storage.qAuto'); }, get sub() { return t('storage.qAutoSub'); } },
  { value: 'standard', get label() { return t('storage.qStandard'); } },
  { value: 'hd', get label() { return t('storage.qHd'); } },
  { value: 'original', get label() { return t('storage.qOriginal'); } },
];

export interface DataSettings {
  /** lower call bitrate (video stays on); default on */
  lessDataCalls: boolean;
  uploadQuality: UploadQuality;
  downloadQuality: DownloadQuality;
  autoDownload: Record<NetworkKind, MediaKind[]>;
}

const ALL: MediaKind[] = ['photo', 'audio', 'video', 'document'];
export const DEFAULT_DATA_SETTINGS: DataSettings = {
  lessDataCalls: true,
  uploadQuality: 'standard',
  downloadQuality: 'auto',
  autoDownload: { mobile: [...ALL], wifi: [...ALL], roaming: [] },
};

const kinds = (v: unknown, fallback: MediaKind[]): MediaKind[] =>
  Array.isArray(v) ? ALL.filter((k) => v.includes(k)) : [...fallback];

/** Saved JSON → settings; anything missing or broken falls back to the default. */
export function parseDataSettings(raw: string | null | undefined): DataSettings {
  let o: Record<string, unknown> = {};
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) o = v as Record<string, unknown>;
  } catch { /* default */ }
  const d = DEFAULT_DATA_SETTINGS;
  const ad = (o.autoDownload && typeof o.autoDownload === 'object' ? o.autoDownload : {}) as Record<string, unknown>;
  return {
    lessDataCalls: typeof o.lessDataCalls === 'boolean' ? o.lessDataCalls : d.lessDataCalls,
    uploadQuality: UPLOAD_QUALITIES.some((q) => q.value === o.uploadQuality) ? (o.uploadQuality as UploadQuality) : d.uploadQuality,
    downloadQuality: DOWNLOAD_QUALITIES.some((q) => q.value === o.downloadQuality) ? (o.downloadQuality as DownloadQuality) : d.downloadQuality,
    autoDownload: { mobile: kinds(ad.mobile, d.autoDownload.mobile), wifi: kinds(ad.wifi, d.autoDownload.wifi), roaming: kinds(ad.roaming, d.autoDownload.roaming) },
  };
}

/** A MIME type → its auto-download group (stickers and GIFs count as photos, voice notes as audio). */
export function mediaKindOf(mime: string | undefined): MediaKind {
  const m = (mime ?? '').toLowerCase();
  if (m.startsWith('image/')) return 'photo';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  return 'document';
}

/** "Photos, Audio" · "All media" · "No media" */
export function autoDownloadLabel(list: MediaKind[]): string {
  if (!list.length) return t('storage.noMedia');
  if (list.length === ALL.length) return t('storage.allMedia');
  return MEDIA_KINDS.filter((k) => list.includes(k.key)).map((k) => k.label).join(t('storage.listSep'));
}

/** Which auto-download rule applies: Wi-Fi / Ethernet → Wi-Fi; otherwise roaming when the phone says its mobile
 *  data is on a roaming network; else mobile data. */
export function classifyNetwork(type: string | undefined, roaming: boolean): NetworkKind {
  if (type === 'WIFI' || type === 'ETHERNET') return 'wifi';
  return roaming ? 'roaming' : 'mobile';
}

export function allowsAutoDownload(s: DataSettings, network: NetworkKind, mime: string | undefined): boolean {
  return s.autoDownload[network].includes(mediaKindOf(mime));
}

/* ---------------- auto-download gate (used by the message stores, which can't import the phone APIs) ---------------- */
let gate: (mime: string | undefined) => boolean = () => true;
export function setAutoDownloadGate(fn: (mime: string | undefined) => boolean) { gate = fn; }
/** Should a received file of this type download by itself right now? (else the bubble shows ↓) */
export const autoDownloadAllowed = (mime: string | undefined) => gate(mime);

/* ---------------- call data saver (read by the call engine) ---------------- */
let saver: () => boolean = () => DEFAULT_DATA_SETTINGS.lessDataCalls;
export function setCallDataSaver(fn: () => boolean) { saver = fn; }
export const callDataSaver = () => saver();

/* ---------------- network usage ---------------- */
export type UsageCategory = 'calls' | 'media' | 'messages' | 'status';
export const USAGE_CATEGORIES: { key: UsageCategory; label: string }[] = [
  { key: 'calls', get label() { return t('common.calls'); } },
  { key: 'media', get label() { return t('storage.usageMedia'); } },
  { key: 'messages', get label() { return t('storage.usageMessages'); } },
  { key: 'status', get label() { return t('storage.usageStatus'); } },
];
export interface UsageCell { sent: number; received: number; count: number }
export interface NetUsage {
  since: number;
  byCategory: Record<UsageCategory, UsageCell>;
  /** the same traffic, counted again by the network it went over */
  byNetwork: Record<NetworkKind, UsageCell>;
}
const cell = (): UsageCell => ({ sent: 0, received: 0, count: 0 });
export const emptyUsage = (now: number): NetUsage => ({
  since: now,
  byCategory: { calls: cell(), media: cell(), messages: cell(), status: cell() },
  byNetwork: { mobile: cell(), wifi: cell(), roaming: cell() },
});

const clean = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const cleanCell = (c: unknown): UsageCell => {
  const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
  return { sent: clean(o.sent), received: clean(o.received), count: clean(o.count) };
};
export function parseUsage(raw: string | null | undefined, now: number): NetUsage {
  try {
    const o = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!o || typeof o !== 'object') return emptyUsage(now);
    const bc = (o.byCategory ?? {}) as Record<string, unknown>;
    const bn = (o.byNetwork ?? {}) as Record<string, unknown>;
    return {
      since: clean(o.since) || now,
      byCategory: { calls: cleanCell(bc.calls), media: cleanCell(bc.media), messages: cleanCell(bc.messages), status: cleanCell(bc.status) },
      byNetwork: { mobile: cleanCell(bn.mobile), wifi: cleanCell(bn.wifi), roaming: cleanCell(bn.roaming) },
    };
  } catch {
    return emptyUsage(now);
  }
}

/** Adds one transfer (bytes sent / received) to its category and to the network it used. */
export function addUsage(u: NetUsage, cat: UsageCategory, network: NetworkKind, sent: number, received: number, count = 1): NetUsage {
  const s = clean(sent);
  const r = clean(received);
  if (!s && !r) return u;
  const bump = (c: UsageCell): UsageCell => ({ sent: c.sent + s, received: c.received + r, count: c.count + clean(count) });
  return {
    ...u,
    byCategory: { ...u.byCategory, [cat]: bump(u.byCategory[cat]) },
    byNetwork: { ...u.byNetwork, [network]: bump(u.byNetwork[network]) },
  };
}

export const usageTotal = (u: NetUsage) =>
  Object.values(u.byCategory).reduce((t, c) => ({ sent: t.sent + c.sent, received: t.received + c.received }), { sent: 0, received: 0 });

/** Where usage is reported from (socket, uploads, downloads, calls) — wired up by netUsage.ts. */
let sink: (cat: UsageCategory, sent: number, received: number) => void = () => {};
export function setUsageSink(fn: typeof sink) { sink = fn; }
export const recordUsage = (cat: UsageCategory, sent: number, received: number) => sink(cat, sent, received);

/** Approximate size on the wire of a socket event (its JSON). */
export function payloadBytes(args: unknown[]): number {
  try {
    return JSON.stringify(args).length;
  } catch {
    return 0;
  }
}
/** socket event name → usage category */
export const socketCategory = (event: string): UsageCategory =>
  event.startsWith('call') || event.startsWith('group-call') ? 'calls' : event.startsWith('status') ? 'status' : 'messages';

/* ---------------- free up storage ---------------- */
export interface ChatSpace { chatId: string; bytes: number; count: number }
/** Sums the files on this phone per chat, biggest first (files with no chat are left out). */
export function spaceByChat(rows: { chat_id: string | null; size: number }[]): ChatSpace[] {
  const m = new Map<string, ChatSpace>();
  for (const r of rows) {
    if (!r.chat_id) continue;
    const c = m.get(r.chat_id) ?? { chatId: r.chat_id, bytes: 0, count: 0 };
    c.bytes += clean(r.size);
    c.count += 1;
    m.set(r.chat_id, c);
  }
  return [...m.values()].sort((a, b) => b.bytes - a.bytes);
}

/** Two usage records added together (keeps the older start date). */
export function mergeUsage(a: NetUsage, b: NetUsage): NetUsage {
  const add = (x: UsageCell, y: UsageCell): UsageCell => ({ sent: x.sent + y.sent, received: x.received + y.received, count: x.count + y.count });
  return {
    since: Math.min(a.since, b.since),
    byCategory: { calls: add(a.byCategory.calls, b.byCategory.calls), media: add(a.byCategory.media, b.byCategory.media), messages: add(a.byCategory.messages, b.byCategory.messages), status: add(a.byCategory.status, b.byCategory.status) },
    byNetwork: { mobile: add(a.byNetwork.mobile, b.byNetwork.mobile), wifi: add(a.byNetwork.wifi, b.byNetwork.wifi), roaming: add(a.byNetwork.roaming, b.byNetwork.roaming) },
  };
}
