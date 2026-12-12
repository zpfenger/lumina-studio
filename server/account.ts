import { getSetting, setSetting } from './settings.ts';
import { upstreamFetch } from './net.ts';
import { getProvider, absUrl, type Provider } from './providers.ts';
import { run, nowIso } from './db.ts';
import { cleanKey } from './util.ts';
import { runInteractiveOAuth, cancelActiveOAuth } from './oauth-browser.ts';

/* ------------------------------------------------------------------
 * 账号型通道能力（登录 / 签到 / 余额 / 密钥）
 * 支持：
 * - pixelgate : Bearer JWT (/api/auth/*, /api/me/*)
 * - mengmaai  : Bearer JWT (/api/v1/auth/*, /api/v1/checkin/*) + 支持粘贴 token
 * - lupi      : Cookie 会话 (/auth/account-login, /api/me, /api/me/checkin) + 支持粘贴 Cookie
 * 会话存在 settings: account.<providerId>
 * ------------------------------------------------------------------ */
export type AccountDriver = 'pixelgate' | 'mengmaai' | 'lupi';

export interface AccountState {
  token: string;
  refreshToken: string;
  user: any;
  savedAt: number;
}

export interface NormalizedAccountInfo {
  driver: AccountDriver;
  username: string;
  balance: number;
  unit: string;
  currencyPrefix?: string;
  checkedInToday?: boolean;
  streakDays?: number;
  chances?: number;
  detail?: {
    recharge?: number;
    gift?: number;
    held?: number;
    totalGenerated?: number;
    checkinEnabled?: boolean;
  };
  user: any;
}

const key = (pid: string) => `account.${pid}`;

export const loadAccount = (pid: string): AccountState => ({
  token: '',
  refreshToken: '',
  user: null,
  savedAt: 0,
  ...getSetting<Partial<AccountState>>(key(pid), {}),
});

export function saveAccount(pid: string, patch: Partial<AccountState>) {
  setSetting(key(pid), { ...loadAccount(pid), ...patch, savedAt: Date.now() });
}

function setProviderKey(pid: string, apiKey: string) {
  run('UPDATE providers SET api_key = ?, updated_at = ? WHERE id = ?', apiKey, nowIso(), pid);
}

export function resolveAccountDriver(p: Provider): AccountDriver | null {
  const acc = (p.options.account || '').toLowerCase();
  if (acc === 'pixelgate' || acc === 'mengmaai' || acc === 'lupi') return acc;
  const host = (p.baseUrl || '').toLowerCase();
  if (host.includes('mengmaai.pro')) return 'mengmaai';
  if (host.includes('image.mlgb7.com')) return 'lupi';
  return null;
}

function errMsg(json: any, status: number): string {
  const msg = json?.detail?.error || json?.detail?.message || (typeof json?.detail === 'string' ? json.detail : '')
    || json?.error?.message || json?.message || json?.error;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  const map: Record<number, string> = {
    400: '请求参数无效',
    401: '登录已失效，请重新登录',
    402: '余额不足',
    403: '权限不足或会话已失效，请重新登录',
    409: '与当前状态冲突（可能今日已签到）',
    429: '请求过于频繁',
  };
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

function extractCookies(resp: Response): string {
  const getSetCookie = (resp.headers as any).getSetCookie;
  const list: string[] = typeof getSetCookie === 'function'
    ? getSetCookie.call(resp.headers)
    : (resp.headers.get('set-cookie') ? [resp.headers.get('set-cookie')!] : []);
  const pairs = list
    .map((line) => line.split(';')[0]?.trim())
    .filter((kv) => kv && kv.includes('='));
  return pairs.join('; ');
}

function fmtMoney(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number(n.toFixed(4)).toString();
}

/* ==================================================================
 * 1. PixelGate 驱动
 * ================================================================== */
const pgApiBase = (p: Provider) => absUrl(p, '/api');

async function pgRefresh(p: Provider): Promise<boolean> {
  const st = loadAccount(p.id);
  if (!st.refreshToken) return false;
  try {
    const resp = await upstreamFetch(`${pgApiBase(p)}/auth/refresh`, {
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

async function pgFetch(
  p: Provider,
  pathname: string,
  { method = 'GET', body, retry = true }: { method?: string; body?: unknown; retry?: boolean } = {},
): Promise<Response> {
  const call = () => {
    const st = loadAccount(p.id);
    return upstreamFetch(`${pgApiBase(p)}${pathname}`, {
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
    if (await pgRefresh(p)) resp = await call();
  }
  return resp;
}

function normalizePg(u: any): NormalizedAccountInfo {
  const user = u || {};
  return {
    driver: 'pixelgate',
    username: String(user.username || user.email || '-'),
    balance: Number(user.balance) || 0,
    unit: '点',
    checkedInToday: user.checked_in_today ?? undefined,
    detail: {
      recharge: Number(user.balance_recharge ?? user.balanceRecharge) || 0,
      gift: Number(user.balance_gift ?? user.balanceGift) || 0,
      held: Number(user.balance_held ?? user.balanceHeld) || 0,
    },
    user,
  };
}

async function pgAction(p: Provider, action: string, method: string, body: any) {
  const st = loadAccount(p.id);
  const needLogin = () => { if (!loadAccount(p.id).token) throw new HttpError(401, '请先登录账号'); };

  switch (action) {
    case 'session':
      return {
        driver: 'pixelgate',
        loggedIn: Boolean(st.token),
        user: st.user,
        account: st.token && st.user ? normalizePg(st.user) : null,
        hasKey: Boolean(p.apiKey),
        keyTail: p.apiKey.slice(-4),
        savedAt: st.savedAt,
      };

    case 'login': {
      const username = String(body?.username || '').trim();
      const password = String(body?.password || '');
      if (!username || !password) throw new HttpError(400, '请填写账号和密码');
      const resp = await upstreamFetch(`${pgApiBase(p)}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, remember_me: true }),
        signal: AbortSignal.timeout(25000),
      }, { label: `${p.name} 登录`, attempts: 1, useProxy: p.useProxy });
      const json: any = await resp.json().catch(() => null);
      if (!resp.ok || !json?.token) throw new HttpError(resp.ok ? 502 : resp.status, errMsg(json, resp.status));
      saveAccount(p.id, { token: json.token, refreshToken: json.refresh_token || '', user: json.user || null });
      return { ok: true, user: json.user || null, account: normalizePg(json.user) };
    }

    case 'logout':
      if (st.token) await pgFetch(p, '/auth/logout', { method: 'POST', retry: false }).catch(() => null);
      saveAccount(p.id, { token: '', refreshToken: '', user: null });
      return { ok: true };

    case 'checkin': {
      needLogin();
      const m = method === 'POST' ? 'POST' : 'GET';
      const json = await jsonOrThrow(await pgFetch(p, '/me/checkin', { method: m }));
      if (m === 'POST') pgAction(p, 'account', 'GET', null).catch(() => null);
      return {
        ...json,
        message: json.message || (json.amount ? `签到成功！获得 ${json.amount} 点赠额` : '签到成功'),
      };
    }

    case 'account': {
      needLogin();
      const json = await jsonOrThrow(await pgFetch(p, '/auth/me'));
      if (json.user) saveAccount(p.id, { user: json.user });
      const info = normalizePg(json.user);
      return { ...info, user: json.user || null };
    }

    case 'keys': {
      needLogin();
      if (method === 'POST') {
        const name = String(body?.name || '').trim() || 'pixelcraft';
        const json = await jsonOrThrow(await pgFetch(p, '/me/keys', { method: 'POST', body: { name } }));
        if (!json.key) throw new HttpError(502, '上游没有返回密钥');
        setProviderKey(p.id, json.key);
        return { ok: true, keyTail: String(json.key).slice(-4), name };
      }
      const json = await jsonOrThrow(await pgFetch(p, '/me/keys'));
      return { keys: Array.isArray(json.keys) ? json.keys : [] };
    }

    case 'key': {
      if (method === 'DELETE') { setProviderKey(p.id, ''); return { ok: true }; }
      const k = cleanKey(body?.key || '');
      if (!k) throw new HttpError(400, '请粘贴密钥');
      setProviderKey(p.id, k);
      return { ok: true, keyTail: k.slice(-4) };
    }

    case 'models': {
      needLogin();
      const json = await jsonOrThrow(await pgFetch(p, '/me/models'));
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

/* ==================================================================
 * 2. Mengma AI (mengmaai.pro) 驱动
 * ================================================================== */
const mmApiBase = (p: Provider) => absUrl(p, '/api/v1');

async function mmUnwrap(resp: Response) {
  const json: any = await resp.json().catch(() => null);
  const env = json && typeof json === 'object' && 'code' in json ? json : null;
  if (!resp.ok || (env && env.code !== 0)) {
    throw new HttpError(resp.status && resp.status >= 400 ? resp.status : 400, errMsg(env || json, resp.status));
  }
  return env ? env.data : (json || {});
}

async function mmRefresh(p: Provider): Promise<boolean> {
  const st = loadAccount(p.id);
  if (!st.refreshToken) return false;
  try {
    const resp = await upstreamFetch(`${mmApiBase(p)}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: st.refreshToken }),
      signal: AbortSignal.timeout(15000),
    }, { label: `${p.name} 刷新登录`, attempts: 1, useProxy: p.useProxy });
    if (!resp.ok) return false;
    const raw: any = await resp.json().catch(() => null);
    const data = raw?.data ?? raw;
    if (!data?.access_token) return false;
    saveAccount(p.id, { token: data.access_token, refreshToken: data.refresh_token || st.refreshToken });
    return true;
  } catch {
    return false;
  }
}

async function mmFetch(
  p: Provider,
  pathname: string,
  { method = 'GET', body, retry = true }: { method?: string; body?: unknown; retry?: boolean } = {},
): Promise<Response> {
  const call = () => {
    const st = loadAccount(p.id);
    return upstreamFetch(`${mmApiBase(p)}${pathname}`, {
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
    if (await mmRefresh(p)) resp = await call();
  }
  return resp;
}

function normalizeMm(userObj: any, checkinStatus?: any): NormalizedAccountInfo {
  const u = userObj?.user ?? userObj ?? {};
  const state = checkinStatus?.state || u._checkinState || {};
  const rawBal = checkinStatus?.balance ?? u.balance ?? 0;
  return {
    driver: 'mengmaai',
    username: String(u.username || u.name || u.email || '-'),
    balance: Number(Number(rawBal).toFixed(4)) || 0,
    unit: '元',
    currencyPrefix: '¥',
    checkedInToday: Boolean(state.checked_in_today),
    streakDays: Number(state.current_streak) || 0,
    chances: Number(state.chances) || 0,
    detail: {
      checkinEnabled: checkinStatus?.config?.enabled ?? true,
    },
    user: u,
  };
}

async function mmAction(p: Provider, action: string, method: string, body: any) {
  const st = loadAccount(p.id);
  const needLogin = () => { if (!loadAccount(p.id).token) throw new HttpError(401, '请先登录 MengMa AI 账号'); };

  switch (action) {
    case 'session':
      return {
        driver: 'mengmaai',
        loggedIn: Boolean(st.token),
        user: st.user,
        account: st.token && st.user ? normalizeMm(st.user) : null,
        hasKey: Boolean(p.apiKey),
        keyTail: p.apiKey.slice(-4),
        savedAt: st.savedAt,
      };

    case 'login': {
      // 支持两种方式：1) 邮箱 + 密码登录；2) 直接粘贴网页端 access_token（适合 Linux DO 第三方登录用户）
      const rawToken = String(body?.credential || body?.token || '').trim().replace(/^Bearer\s+/i, '');
      if (rawToken) {
        const resp = await upstreamFetch(`${mmApiBase(p)}/auth/me`, {
          headers: { Authorization: `Bearer ${rawToken}` },
          signal: AbortSignal.timeout(20000),
        }, { label: `${p.name} 凭据校验`, attempts: 1, useProxy: p.useProxy });
        const me = await mmUnwrap(resp);
        const user = me?.user ?? me;
        saveAccount(p.id, { token: rawToken, refreshToken: String(body?.refreshToken || '').trim(), user });
        const status = await mmFetch(p, '/checkin/status').then(mmUnwrap).catch(() => null);
        if (status?.state) saveAccount(p.id, { user: { ...user, balance: status.balance ?? user.balance, _checkinState: status.state } });
        return { ok: true, user, account: normalizeMm(user, status) };
      }

      const email = String(body?.email || body?.username || '').trim();
      const password = String(body?.password || '');
      if (!email || !password) throw new HttpError(400, '请填写邮箱和密码，或切换为「凭据登录」粘贴 Token');
      const resp = await upstreamFetch(`${mmApiBase(p)}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(25000),
      }, { label: `${p.name} 登录`, attempts: 1, useProxy: p.useProxy });
      const data = await mmUnwrap(resp);
      if (data?.requires_2fa) throw new HttpError(400, '该账号开启了 2FA 两步验证，请切换「凭据登录」粘贴网页端 access_token');
      if (!data?.access_token) throw new HttpError(502, '登录响应缺少 access_token');
      saveAccount(p.id, { token: data.access_token, refreshToken: data.refresh_token || '', user: data.user || null });
      const me = await mmFetch(p, '/auth/me').then(mmUnwrap).catch(() => data.user || {});
      const user = me?.user ?? me;
      const status = await mmFetch(p, '/checkin/status').then(mmUnwrap).catch(() => null);
      const mergedUser = { ...user, balance: status?.balance ?? user?.balance, _checkinState: status?.state };
      saveAccount(p.id, { user: mergedUser });
      return { ok: true, user: mergedUser, account: normalizeMm(mergedUser, status) };
    }

    case 'oauth-cancel':
      cancelActiveOAuth(p.id);
      return { ok: true };

    case 'oauth-linuxdo': {
      const origin = p.baseUrl.replace(/\/+$/, '');
      const startUrl = `${origin}/api/v1/auth/oauth/linuxdo/start?redirect=%2F`;
      const result = await runInteractiveOAuth({
        providerId: p.id,
        startUrl,
        targetOrigin: origin,
        useProxy: p.useProxy,
        mode: 'mengmaai',
        verify: async ({ token, refreshToken }) => {
          if (!token) return null;
          const resp = await upstreamFetch(`${mmApiBase(p)}/auth/me`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15000),
          }, { label: `${p.name} OAuth 校验`, attempts: 1, useProxy: p.useProxy });
          if (!resp.ok) return null;
          const me = await mmUnwrap(resp).catch(() => null);
          const user = me?.user ?? me;
          if (!user || typeof user !== 'object') return null;
          return { token, refreshToken: refreshToken || '', user };
        },
      });
      saveAccount(p.id, { token: result.token || '', refreshToken: result.refreshToken || '', user: result.user });
      const status = await mmFetch(p, '/checkin/status').then(mmUnwrap).catch(() => null);
      const mergedUser = { ...result.user, balance: status?.balance ?? result.user?.balance, _checkinState: status?.state };
      saveAccount(p.id, { user: mergedUser });
      return { ok: true, user: mergedUser, account: normalizeMm(mergedUser, status) };
    }

    case 'logout':
      saveAccount(p.id, { token: '', refreshToken: '', user: null });
      return { ok: true };

    case 'account': {
      needLogin();
      const [me, status] = await Promise.all([
        mmFetch(p, '/auth/me').then(mmUnwrap),
        mmFetch(p, '/checkin/status').then(mmUnwrap).catch(() => null),
      ]);
      const u = me?.user ?? me ?? {};
      const mergedUser = { ...u, balance: status?.balance ?? u.balance, _checkinState: status?.state };
      saveAccount(p.id, { user: mergedUser });
      return normalizeMm(mergedUser, status);
    }

    case 'checkin': {
      needLogin();
      if (method !== 'POST') {
        return await mmFetch(p, '/checkin/status').then(mmUnwrap);
      }
      const res = await mmFetch(p, '/checkin/checkin', { method: 'POST' }).then(mmUnwrap);
      const reward = Number(res?.reward_balance ?? res?.reward ?? 0);
      const chances = Number(res?.chances_awarded ?? 0);
      const parts = ['签到成功'];
      if (reward > 0) parts.push(`余额 +¥${fmtMoney(reward)}`);
      if (chances > 0) parts.push(`开盒次数 +${chances}`);
      await mmAction(p, 'account', 'GET', null).catch(() => null);
      return { ...res, message: parts.join('，') };
    }

    case 'draw': {
      needLogin();
      const res = await mmFetch(p, '/checkin/draw', { method: 'POST' }).then(mmUnwrap);
      const draw = res?.draw || {};
      const amt = Number(draw?.amount ?? 0);
      const prize = draw?.prize_name || draw?.name || '';
      const message = amt > 0
        ? `盲盒开启成功！${prize ? `${prize}，` : ''}余额 +¥${fmtMoney(amt)}`
        : (prize ? `盲盒开启结果：${prize}` : '盲盒已开启');
      await mmAction(p, 'account', 'GET', null).catch(() => null);
      return { ...res, message };
    }
  }
  throw new HttpError(404, `未知账号操作 ${action}`);
}

/* ==================================================================
 * 3. Lupi 主通道 (image.mlgb7.com) 驱动（Cookie 会话）
 * ================================================================== */
async function lupiFetch(
  p: Provider,
  pathname: string,
  { method = 'GET', body }: { method?: string; body?: unknown } = {},
): Promise<Response> {
  const st = loadAccount(p.id);
  return upstreamFetch(absUrl(p, pathname), {
    method,
    headers: {
      ...(st.token ? { Cookie: st.token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  }, { label: `${p.name} ${pathname}`, attempts: 1, useProxy: p.useProxy });
}

function normalizeLupi(u: any): NormalizedAccountInfo {
  const user = u || {};
  return {
    driver: 'lupi',
    username: String(user.name || user.username || (user.linuxdo_id ? `LinuxDO #${user.linuxdo_id}` : '-')),
    balance: Number(user.points) || 0,
    unit: '积分',
    checkedInToday: Boolean(user.checked_in_today),
    streakDays: Number(user.checkin_days) || 0,
    detail: {
      recharge: Number(user.total_recharge_amount) || 0,
      totalGenerated: Number(user.total_generated) || 0,
    },
    user,
  };
}

async function lupiAction(p: Provider, action: string, method: string, body: any) {
  const st = loadAccount(p.id);
  const needLogin = () => { if (!loadAccount(p.id).token) throw new HttpError(401, '请先登录 Lupi 账号'); };

  switch (action) {
    case 'session':
      return {
        driver: 'lupi',
        loggedIn: Boolean(st.token),
        user: st.user,
        account: st.token && st.user ? normalizeLupi(st.user) : null,
        hasKey: Boolean(p.apiKey),
        keyTail: p.apiKey.slice(-4),
        savedAt: st.savedAt,
      };

    case 'login': {
      // 支持两种方式：1) 账号密码 (/auth/account-login)；2) 粘贴浏览器 Cookie（适合 Linux DO 登录用户）
      const rawCookie = String(body?.credential || body?.cookie || '').trim().replace(/^Cookie:\s*/i, '');
      if (rawCookie) {
        const resp = await upstreamFetch(absUrl(p, '/api/me'), {
          headers: { Cookie: rawCookie },
          signal: AbortSignal.timeout(20000),
        }, { label: `${p.name} Cookie 校验`, attempts: 1, useProxy: p.useProxy });
        const me = await jsonOrThrow(resp);
        saveAccount(p.id, { token: rawCookie, refreshToken: '', user: me });
        return { ok: true, user: me, account: normalizeLupi(me) };
      }

      const username = String(body?.username || '').trim();
      const password = String(body?.password || '');
      if (!username || !password) throw new HttpError(400, '请填写账号和密码，或切换「Cookie 登录」');
      const resp = await upstreamFetch(absUrl(p, '/auth/account-login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(25000),
      }, { label: `${p.name} 登录`, attempts: 1, useProxy: p.useProxy });
      const json: any = await resp.json().catch(() => null);
      if (!resp.ok) throw new HttpError(resp.status, errMsg(json, resp.status));
      const cookie = extractCookies(resp);
      if (!cookie) throw new HttpError(502, '上游登录未返回会话 Cookie');
      saveAccount(p.id, { token: cookie, refreshToken: '', user: null });
      const me = await lupiFetch(p, '/api/me').then(jsonOrThrow);
      saveAccount(p.id, { user: me });
      return { ok: true, user: me, account: normalizeLupi(me) };
    }

    case 'oauth-cancel':
      cancelActiveOAuth(p.id);
      return { ok: true };

    case 'oauth-linuxdo': {
      const origin = p.baseUrl.replace(/\/+$/, '');
      const startUrl = `${origin}/auth/linuxdo?terms_accepted=true`;
      const result = await runInteractiveOAuth({
        providerId: p.id,
        startUrl,
        targetOrigin: origin,
        useProxy: p.useProxy,
        mode: 'lupi',
        verify: async ({ cookie }) => {
          if (!cookie) return null;
          const resp = await upstreamFetch(absUrl(p, '/api/me'), {
            headers: { Cookie: cookie },
            signal: AbortSignal.timeout(15000),
          }, { label: `${p.name} OAuth 校验`, attempts: 1, useProxy: p.useProxy });
          if (!resp.ok) return null;
          const me = await resp.json().catch(() => null);
          if (!me || typeof me !== 'object' || me.points === undefined) return null;
          return { cookie, user: me };
        },
      });
      saveAccount(p.id, { token: result.cookie || '', refreshToken: '', user: result.user });
      return { ok: true, user: result.user, account: normalizeLupi(result.user) };
    }

    case 'logout':
      if (st.token) await lupiFetch(p, '/auth/logout', { method: 'POST' }).catch(() => null);
      saveAccount(p.id, { token: '', refreshToken: '', user: null });
      return { ok: true };

    case 'account': {
      needLogin();
      const me = await jsonOrThrow(await lupiFetch(p, '/api/me'));
      saveAccount(p.id, { user: me });
      return normalizeLupi(me);
    }

    case 'checkin': {
      needLogin();
      const res = await jsonOrThrow(await lupiFetch(p, '/api/me/checkin', { method: 'POST' }));
      await lupiAction(p, 'account', 'GET', null).catch(() => null);
      const message = res.awarded
        ? `签到成功！获得 ${res.reward ?? ''} 积分`
        : (res.message || '今日已签到');
      return { ...res, message };
    }

    case 'keys': {
      needLogin();
      if (method === 'POST') {
        const json = await jsonOrThrow(await lupiFetch(p, '/api/me/api-key', { method: 'POST' }));
        const newKey = String(json?.api_key || json?.key || '').trim();
        if (!newKey) throw new HttpError(502, '上游没有返回密钥');
        setProviderKey(p.id, newKey);
        return { ok: true, keyTail: newKey.slice(-4) };
      }
      return await jsonOrThrow(await lupiFetch(p, '/api/me/api-key'));
    }
  }
  throw new HttpError(404, `未知账号操作 ${action}`);
}

/** 统一分发：/api/providers/:id/account/:action */
export async function accountAction(pid: string, action: string, method: string, body: any): Promise<any> {
  const p = getProvider(pid);
  if (!p) throw new HttpError(404, '供应商不存在');
  const driver = resolveAccountDriver(p);
  if (!driver) throw new HttpError(400, '该供应商没有账号功能');
  if (driver === 'pixelgate') return pgAction(p, action, method, body);
  if (driver === 'mengmaai') return mmAction(p, action, method, body);
  return lupiAction(p, action, method, body);
}
