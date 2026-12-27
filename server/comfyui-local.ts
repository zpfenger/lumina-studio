import fs from 'node:fs';
import path from 'node:path';
import { get, run, nowIso } from './db.ts';
import { getSetting, setSetting } from './settings.ts';

/** 本地 ComfyUI 配置：连接地址 + 本机模型目录（用于扫描底模 / CLIP / LoRA 列表）。 */
export interface ComfyLocalConfig {
  host: string;
  port: number;
  /** ComfyUI 主目录（含 models 文件夹与 extra_model_paths.yaml） */
  installDir: string;
  /** 可选：直接指定 models 目录，留空则使用 <installDir>/models */
  modelsDir: string;
}

export interface LocalComfyAssets {
  models: string[];
  clips: string[];
  loras: string[];
  /** 实际解析出的 models 目录 */
  modelsDir: string;
}

export class ComfyConfigError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ComfyConfigError';
  }
}

const SETTING_KEY = 'comfyui.local';
const MODEL_EXT = /\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i;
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
  return { host, port, installDir: '', modelsDir: '' };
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
    installDir: typeof saved.installDir === 'string' ? saved.installDir.trim() : '',
    modelsDir: typeof saved.modelsDir === 'string' ? saved.modelsDir.trim() : '',
  };
}

function cleanPath(value: unknown, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ComfyConfigError(`${label}须为字符串`);
  const raw = value.trim();
  if (!raw) return '';
  if (raw.length > 500 || raw.includes('\0')) throw new ComfyConfigError(`${label}无效`);
  return path.resolve(raw);
}

export function validateComfyConfig(body: any): ComfyLocalConfig {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ComfyConfigError('ComfyUI 配置无效');
  const host = typeof body.host === 'string' ? body.host.trim() : '';
  if (!host || host.length > 255 || /[\s/\\]/.test(host) || !/^[A-Za-z0-9._:\-\[\]]+$/.test(host)) {
    throw new ComfyConfigError('主机地址无效，请填写主机名或 IP（例如 127.0.0.1）');
  }
  const port = Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ComfyConfigError('端口须为 1–65535 的整数');
  return {
    host,
    port,
    installDir: cleanPath(body.installDir, 'ComfyUI 目录'),
    modelsDir: cleanPath(body.modelsDir, '模型目录'),
  };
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

/** 解析 models 目录：显式 modelsDir 优先，其次 installDir/models（兼容 installDir 指向启动器根目录的情况）。 */
export function resolveComfyModelsDir(config: ComfyLocalConfig): string {
  if (config.modelsDir) return config.modelsDir;
  if (!config.installDir) return '';
  const direct = path.join(config.installDir, 'models');
  if (fs.existsSync(direct)) return direct;
  const nested = path.join(config.installDir, 'ComfyUI', 'models');
  if (fs.existsSync(nested)) return nested;
  return direct;
}

function walkModelFiles(base: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const visit = (dir: string, rel: string, depth: number) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const nextRel = rel ? `${rel}${path.sep}${entry.name}` : entry.name;
      if (entry.isDirectory()) { visit(full, nextRel, depth + 1); continue; }
      if (!entry.isFile() || !MODEL_EXT.test(entry.name) || entry.name.startsWith('put_')) continue;
      let key = full;
      try { key = fs.realpathSync(full); } catch { /* keep path */ }
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(nextRel);
    }
  };
  visit(base, '', 0);
  return results;
}

interface ExtraPathSection { base: string; folders: Record<string, string> }

/** 简易解析 extra_model_paths.yaml：只关心 base_path 与模型类别子目录映射。 */
export function parseExtraModelPaths(yamlFile: string): ExtraPathSection[] {
  let text: string;
  try { text = fs.readFileSync(yamlFile, 'utf8'); } catch { return []; }
  const yamlDir = path.dirname(yamlFile);
  const sections: ExtraPathSection[] = [];
  let current: ExtraPathSection | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const withoutComment = rawLine.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '');
    if (!withoutComment.trim()) continue;
    const top = /^([A-Za-z0-9_][\w.-]*):\s*$/.exec(withoutComment);
    if (top) { current = { base: yamlDir, folders: {} }; sections.push(current); continue; }
    if (!current) continue;
    const pair = /^\s+([A-Za-z0-9_][\w.-]*):\s*(.*?)\s*$/.exec(withoutComment);
    if (!pair) continue;
    const key = pair[1]!;
    const value = pair[2]!.replace(/^['"]|['"]$/g, '');
    if (key === 'base_path') {
      current.base = path.isAbsolute(value) ? value : path.resolve(yamlDir, value);
    } else if (value) {
      current.folders[key] = path.isAbsolute(value) ? value : path.resolve(current.base, value);
    }
  }
  return sections.filter(section => Object.keys(section.folders).length > 0);
}

const MODEL_FOLDERS = ['diffusion_models', 'unet', 'unet_gguf'];
const CLIP_FOLDERS = ['text_encoders', 'clip', 'clip_gguf'];
const LORA_FOLDERS = ['loras'];

/** 扫描配置的本地模型目录（含 extra_model_paths.yaml）读取底模 / CLIP / LoRA 列表。 */
export function scanLocalComfyAssets(config: ComfyLocalConfig): LocalComfyAssets {
  const modelsDir = resolveComfyModelsDir(config);
  const models = new Set<string>();
  const clips = new Set<string>();
  const loras = new Set<string>();
  const collect = (dir: string, target: Set<string>) => {
    if (!dir) return;
    try { if (!fs.statSync(dir).isDirectory()) return; } catch { return; }
    for (const name of walkModelFiles(dir)) target.add(name);
  };
  const collectFromRoot = (root: string, folders: string[], target: Set<string>) => {
    for (const folder of folders) collect(path.join(root, folder), target);
  };
  if (modelsDir) {
    collectFromRoot(modelsDir, MODEL_FOLDERS, models);
    collectFromRoot(modelsDir, CLIP_FOLDERS, clips);
    collectFromRoot(modelsDir, LORA_FOLDERS, loras);
  }
  // 读取 extra_model_paths.yaml（主目录 / 其上一级 / models 的上一级）
  const candidates = new Set<string>();
  if (modelsDir) candidates.add(path.join(path.dirname(modelsDir), 'extra_model_paths.yaml'));
  if (config.installDir) {
    candidates.add(path.join(config.installDir, 'extra_model_paths.yaml'));
    candidates.add(path.join(config.installDir, 'extra_model_paths.yaml.example'));
  }
  for (const yamlFile of candidates) {
    if (yamlFile.endsWith('.example') || !fs.existsSync(yamlFile)) continue;
    for (const section of parseExtraModelPaths(yamlFile)) {
      for (const [key, dir] of Object.entries(section.folders)) {
        let resolved = dir;
        // 映射值可能是相对 base 的目录；也可能直接写类别相对路径
        if (!path.isAbsolute(resolved)) resolved = path.resolve(section.base, resolved);
        if (MODEL_FOLDERS.includes(key)) collect(resolved, models);
        else if (CLIP_FOLDERS.includes(key)) collect(resolved, clips);
        else if (LORA_FOLDERS.includes(key)) collect(resolved, loras);
      }
    }
  }
  return {
    models: [...models].sort((a, b) => a.localeCompare(b)),
    clips: [...clips].sort((a, b) => a.localeCompare(b)),
    loras: [...loras].sort((a, b) => a.localeCompare(b)),
    modelsDir,
  };
}
