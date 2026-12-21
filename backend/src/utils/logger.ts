/**
 * Minimal structured logger (JSON lines in production, readable in dev).
 * Never pass passwords, OTP codes or tokens in `meta` — only ids and counts.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const env = process.env.NODE_ENV ?? 'development';
let min: Level = (process.env.LOG_LEVEL as Level) ?? (env === 'test' ? 'error' : env === 'production' ? 'info' : 'debug');

function write(level: Level, msg: string, meta?: Record<string, unknown>) {
  if (ORDER[level] < ORDER[min]) return;
  const line =
    env === 'production'
      ? JSON.stringify({ t: new Date().toISOString(), level, msg, ...meta })
      : `${new Date().toISOString().slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${msg}${meta ? ' ' + JSON.stringify(meta) : ''}`;
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}

export const logger = {
  debug: (msg: string, meta?: Record<string, unknown>) => write('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => write('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => write('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => write('error', msg, meta),
  /**
   * Security audit trail (CERT-In readiness): sign-ins, failures, lockouts, resets, revocations, deletions,
   * reports. Only pseudonymous ids and outcomes — never identifiers typed by the user, emails, numbers,
   * passwords, codes, tokens, keys or message content. Retained by the log drain (configure 180 days).
   */
  security: (event: string, meta: Record<string, unknown> = {}) => write('info', 'security', { event, ...meta }),
  setLevel: (l: Level) => { min = l; },
};
