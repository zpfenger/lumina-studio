import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { DATA_DIR } from './config.ts';
import { proxySetting } from './net.ts';

const PROFILE_DIR = path.join(DATA_DIR, 'oauth-browser-profile');

export interface OAuthSessionResult {
  token?: string;
  refreshToken?: string;
  cookie?: string;
  user?: any;
}

interface ActiveFlow {
  providerId: string;
  cancel: (reason?: string) => void;
}

let activeFlow: ActiveFlow | null = null;

export function cancelActiveOAuth(providerId?: string): boolean {
  if (!activeFlow) return false;
  if (providerId && activeFlow.providerId !== providerId) return false;
  activeFlow.cancel('已取消 Linux DO 登录');
  return true;
}

function findChromiumBinary(): string | null {
  const envBin = process.env.LUMINA_BROWSER_PATH || process.env.CHROME_PATH || '';
  if (envBin && fs.existsSync(envBin)) return envBin;

  const localApp = process.env.LOCALAPPDATA || '';
  const progFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const progFiles86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';

  const candidates = process.platform === 'win32'
    ? [
        path.join(progFiles86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(progFiles86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(progFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ]
      : [
          '/usr/bin/microsoft-edge',
          '/usr/bin/google-chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
        ];

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('无法分配本地调试端口'))));
    });
  });
}

function cdpCall(wsUrl: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 6000): Promise<any> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new Error('CDP timeout'))), timeoutMs);

    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        done(() => reject(err));
      }
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === id) {
          if (msg.error) done(() => reject(new Error(msg.error.message || 'CDP error')));
          else done(() => resolve(msg.result));
        }
      } catch { /* ignore */ }
    });
    ws.addEventListener('error', () => done(() => reject(new Error('CDP socket error'))));
    ws.addEventListener('close', () => done(() => reject(new Error('CDP socket closed'))));
  });
}

async function listTargets(port: number): Promise<any[]> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
    if (!resp.ok) return [];
    const list = await resp.json();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function closeBrowserGracefully(port: number, child: ChildProcess | null) {
  if (!child || child.killed) return;
  try {
    // 通过 CDP Browser.close 优雅退出，确保 Edge/Chrome 把 connect.linux.do 的登录 Cookie 完整落盘
    const resp = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (resp.ok) {
      const info: any = await resp.json().catch(() => null);
      if (info?.webSocketDebuggerUrl) {
        await cdpCall(info.webSocketDebuggerUrl, 'Browser.close', {}, 2000).catch(() => null);
      }
    }
  } catch { /* ignore */ }

  // 等待进程优雅退出落盘，最多 2.5 秒后再兜底强制结束
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.killed) return resolve();
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve();
    }, 2500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * 打开一个独立、可见的本地 Edge/Chrome 授权窗口，让用户直接完成 Linux DO OAuth 登录。
 * 登录回跳到目标站点后，自动读取会话凭据并校验，完成后自动关闭授权窗口。
 * 使用独立目录 data/oauth-browser-profile/，不会影响用户主浏览器，且后续登录可免输密码。
 */
export async function runInteractiveOAuth(opts: {
  providerId: string;
  startUrl: string;
  targetOrigin: string;
  useProxy: boolean;
  mode: 'mengmaai' | 'lupi';
  verify: (raw: { token?: string; refreshToken?: string; cookie?: string }) => Promise<OAuthSessionResult | null>;
  timeoutMs?: number;
}): Promise<OAuthSessionResult> {
  const bin = findChromiumBinary();
  if (!bin) {
    throw new Error('未检测到本机 Edge 或 Chrome 浏览器，请改用「凭据登录」粘贴 Token / Cookie');
  }

  // 若已有未结束的授权窗口，先关闭避免 profile 目录锁冲突
  if (activeFlow) {
    activeFlow.cancel('已被新的登录窗口替换');
    await new Promise((r) => setTimeout(r, 350));
  }

  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const port = await getFreePort();
  const proxy = proxySetting();
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${PROFILE_DIR}`,
    `--app=${opts.startUrl}`,
    '--window-size=540,740',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (opts.useProxy && proxy.enabled && proxy.url) {
    args.push(`--proxy-server=${proxy.url}`);
  }

  const child = spawn(bin, args, { stdio: 'ignore', windowsHide: false });
  const timeoutMs = opts.timeoutMs ?? 180_000;

  return await new Promise<OAuthSessionResult>((resolve, reject) => {
    let finished = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const rejectedFingerprints = new Set<string>();
    const deadline = Date.now() + timeoutMs;

    const cleanup = async () => {
      if (pollTimer) clearTimeout(pollTimer);
      await closeBrowserGracefully(port, child);
      if (activeFlow?.providerId === opts.providerId) activeFlow = null;
    };

    const finishOk = (res: OAuthSessionResult) => {
      if (finished) return;
      finished = true;
      cleanup().finally(() => resolve(res));
    };

    const finishErr = (message: string) => {
      if (finished) return;
      finished = true;
      cleanup().finally(() => reject(new Error(message)));
    };

    activeFlow = {
      providerId: opts.providerId,
      cancel: (reason) => finishErr(reason || '已取消 Linux DO 登录'),
    };

    child.on('error', (err) => finishErr(`启动登录窗口失败：${err.message}`));
    child.on('exit', () => {
      if (!finished) finishErr('登录窗口已关闭，未完成授权');
    });

    const poll = async () => {
      if (finished) return;
      if (Date.now() > deadline) {
        finishErr('Linux DO 登录超时（3 分钟），请重试');
        return;
      }

      try {
        const targets = await listTargets(port);
        const page = targets.find((t) => (
          t?.type === 'page'
          && typeof t.webSocketDebuggerUrl === 'string'
          && typeof t.url === 'string'
          && t.url.startsWith(opts.targetOrigin)
        ));

        if (page) {
          if (opts.mode === 'mengmaai') {
            const evalRes = await cdpCall(page.webSocketDebuggerUrl, 'Runtime.evaluate', {
              expression: "JSON.stringify({ t: localStorage.getItem('auth_token') || '', r: localStorage.getItem('refresh_token') || '' })",
              returnByValue: true,
            }).catch(() => null);
            const rawStr = evalRes?.result?.value;
            if (typeof rawStr === 'string' && rawStr) {
              const parsed = JSON.parse(rawStr);
              const token = String(parsed.t || '').trim();
              const refreshToken = String(parsed.r || '').trim();
              if (token && !rejectedFingerprints.has(token)) {
                const verified = await opts.verify({ token, refreshToken }).catch(() => null);
                if (verified) {
                  finishOk(verified);
                  return;
                }
                rejectedFingerprints.add(token);
              }
            }
          } else if (opts.mode === 'lupi') {
            const ckRes = await cdpCall(page.webSocketDebuggerUrl, 'Network.getCookies', {
              urls: [opts.targetOrigin],
            }).catch(() => null);
            const cookies: any[] = Array.isArray(ckRes?.cookies) ? ckRes.cookies : [];
            // 排除仅用于 OAuth 跳转的临时 state cookie
            const sessionCookies = cookies.filter((c) => c?.name && c?.value && !String(c.name).includes('oauth_state'));
            if (sessionCookies.length > 0) {
              const cookie = sessionCookies.map((c) => `${c.name}=${c.value}`).join('; ');
              if (!rejectedFingerprints.has(cookie)) {
                const verified = await opts.verify({ cookie }).catch(() => null);
                if (verified) {
                  finishOk(verified);
                  return;
                }
                rejectedFingerprints.add(cookie);
              }
            }
          }
        }
      } catch { /* 继续轮询 */ }

      if (!finished) {
        pollTimer = setTimeout(poll, 900);
      }
    };

    // 稍等浏览器启动完成后开始轮询
    pollTimer = setTimeout(poll, 1200);
  });
}
