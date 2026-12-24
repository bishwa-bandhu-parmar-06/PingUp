import { t } from '@/i18n/core';

/** Hold / swap / add-people refusals from the server, in the app's language (pure). */
export function callErrorText(code: string | undefined): string {
  switch (code) {
    case 'one_on_hold': return t('callExtras.oneOnHold');
    case 'on_hold': return t('callExtras.resumeFirst');
    case 'call_not_connected': return t('callExtras.notConnectedYet');
    case 'call_not_found': return t('store.callEnded');
    case 'in_group_call': return t('callExtras.leaveHeldGroup');
    default: return t('callExtras.holdFailed');
  }
}
