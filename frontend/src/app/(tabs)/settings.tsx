import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, Share, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect, useIsFocused } from 'expo-router';
import {
  ArrowDownUp, AtSign, Ban, Bell, CheckCheck, ChevronRight, CircleHelp, Clock, Database, DatabaseBackup, FileText, HardDrive, Image,
  KeyRound, Languages, ListChecks, Lock, LockKeyhole, MessageCircle, Palette, QrCode, Search, Stethoscope, SunMoon, Timer, Trash2, Type, User, Users,
  type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Card, EmptyState, Row, SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { Logo, Wordmark } from '@/components/Logo';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { withSystemUi } from '@/lib/appLock';
import { VERSION_LABEL } from '@/lib/appUpdate';
import { inviteText } from '@/lib/contactSync';
import { nav } from '@/lib/nav';
import { settingsPane, useSettingsPane } from '@/lib/settingsPane';
import { onPaneWidthChange, type PaneHref } from '@/lib/settingsPaneCore';
import { useWideLayout } from '@/lib/splitChat';
import { listPaneWidth } from '@/lib/splitLayoutCore';
import { SettingsPaneHost } from '@/components/SettingsPaneHost';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';
import { LOCALE_INFO } from '@/i18n/locales';
import { useAppLanguage } from '@/lib/appLanguage';

const Chev = () => <ChevronRight size={17} color={colors.textSecondary} />;

interface Item { title: string; subtitle?: string; icon: LucideIcon; iconBg?: string; iconColor?: string; onPress: () => void; keywords?: string; path?: string }

/** Settings tab: the list on phones; on wide windows the list left and the picked settings screen right. */
export default function SettingsTab() {
  const wide = useWideLayout();
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const stack = useSettingsPane();
  // pane links (nav.push) and back stay in the pane only while it's on screen
  useEffect(() => { settingsPane.setActive(wide && focused); return () => settingsPane.setActive(false); }, [wide, focused]);
  const wasWide = useRef(wide);
  useEffect(() => {
    const top = onPaneWidthChange(wasWide.current, wide, stack);
    wasWide.current = wide;
    if (!top) return;
    // folded: the open screen moves to its own full screen
    settingsPane.clear();
    router.push({ pathname: top.path as never, params: top.params });
  }, [wide]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wide || !focused || !stack.length) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => settingsPane.back());
    return () => sub.remove();
  }, [wide, focused, stack.length]);
  if (!wide) return <Settings />;
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: colors.bg }}>
      <View style={{ width: listPaneWidth(width), borderRightWidth: 1, borderRightColor: colors.border }}>
        <Settings split selected={stack[0]?.path} />
      </View>
      <View style={{ flex: 1 }}><SettingsPaneHost /></View>
    </View>
  );
}

/** Settings list: profile card, then Account · Privacy · Lists · Chats · Appearance · Notifications · Storage and
 *  data · Help · Invite a friend (searchable). */
function Settings({ split, selected }: { split?: boolean; selected?: string }) {
  const { state } = useApp();
  /** wide: a settings screen opens in the right pane; anything else (or phones) pushes as usual */
  const go = (href: PaneHref) => { if (!split || !settingsPane.select(href)) nav.push(href as never); };
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  // hardware Back closes the search first
  useFocusEffect(useCallback(() => {
    if (!searching) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setSearching(false); setQ(''); return true; });
    return () => sub.remove();
  }, [searching]));
  const lang = useAppLanguage();
  const langLabel = lang === 'system' ? t('common.systemDefault') : LOCALE_INFO[lang].native;
  const invite = () => void withSystemUi(() => Share.share({ message: inviteText('') })).catch(() => {});

  const groups: Item[][] = [
    [
      { title: t('tabs.sAccount'), subtitle: t('tabs.sAccountSub'), icon: KeyRound, iconBg: 'rgba(37,99,235,0.16)', iconColor: '#60A5FA', onPress: () => go('/account'), keywords: 'email password delete account remove erase data devices sign in methods username mobile google verify logout log out', path: '/account' },
      { title: t('tabs.sPrivacy'), subtitle: t('tabs.sPrivacySub'), icon: Lock, iconBg: colors.accentTint, iconColor: colors.accentText, onPress: () => go('/privacy'), keywords: 'last seen profile photo about status read receipts typing app lock chat lock blocked block disappearing timer', path: '/privacy' },
      { title: t('tabs.sLists'), subtitle: t('tabs.sListsSub'), icon: ListChecks, iconBg: 'rgba(5,150,105,0.16)', iconColor: '#34D399', onPress: () => go('/manage-lists'), keywords: 'list filter favourites favorites groups unread', path: '/manage-lists' },
    ],
    [
      { title: t('tabs.sChats'), subtitle: t('tabs.sChatsSub'), icon: MessageCircle, iconBg: 'rgba(124,58,237,0.18)', iconColor: '#A78BFA', onPress: () => go('/chat-settings'), keywords: 'enter send media gallery backup restore', path: '/chat-settings' },
      { title: t('tabs.sAppearance'), subtitle: t('tabs.sAppearanceSub'), icon: Palette, iconBg: 'rgba(236,72,153,0.16)', iconColor: '#F472B6', onPress: () => go('/appearance'), keywords: 'theme dark light system wallpaper bubble colour color accent app icon tick cyan rose live gradient nature', path: '/appearance' },
      { title: t('language.title'), subtitle: langLabel, icon: Languages, iconBg: 'rgba(22,163,74,0.16)', iconColor: '#4ADE80', onPress: () => go('/app-language'), keywords: 'language hindi english bengali marathi telugu tamil gujarati kannada malayalam punjabi bhasha', path: '/app-language' },
      { title: t('tabs.sNotifications'), subtitle: t('tabs.sNotificationsSub'), icon: Bell, iconBg: 'rgba(217,119,6,0.18)', iconColor: '#FBBF24', onPress: () => go('/notifications'), keywords: 'sound tone vibrate ringtone light badge reminders reactions high priority', path: '/notifications' },
      { title: t('tabs.sStorage'), subtitle: t('tabs.sStorageSub'), icon: Database, iconBg: 'rgba(8,145,178,0.18)', iconColor: '#22D3EE', onPress: () => go('/storage'), keywords: 'network download media space delete clear folder recordings', path: '/storage' },
    ],
    [
      { title: t('tabs.sHelp'), subtitle: t('tabs.sHelpSub'), icon: CircleHelp, onPress: () => go('/help'), keywords: 'help support contact faq report legal terms policy grievance', path: '/help' },
      { title: t('tabs.sInvite'), icon: Users, onPress: invite, keywords: 'share invite' },
    ],
  ];

  // Searching also finds the pages inside each section (WhatsApp's settings search), shown as their own group
  const deep: Item[] = [
    { title: t('tabs.sProfile'), subtitle: t('tabs.sProfileSub'), icon: User, onPress: () => go('/profile'), keywords: 'name photo picture avatar about bio' },
    { title: t('tabs.sSignIn'), subtitle: t('tabs.sAccount'), icon: AtSign, onPress: () => go('/sign-in-methods'), keywords: 'username email mobile phone number password google change' },
    { title: t('tabs.sDeleteAccount'), subtitle: t('tabs.sAccount'), icon: Trash2, onPress: () => go('/delete-account'), keywords: 'delete remove erase account' },
    { title: t('tabs.sLastSeen'), subtitle: t('tabs.sPrivacy'), icon: Clock, onPress: () => go({ pathname: '/privacy-option', params: { key: 'lastSeen' } }), keywords: 'last seen online presence' },
    { title: t('tabs.sReadReceipts'), subtitle: t('tabs.sPrivacy'), icon: CheckCheck, onPress: () => go('/privacy'), keywords: 'blue ticks read receipts seen' },
    { title: t('tabs.sTimer'), subtitle: t('tabs.sPrivacy'), icon: Timer, onPress: () => go('/disappearing'), keywords: 'disappearing messages timer' },
    { title: t('tabs.sAppLock'), subtitle: t('tabs.sPrivacy'), icon: LockKeyhole, onPress: () => go('/app-lock'), keywords: 'pin lock security passcode' },
    { title: t('tabs.sChatLock'), subtitle: t('tabs.sPrivacy'), icon: Lock, onPress: () => go({ pathname: '/chat-unlock', params: { then: 'settings' } }), keywords: 'locked chats secret code hide' },
    { title: t('tabs.sBlocked'), subtitle: t('tabs.sPrivacy'), icon: Ban, onPress: () => go('/blocked'), keywords: 'block blocked unblock' },
    { title: t('tabs.sAppTheme'), subtitle: t('tabs.sAppearance'), icon: SunMoon, onPress: () => go('/app-theme'), keywords: 'dark light system mode theme' },
    { title: t('tabs.sWallpaper'), subtitle: t('tabs.sAppearance'), icon: Image, onPress: () => go('/wallpaper'), keywords: 'wallpaper background chat' },
    { title: t('tabs.sFontSize'), subtitle: t('tabs.sChats'), icon: Type, onPress: () => go('/chat-settings'), keywords: 'font text size large small' },
    { title: t('tabs.sBackup'), subtitle: t('tabs.sChats'), icon: DatabaseBackup, onPress: () => go('/chat-backup'), keywords: 'backup restore google drive export' },
    { title: t('tabs.sFreeUp'), subtitle: t('tabs.sStorage'), icon: HardDrive, onPress: () => go('/free-up-storage'), keywords: 'storage space delete clear files' },
    { title: t('tabs.sNetwork'), subtitle: t('tabs.sStorage'), icon: ArrowDownUp, onPress: () => go('/network-usage'), keywords: 'data network usage mobile wifi' },
    { title: t('tabs.sLegal'), subtitle: t('tabs.sLegalSub'), icon: FileText, onPress: () => go('/legal'), keywords: 'terms privacy policy legal grievance licenses' },
    { title: t('tabs.sDiagnostics'), subtitle: t('tabs.sDiagnosticsSub'), icon: Stethoscope, onPress: () => go('/diagnostics'), keywords: 'logs debug diagnostics' },
  ];

  const term = q.trim().toLowerCase();
  const matches = (i: Item) => `${i.title} ${i.subtitle ?? ''} ${i.keywords ?? ''}`.toLowerCase().includes(term);
  const filtered = [...groups, ...(term ? [deep] : [])].map((g) => g.filter((i) => !term || matches(i))).filter((g) => g.length);

  return (
    <Screen>
      <Header large title={t('common.settings')} right={<IconButton icon={Search} label={t('tabs.searchSettings')} onPress={() => { setSearching((v) => !v); setQ(''); }} />} />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
          <SearchBar placeholder={t('tabs.searchSettings')} value={q} onChangeText={setQ} autoFocus onClose={() => { setSearching(false); setQ(''); }} />
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {!term ? (
          <Pressable
            onPress={() => go('/profile')}
            accessibilityRole="button"
            accessibilityLabel={t('tabs.sProfile')}
            style={({ pressed }) => ({ marginHorizontal: 16, marginBottom: 4, flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16, borderRadius: 18, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : colors.surface })}
          >
            <Avatar id="me" size={64} bg={colors.surface} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="title" numberOfLines={1}>{state.profile.name}</AppText>
              <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{state.profile.about}</AppText>
              <AppText variant="caption" color={colors.accentText} style={{ marginTop: 2 }} numberOfLines={1}>@{getPerson('me').username}</AppText>
            </View>
            <IconButton icon={QrCode} label={t('tabs.myQr')} color={colors.accentText} bg={colors.iconTile} onPress={() => nav.push('/profile-qr')} />
          </Pressable>
        ) : null}

        {filtered.map((g, gi) => (
          <Card key={gi} style={{ marginTop: 12 }}>
            {g.map((i) => (
              <Row key={i.title} icon={i.icon} iconBg={i.iconBg} iconColor={i.iconColor} title={i.title} subtitle={i.subtitle} right={<Chev />} onPress={i.onPress}
                selected={!!split && !!i.path && i.path === selected} />
            ))}
          </Card>
        ))}
        {term && !filtered.length ? <EmptyState title={t('tabs.noSettingsMatch', { q: q.trim() })} sub={t('tabs.noSettingsHint')} /> : null}

        {!term ? (
          <View style={{ alignItems: 'center', marginTop: 28, gap: 10 }}>
            <Logo size={44} />
            <Wordmark size={18} />
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', fontFamily: fonts.regular }}>
              {VERSION_LABEL}{'\n'}{t('tabs.madeInIndia')}
            </AppText>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
