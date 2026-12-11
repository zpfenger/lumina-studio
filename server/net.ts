import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { getSetting } from './settings.ts';
import { UPSTREAM_TIMEOUT } from './config.ts';
import { sleep } from './util.ts';

/* ------------------------------------------------------------------
 * 出站请求：可选本地 http 代理（CONNECT 隧道）+ 网关错误自动重试
 * 代理地址存于 settings.proxy（由老项目 proxy.txt 迁移而来）
 * ------------------------------------------------------------------ */

export interface ProxySetting { url: string; enabled: boolean }

export function proxySetting(): ProxySetting {
  return { url: '', enabled: false, ...getSetting<Partial<ProxySetting>>('proxy', {}) };
}

export function normalizeProxyUrl(raw: string): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  if (u.protocol !== 'http:') throw new Error(`不支持 ${u.protocol} 代理，只支持 http://`);
  return s;
}

function activeProxy(): string {
  const p = proxySetting();
  if (!p.enabled || !p.url) return '';
  try { return normalizeProxyUrl(p.url); } catch { return ''; }
}

const agents = new Map<string, https.Agent>();

function tunnelAgent(proxyUrl: string): https.Agent {
  const hit = agents.get(proxyUrl);
  if (hit) return hit;
  const proxy = new URL(proxyUrl);
  const auth = proxy.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : '';
  const agent = new https.Agent({ keepAlive: false });
  (agent as any).createConnection = (options: any, cb: (err: Error | null, socket?: any) => void) => {
    let settled = false;
    const done = (err: Error | null, socket?: any) => {
      if (settled) return;
      settled = true;
      cb(err, socket);
    };
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: `${options.host}:${options.port || 443}`,
      headers: auth ? { 'Proxy-Authorization': auth } : {},
      timeout: 20000,
    });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        done(new Error(`代理拒绝建连（CONNECT ${res.statusCode}），请确认代理已启动、端口正确`));
        return;
      }
      const secure = tls.connect({ socket, servername: options.servername || String(options.host).split(':')[0] });
      secure.once('secureConnect', () => done(null, secure));
      secure.once('error', (err) => done(err));
    });
    req.once('timeout', () => req.destroy(new Error('连接本地代理超时')));
    req.once('error', (err) => done(err));
    req.end();
  };
  agents.set(proxyUrl, agent);
  return agent;
}

async function toBodyBuffer(body: any): Promise<{ buf: Buffer | null; contentType: string }> {
  if (body == null) return { buf: null, contentType: '' };
  if (typeof body === 'string') return { buf: Buffer.from(body, 'utf8'), contentType: '' };
  if (Buffer.isBuffer(body)) return { buf: body, contentType: '' };
  const probe = new Response(body);
  return { buf: Buffer.from(await probe.arrayBuffer()), contentType: probe.headers.get('content-type') || '' };
}

async function proxyFetch(proxyUrl: string, url: string, init: RequestInit = {}): Promise<Response> {
  if (!/^https:/i.test(url)) return fetch(url, init);
  const { buf, contentType } = await toBodyBuffer(init.body);
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
  if (contentType) headers['Content-Type'] = contentType;
  if (buf) headers['Content-Length'] = String(buf.length);

  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = https.request(url, { method: init.method || 'GET', headers, agent: tunnelAgent(proxyUrl) }, resolve);
    req.setTimeout(UPSTREAM_TIMEOUT, () => req.destroy(new Error('上游接口响应超时，请稍后重试')));
    req.once('error', reject);
    const signal = init.signal;
    if (signal) {
      const abort = () => req.destroy(new Error('请求已中断'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    req.end(buf || undefined);
  });

  const status = res.statusCode || 0;
  const outHeaders = new Headers();
  for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') outHeaders.set(k, v);
  if (status === 204 || status === 205 || status === 304) {
    res.resume();
    return new Response(null, { status, headers: outHeaders });
  }
  return new Response(Readable.toWeb(res) as any, { status, headers: outHeaders });
}

const RETRY_STATUS = new Set([429, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526]);

export interface FetchOpts { label?: string; attempts?: number; useProxy?: boolean }

export async function upstreamFetch(url: string, init: RequestInit = {}, opts: FetchOpts = {}): Promise<Response> {
  const { label = '上游', attempts = 3, useProxy = true } = opts;
  const proxy = useProxy ? activeProxy() : '';
  const total = Math.max(1, attempts);
  let lastError: unknown;
  for (let i = 1; i <= total; i += 1) {
    try {
      const resp = await (proxy ? proxyFetch(proxy, url, init) : fetch(url, init));
      if (!RETRY_STATUS.has(resp.status) || i === total) return resp;
      console.warn(`  [retry] ${label} 返回 HTTP ${resp.status}，${i + 1}/${total} 次重试…`);
      resp.body?.cancel().catch(() => {});
    } catch (err: any) {
      lastError = err;
      if (init.signal?.aborted || i === total) throw err;
      console.warn(`  [retry] ${label} 请求失败（${err?.message}），${i + 1}/${total} 次重试…`);
    }
    await sleep(1200 * i);
  }
  throw lastError;
}

const CF_ERRORS: Record<number, string> = {
  520: '源站返回了未知错误',
  521: '源站已宕机',
  522: '源站连接超时',
  523: '源站不可达',
  524: '源站在 100 秒内没有返回数据（超时）',
  525: '与源站的 SSL 握手失败',
  526: '源站证书无效',
};

/** 把上游错误统一成可读的一句话 */
export async function upstreamError(resp: Response): Promise<{ status: number; message: string; raw: string }> {
  let message: any = `接口返回 ${resp.status}`;
  const text = (await resp.text().catch(() => '')).trim();
  if (text) {
    try {
      const json = JSON.parse(text);
      message = json?.error?.message || json?.message || json?.error || text.slice(0, 400);
      if (typeof message === 'object') message = JSON.stringify(message);
    } catch {
      message = text.slice(0, 400);
    }
  }
  const codeMatch = /error code:\s*(\d{3})/i.exec(String(message));
  const code = Number(codeMatch?.[1]) || (CF_ERRORS[resp.status] ? resp.status : 0);
  const desc = CF_ERRORS[code] || ([500, 502, 503, 504].includes(code) ? '源站暂时不可用（网关错误）' : '');
  if (code && desc) {
    message = `上游网关 ${code}：${desc}。这是上游服务端问题，不是密钥失效或本地网络故障，可稍后重试或换供应商`;
  } else if (/<!(doctype|html)|<title>|cloudflare|bad gateway/i.test(String(message))) {
    message = [502, 503, 504].includes(resp.status)
      ? `上游网关 ${resp.status}（上游服务端故障），请稍后重试或换供应商`
      : `上游返回错误页（HTTP ${resp.status}），请稍后重试`;
  }
  return { status: resp.status, message: String(message), raw: text.slice(0, 2000) };
}
