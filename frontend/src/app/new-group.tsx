import React, { useState } from 'react';
import { Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Check, Settings, Timer, Trash2, Image as GalleryIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { useEmojiInput } from '@/components/EmojiInput';
import { Fab } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { Radio } from '@/components/GroupBits';
import { BottomSheet } from '@/components/Sheets';
import { firstName } from '@/data/people';
import { DISAPPEARING_CHOICES, disappearingLabel, groupDraft, useGroupDraft } from '@/lib/groupDraft';
import { nav } from '@/lib/nav';
import { LIMITS } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** WhatsApp "New group" step 2: group icon (camera / gallery), "Group name (optional)" with a character counter,
 *  Disappearing messages, Group permissions, the picked members, ✓ to create. */
export default function NewGroup() {
  const { createGroup, toast } = useApp();
  const d = useGroupDraft();
  const [iconSheet, setIconSheet] = useState(false);
  const [timerSheet, setTimerSheet] = useState(false);
  const [creating, setCreating] = useState(false);
  const [focus, setFocus] = useState(true);
  const { ref: emojiRef, inputProps: emojiProps, button: emojiButton, panel: emojiPanel, close: closeEmoji } = useEmojiInput(d.name, (v) => groupDraft.set({ name: v.replace(/\n/g, ' ') }), { max: LIMITS.groupName.max });
  const left = LIMITS.groupName.max - [...d.name].length;

  const pick = async (from: 'camera' | 'gallery') => {
    setIconSheet(false);
    const perm = from === 'camera' ? await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync()) : { granted: true };
    if (!perm.granted) return toast(t('groups.allowCameraIcon'));
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 };
    const r = await withSystemUi(() => (from === 'camera' ? ImagePicker.launchCameraAsync(opts) : ImagePicker.launchImageLibraryAsync(opts))).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (a) groupDraft.set({ icon: { uri: a.uri, width: a.width, height: a.height } });
  };

  const create = async () => {
    if (creating) return;
    if (!d.members.length) return toast(t('groups.atLeastOneMust'));
    setCreating(true);
    const id = await createGroup(d.name, '', d.members, {
      disappearingSeconds: d.disappearingSeconds,
      permissions: d.perms,
      iconUri: d.icon?.uri,
      iconSize: d.icon ? { width: d.icon.width, height: d.icon.height } : undefined,
    });
    if (!id) return setCreating(false);
    groupDraft.reset();
    // leave the picker + this screen behind: back from the new chat goes to Chats
    if (router.canDismiss()) router.dismissAll();
    nav.replace({ pathname: '/chat/[id]', params: { id } });
  };

  return (
    <Screen>
      <Header title={t('groups.newGroup')} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 140 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 16, backgroundColor: colors.surface }}>
          <Pressable onPress={() => setIconSheet(true)} accessibilityRole="button" accessibilityLabel={d.icon ? t('groups.changeIcon') : t('groups.addIcon')}
            style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
            {d.icon ? <Image source={{ uri: d.icon.uri }} style={{ width: 64, height: 64 }} /> : <Camera size={26} color={colors.textSecondary} />}
          </Pressable>
          <View style={{ flex: 1, height: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: 14, borderWidth: focus ? 2 : 1, borderColor: focus ? colors.accentText : colors.border }}>
            <TextInput
              ref={emojiRef}
              {...emojiProps}
              value={d.name}
              onChangeText={(v) => groupDraft.set({ name: v.replace(/\n/g, ' ') })}
              placeholder={t('groups.nameOptional')}
              placeholderTextColor={colors.textTertiary}
              maxLength={LIMITS.groupName.max}
              autoFocus
              onFocus={() => { setFocus(true); closeEmoji(); }}
              onBlur={() => setFocus(false)}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.medium, fontSize: 16 }}
              accessibilityLabel={t('groups.nameOptional')}
            />
            {focus ? <AppText variant="caption" color={colors.textTertiary}>{left}</AppText> : null}
          </View>
          {emojiButton}
        </View>
        {emojiPanel ? <View style={{ paddingHorizontal: 14, paddingBottom: 8, backgroundColor: colors.surface }}>{emojiPanel}</View> : null}

        <View style={{ marginTop: 10, backgroundColor: colors.surface }}>
          <SettingRow title={t('groups.disappearing')} sub={disappearingLabel(d.disappearingSeconds)} icon={<Timer size={22} color={colors.textSecondary} />} onPress={() => setTimerSheet(true)} />
          <SettingRow title={t('groups.permissions')} icon={<Settings size={22} color={colors.textSecondary} />} onPress={() => nav.push({ pathname: '/group-permissions', params: { draft: '1' } })} />
        </View>

        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 10, fontSize: 14 }}>{t('groups.membersCount', { count: d.members.length })}</AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, rowGap: 14 }}>
          {d.members.map((id) => (
            <View key={id} style={{ width: 82, alignItems: 'center', gap: 6 }}>
              <Avatar id={id} size={56} />
              <AppText variant="caption" numberOfLines={1} style={{ maxWidth: 76 }}>{firstName(id)}</AppText>
            </View>
          ))}
        </View>
      </ScrollView>

      <View style={{ position: 'absolute', right: 20, bottom: 0 }}>
        <Fab icon={Check} label={creating ? t('groups.creating') : t('groups.create')} onPress={() => void create()} />
        <BottomInset extra={20} />
      </View>

      <BottomSheet visible={iconSheet} onClose={() => setIconSheet(false)} title={t('groups.groupIcon')}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 12 }}>
          <IconChoice label={t('groups.camera')} icon={<Camera size={24} color={colors.accentText} />} onPress={() => void pick('camera')} />
          <IconChoice label={t('groups.gallery')} icon={<GalleryIcon size={24} color={colors.accentText} />} onPress={() => void pick('gallery')} />
          {d.icon ? <IconChoice label={t('common.remove')} icon={<Trash2 size={24} color={colors.danger} />} onPress={() => { groupDraft.set({ icon: null }); setIconSheet(false); }} /> : null}
        </View>
      </BottomSheet>

      <BottomSheet visible={timerSheet} onClose={() => setTimerSheet(false)} title={t('groups.disappearing')}>
        <View style={{ paddingBottom: 8 }}>
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 8, lineHeight: 18 }}>
            {t('groups.disappearingNote')}
          </AppText>
          {DISAPPEARING_CHOICES.map((c) => (
            <Radio key={c.seconds} label={disappearingLabel(c.seconds)} on={d.disappearingSeconds === c.seconds} onPress={() => { groupDraft.set({ disappearingSeconds: c.seconds }); setTimerSheet(false); }} />
          ))}
        </View>
      </BottomSheet>
    </Screen>
  );
}

function SettingRow({ title, sub, icon, onPress }: { title: string; sub?: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <View style={{ flex: 1 }}>
        <AppText style={{ fontSize: 16 }}>{title}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText> : null}
      </View>
      {icon}
    </Pressable>
  );
}

function IconChoice({ label, icon, onPress }: { label: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ alignItems: 'center', gap: 8 }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>{icon}</View>
      <AppText variant="caption">{label}</AppText>
    </Pressable>
  );
}
