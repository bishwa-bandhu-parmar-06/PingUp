import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, View, useAnimatedValue } from 'react-native';
import { Ban, Image as ImageIcon, Lock, ShieldAlert, Star, Timer } from 'lucide-react-native';
import { nav } from '@/lib/nav';
import type { ChatId, Message, MessageStatus } from '@/data/types';
import { firstName, getPerson } from '@/data/people';
import { formatTime } from '@/store/AppStore';
import { jumboEmojiCount } from '@/lib/chatSettings';
import { BubbleInkProvider, useBubbles } from '@/lib/bubbleTheme';
import { colors, fonts, memberColors, radii } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { ParkScene } from './Illustrations';
import { PollCard } from './PollCard';
import { TickIcon } from './TickIcon';
import { AlbumBody, DocumentCard, ForwardedLabel, PHOTO_PAD, PhotoBody, QuickForward, VideoBody, ViewOnceBody, VoiceBody } from './MediaBits';
import { EnterView, PopOnChange } from './Motion';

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
  /** one-tap forward beside photos, albums and documents (WhatsApp) */
  onQuickForward?: (m: Message, album?: Message[]) => void;
  /** open a photo full screen */
  onOpenMedia?: (m: Message, uri: string) => void;
  /** consecutive photos shown as one album bubble (message = the first of them) */
  album?: Message[];
}

const RANK: Record<MessageStatus, number> = { pending: 0, sent: 1, delivered: 2, read: 3 };

const nameColor = (id: string) => memberColors[Math.abs([...id].reduce((a, c) => a + c.charCodeAt(0), 0)) % memberColors.length];

/** how long "Show in chat" / a jump tints the message */
export const FLASH_MS = 2000;

/** Splits text on @mentions and highlights them. */
function RichText({ text, style }: { text: string; style?: { fontSize: number; lineHeight: number } }) {
  const parts = text.split(/(@[A-Za-z][A-Za-z0-9._]{0,23})/g);
  return (
    <AppText variant="message" style={style}>
      {parts.map((p, i) =>
        p.startsWith('@') ? (
          <AppText key={i} variant="message" color={colors.accentText} style={{ fontFamily: fonts.semibold, backgroundColor: 'rgba(224,87,127,0.13)' }}>
            {p}
          </AppText>
        ) : (
          p
        ),
      )}
    </AppText>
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
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radii.chip, backgroundColor: '#1A1410', borderWidth: 1, borderColor: '#3A2A1A', maxWidth: 320 }}
      >
        <Lock size={11} color="#E8C98A" />
        <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center' }} color="#E8C98A">
          Messages are end-to-end encrypted. No one outside this chat, not even PingUp, can read them.{peerId ? ' Tap to verify.' : ''}
        </AppText>
      </Pressable>
    </View>
  );
}

/** where a long-pressed bubble is on screen (for the floating reaction bar) */
export interface BubbleAnchor { x: number; y: number; width: number; height: number; mine: boolean }

export function MessageBubble({ message: first0, isGroup, first = true, onLongPress, onVote, preview, animateIn, selecting, selected, onPress, onQuickForward, onOpenMedia, album, highlight = 0, onQuotePress, onReact, selectedIds }: MessageBubbleProps) {
  const bubbleRef = useRef<React.ComponentRef<typeof View>>(null);
  const flash = useAnimatedValue(0);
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
  // an album shows as its last photo (caption, time) with the least advanced ticks of all of them
  const last = album?.at(-1);
  const m: Message = album && last
    ? { ...last, status: album.reduce<MessageStatus | undefined>((s, x) => (x.status && (!s || RANK[x.status] < RANK[s]) ? x.status : s), undefined) }
    : first0;
  if (m.kind === 'system' && m.notice === 'timer') {
    // "You turned on disappearing messages. New messages will disappear from this chat after 24 hours."
    const actor = m.actorId === 'me' ? 'You' : m.actorId ? getPerson(m.actorId).name : '';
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
    const Icon = m.notice === 'undecryptable' ? ShieldAlert : Lock;
    return (
      <View style={{ alignItems: 'center', marginVertical: 4 }}>
        <Pressable
          disabled={!target || m.notice !== 'security_code_changed'}
          onPress={() => target && nav.push({ pathname: '/security/[id]', params: { id: target } })}
          accessibilityRole="button"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radii.chip, backgroundColor: '#1A1410', borderWidth: 1, borderColor: '#3A2A1A', maxWidth: 320 }}
        >
          <Icon size={12} color="#E8C98A" />
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center' }} color="#E8C98A">{m.text}</AppText>
        </Pressable>
      </View>
    );
  }
  if (m.kind === 'system') {
    return (
      <View style={{ alignItems: 'center', marginVertical: 4 }}>
        <View style={{ paddingHorizontal: 12, paddingVertical: 4, borderRadius: radii.chip, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <AppText style={{ fontSize: 11.5, fontFamily: fonts.medium, textAlign: 'center' }} color={colors.textSecondary}>{m.text}</AppText>
        </View>
      </View>
    );
  }

  const mine = m.senderId === 'me';
  const bg = mine ? bubbles.sent : bubbles.recv;
  const ink = mine
    ? { text: bubbles.sentText, secondary: bubbles.sentMeta, accent: bubbles.sentAccent }
    : { text: bubbles.recvText, secondary: bubbles.recvMeta, accent: bubbles.recvAccent };
  const showGroupMeta = isGroup && !mine;
  // an album shows each photo's reactions on its own tile
  const hasReactions = !album && !!m.reactions?.length;
  const isImage = (m.kind === 'image' || m.kind === 'video') && !m.deleted && !m.viewOnce;
  /** photo without caption: time + ticks sit on the photo */
  const metaOnPhoto = isImage && !m.caption;

  const overlayMeta = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {m.starred ? <Star size={11} color="rgba(255,255,255,0.9)" fill="rgba(255,255,255,0.9)" /> : null}
      <AppText style={{ fontSize: 11, fontFamily: fonts.regular }} color="rgba(255,255,255,0.92)">{formatTime(m.createdAt)}</AppText>
      {mine ? <TickIcon status={m.status} /> : null}
    </View>
  );

  const meta = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 'auto', paddingLeft: 10, marginTop: 2, marginBottom: -2 }}>
      {m.starred ? <Star size={11} color={ink.secondary} fill={ink.secondary} /> : null}
      <AppText style={{ fontSize: 11, fontFamily: fonts.regular }} color={ink.secondary}>
        {m.edited ? 'Edited · ' : ''}{formatTime(m.createdAt)}
      </AppText>
      {mine ? <TickIcon status={m.status} /> : null}
    </View>
  );

  let body: React.ReactNode;
  if (m.deleted) {
    body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ban size={14} color={colors.textSecondary} />
        <AppText variant="message" color={colors.textSecondary} style={{ fontStyle: 'italic' }}>This message was deleted</AppText>
      </View>
    );
  } else if (m.kind === 'video' && !m.viewOnce) {
    body = (
      <View>
        <VideoBody m={m} disabled={preview || selecting} onOpen={(uri) => onOpenMedia?.(m, uri)} onLongPress={longPress} overlay={metaOnPhoto ? overlayMeta : null} />
        {m.caption ? <AppText variant="message" style={[textSize, { paddingHorizontal: 6, paddingTop: 6 }]}>{m.caption}</AppText> : null}
      </View>
    );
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
        {m.caption ? <AppText variant="message" style={[textSize, { paddingHorizontal: 6, paddingTop: 6 }]}>{m.caption}</AppText> : null}
      </View>
    );
  } else if (m.kind === 'voice') {
    body = <VoiceBody m={m} bubbleColor={bg} meta={meta} onLongPress={longPress} />;
  } else if (m.kind === 'document') {
    body = (
      <View>
        <DocumentCard m={m} />
        {m.caption ? <AppText variant="message" style={[textSize, { paddingTop: 6 }]}>{m.caption}</AppText> : null}
      </View>
    );
  } else if (m.kind === 'viewOnce') {
    body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2, paddingRight: 4 }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderStyle: 'dashed', borderColor: colors.accentText, alignItems: 'center', justifyContent: 'center' }}>
          <AppText style={{ fontFamily: fonts.headingBold, fontSize: 13 }} color={colors.accentText}>1</AppText>
        </View>
        <View>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }}>Photo</AppText>
          <AppText variant="caption" color={colors.textSecondary}>View once · tap to open</AppText>
        </View>
      </View>
    );
  } else if (m.kind === 'poll' && m.poll) {
    body = <PollCard poll={m.poll} bubbleColor={bg} onVote={(opt) => onVote?.(m.chatId, m.id, opt)} />;
  } else {
    // 1–3 emoji on their own render large, like a sticker (a sent sticker suggestion, a status reaction)
    const t = m.text ?? '';
    const jumbo = jumboEmojiCount(t);
    const big = jumbo === 1 ? 40 : jumbo === 2 ? 34 : 30;
    body = jumbo
      ? <AppText style={{ fontSize: big, lineHeight: Math.round(big * 1.22) }}>{t.replace(/\s+/g, '')}</AppText>
      : <RichText text={t} style={textSize} />;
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
        paddingHorizontal: isImage ? PHOTO_PAD : 11, paddingTop: isImage ? PHOTO_PAD : m.kind === 'poll' ? 10 : 7, paddingBottom: metaOnPhoto ? PHOTO_PAD : 7,
      }}
    >
      {showGroupMeta && first ? (
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5, marginBottom: 2, paddingHorizontal: isImage ? 6 : 0 }} color={nameColor(m.senderId)}>
          {firstName(m.senderId)} <AppText style={{ fontSize: 11 }} color={colors.textSecondary}>~ {getPerson(m.senderId).name.split(' ')[1] ?? ''}</AppText>
        </AppText>
      ) : null}
      {m.replyTo && !m.deleted ? (
        <Pressable
          onPress={onQuotePress && !selecting && !preview ? () => onQuotePress(m.replyTo!.id) : undefined}
          onLongPress={longPress}
          delayLongPress={350}
          accessibilityRole={onQuotePress ? 'button' : undefined}
          accessibilityHint={onQuotePress ? 'Goes to the original message' : undefined}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderLeftColor: ink.accent, backgroundColor: 'rgba(0,0,0,0.22)', borderRadius: 10, paddingVertical: 6, paddingLeft: 9, paddingRight: 8, marginBottom: 5 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText}>
              {m.replyTo.senderId === 'me' ? 'You' : getPerson(m.replyTo.senderId).name}
              {m.replyTo.id.startsWith('status-') ? <AppText style={{ fontSize: 12 }} color={colors.textSecondary}> · Status</AppText> : null}
            </AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {m.replyTo.kind === 'image' ? <ImageIcon size={13} color={ink.secondary} /> : null}
              <AppText numberOfLines={1} style={{ fontSize: 13, flexShrink: 1 }} color={ink.secondary}>{m.replyTo.text}</AppText>
            </View>
          </View>
          {m.replyTo.kind === 'image' ? <ParkScene width={36} height={36} radius={6} /> : null}
        </Pressable>
      ) : null}
      {m.forwarded && !m.deleted ? <ForwardedLabel /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        {body}
        {metaOnPhoto || (m.kind === 'voice' && !m.deleted) ? null : meta}
      </View>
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
                accessibilityLabel={`Your reaction ${r.emoji}. Tap to remove`}
                style={({ pressed }) => ({ borderRadius: 999, paddingHorizontal: 2, backgroundColor: pressed ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.08)' })}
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
      {bubble}
      {quick && !mine ? quick : null}
    </EnterView>
  );
  if (!selecting) return row;
  // selection mode: one tap anywhere on the row toggles it; photos, links and files inside don't open
  const toggle = () => onPress?.(album ? first0 : m, album);
  return (
    <Pressable
      onPress={toggle}
      onLongPress={toggle}
      delayLongPress={350}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: !!selected }}
      accessibilityLabel={`${mine ? 'You' : firstName(m.senderId)}: ${m.text || m.caption || (album ? `${album.length} photos` : m.kind)}`}
      style={{ marginHorizontal: -12, paddingHorizontal: 12, paddingBottom: 1, backgroundColor: selected ? colors.selection : 'transparent' }}
    >
      {/* an album's tiles stay tappable: each picks just its own photo */}
      <View pointerEvents={album ? 'box-none' : 'none'}>{row}</View>
    </Pressable>
  );
}
