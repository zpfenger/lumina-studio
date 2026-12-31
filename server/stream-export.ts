import fs from 'node:fs';
import type { Response } from 'express';
import { Zip, ZipPassThrough } from 'fflate';

/** 同时只允许一个导出任务，避免多个大导出并发把进程内存和磁盘 IO 推到极限。 */
export class ExportBusyError extends Error {
  status = 409;
}
let exportBusy = false;
export function acquireExportSlot(): () => void {
  if (exportBusy) throw new ExportBusyError('已有导出任务正在进行，请等待完成后再试');
  exportBusy = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    exportBusy = false;
  };
}

const CHUNK = 256 * 1024;
const ABORTED = '客户端已断开连接';

/** 流式生成 ZIP 并写入 HTTP 响应：逐块读取原图，整包不驻留内存，也不复制整包 Buffer。 */
export class ZipStream {
  private zip: Zip;
  private zipError: Error | null = null;
  private streamError: Error | null = null;
  private needsDrain = false;
  private drainWaiter: ((error?: Error) => void) | null = null;
  private finished = false;
  private res: Response;

  constructor(res: Response) {
    this.res = res;
    // 持续监听 drain/close：drain 可能在两次 push 之间触发，必须同步清除等待状态，避免错过事件后永久挂起。
    res.on('error', (error) => { this.streamError = error instanceof Error ? error : new Error(String(error)); this.settleDrain(this.streamError); });
    res.on('close', () => this.settleDrain(new Error(ABORTED)));
    res.on('drain', () => { this.needsDrain = false; this.settleDrain(); });
    this.zip = new Zip((error, data) => {
      if (error) { this.zipError = error; this.settleDrain(error); return; }
      if (this.res.destroyed || this.res.writableEnded) return;
      if (!this.res.write(data)) this.needsDrain = true;
    });
  }

  private settleDrain(error?: Error) {
    const waiter = this.drainWaiter;
    this.drainWaiter = null;
    waiter?.(error);
  }

  private check() {
    if (this.zipError) throw this.zipError;
    if (this.streamError) throw this.streamError;
    if (this.res.destroyed || this.res.writableEnded) throw new Error(ABORTED);
  }

  private async wait(): Promise<void> {
    this.check();
    if (!this.needsDrain) return;
    await new Promise<void>((resolve, reject) => {
      if (!this.needsDrain) { resolve(); return; }
      this.drainWaiter = (error) => error ? reject(error) : resolve();
    });
    this.check();
  }

  /** 逐块读取本地文件写入 ZIP 条目，onChunk 可用于同步计算哈希；返回实际写入的字节数。 */
  async addFile(name: string, fullPath: string, onChunk?: (chunk: Buffer) => void): Promise<number> {
    await this.wait();
    const entry = new ZipPassThrough(name);
    this.zip.add(entry);
    await this.wait();
    const input = fs.createReadStream(fullPath, { highWaterMark: CHUNK });
    let size = 0;
    try {
      for await (const raw of input) {
        const chunk = raw as Buffer;
        await this.wait();
        size += chunk.length;
        onChunk?.(chunk);
        entry.push(chunk, false);
      }
    } catch (error) {
      input.destroy();
      throw error;
    }
    await this.wait();
    entry.push(new Uint8Array(0), true);
    await this.wait();
    return size;
  }

  async addData(name: string, data: Uint8Array): Promise<void> {
    await this.wait();
    const entry = new ZipPassThrough(name);
    this.zip.add(entry);
    await this.wait();
    entry.push(data, true);
    await this.wait();
  }

  async end(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await this.wait();
    this.zip.end();
    if (this.zipError) throw this.zipError;
    if (this.needsDrain) await this.wait();
    if (!this.res.destroyed && !this.res.writableEnded) this.res.end();
  }
}
