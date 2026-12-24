import type { SqlDb, SqlStmt } from './catalog';

/** Adds `batch` (all or nothing) to a shared connection. Other statements wait while a batch runs, so they can't slip
 *  into its transaction and be undone with it. */
export function withBatch(raw: SqlDb): SqlDb & { batch: (stmts: SqlStmt[]) => Promise<void> } {
  let batching: Promise<void> | undefined;
  const running = new Set<Promise<unknown>>();
  const turn = async <T>(fn: () => Promise<T>): Promise<T> => {
    while (batching) await batching;
    const p = fn();
    running.add(p);
    try {
      return await p;
    } finally {
      running.delete(p);
    }
  };
  return {
    execAsync: (sql) => turn(() => raw.execAsync(sql)),
    runAsync: (sql, p) => turn(() => raw.runAsync(sql, p)),
    getAllAsync: (sql, p) => turn(() => raw.getAllAsync(sql, p)),
    getFirstAsync: (sql, p) => turn(() => raw.getFirstAsync(sql, p)),
    async batch(stmts) {
      while (batching) await batching;
      let done!: () => void;
      batching = new Promise((r) => { done = r; });
      try {
        await Promise.allSettled([...running]);
        await raw.execAsync('BEGIN IMMEDIATE');
        try {
          for (const s of stmts) await raw.runAsync(s.sql, s.params);
          await raw.execAsync('COMMIT');
        } catch (e) {
          await raw.execAsync('ROLLBACK').catch(() => {});
          throw e;
        }
      } finally {
        batching = undefined;
        done();
      }
    },
  };
}
