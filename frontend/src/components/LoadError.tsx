import React from 'react';
import { View } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { Button, EmptyState } from '@/components/Controls';
import { t } from '@/i18n';

/** A load that failed: says so, with Retry (instead of a spinner that never stops). */
export function LoadError({ onRetry, title, compact }: { onRetry: () => void; title?: string; compact?: boolean }) {
  return (
    <View style={compact ? { paddingVertical: 8 } : { flexGrow: 1 }}>
      <EmptyState icon={CloudOff} title={title ?? t('errors.loadFailed')} sub={t('errors.loadFailedSub')} style={compact ? { flexGrow: 0, paddingVertical: 16 } : undefined} />
      <View style={{ alignItems: 'center', paddingBottom: 16 }}>
        <Button title={t('common.retry')} variant="secondary" onPress={onRetry} />
      </View>
    </View>
  );
}
