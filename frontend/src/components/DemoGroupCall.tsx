import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, MicOff, UserPlus, Users } from 'lucide-react-native';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { Badge } from './Badge';
import { VideoControls } from './CallControls';
import { CallTimer, LiveDot } from './Feedback';
import { IconButton } from './IconButton';
import { PersonScene, looks } from './Illustrations';
import { firstName, getPerson } from '@/data/people';
import { useCallSession } from '@/lib/useCallSession';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { fonts } from '@/theme';
import { callColors } from '@/lib/callsTheme';

const TILES = [
  { id: 'rohan', look: looks.rohan, muted: false },
  { id: 'ananya', look: looks.ananya, muted: true },
  { id: 'kabir', look: looks.kabir, muted: false },
  { id: 'sneha', look: looks.sneha, muted: true },
] as const;

/** Demo mode (no server): 2×2 grid, active-speaker outline, PiP self view. */
export function DemoGroupCall() {
  const colors = callColors();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { toast } = useApp();
  const group = getPerson(safeId(id) ?? 'goa');
  const call = useCallSession(group.id, 'group', 728);
  const insets = useSafeAreaInsets();
  const [speaker, setSpeaker] = useState(0);

  // rotate the "active speaker" among unmuted participants
  useEffect(() => {
    const t = setInterval(() => setSpeaker((s) => (s === 0 ? 2 : 0)), 3000);
    return () => clearInterval(t);
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <View style={{ height: 58, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 }}>
        <IconButton color={colors.text} icon={ChevronDown} label={t('callScreen.minimise')} onPress={() => router.back()} />
        <View style={{ flex: 1 }}>
          <AppText color={colors.text} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{group.name}</AppText>
          <View style={{ flexDirection: 'row' }}>
            <AppText variant="caption" color={colors.textSecondary}>{call.call ? t('callScreen.groupCallDot') : t('callScreen.participantsDot', { count: 5 })}</AppText>
            <CallTimer since={call.startedAt} variant="caption" color={colors.textSecondary} />
          </View>
        </View>
        <IconButton color={colors.text} icon={UserPlus} label={t('callScreen.addParticipant')} onPress={() => router.push({ pathname: '/new-call', params: { add: '1' } })} />
      </View>

      <View style={{ flex: 1, paddingHorizontal: 8, gap: 8 }}>
        {[0, 2].map((row) => (
          <View key={row} style={{ flex: 1, flexDirection: 'row', gap: 8 }}>
            {TILES.slice(row, row + 2).map((tile, i) => {
              const idx = row + i;
              const active = speaker === idx;
              return (
                <View key={tile.id} style={{ flex: 1, borderRadius: 18, overflow: 'hidden', borderWidth: active ? 2.5 : 0, borderColor: colors.accentText }}>
                  <PersonScene {...tile.look} />
                  <View style={{ position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 3, paddingRight: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)' }}>
                    <Avatar id={tile.id} size={20} />
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 12 }} color="#fff">{firstName(tile.id)}</AppText>
                  </View>
                  {tile.muted ? (
                    <View style={{ position: 'absolute', top: 8, right: 8, width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(15,15,18,0.6)', alignItems: 'center', justifyContent: 'center' }}>
                      <MicOff size={14} color={colors.danger} />
                    </View>
                  ) : null}
                  {active ? (
                    <View style={{ position: 'absolute', top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                        <LiveDot size={5} color={colors.accentText} />
                        <AppText variant="micro" color={colors.accentText}>{t('callScreen.speaking')}</AppText>
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ))}
        <View style={{ position: 'absolute', right: 18, bottom: 14, width: 92, height: 128, borderRadius: 16, overflow: 'hidden', borderWidth: 2, borderColor: 'rgba(255,255,255,0.25)' }}>
          <PersonScene {...looks.me} />
          <View style={{ position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.6)' }}>
            <AppText variant="micro" color="#fff">{t('common.you')}</AppText>
          </View>
        </View>
      </View>

      <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: insets.bottom + 16 }}>
        <VideoControls
          onEnd={call.end}
          extra={
            <Pressable onPress={() => toast(t('callScreen.inCallYou', { names: TILES.map((tile) => firstName(tile.id)).join(', ') }))} accessibilityLabel={t('callScreen.participants')} style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' }}>
              <Users size={22} color="#fff" />
              <Badge count={5} style={{ position: 'absolute', top: -2, right: -2, height: 18, minWidth: 18 }} />
            </Pressable>
          }
        />
      </View>
    </View>
  );
}
