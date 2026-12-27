export type SettingsSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';
export interface SettingsSaveState { status: SettingsSaveStatus; error: string }
/** Serializes writes so an older request cannot persist after a newer setting. */
export class LatestSettingsSaver<T> {
  private send: (value: T, isCurrent: () => boolean) => Promise<unknown>;
  private notify: (state: SettingsSaveState) => void;
  private delay: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private value: T | null = null;
  private revision = 0;
  private due = false;
  private running: Promise<void> | null = null;
  constructor(send: (value: T, isCurrent: () => boolean) => Promise<unknown>, notify: (state: SettingsSaveState) => void, delay = 280) { this.send = send; this.notify = notify; this.delay = delay; }
  schedule(value: T) {
    this.value = structuredClone(value); this.revision += 1; this.due = false;
    clearTimeout(this.timer); this.notify({ status: 'pending', error: '' });
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, this.delay);
  }
  async flush() {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.value === null) return;
    this.due = true;
    if (this.running) return this.running;
    this.running = this.drain().finally(() => { this.running = null; });
    return this.running;
  }
  private async drain() {
    while (this.due && this.value !== null) {
      this.due = false; const revision = this.revision; const value = structuredClone(this.value);
      this.notify({ status: 'saving', error: '' });
      try { await this.send(value, () => revision === this.revision); if (revision === this.revision) this.notify({ status: 'saved', error: '' }); }
      catch (error) { if (revision === this.revision) this.notify({ status: 'error', error: error instanceof Error ? error.message : '保存失败，请重试' }); }
    }
  }
  reset() { clearTimeout(this.timer); this.timer = undefined; this.value = null; this.revision += 1; this.due = false; this.notify({ status: 'idle', error: '' }); }
}
