import { get, run, nowIso } from './db.ts';
import { getSetting, setSetting } from './settings.ts';

/** 本地 ComfyUI 连接配置；模型清单由 ComfyUI 的 /object_info 提供，无需本地路径。 */
export interface ComfyLocalConfig {
  host: string;
  port: number;
}

export class ComfyConfigError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ComfyConfigError';
  }
}

const SETTING_KEY = 'comfyui.local';
const LOCAL_PROVIDER_ID = 'comfyui-local';

function defaultFromProvider(): ComfyLocalConfig {
  let host = '127.0.0.1';
  let port = 8188;
  const row = get<{ base_url: string }>('SELECT base_url FROM providers WHERE id = ?', LOCAL_PROVIDER_ID);
  if (row?.base_url) {
    try {
      const url = new URL(row.base_url);
      if (url.hostname) host = url.hostname.replace(/^\[|\]$/g, '');
      if (url.port) port = Number(url.port) || port;
      else if (url.protocol === 'https:') port = 443;
      else if (url.protocol === 'http:') port = 80;
    } catch { /* keep defaults */ }
  }
  return { host, port };
}

export function comfyBaseUrl(config: ComfyLocalConfig): string {
  const host = config.host.includes(':') && !config.host.startsWith('[') ? `[${config.host}]` : config.host;
  return `http://${host}:${config.port}`;
}

/** 读取当前生效的 ComfyUI 本地配置；未保存过时按供应商地址给出默认值。 */
export function getComfyConfig(): ComfyLocalConfig {
  const base = defaultFromProvider();
  const saved = getSetting<Partial<ComfyLocalConfig> | null>(SETTING_KEY, null);
  if (!saved || typeof saved !== 'object') return base;
  return {
    host: typeof saved.host === 'string' && saved.host.trim() ? saved.host.trim() : base.host,
    port: Number.isInteger(saved.port) && Number(saved.port) >= 1 && Number(saved.port) <= 65535 ? Number(saved.port) : base.port,
  };
}

export function validateComfyConfig(body: any): ComfyLocalConfig {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ComfyConfigError('ComfyUI 配置无效');
  const host = typeof body.host === 'string' ? body.host.trim() : '';
  if (!host || host.length > 255 || /[\s/\\]/.test(host) || !/^[A-Za-z0-9._:\-\[\]]+$/.test(host)) {
    throw new ComfyConfigError('主机地址无效，请填写主机名或 IP（例如 127.0.0.1）');
  }
  const port = Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ComfyConfigError('端口须为 1–65535 的整数');
  return { host, port };
}

/** 保存配置，并把「本地 ComfyUI」供应商的 Base URL 同步为新的主机与端口。 */
export function saveComfyConfig(body: any): ComfyLocalConfig {
  const config = validateComfyConfig(body);
  setSetting(SETTING_KEY, config);
  if (get('SELECT id FROM providers WHERE id = ?', LOCAL_PROVIDER_ID)) {
    run('UPDATE providers SET base_url = ?, updated_at = ? WHERE id = ?', comfyBaseUrl(config), nowIso(), LOCAL_PROVIDER_ID);
  }
  return config;
}
