import { get, insert, run, tx, nowIso, uid } from './db.ts';
import { getSetting, setSetting } from './settings.ts';
import { comfyBaseUrl, getComfyConfig } from './comfyui-local.ts';
import type { ModelCaps } from './providers.ts';

export const COMFY_PRESETS = [
  {
    id: 'moss-image',
    modelId: 'm_comfyui_moss_image',
    name: 'MOSS-Image',
    description: '使用指定 MOSS-Image 工作流生图；添加参考图时自动切换为 MOSS-Image Edit 参考图编辑。支持 1–4 张批量生成与自定义采样参数。',
    caps: {
      sizes: [], customSize: false,
      comfyResolution: { defaultAspectRatio: '9:16', defaultMegapixels: 2 },
      maxCount: 4, edit: true, maxRefs: 4, negativePrompt: true, seed: true, loras: true,
    } satisfies ModelCaps,
  },
  {
    id: 'qwen-image-2.1-edit',
    modelId: 'm_comfyui_qwen_image_2_1_edit',
    name: 'Qwen-Image 2.1 编辑',
    description: '使用指定 Qwen-Image 2.1 工作流，保留 Redcraft 混合模型、Texture Fix VAE 和默认 10 步采样。可添加 0–4 张参考图，第一张是编辑主体；支持 1–4 张批量生成与自定义采样参数。',
    caps: {
      sizes: [], customSize: false,
      comfyResolution: { defaultAspectRatio: '16:9', defaultMegapixels: 4 },
      maxCount: 4, edit: true, maxRefs: 4,
      negativePrompt: false, seed: true, loras: true,
    } satisfies ModelCaps,
  },
] as const;

export function getComfyPreset(id: string) {
  return COMFY_PRESETS.find((preset) => preset.id === id);
}

/** 一次性初始化；不覆盖已有配置，也不重建用户主动删除的预设。 */
export function initializeComfyPresets() {
  const providerId = 'comfyui-local';
  if (!getSetting<boolean>('comfyui_presets_v1', false)) {
    const now = nowIso();
    tx(() => {
      if (!get('SELECT id FROM providers WHERE id = ?', providerId)) {
        insert('providers', {
          id: providerId, name: '本地 ComfyUI', base_url: comfyBaseUrl(getComfyConfig()), api_path: '', api_key: '',
          enabled: 1, concurrency: 1, use_proxy: 0, options: { type: 'comfyui' },
          note: '使用指定的 MOSS 生图与 Qwen-Image 2.1 编辑 API 工作流，无需 API Key。',
          sort: 90, created_at: now, updated_at: now,
        });
      }
      for (const [index, preset] of COMFY_PRESETS.entries()) {
        if (!get('SELECT id FROM models WHERE id = ?', preset.modelId)) {
          insert('models', {
            id: preset.modelId, name: preset.name, description: preset.description, tag: '本地',
            group_name: 'ComfyUI', enabled: 1, sort: 90 + index, caps: preset.caps, created_at: now,
          });
        }
        if (!get('SELECT id FROM model_endpoints WHERE model_id = ? AND provider_id = ?', preset.modelId, providerId)) {
          insert('model_endpoints', {
            id: uid('ep_'), model_id: preset.modelId, provider_id: providerId,
            upstream_model: preset.id, priority: 1, enabled: 1,
          });
        }
      }
      setSetting('comfyui_presets_v1', true);
    });
  }
  syncComfyPresetCapabilities();
}

/** 把内置 ComfyUI 预设的能力（参考图范围、编辑开关、批量张数）同步到已有数据库，保留用户对模型的其他修改。 */
export function syncComfyPresetCapabilities() {
  if (!getSetting<boolean>('comfyui_presets_v2', false)) {
    tx(() => {
      for (const preset of COMFY_PRESETS) {
        const row = get<{ caps: string }>('SELECT caps FROM models WHERE id = ?', preset.modelId);
        if (!row) continue;
        let current: Record<string, unknown> = {};
        try { current = JSON.parse(row.caps || '{}') || {}; } catch { current = {}; }
        // 保留用户自定义的尺寸列表等字段，仅同步内置预设能力（参考图范围、编辑开关）。
        const caps: Record<string, unknown> = {
          ...current,
          edit: preset.caps.edit,
          maxRefs: preset.caps.maxRefs,
          negativePrompt: preset.caps.negativePrompt,
          seed: preset.caps.seed,
          loras: preset.caps.loras,
        };
        delete caps.requireRefs;
        if ('comfyResolution' in preset.caps) caps.comfyResolution = preset.caps.comfyResolution;
        run('UPDATE models SET caps = ?, description = ? WHERE id = ?', JSON.stringify(caps), preset.description, preset.modelId);
      }
      setSetting('comfyui_presets_v2', true);
    });
  }
  if (!getSetting<boolean>('comfyui_presets_v3', false)) {
    tx(() => {
      for (const preset of COMFY_PRESETS) {
        const row = get<{ caps: string }>('SELECT caps FROM models WHERE id = ?', preset.modelId);
        if (!row) continue;
        let current: Record<string, unknown> = {};
        try { current = JSON.parse(row.caps || '{}') || {}; } catch { current = {}; }
        // 放开批量生成张数上限（1–4 张），让已有数据库也能一次生成多张。
        run('UPDATE models SET caps = ?, description = ? WHERE id = ?', JSON.stringify({ ...current, maxCount: preset.caps.maxCount }), preset.description, preset.modelId);
      }
      setSetting('comfyui_presets_v3', true);
    });
  }
}
