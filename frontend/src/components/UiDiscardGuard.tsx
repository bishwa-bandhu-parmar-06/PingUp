import React, { useState } from 'react';
import { usePreventRemove } from 'expo-router';
import { ConfirmDialog } from './Sheets';

/** "Discard changes?" guard for edit screens (Edit profile, New contact, Group edit, New list, …). */
export function useDiscardGuard(dirty: boolean, opts: { title?: string; message?: string; confirmLabel?: string } = {}) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [left, setLeft] = useState(false);
  const disable = usePreventRemove(dirty && !left, ({ repeat }) => setPending(() => repeat));
  const leave = (go: () => void) => {
    setLeft(true);
    disable();
    go();
  };
  const dialog = (
    <ConfirmDialog
      visible={!!pending}
      title={opts.title ?? 'Discard changes?'}
      message={opts.message ?? 'You have unsaved changes. If you leave now, they’ll be lost.'}
      confirmLabel={opts.confirmLabel ?? 'Discard'}
      onConfirm={() => { const go = pending; setPending(null); setLeft(true); go?.(); }}
      onCancel={() => setPending(null)}
    />
  );
  return { dialog, leave };
}
