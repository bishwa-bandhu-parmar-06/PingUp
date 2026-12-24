import React, { useState } from 'react';
import { useLeaveGuard } from './leaveGuard';
import { ConfirmDialog } from './Sheets';
import { t } from '@/i18n';

/** "Discard changes?" guard for edit screens (Edit profile, New contact, Group edit, New list, …). */
export function useDiscardGuard(dirty: boolean, opts: { title?: string; message?: string; confirmLabel?: string } = {}) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [left, setLeft] = useState(false);
  const disable = useLeaveGuard(dirty && !left, (repeat) => setPending(() => repeat));
  const leave = (go: () => void) => {
    setLeft(true);
    disable();
    go();
  };
  const dialog = (
    <ConfirmDialog
      visible={!!pending}
      title={opts.title ?? t('misc.discardTitle')}
      message={opts.message ?? t('misc.discardMsg')}
      confirmLabel={opts.confirmLabel ?? t('misc.discard')}
      onConfirm={() => { const go = pending; setPending(null); setLeft(true); go?.(); }}
      onCancel={() => setPending(null)}
    />
  );
  return { dialog, leave };
}
