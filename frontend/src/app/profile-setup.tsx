import React, { useEffect, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronRight, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ProfilePhoto } from '@/components/ProfilePhoto';
import { Button, Chip } from '@/components/Controls';
import { EmojiField } from '@/components/EmojiInput';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { LIMITS, sanitizeName } from '@/lib/validation';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const SUGGESTIONS = ['Available', 'At work 💼', 'Busy', '🎧 In the zone', 'Sleeping 😴'];
const MAX = LIMITS.about.max;

/** 04 · Profile setup — DP, display name, About. Also used as "Edit profile" from Settings (?edit=1). */
export default function ProfileSetup() {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const editing = edit === '1';
  const { state, setProfile, toast } = useApp();
  const [name, setName] = useState(state.profile.name);
  const [about, setAbout] = useState(state.profile.about);

  // Signup → (verify email) → here: the screens underneath are Log in / Sign up, which a signed-in user must not
  // land on.
  useEffect(() => {
    if (editing) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => sub.remove();
  }, [editing]);

  const save = () => {
    // editing: About is changed on its own screen (and saved there) — keep whatever is current
    setProfile(name.trim() || 'PingUp user', editing ? state.profile.about : about.trim());
    if (editing) { toast('Profile updated'); router.back(); } else router.replace('/chats');
  };

  return (
    <Screen>
      <Header flat back={editing} title={editing ? 'Edit profile' : undefined} right={!editing ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingRight: 12 }}>Step 2 of 2</AppText> : undefined} />
      {!editing ? (
        <View style={{ marginHorizontal: 24, height: 4, borderRadius: 2, backgroundColor: colors.border }}>
          {/* step 1 (the account) is done; step 2 fills in once there's a usable display name */}
          <View style={{ width: sanitizeName(name) ? '100%' : '50%', height: '100%', borderRadius: 2, backgroundColor: colors.accentText }} />
        </View>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 22 }} keyboardShouldPersistTaps="handled">
          {!editing ? (
            <>
              <AppText variant="h1" style={{ fontSize: 28 }}>Set up your profile</AppText>
              <AppText color={colors.textSecondary} style={{ marginTop: 8 }}>This is how friends will see you on PingUp.</AppText>
            </>
          ) : null}
          <View style={{ marginTop: 28 }}>
            <ProfilePhoto />
          </View>
          <View style={{ marginTop: 28, gap: 16 }}>
            <EmojiField label="Display name" icon={User} value={name} onChangeText={setName} maxLength={LIMITS.displayName.max} autoComplete="name" hint={!sanitizeName(name) ? <AppText variant="caption" color={colors.danger} style={{ marginTop: 6 }}>Enter a name your friends will recognise</AppText> : null} />
            {editing ? (
              <Pressable onPress={() => nav.push('/about')} accessibilityRole="button" accessibilityLabel={`About: ${state.profile.about || 'not set'}. Change`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : colors.surface })}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText variant="caption" color={colors.textSecondary}>About</AppText>
                  <AppText style={{ fontSize: 15.5, marginTop: 2 }} numberOfLines={2}>{state.profile.about || 'Add an About'}</AppText>
                </View>
                <ChevronRight size={18} color={colors.textSecondary} />
              </Pressable>
            ) : (
            <View>
              <EmojiField label="About" value={about} onChangeText={(t) => setAbout(t.replace(/\n/g, ' '))} max={MAX} maxLength={MAX} multiline numberOfLines={2} style={{ minHeight: 44 }} />
              <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'right', marginTop: 6 }}>{about.length} / {MAX}</AppText>
            </View>
            )}
          </View>
          {!editing ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
              {SUGGESTIONS.map((s) => <Chip key={s} label={s} active={about === s} onPress={() => setAbout(s)} />)}
            </View>
          ) : null}
          <Button title={editing ? 'Save' : 'Continue'} onPress={save} disabled={!sanitizeName(name)} style={{ marginTop: 32 }} />
          {!editing ? (
            <Pressable onPress={() => router.replace('/chats')} style={{ alignItems: 'center', paddingVertical: 16 }}>
              <AppText style={{ fontFamily: fonts.medium, fontSize: 14 }} color={colors.textSecondary}>Skip for now</AppText>
            </Pressable>
          ) : null}
          <BottomInset extra={12} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
