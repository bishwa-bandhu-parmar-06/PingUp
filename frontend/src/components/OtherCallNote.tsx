import { useEffect, useState } from 'react';
import { callTelecom } from '@/lib/callTelecom';
import { t } from '@/i18n';
import { AppText } from './AppText';

/** On the ringing screen: a phone / WhatsApp call is on, and answering puts it on hold (Android Telecom). */
export function OtherCallNote() {
  const [on, setOn] = useState(() => callTelecom.otherCallActive());
  useEffect(() => {
    const timer = setInterval(() => setOn(callTelecom.otherCallActive()), 2_000);
    return () => clearInterval(timer);
  }, []);
  if (!on) return null;
  return (
    <AppText accessibilityLiveRegion="polite" color="#FFD27A" style={{ fontSize: 14, marginTop: 8, paddingHorizontal: 24, textAlign: 'center' }}>
      {t('callTelecom.holdsOtherCall')}
    </AppText>
  );
}
