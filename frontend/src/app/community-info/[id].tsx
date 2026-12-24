import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Share, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { Copy, LogOut, Pencil, RefreshCw, Share2, Trash2, Users } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { CommunityAvatar, CommunityRowView, useCommunityRun } from '@/components/CommunityBits';
import { EmptyState, Row, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { LoadError } from '@/components/LoadError';
import { BottomInset, Screen } from '@/components/Screen';
import { ChoiceDialog, ConfirmDialog, RadioDialog, type DialogChoice } from '@/components/Sheets';
import { registerPeople, savedNameOf } from '@/data/people';
import { withSystemUi } from '@/lib/appLock';
import { communityInviteUrl, memberActions, sortMembers, type CommunityGroup, type CommunityMember } from '@/lib/communityCore';
import { communities, retryCommunity, useCommunity, useCommunityFailed } from '@/lib/communityStore';
import { prepareImage } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { safeId } from '@/lib/validation';
import { api } from '@/services/api';
import { toPerson, type PublicUserDTO } from '@/services/api/mappers';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

type Member = CommunityMember & { user: PublicUserDTO };
type Ask = null | 'exit' | 'deactivate' | 'reset' | 'who' | { remove: Member } | { unlink: CommunityGroup };

/** Community info: photo, name, description, invite link, who can add groups, groups, members, exit / deactivate. */
export default function CommunityInfoScreen() {
  const id = safeId(useLocalSearchParams<{ id?: string }>().id ?? '') ?? '';
  const info = useCommunity(id);
  const loadFailed = useCommunityFailed(id);
  const { groupAction, openChatWith, toast } = useApp();
  const run = useCommunityRun();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [membersFailed, setMembersFailed] = useState(false);
  /** exiting / deactivating: the community disappears from the store just before we leave */
  const [leaving, setLeaving] = useState(false);
  const [me, setMe] = useState('');
  const [picked, setPicked] = useState<Member | CommunityGroup | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [rev, setRev] = useState(0);

  const memberCount = info?.memberCount;
  useEffect(() => { void api.currentUserId().then((u) => setMe(u ?? '')); }, []);
  useEffect(() => {
    if (!id || memberCount === undefined) return;
    let off = false;
    void communities.members(id).then((r) => {
      if (off) return;
      registerPeople(r.members.map((m) => toPerson(m.user as PublicUserDTO)));
      setMembers(r.members as Member[]);
      setMembersFailed(false);
    }).catch(() => { if (!off) setMembersFailed(true); });
    return () => { off = true; };
  }, [id, memberCount, rev]);

  if (leaving && !info) return <Screen>{null}</Screen>;
  if (info === undefined && loadFailed) return <Screen><Header title={t('communities.communityInfo')} /><LoadError onRetry={() => retryCommunity(id)} /></Screen>;
  if (info === undefined) return <Screen><Header title={t('communities.communityInfo')} /><ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} /></Screen>;
  if (!info) return <Screen><Header title={t('communities.communityInfo')} /><EmptyState icon={Users} title={t('communities.notFound')} sub={t('communities.notFoundSub')} /></Screen>;

  const admin = info.myRole === 'admin';
  const link = info.inviteCode ? communityInviteUrl(info.inviteCode) : null;
  const nameOf = (m: Member) => (m.user.id === me ? t('common.you') : savedNameOf(m.user.id) ?? m.user.name);
  const edit = (field: 'name' | 'description') => (admin ? nav.push({ pathname: '/community-edit', params: { id, field } }) : undefined);

  const pickPhoto = async () => {
    if (!admin) return;
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    const p = await prepareImage({ uri: a.uri, width: a.width, height: a.height }, 'avatar').catch(() => null);
    const url = p ? await groupAction((l) => l.uploadPhoto(p.uri), t('communities.photoFailed')) : null;
    if (url) await run(() => communities.update(id, { avatarUrl: url }), t('communities.photoUpdated'));
  };

  const shareLink = () => {
    if (!link) return;
    void withSystemUi(() => Share.share({ message: t('communities.shareMessage', { name: info.name, link }) })).catch(() => {});
  };

  const choices: DialogChoice[] = !picked ? [] : 'user' in picked
    ? [
        ...(picked.user.id !== me ? [{ label: t('communities.messageName', { name: nameOf(picked) }), onPress: () => { setPicked(null); void openChatWith(picked.user.id).then((c) => c && nav.push({ pathname: '/chat/[id]', params: { id: c } })); } }] : []),
        ...memberActions(info.myRole, { id: picked.user.id, role: picked.role }, me, info.createdBy).map((a): DialogChoice => (
          a === 'remove'
            ? { label: t('communities.removeFromCommunity'), danger: true, onPress: () => { setPicked(null); setAsk({ remove: picked }); } }
            : { label: a === 'makeAdmin' ? t('communities.makeAdmin') : t('communities.dismissAdmin'), onPress: () => { setPicked(null); void run(() => communities.setAdmin(id, picked.user.id, a === 'makeAdmin')).then(() => setRev((n) => n + 1)); } }
        )),
      ]
    : [
        ...(picked.joined ? [{ label: t('communities.openGroup'), onPress: () => { setPicked(null); nav.push({ pathname: '/chat/[id]', params: { id: picked.id } }); } }] : []),
        ...(admin ? [{ label: t('communities.removeGroup'), danger: true, onPress: () => { setPicked(null); setAsk({ unlink: picked }); } }] : []),
      ];

  const leave = async (fn: () => Promise<boolean>, done: string) => {
    setLeaving(true);
    if (await run(fn)) { toast(done); nav.replace('/chats'); } else setLeaving(false);
  };

  const confirmCfg = ask === 'exit'
    ? { title: t('communities.exitTitle', { name: info.name }), message: t('communities.exitBody'), label: t('communities.exit'),
        go: () => leave(() => communities.exit(id), t('more.communityExited')) }
    : ask === 'deactivate'
      ? { title: t('communities.deactivateTitle', { name: info.name }), message: t('communities.deactivateBody'), label: t('communities.deactivate'),
          go: () => leave(() => communities.deactivate(id), t('communities.deactivated')) }
      : ask === 'reset'
        ? { title: t('communities.resetTitle'), message: t('communities.resetBody'), label: t('communities.reset'), go: () => run(() => communities.resetInvite(id), t('communities.linkReset')) }
        : ask && typeof ask === 'object' && 'remove' in ask
          ? { title: t('communities.removeTitle', { name: nameOf(ask.remove) }), message: t('communities.removeBody'), label: t('communities.remove'),
              go: () => run(() => communities.removeMember(id, ask.remove.user.id)).then((ok) => { if (ok) setMembers((l) => l?.filter((m) => m.user.id !== ask.remove.user.id) ?? null); }) }
          : ask && typeof ask === 'object' && 'unlink' in ask
            ? { title: t('communities.removeGroupTitle', { name: ask.unlink.title }), message: t('communities.removeGroupBody'), label: t('communities.remove'), go: () => run(() => communities.unlink(id, ask.unlink.id)) }
            : null;

  return (
    <Screen>
      <Header title={t('communities.communityInfo')} />
      <ScrollView>
        <View style={{ alignItems: 'center', paddingHorizontal: 24, paddingTop: 8 }}>
          <Pressable onPress={() => void pickPhoto()} disabled={!admin} accessibilityRole={admin ? 'button' : undefined} accessibilityLabel={admin ? t('communities.changePhoto') : undefined}>
            <CommunityAvatar id={info.id} name={info.name} avatarUrl={info.avatarUrl} size={112} />
          </Pressable>
          <Pressable onPress={() => edit('name')} disabled={!admin} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 }}>
            <AppText variant="h2" style={{ textAlign: 'center', flexShrink: 1 }} numberOfLines={2}>{info.name}</AppText>
            {admin ? <Pencil size={18} color={colors.textSecondary} /> : null}
          </Pressable>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14 }}>{t('communities.summary', { count: info.memberCount, groups: info.groups.length })}</AppText>
          {info.description ? (
            <Pressable onPress={() => edit('description')} disabled={!admin} style={{ marginTop: 10 }}>
              <AppText style={{ textAlign: 'center', fontSize: 15 }}>{info.description}</AppText>
            </Pressable>
          ) : admin ? (
            <Pressable onPress={() => edit('description')} style={{ marginTop: 10 }} accessibilityRole="button">
              <AppText color={colors.accentText} style={{ fontSize: 16 }}>{t('communities.addDescription')}</AppText>
            </Pressable>
          ) : null}
        </View>

        {link ? (
          <>
            <SectionLabel>{t('communities.inviteLink')}</SectionLabel>
            <AppText color={colors.accentText} style={{ paddingHorizontal: 20, paddingBottom: 6 }} selectable numberOfLines={1}>{link}</AppText>
            <Row icon={Share2} title={t('communities.shareLink')} onPress={shareLink} />
            <Row icon={Copy} title={t('communities.copyLink')} onPress={() => void Clipboard.setStringAsync(link).then(() => toast(t('communities.linkCopied')))} />
            <Row icon={RefreshCw} title={t('communities.resetLink')} onPress={() => setAsk('reset')} />
          </>
        ) : null}

        {admin ? (
          <>
            <SectionLabel>{t('communities.settings')}</SectionLabel>
            <Row title={t('communities.whoCanAddGroups')} subtitle={info.adminOnlyAddGroups ? t('communities.onlyAdmins') : t('communities.everyone')} onPress={() => setAsk('who')} />
          </>
        ) : null}

        <SectionLabel>{t('communities.groupsCount', { count: info.groups.length })}</SectionLabel>
        {info.groups.map((g) => (
          <CommunityRowView key={g.id} leading={<Avatar id={g.id} size={44} />} title={g.title} subtitle={t('communities.memberCount', { count: g.memberCount })}
            onPress={g.joined || admin ? () => setPicked(g) : undefined} />
        ))}

        <SectionLabel>{t('communities.membersCount', { count: info.memberCount })}</SectionLabel>
        {members === null && membersFailed ? <LoadError compact onRetry={() => { setMembersFailed(false); setRev((n) => n + 1); }} /> : members === null ? <ActivityIndicator style={{ margin: 16 }} color={colors.accentText} /> : sortMembers(members, me).map((m) => (
          <CommunityRowView
            key={m.user.id}
            leading={<Avatar id={m.user.id} size={44} />}
            title={nameOf(m)}
            subtitle={m.user.about ?? undefined}
            onPress={m.user.id === me ? undefined : () => setPicked(m)}
            right={m.role === 'admin' ? (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.accentTint }}>
                <AppText style={{ fontSize: 12, fontFamily: fonts.medium }} color={colors.accentText}>{t('communities.admin')}</AppText>
              </View>
            ) : null}
          />
        ))}

        <View style={{ height: 12 }} />
        <Row icon={LogOut} danger title={t('communities.exit')} onPress={() => setAsk('exit')} />
        {admin ? <Row icon={Trash2} danger title={t('communities.deactivate')} onPress={() => setAsk('deactivate')} /> : null}
        <AppText variant="caption" color={colors.textSecondary} style={{ padding: 20 }}>{t('communities.e2eeNote')}</AppText>
        <BottomInset />
      </ScrollView>

      <ChoiceDialog visible={!!picked && choices.length > 0} title={picked ? ('user' in picked ? nameOf(picked) : picked.title) : ''} choices={choices} onCancel={() => setPicked(null)} />
      <RadioDialog
        visible={ask === 'who'}
        title={t('communities.whoCanAddGroups')}
        options={[{ key: 'admins', label: t('communities.onlyAdmins') }, { key: 'everyone', label: t('communities.everyone') }]}
        value={info.adminOnlyAddGroups ? 'admins' : 'everyone'}
        onCancel={() => setAsk(null)}
        onOk={(v) => { setAsk(null); void run(() => communities.update(id, { adminOnlyAddGroups: v === 'admins' })); }}
      />
      <ConfirmDialog
        visible={!!confirmCfg}
        title={confirmCfg?.title ?? ''}
        message={confirmCfg?.message}
        confirmLabel={confirmCfg?.label ?? ''}
        onCancel={() => setAsk(null)}
        onConfirm={() => { const c = confirmCfg; setAsk(null); void c?.go(); }}
      />
    </Screen>
  );
}
