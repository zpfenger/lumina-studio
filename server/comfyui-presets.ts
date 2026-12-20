import { get, insert, tx, nowIso, uid } from './db.ts';
import { getSetting, setSetting } from './settings.ts';
import type { ModelCaps } from './providers.ts';

export const COMFY_PRESETS = [
  {
    id: 'moss-image',
    modelId: 'm_comfyui_moss_image',
    name: 'MOSS-Image',
    description: '使用指定 MOSS API 工作流生图，保留 Moody-Moss Mix、25 步采样及工作流优化节点。',
    caps: {
      sizes: [
        { value: 'workflow', label: '工作流默认（2MP · 9:16）' },
        { value: '1024x1024', label: '1024 × 1024' },
        { value: '768x1024', label: '768 × 1024' },
        { value: '1024x768', label: '1024 × 768' },
        { value: '1024x1536', label: '1024 × 1536' },
        { value: '1536x1024', label: '1536 × 1024' },
      ],
      customSize: true, maxCount: 1, edit: false, negativePrompt: true, seed: true, loras: true,
    } satisfies ModelCaps,
  },
  {
    id: 'qwen-image-2.1-edit',
    modelId: 'm_comfyui_qwen_image_2_1_edit',
    name: 'Qwen-Image 2.1 编辑',
    description: '使用指定 Qwen-Image 2.1 API 工作流，保留 Redcraft 混合模型、Texture Fix VAE 和 10 步采样。第一张参考图是编辑主体，最多四张。',
    caps: {
      sizes: [
        { value: 'workflow', label: '工作流默认（4MP · 16:9）' },
        { value: '1024x1024', label: '1024 × 1024' },
        { value: '768x1024', label: '768 × 1024' },
        { value: '1024x768', label: '1024 × 768' },
        { value: '1024x1536', label: '1024 × 1536' },
        { value: '1536x1024', label: '1536 × 1024' },
      ],
      customSize: true, maxCount: 1, edit: true, requireRefs: true, maxRefs: 4,
      negativePrompt: false, seed: true, loras: true,
    } satisfies ModelCaps,
  },
] as const;

export function getComfyPreset(id: string) {
  return COMFY_PRESETS.find((preset) => preset.id === id);
}

/** 一次性初始化；不覆盖已有配置，也不重建用户主动删除的预设。 */
export function initializeComfyPresets() {
  if (getSetting<boolean>('comfyui_presets_v1', false)) return;
  const now = nowIso();
  const providerId = 'comfyui-local';
  tx(() => {
    if (!get('SELECT id FROM providers WHERE id = ?', providerId)) {
      insert('providers', {
        id: providerId, name: '本地 ComfyUI', base_url: 'http://127.0.0.1:8188', api_path: '',
        api_key: '', enabled: 1, concurrency: 1, use_proxy: 0, options: { type: 'comfyui' },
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
