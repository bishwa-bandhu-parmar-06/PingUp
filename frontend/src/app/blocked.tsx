import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Ban, Info, UserPlus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Card, EmptyState, Row } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/**
 * Contact settings › Blocked accounts (WhatsApp's list): tap someone → "Unblock <name>"; the user+ icon
 * opens a contact picker to block one more account.
 */
export default function Blocked() {
  const { state, toggleBlock } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const count = state.blocked.length;
  const name = picked ? getPerson(picked).name : '';

  return (
    <Screen>
      <Header
        title="Blocked accounts"
        subtitle={count ? `${count} blocked` : undefined}
        right={<IconButton icon={UserPlus} label="Block an account" onPress={() => nav.push('/block-contact')} />}
      />
      <ScrollView contentContainerStyle={{ paddingTop: 8, flexGrow: 1 }}>
        {count ? (
          <Card>
            {state.blocked.map((id) => {
              const p = getPerson(id);
              return (
                <Row
                  key={id}
                  leading={<Avatar id={id} size={42} bg={colors.surface} />}
                  title={p.name}
                  subtitle={p.username && p.username !== 'unknown' ? `@${p.username}` : p.about}
                  onPress={() => setPicked(id)}
                />
              );
            })}
          </Card>
        ) : (
          <EmptyState icon={Ban} title="No blocked accounts" sub="Tap the add icon above to block someone." />
        )}
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 24, paddingTop: 16 }}>
          <Info size={14} color={colors.textSecondary} style={{ marginTop: 2 }} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            Blocked accounts can no longer call you or send you messages, and won’t see your last seen, online status or profile updates.
          </AppText>
        </View>
        <BottomInset extra={24} />
      </ScrollView>

      {/* WhatsApp: tapping a blocked account offers a single "Unblock <name>" action */}
      <BottomSheet visible={!!picked} onClose={() => setPicked(null)}>
        <Pressable
          onPress={() => { if (picked) toggleBlock(picked); setPicked(null); }}
          accessibilityRole="button"
          accessibilityLabel={`Unblock ${name}`}
          style={({ pressed }) => ({ paddingHorizontal: 24, paddingVertical: 18, backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : 'transparent' })}
        >
          <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }} numberOfLines={1}>Unblock {name}</AppText>
        </Pressable>
      </BottomSheet>
    </Screen>
  );
}
