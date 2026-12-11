import { getSetting, setSetting } from './settings.ts';
import { upstreamFetch } from './net.ts';
import { getProvider, absUrl, type Provider } from './providers.ts';
import { run, nowIso } from './db.ts';
import { cleanKey } from './util.ts';

/* ------------------------------------------------------------------
 * PixelGate 账号能力（登录 / 签到 / 余额 / 我的密钥 / 账号视角模型清单）
 * 会话存在 settings: account.<providerId>，由老项目 .pixelgate-session.json 迁移
 * ------------------------------------------------------------------ */
export interface AccountState { token: string; refreshToken: string; user: any; savedAt: number }

const key = (pid: string) => `account.${pid}`;
export const loadAccount = (pid: string): AccountState => ({ token: '', refreshToken: '', user: null, savedAt: 0, ...getSetting<Partial<AccountState>>(key(pid), {}) });
export function saveAccount(pid: string, patch: Partial<AccountState>) {
  setSetting(key(pid), { ...loadAccount(pid), ...patch, savedAt: Date.now() });
}

function setProviderKey(pid: string, apiKey: string) {
  run('UPDATE providers SET api_key = ?, updated_at = ? WHERE id = ?', apiKey, nowIso(), pid);
}

const apiBase = (p: Provider) => absUrl(p, '/api');

async function accountFetch(p: Provider, pathname: string, { method = 'GET', body, retry = true }: { method?: string; body?: unknown; retry?: boolean } = {}): Promise<Response> {
  const call = () => {
    const st = loadAccount(p.id);
    return upstreamFetch(`${apiBase(p)}${pathname}`, {
      method,
      headers: {
        ...(st.token ? { Authorization: `Bearer ${st.token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    }, { label: `${p.name} ${pathname}`, attempts: 1, useProxy: p.useProxy });
  };
  let resp = await call();
  if (resp.status === 401 && retry) {
    resp.body?.cancel().catch(() => {});
    if (await refresh(p)) resp = await call();
  }
  return resp;
}

async function refresh(p: Provider): Promise<boolean> {
  const st = loadAccount(p.id);
  if (!st.refreshToken) return false;
  try {
    const resp = await upstreamFetch(`${apiBase(p)}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: st.refreshToken }),
      signal: AbortSignal.timeout(15000),
    }, { label: `${p.name} 刷新登录`, attempts: 1, useProxy: p.useProxy });
    if (!resp.ok) return false;
    const json: any = await resp.json().catch(() => null);
    if (!json?.token) return false;
    saveAccount(p.id, { token: json.token, refreshToken: json.refresh_token || st.refreshToken });
    return true;
  } catch {
    return false;
  }
}

function errMsg(json: any, status: number): string {
  const msg = json?.error?.message || json?.message || json?.error;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  const map: Record<number, string> = { 400: '请求参数无效', 401: '登录已失效，请重新登录', 402: '余额不足', 403: '权限不足', 409: '与当前状态冲突（可能已签到）', 429: '请求过于频繁' };
  return map[status] || `账号接口返回 HTTP ${status}`;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function jsonOrThrow(resp: Response) {
  const json: any = await resp.json().catch(() => null);
  if (!resp.ok) throw new HttpError(resp.status, errMsg(json, resp.status));
  return json || {};
}

/** 统一分发：/api/providers/:id/account/:action */
export async function accountAction(pid: string, action: string, method: string, body: any): Promise<any> {
  const p = getProvider(pid);
  if (!p) throw new HttpError(404, '供应商不存在');
  if (p.options.account !== 'pixelgate') throw new HttpError(400, '该供应商没有账号功能');
  const st = loadAccount(pid);
  const needLogin = () => { if (!loadAccount(pid).token) throw new HttpError(401, '请先登录账号'); };

  switch (action) {
    case 'session':
      return { loggedIn: Boolean(st.token), user: st.user, hasKey: Boolean(p.apiKey), keyTail: p.apiKey.slice(-4), savedAt: st.savedAt };

    case 'login': {
      const username = String(body?.username || '').trim();
      const password = String(body?.password || '');
      if (!username || !password) throw new HttpError(400, '请填写账号和密码');
      const resp = await upstreamFetch(`${apiBase(p)}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, remember_me: true }),
        signal: AbortSignal.timeout(25000),
      }, { label: `${p.name} 登录`, attempts: 1, useProxy: p.useProxy });
      const json: any = await resp.json().catch(() => null);
      if (!resp.ok || !json?.token) throw new HttpError(resp.ok ? 502 : resp.status, errMsg(json, resp.status));
      saveAccount(pid, { token: json.token, refreshToken: json.refresh_token || '', user: json.user || null });
      return { ok: true, user: json.user || null };
    }

    case 'logout':
      if (st.token) await accountFetch(p, '/auth/logout', { method: 'POST', retry: false }).catch(() => null);
      saveAccount(pid, { token: '', refreshToken: '', user: null });
      return { ok: true };

    case 'checkin': {
      needLogin();
      const m = method === 'POST' ? 'POST' : 'GET';
      const json = await jsonOrThrow(await accountFetch(p, '/me/checkin', { method: m }));
      if (m === 'POST') accountAction(pid, 'account', 'GET', null).catch(() => null);
      return json;
    }

    case 'account': {
      needLogin();
      const json = await jsonOrThrow(await accountFetch(p, '/auth/me'));
      if (json.user) saveAccount(pid, { user: json.user });
      const u = json.user || {};
      return {
        user: json.user || null,
        balance: Number(u.balance) || 0,
        detail: {
          recharge: Number(u.balance_recharge ?? u.balanceRecharge) || 0,
          gift: Number(u.balance_gift ?? u.balanceGift) || 0,
          held: Number(u.balance_held ?? u.balanceHeld) || 0,
        },
      };
    }

    case 'keys': {
      needLogin();
      if (method === 'POST') {
        const name = String(body?.name || '').trim() || 'pixelcraft';
        const json = await jsonOrThrow(await accountFetch(p, '/me/keys', { method: 'POST', body: { name } }));
        if (!json.key) throw new HttpError(502, '上游没有返回密钥');
        setProviderKey(pid, json.key);
        return { ok: true, keyTail: String(json.key).slice(-4), name };
      }
      const json = await jsonOrThrow(await accountFetch(p, '/me/keys'));
      return { keys: Array.isArray(json.keys) ? json.keys : [] };
    }

    case 'key': {
      if (method === 'DELETE') { setProviderKey(pid, ''); return { ok: true }; }
      const k = cleanKey(body?.key || '');
      if (!k) throw new HttpError(400, '请粘贴密钥');
      setProviderKey(pid, k);
      return { ok: true, keyTail: k.slice(-4) };
    }

    case 'models': {
      needLogin();
      const json = await jsonOrThrow(await accountFetch(p, '/me/models'));
      const items: any[] = Array.isArray(json.models) ? json.models : [];
      const ids = items
        .filter((m) => m && (m.kind === 'image' || m.capability === 'image' || /image/i.test(String(m.slug || m.id || ''))))
        .map((m) => String(m.slug || m.id || ''))
        .filter(Boolean);
      return { models: [...new Set(ids)] };
    }
  }
  throw new HttpError(404, `未知账号操作 ${action}`);
}
