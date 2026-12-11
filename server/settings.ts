import { get, run, parseJson } from './db.ts';

export function getSetting<T>(key: string, fallback: T): T {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return row ? parseJson<T>(row.value, fallback) : fallback;
}

export function setSetting(key: string, value: unknown) {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    JSON.stringify(value),
  );
}

export interface QueueSettings {
  maxConcurrency: number;
  paused: boolean;
  autoRetry: number;
}

export const queueSettings = (): QueueSettings => ({
  maxConcurrency: 4,
  paused: false,
  autoRetry: 0,
  ...getSetting<Partial<QueueSettings>>('queue', {}),
});
