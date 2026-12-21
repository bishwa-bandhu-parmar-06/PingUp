/**
 * What the backup layer needs to ask the user after sign-in (shown by <BackupPrompts/> in the root
 * layout). Pure: no React Native imports.
 */
import type { ForeignBackup } from './manager';

export type BackupPrompt =
  /** this account's backup is on the phone but its key isn't (reinstall): ask for the passphrase */
  | { kind: 'restore'; owner: string; backupAt: number }
  /** another account's backup is on this phone: remove now, or it's deleted at `deleteAt` */
  | { kind: 'foreign'; owner: string; backups: ForeignBackup[] };

export function createPromptStore() {
  let queue: BackupPrompt[] = [];
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((f) => f());
  return {
    current: (): BackupPrompt | null => queue[0] ?? null,
    push(p: BackupPrompt) {
      queue = [...queue.filter((q) => q.kind !== p.kind), p];
      emit();
    },
    done() {
      queue = queue.slice(1);
      emit();
    },
    clear() {
      queue = [];
      emit();
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}
export const backupPrompts = createPromptStore();
