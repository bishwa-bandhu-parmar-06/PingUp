import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ErrorBoundaryProps } from 'expo-router';
import { groupCall } from '@/lib/groupCall';
import { callEngine } from '@/lib/rtc';
import { nativeNotify } from '@/lib/nativeNotify';
import { onCallCleared } from '@/lib/notifier';
import { endCallsAfterCrash } from '@/lib/rtc/crashEnd';
import { nativeCall } from '@/lib/rtc/nativeCall';
import { log } from '@/lib/storage/expo';
import { noteJsCrash } from '@/lib/crashUpload';
import { sendCrashReportsSoon } from '@/lib/crashSend';
import { sockets } from '@/services/socket';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

/** Shown instead of closing when a screen can't be drawn. React doesn't pass these to the global error
 *  handler, so they are logged here. */
export function CrashScreen({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    log.fatal('screen_crash', { err: error });
    noteJsCrash(error, false);
    sendCrashReportsSoon(2_000);
    // the call's screens are gone: never leave its microphone, camera or notification on
    endCallsAfterCrash({
      roomId: groupCall.getState().room?.roomId ?? null,
      emit: (event, data) => sockets.emitWithAck(event, data),
      stopMedia: () => { callEngine.stopAll(); void groupCall.leave().catch(() => {}); },
      releasePhone: () => {
        onCallCleared();
        nativeCall.stopService();
        nativeCall.setAudio('off');
        nativeNotify.setShowWhenLocked(false);
      },
    });
  }, [error]);
  return (
    <View style={[styles.page, { backgroundColor: colors.bg }]}>
      <Text style={[styles.title, { color: colors.text }]}>{t('onboarding.crashTitle')}</Text>
      <Text style={[styles.body, { color: colors.textSecondary }]}>
        {t('onboarding.crashBody')}
      </Text>
      <Pressable accessibilityRole="button" onPress={() => void retry()} style={[styles.button, { borderColor: colors.text }]}>
        <Text style={[styles.label, { color: colors.text }]}>{t('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 14 },
  title: { fontFamily: fonts.headingBold, fontSize: 22, textAlign: 'center' },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  button: { marginTop: 10, minHeight: 48, paddingHorizontal: 28, borderRadius: 24, borderWidth: 1.5, justifyContent: 'center' },
  label: { fontFamily: fonts.semibold, fontSize: 16 },
});
