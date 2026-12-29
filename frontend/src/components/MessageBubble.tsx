import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Linking, PanResponder, Pressable, View, useAnimatedValue } from 'react-native';
import { AlertCircle, Ban, Bookmark, FileText, Image as ImageIcon, Lock, Mic, PhoneOff, Reply, ShieldAlert, Star, Timer, Video } from 'lucide-react-native';
import { nav } from '@/lib/nav';
import type { ChatId, Message, MessageStatus } from '@/data/types';
import { firstName, getPerson, namesVersion, mentionName, renamedPeople, unsavedLive } from '@/data/people';
import { sameBubble } from '@/lib/bubbleMemo';
import { formatTime, useBubbleApp } from '@/store/AppStore';
import { jumboEmojiCount } from '@/lib/chatSettings';
import { animCode } from '@/lib/animatedEmojiList';
import { AnimatedEmoji } from '@/components/AnimatedEmoji';
import { BubbleInkProvider, useBubbleInk, useBubbles } from '@/lib/bubbleTheme';
import { splitMessageText } from '@/lib/chatLinks';
import { nameMentions, parseFormatted, plainPreview, type FmtRun } from '@/lib/textFormat';
import { colors, fonts, memberNameColor, radii } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { ParkScene } from './Illustrations';
import { PollCard } from './PollCard';
import { ContactCard, ContactSheet, LocationCard } from './ShareCards';
import { TickIcon } from './TickIcon';
import { AlbumBody, DocumentCard, ForwardedLabel, PHOTO_PAD, PhotoBody, QuickForward, QuoteThumb, VideoBody, ViewOnceBody, VoiceBody } from './MediaBits';
import { EnterView, PopOnChange } from './Motion';
import { kindLabel } from './screenLogic';
import { LinkPreviewCard, StickerBody, StickerPackCard } from './ChatExtras';
import { PACK_MIME } from '@/lib/stickers';
import { noticeText, senderLine, systemLineText } from '@/lib/messageExtras';
import { linkInText } from '@/lib/linkPreview';
import { t } from '@/i18n';
import { TranslatedBody, VoiceTranscript } from './LanguageBits';

export interface MessageBubbleProps {
  message: Message;
  isGroup?: boolean;
  /** First message in a run from the same sender (shows tail corner, name, avatar) */
  first?: boolean;
  /** an album row passes all its photos */
  onLongPress?: (m: Message, album?: Message[], anchor?: BubbleAnchor) => void;
  onVote?: (chatId: ChatId, messageId: string, optionId: string) => void;
  /** Rendered inside the action sheet — no interaction */
  preview?: boolean;
  /** Play the entry animation (only for messages sent while the screen is open) */
  animateIn?: boolean;
  /** multi-select mode: tap toggles, the row is highlighted */
  selecting?: boolean;
  selected?: boolean;
  /** tap anywhere on the row while selecting */
  onPress?: (m: Message, album?: Message[]) => void;
  /** flash the row for 2 s ("Show in chat", pinned / replied message); a new number flashes again, 0 = none */
  highlight?: number;
  /** albums: which photos are selected (each tile shows its own tick) */
  selectedIds?: readonly string[];
  /** tap my own reaction under the bubble: take it back (same toggle as the reaction bar) */
  onReact?: (m: Message, emoji: string) => void;
  /** tap on the quoted message: jump to it */
  onQuotePress?: (id: string) => void;
  /** the photo / video this message replies to, when it's loaded (shown small in the quote) */
  quoted?: Message;
  /** one-tap forward beside photos, albums and documents (WhatsApp) */
  onQuickForward?: (m: Message, album?: Message[]) => void;
  /** open a photo full screen */
  onOpenMedia?: (m: Message, uri: string) => void;
  /** consecutive photos shown as one album bubble (message = the first of them) */
  album?: Message[];
  /** swipe the bubble to the right to reply to it (WhatsApp) */
  onSwipeReply?: (m: Message) => void;
  /** groups: the sender's label and role ("Teacher · Moderator"), shown after their name */
  senderTag?: string;
}

/** how far (px) a bubble must be dragged to the right to start a reply */
export const SWIPE_REPLY_PX = 64;

const RANK: Record<MessageStatus, number> = { pending: 0, sent: 1, delivered: 2, read: 3 };

const QUOTE_ICON: Partial<Record<Message['kind'], typeof ImageIcon>> = { image: ImageIcon, viewOnce: ImageIcon, video: Video, voice: Mic, document: FileText };

/** how long "Show in chat" / a jump tints the message */
export const FLASH_MS = 2000;

const MONO = 'monospace';
function runStyle(r: FmtRun) {
  return {
    ...(r.bold ? { fontFamily: fonts.bold } : null),
    ...(r.italic ? { fontStyle: 'italic' as const } : null),
    ...(r.strike ? { textDecorationLine: 'line-through' as const } : null),
    ...(r.code || r.mono ? { fontFamily: MONO, backgroundColor: 'rgba(0,0,0,0.18)' } : null),
  };
}

/** *bold* _italic_ ~strike~ ```mono``` `code` ||spoiler|| (tap to reveal), @mentions highlighted, links tappable
 *  (opened in the browser / mail app; no previews are fetched). */
export function RichText({ text, style, onLongPress, numberOfLines }: { text: string; style?: { fontSize: number; lineHeight: number; textAlign?: 'center' }; onLongPress?: () => void; numberOfLines?: number }) {
  const ink = useBubbleInk();
  const [shown, setShown] = useState<readonly number[]>([]);
  const runs = useMemo(() => parseFormatted(text), [text]);
  return (
    <AppText variant="message" style={style} numberOfLines={numberOfLines}>
      {runs.map((r, k) => {
        if (r.spoiler && !shown.includes(r.spoiler)) {
          const veil = ink?.secondary ?? colors.textSecondary;
          return (
            <AppText key={k} variant="message" color={veil} style={[style, { backgroundColor: veil }]} accessibilityRole="button" accessibilityLabel={t('bubble.spoilerA11y')}
              onPress={() => setShown((s) => [...s, r.spoiler!])} onLongPress={onLongPress}>
              {r.text}
            </AppText>
          );
        }
        // nothing inside code is a link or a mention
        if (r.code || r.mono) return <AppText key={k} variant="message" style={[style, runStyle(r)]}>{r.text}</AppText>;
        return <AppText key={k} variant="message" color={r.quote ? ink?.secondary ?? colors.textSecondary : undefined} style={[style, runStyle(r)]}><Linked text={r.text} onLongPress={onLongPress} /></AppText>;
      })}
    </AppText>
  );
}

/** "@username" of someone I know reads "@Their name" (as I saved them), like other chat apps */
const mentionLabel = (tok: string) => { const name = mentionName(tok.slice(1)); return name ? `@${name}` : tok; };

function Linked({ text, onLongPress }: { text: string; onLongPress?: () => void }) {
  const ink = useBubbleInk();
  return (
    <>
      {splitMessageText(text).map((p, i) =>
        p.type === 'mention' ? (
          <AppText key={i} variant="message" color={ink?.accent ?? colors.accentText} style={{ fontFamily: fonts.semibold, backgroundColor: colors.accentTint }}>
            {mentionLabel(p.text)}
          </AppText>
        ) : p.type === 'link' ? (
          <AppText
            key={i}
            variant="message"
            color={ink?.accent ?? colors.accentText}
            style={{ textDecorationLine: 'underline' }}
            accessibilityRole="link"
            onPress={() => { Linking.openURL(p.href).catch(() => {}); }}
            onLongPress={onLongPress}
          >
            {p.text}
          </AppText>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

export function DayDivider({ label }: { label: string }) {
  return (
    <View style={{ alignItems: 'center', marginVertical: 8 }}>
      <View style={{ paddingHorizontal: 12, paddingVertical: 4, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
        <AppText variant="caption" color={colors.textSecondary} style={{ fontFamily: fonts.medium }}>{label}</AppText>
      </View>
    </View>
  );
}

/** Shown only in chats with an active end-to-end encrypted session (tap → security code). */
export function EncryptionNotice({ peerId }: { peerId?: string }) {
  return (
    <View style={{ alignItems: 'center', marginBottom: 6 }}>
      <Pressable
        disabled={!peerId}
        onPress={() => peerId && nav.push({ pathname: '/security/[id]', params: { id: peerId } })}
        accessibilityRole={peerId ? 'button' : undefined}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, maxWidth: 320 }}
      >
        <Lock size={11} color={colors.accentText} />
        <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center', flexShrink: 1 }} color={colors.textSecondary}>
          {peerId ? t('bubble.e2eeNoticeVerify') : t('bubble.e2eeNotice')}
        </AppText>
      </Pressable>
    </View>
  );
}

/** where a long-pressed bubble is on screen (for the floating reaction bar) */
export interface BubbleAnchor { x: number; y: number; width: number; height: number; mine: boolean }

type Handler = 'onLongPress' | 'onVote' | 'onPress' | 'onReact' | 'onQuotePress' | 'onQuickForward' | 'onOpenMedia' | 'onSwipeReply';
const HANDLERS: readonly Handler[] = ['onLongPress', 'onVote', 'onPress', 'onReact', 'onQuotePress', 'onQuickForward', 'onOpenMedia', 'onSwipeReply'];
type AnyFn = (...args: unknown[]) => unknown;

/** A chat bubble that redraws only when its own content changes. Screens pass new handler functions on every
 *  render; the bubble gets one lasting function for each, which always calls the newest. */
export function MessageBubble(props: MessageBubbleProps) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const [lasting] = useState(() =>
    Object.fromEntries(HANDLERS.map((k) => [k, (...args: unknown[]) => (latest.current[k] as AnyFn | undefined)?.(...args)])) as Record<Handler, AnyFn>);
  // a handler that isn't given stays absent (no swipe to reply in a group I left)
  const handlers = Object.fromEntries(HANDLERS.map((k) => [k, props[k] && lasting[k]])) as Pick<MessageBubbleProps, Handler>;
  return <Bubble {...props} {...handlers} names={namesVersion()} />;
}

/** `names` only makes the bubble redraw when someone's name changes. */
const Bubble = memo(BubbleView, sameBubble);

function BubbleView({ message: first0, isGroup, first = true, onLongPress, onVote, preview, animateIn, selecting, selected, onPress, onQuickForward, onOpenMedia, album, highlight = 0, onQuotePress, quoted, onReact, selectedIds, onSwipeReply, senderTag }: MessageBubbleProps & { names: number }) {
  const bubbleRef = useRef<React.ComponentRef<typeof View>>(null);
  const flash = useAnimatedValue(0);
  const [contactOpen, setContactOpen] = useState(false);
  // Settings › Chats › Font size: message text and captions
  // Settings › Appearance › Default chat theme › Chat bubble (sent + received colours)
  const bubbles = useBubbles();
  // base sizes: AppText applies Settings › Chat settings › Font size
  const textSize = { fontSize: 15, lineHeight: 20.5 };
  useEffect(() => {
    if (!highlight) return;
    // in, hold, out: gone after FLASH_MS
    const anim = Animated.sequence([
      Animated.timing(flash, { toValue: 1, duration: 180, useNativeDriver: true }),
      Animated.delay(FLASH_MS - 180 - 380),
      Animated.timing(flash, { toValue: 0, duration: 380, useNativeDriver: true }),
    ]);
    anim.start();
    return () => { anim.stop(); flash.setValue(0); };
  }, [highlight, flash]);
  // swipe to reply: a mostly-horizontal drag to the right moves the row; past SWIPE_REPLY_PX it replies
  const swipeX = useAnimatedValue(0);
  const swipeTarget = useRef<{ m: Message; on?: (m: Message) => void }>({ m: first0 });
  useEffect(() => { swipeTarget.current = { m: first0, on: onSwipeReply }; }, [first0, onSwipeReply]);
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => !!swipeTarget.current.on && g.dx > 12 && Math.abs(g.dy) < Math.abs(g.dx) * 0.5,
    onPanResponderMove: (_, g) => swipeX.setValue(Math.max(0, Math.min(g.dx, SWIPE_REPLY_PX * 1.4))),
    onPanResponderRelease: (_, g) => {
      if (g.dx >= SWIPE_REPLY_PX) swipeTarget.current.on?.(swipeTarget.current.m);
      Animated.spring(swipeX, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(swipeX, { toValue: 0, useNativeDriver: true }).start(),
  })).current;
  // an album shows as its last photo (caption, time) with the least advanced ticks of all of them
  const last = album?.at(-1);
  const m: Message = album && last
    ? { ...last, status: album.reduce<MessageStatus | undefined>((s, x) => (x.status && (!s || RANK[x.status] < RANK[s]) ? x.status : s), undefined) }
    : first0;
  if (m.kind === 'system' && m.notice === 'timer') {
    // "You turned on disappearing messages. New messages will disappear from this chat after 24 hours."
    const actor = m.actorId === 'me' ? t('common.you') : m.actorId ? getPerson(m.actorId).name : '';
    return (
      <View style={{ alignItems: 'center', marginVertical: 4 }}>
        <View accessibilityRole="text" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, maxWidth: 320 }}>
          <Timer size={12} color={colors.textSecondary} />
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center', flexShrink: 1 }} color={colors.textSecondary}>{`${actor} ${m.text ?? ''}`.trim()}</AppText>
        </View>
      </View>
    );
  }
  if (m.kind === 'system' && m.notice) {
    const target = m.noticeFor;
    const Icon = m.notice === 'undecryptable' ? ShieldAlert : m.notice === 'calls_deleted' ? PhoneOff : Lock;
    return (
      <View style={{ alignItems: 'center', marginVertical: 4 }}>
        <Pressable
          disabled={!target || m.notice !== 'security_code_changed'}
          onPress={() => target && nav.push({ pathname: '/security/[id]', params: { id: target } })}
          accessibilityRole="button"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, maxWidth: 320 }}
        >
          <Icon size={12} color={colors.accentText} />
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center' }} color={colors.textSecondary}>{noticeText(m, (id) => getPerson(id).name)}</AppText>
        </Pressable>
      </View>
    );
  }
  if (m.kind === 'system') {
    return (
      <View style={{ alignItems: 'center', marginVertical: 4 }}>
        <View style={{ paddingHorizontal: 12, paddingVertical: 4, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center' }} color={colors.textSecondary}>{systemLineText(m.text ?? '', m.actorId === 'me' ? t('common.you') : m.actorId ? getPerson(m.actorId).name : undefined, renamedPeople())}</AppText>
        </View>
      </View>
    );
  }

  const mine = m.senderId === 'me';
  const sticker = m.kind === 'image' && !!m.sticker && !!m.media && !m.deleted && !m.viewOnce && !album;
  const showGroupMeta = isGroup && !mine;
  // 1–3 emoji on their own: no bubble, like WhatsApp (a reply, forward or sender name keeps it, to stay readable)
  const bare = m.kind === 'text' && !m.deleted && !m.replyTo && !m.forwarded && !(showGroupMeta && first) && jumboEmojiCount(m.text) > 0;
  const bg = sticker || bare ? 'transparent' : mine ? bubbles.sent : bubbles.recv;
  const ink = mine
    ? { text: bubbles.sentText, secondary: bubbles.sentMeta, accent: bubbles.sentAccent }
    : { text: bubbles.recvText, secondary: bubbles.recvMeta, accent: bubbles.recvAccent };
  const sender = senderLine(getPerson(m.senderId).name, !unsavedLive(m.senderId), senderTag);
  // an album shows each photo's reactions on its own tile
  const hasReactions = !album && !!m.reactions?.length;
  const isImage = (m.kind === 'image' || m.kind === 'video') && !m.deleted && !m.viewOnce && !sticker;
  /** photo without caption: time + ticks sit on the photo */
  const metaOnPhoto = isImage && !m.caption;

  const overlayMeta = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {m.starred ? <Star size={11} color="rgba(255,255,255,0.9)" fill="rgba(255,255,255,0.9)" /> : null}
      <AppText style={{ fontSize: 11, fontFamily: fonts.regular }} color="rgba(255,255,255,0.92)">{formatTime(m.createdAt)}</AppText>
      {mine && !m.deleted ? <TickIcon status={m.status} /> : null}
    </View>
  );

  const meta = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 'auto', paddingLeft: 10, marginTop: 2, marginBottom: -2 }}>
      {m.kept ? <Bookmark size={11} color={ink.secondary} fill={ink.secondary} accessibilityLabel={t('bubble.keptInChat')} /> : null}
      {m.starred ? <Star size={11} color={ink.secondary} fill={ink.secondary} /> : null}
      <AppText style={{ fontSize: 11, fontFamily: fonts.regular }} color={ink.secondary}>
        {m.edited ? (
          // earlier versions are kept on this phone: tap "Edited" to see them
          <AppText style={{ fontSize: 11, fontFamily: fonts.regular }} color={ink.secondary}
            onPress={m.editHistory?.length && !preview && !selecting ? () => nav.push({ pathname: '/message-info', params: { chatId: m.chatId, id: m.id } }) : undefined}
            accessibilityRole={m.editHistory?.length ? 'button' : undefined} accessibilityHint={m.editHistory?.length ? t('bubble.editHistoryHint') : undefined}>
            {t('bubble.edited')} ·{' '}
          </AppText>
        ) : null}
        {formatTime(m.createdAt)}
      </AppText>
      {mine && !m.deleted ? <TickIcon status={m.status} /> : null}
    </View>
  );

  let body: React.ReactNode;
  if (m.deleted) {
    body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ban size={14} color={colors.textSecondary} />
        <AppText variant="message" color={colors.textSecondary} style={{ fontStyle: 'italic' }}>{t(mine ? 'bubble.youDeleted' : 'bubble.deleted')}</AppText>
      </View>
    );
  } else if (m.kind === 'video' && !m.viewOnce) {
    body = (
      <View>
        <VideoBody m={m} disabled={preview || selecting} onOpen={(uri) => onOpenMedia?.(m, uri)} onLongPress={longPress} overlay={metaOnPhoto ? overlayMeta : null} />
        {m.caption ? <View style={{ paddingHorizontal: 6, paddingTop: 6 }}><RichText text={m.caption} style={textSize} onLongPress={longPress} /></View> : null}
      </View>
    );
  } else if (sticker) {
    body = <StickerBody m={m} onLongPress={longPress} />;
  } else if ((m.kind === 'image' || m.kind === 'video') && m.viewOnce) {
    body = <ViewOnceBody m={m} disabled={!!preview || !!selecting} onOpen={(uri) => onOpenMedia?.(m, uri)} onLongPress={longPress} />;
  } else if (m.kind === 'image') {
    body = (
      <View>
        {album ? (
          <AlbumBody
            album={album}
            disabled={preview}
            selecting={selecting}
            selectedIds={selectedIds}
            onOpen={(x, uri) => onOpenMedia?.(x, uri)}
            onLongPress={longPress}
            onLongPressTile={(x) => longPressTile(x)}
            onSelectTile={(x, group) => onPress?.(x, group)}
            tileMeta={(x) => (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                {x.starred ? <Star size={10} color="rgba(255,255,255,0.9)" fill="rgba(255,255,255,0.9)" /> : null}
                <AppText style={{ fontSize: 10.5, fontFamily: fonts.regular }} color="rgba(255,255,255,0.92)">{formatTime(x.createdAt)}</AppText>
                {x.senderId === 'me' ? <TickIcon status={x.status} /> : null}
              </View>
            )}
          />
        ) : m.media ? (
          <PhotoBody m={m} disabled={preview || selecting} onOpen={(uri) => onOpenMedia?.(m, uri)} onLongPress={longPress} overlay={metaOnPhoto ? overlayMeta : null} />
        ) : (
          <ParkScene width={240} height={180} />
        )}
        {m.caption ? <View style={{ paddingHorizontal: 6, paddingTop: 6 }}><RichText text={m.caption} style={textSize} onLongPress={longPress} /></View> : null}
      </View>
    );
  } else if (m.kind === 'voice') {
    body = <View><VoiceBody m={m} bubbleColor={bg} meta={meta} onLongPress={longPress} />{preview ? null : <VoiceTranscript m={m} ink={ink.text} />}</View>;
  } else if (m.kind === 'document') {
    body = (
      <View>
        {m.media?.mimeType === PACK_MIME ? <StickerPackCard m={m} onLongPress={longPress} /> : <DocumentCard m={m} onLongPress={longPress} />}
        {m.caption ? <View style={{ paddingTop: 6 }}><RichText text={m.caption} style={textSize} onLongPress={longPress} /></View> : null}
      </View>
    );
  } else if (m.kind === 'viewOnce') {
    body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2, paddingRight: 4 }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderStyle: 'dashed', borderColor: colors.accentText, alignItems: 'center', justifyContent: 'center' }}>
          <AppText style={{ fontFamily: fonts.headingBold, fontSize: 13 }} color={colors.accentText}>1</AppText>
        </View>
        <View>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }}>{t('common.photo')}</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{t('bubble.viewOnceTap')}</AppText>
        </View>
      </View>
    );
  } else if (m.kind === 'poll' && m.poll) {
    body = <PollCard poll={m.poll} bubbleColor={bg} onVote={(opt) => onVote?.(m.chatId, m.id, opt)} onLongPress={longPress} />;
  } else if (m.kind === 'contact' && m.contact) {
    const c = m.contact;
    // while selecting, a tap picks the message instead of opening the card
    body = (
      <View>
        <ContactCard contact={c} onLongPress={longPress} onOpen={() => (selecting ? onPress?.(m) : preview ? undefined : setContactOpen(true))} />
        {contactOpen ? <ContactSheet contact={c} onClose={() => setContactOpen(false)} /> : null}
      </View>
    );
  } else if (m.kind === 'location' && m.location) {
    body = <LocationCard location={m.location} onLongPress={longPress} onPress={selecting ? () => onPress?.(m) : preview ? () => {} : undefined} />;
  } else {
    // 1–3 emoji on their own render large, like a sticker (a sent sticker suggestion, a status reaction)
    const t = m.text ?? '';
    const jumbo = jumboEmojiCount(t);
    const big = jumbo === 1 ? 52 : jumbo === 2 ? 44 : 38;
    const anim = jumbo === 1 && bare ? animCode(t) : null;
    body = anim
      ? <AnimatedEmoji text={t.replace(/\s+/g, '')} code={anim} size={84} fontSize={big} />
      : jumbo
      ? <AppText style={{ fontSize: big, lineHeight: Math.round(big * 1.22) }}>{t.replace(/\s+/g, '')}</AppText>
      : m.linkPreview && linkInText(m.linkPreview.url, t)
        ? (
          <View style={{ flexShrink: 1 }}>
            <LinkPreviewCard preview={m.linkPreview} inBubble onLongPress={longPress} />
            {preview ? <RichText text={t} style={textSize} onLongPress={longPress} /> : <TranslatedBody m={m} ink={ink.text} textStyle={textSize}><RichText text={t} style={textSize} onLongPress={longPress} /></TranslatedBody>}
          </View>
        )
        : preview ? <RichText text={t} style={textSize} onLongPress={longPress} /> : <TranslatedBody m={m} ink={ink.text} textStyle={textSize}><RichText text={t} style={textSize} onLongPress={longPress} /></TranslatedBody>;
  }

  /** long press on one album tile: just that photo (the reaction bar sits on the album) */
  function longPressTile(x: Message) {
    const el = bubbleRef.current;
    if (!el) return onLongPress?.(x);
    el.measureInWindow((bx, by, width, height) => onLongPress?.(x, undefined, { x: bx, y: by, width, height, mine }));
  }

  /** the same selection long-press from anywhere on the bubble: text, photo, album tile, quote */
  function longPress() {
    const target = album ? first0 : m;
    const el = bubbleRef.current;
    if (!el) return onLongPress?.(target, album);
    el.measureInWindow((x, y, width, height) => onLongPress?.(target, album, { x, y, width, height, mine }));
  }

  const QuoteIcon = m.replyTo ? QUOTE_ICON[m.replyTo.kind] : undefined;
  const bubble = (
    <BubbleInkProvider value={ink}>
    <Pressable
      disabled={preview}
      ref={bubbleRef}
      onLongPress={longPress}
      delayLongPress={350}
      style={{
        maxWidth: '82%', backgroundColor: bg, borderRadius: radii.bubble,
        borderTopLeftRadius: !mine && first ? radii.tail : radii.bubble,
        borderTopRightRadius: mine && first ? radii.tail : radii.bubble,
        paddingHorizontal: isImage ? PHOTO_PAD : bare ? 2 : 11, paddingTop: isImage ? PHOTO_PAD : bare ? 0 : m.kind === 'poll' ? 10 : 7, paddingBottom: (metaOnPhoto ? PHOTO_PAD : bare ? 2 : 7) + (hasReactions ? 7 : 0), // room so the reaction badge doesn't cover the time and ticks
      }}
    >
      {showGroupMeta && first ? (
        <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 12.5, marginBottom: 2, paddingHorizontal: isImage ? 6 : 0 }} color={memberNameColor(m.senderId, bg)}>
          {sender.name}{sender.extra ? <AppText style={{ fontSize: 11 }} color={colors.textSecondary}>{` ${sender.extra}`}</AppText> : null}
        </AppText>
      ) : null}
      {m.replyTo && !m.deleted ? (
        <Pressable
          onPress={onQuotePress && !selecting && !preview ? () => onQuotePress(m.replyTo!.id) : undefined}
          onLongPress={longPress}
          delayLongPress={350}
          accessibilityRole={onQuotePress ? 'button' : undefined}
          accessibilityHint={onQuotePress ? t('bubble.quoteHint') : undefined}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderLeftColor: ink.accent, backgroundColor: 'rgba(0,0,0,0.22)', borderRadius: 10, paddingVertical: 6, paddingLeft: 9, paddingRight: 8, marginBottom: 5 }}>
          {/* its own width counts (not flex: 1), so a short reply like "ok" doesn't cut the quote */}
          <View style={{ flexShrink: 1, flexGrow: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText}>
              {m.replyTo.senderId === 'me' ? t('common.you') : getPerson(m.replyTo.senderId).name}
              {m.replyTo.fromTitle ? <AppText style={{ fontSize: 12 }} color={colors.textSecondary}>{` · ${m.replyTo.fromTitle}`}</AppText> : null}

              {m.replyTo.id.startsWith('status-') ? <AppText style={{ fontSize: 12 }} color={colors.textSecondary}>{` · ${t('bubble.status')}`}</AppText> : null}
            </AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {QuoteIcon ? <QuoteIcon size={13} color={ink.secondary} /> : null}
              <AppText numberOfLines={4} style={{ fontSize: 13, flexShrink: 1 }} color={ink.secondary}>{plainPreview(nameMentions(m.replyTo.text))}</AppText>
            </View>
          </View>
          {quoted ? <QuoteThumb m={quoted} /> : null}
        </Pressable>
      ) : null}
      {m.forwarded && !m.deleted ? <ForwardedLabel /> : null}
      {bare ? (
        // the time and ticks in a small dark pill under the emoji, readable on any wallpaper
        <View style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
          {body}
          <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)' }}>{overlayMeta}</View>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {body}
          {metaOnPhoto || (m.kind === 'voice' && !m.deleted) ? null : meta}
        </View>
      )}
      {hasReactions ? (
        <PopOnChange
          trigger={m.reactions!.map((r) => `${r.emoji}${r.count}${r.mine ? '*' : ''}`).join()}
          style={{
            position: 'absolute', bottom: -15, [mine ? 'right' : 'left']: 8,
            flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999,
            backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border,
          }}
        >
          {m.reactions!.map((r) =>
            r.mine && onReact && !preview && !selecting ? (
              <Pressable
                key={r.emoji}
                onPress={() => onReact(m, r.emoji)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('bubble.yourReactionA11y', { emoji: r.emoji })}
                style={({ pressed }) => ({ borderRadius: 999, paddingHorizontal: 2, backgroundColor: pressed ? colors.pressedStrong : colors.pressed })}
              >
                <AppText style={{ fontSize: 13 }}>{r.emoji}</AppText>
              </Pressable>
            ) : (
              <AppText key={r.emoji} style={{ fontSize: 13 }}>{r.emoji}</AppText>
            ),
          )}
          {m.reactions!.reduce((a, r) => a + r.count, 0) > 1 ? (
            <AppText style={{ fontSize: 11, fontFamily: fonts.semibold, marginLeft: 2 }} color={colors.textSecondary}>
              {m.reactions!.reduce((a, r) => a + r.count, 0)}
            </AppText>
          ) : null}
        </PopOnChange>
      ) : null}
    </Pressable>
    </BubbleInkProvider>
  );

  const gapTop = first && !preview ? 8 : 2;
  // left of my bubble, right of theirs; never while selecting (keeps the highlighted row clean)
  const forwardable = !!onQuickForward && !preview && !selecting && !m.deleted && (m.kind === 'image' || m.kind === 'video' || m.kind === 'document') && !m.viewOnce;
  const quick = forwardable ? <QuickForward list={album ?? [m]} onPress={() => onQuickForward!(album ? first0 : m, album)} /> : null;
  const row = (
    <EnterView
      enabled={!!animateIn}
      style={{
        flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', alignItems: 'flex-start', gap: 8,
        // while selecting, the gap above is padding so the whole row (edge to edge) takes the highlight
        marginTop: selecting ? 0 : gapTop, paddingTop: selecting ? gapTop : 0, marginBottom: hasReactions ? 16 : 0,
      }}
    >
      {highlight && !selecting ? (
        <Animated.View pointerEvents="none" style={{ position: 'absolute', left: -12, right: -12, top: -gapTop / 2, bottom: hasReactions ? -14 : -1, backgroundColor: colors.selection, opacity: flash }} />
      ) : null}
      {showGroupMeta ? (first ? <Avatar id={m.senderId} size={30} /> : <View style={{ width: 30 }} />) : null}
      {quick && mine ? quick : null}
      {mine && m.failed && !m.media && !preview && !selecting ? <SendFailed m={m} /> : null}
      {bubble}
      {quick && !mine ? quick : null}
    </EnterView>
  );
  const canSwipe = !!onSwipeReply && !preview && !selecting && !m.deleted;
  if (!selecting) {
    if (!canSwipe) return row;
    return (
      <View {...swipe.panHandlers}>
        <Animated.View
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, top: 0, bottom: 0, justifyContent: 'center', opacity: swipeX.interpolate({ inputRange: [0, SWIPE_REPLY_PX], outputRange: [0, 1], extrapolate: 'clamp' }) }}
        >
          <View style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
            <Reply size={16} color={colors.textSecondary} />
          </View>
        </Animated.View>
        <Animated.View style={{ transform: [{ translateX: swipeX }] }}>{row}</Animated.View>
      </View>
    );
  }
  // selection mode: one tap anywhere on the row toggles it; photos, links and files inside don't open
  const toggle = () => onPress?.(album ? first0 : m, album);
  return (
    <Pressable
      onPress={toggle}
      onLongPress={toggle}
      delayLongPress={350}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: !!selected }}
      accessibilityLabel={`${mine ? t('common.you') : firstName(m.senderId)}: ${m.text || m.caption || (album ? t('bubble.photos', { count: album.length }) : kindLabel(m))}`}
      style={{ marginHorizontal: -12, paddingHorizontal: 12, paddingBottom: 1, backgroundColor: selected ? colors.selection : 'transparent' }}
    >
      {/* an album's tiles stay tappable: each picks just its own photo */}
      <View pointerEvents={album ? 'box-none' : 'none'}>{row}</View>
    </Pressable>
  );
}

/** A text (or poll) message of mine that couldn't be sent: red ⓘ left of the bubble, tap to retry. (Photos and
 *  files show "Upload failed · tap to retry" on the media itself.) */
function SendFailed({ m }: { m: Message }) {
  const { retrySend } = useBubbleApp();
  return (
    <Pressable
      onPress={() => retrySend(m.chatId, m.id)}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel={t('bubble.notSentA11y')}
      style={{ alignSelf: 'center', alignItems: 'center', minWidth: 48, minHeight: 48, justifyContent: 'center' }}
    >
      <AlertCircle size={20} color={colors.danger} strokeWidth={2.4} />
      <AppText style={{ fontSize: 10.5, fontFamily: fonts.medium, marginTop: 2 }} color={colors.danger}>{t('common.retry')}</AppText>
    </Pressable>
  );
}
