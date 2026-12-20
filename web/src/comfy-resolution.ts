import type { ModelCaps } from './types.ts';

export const COMFY_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'] as const;
export const COMFY_ASPECT_RATIO_OPTIONS = COMFY_ASPECT_RATIOS.map((value) => ({ label: value, value }));

export interface ComfyResolution { aspectRatio: string; megapixels: number }

function supportedRatio(value: unknown): value is string {
  return typeof value === 'string' && (COMFY_ASPECT_RATIOS as readonly string[]).includes(value);
}
function validMegapixels(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0.1 && value <= 16;
}

export function getComfyResolutionDefaults(caps?: ModelCaps, presetId = ''): ComfyResolution {
  const metadata = caps?.comfyResolution;
  const qwen = presetId === 'qwen-image-2.1-edit' || presetId === 'm_comfyui_qwen_image_2_1_edit';
  return {
    aspectRatio: supportedRatio(metadata?.defaultAspectRatio) ? metadata.defaultAspectRatio : qwen ? '16:9' : '9:16',
    megapixels: validMegapixels(metadata?.defaultMegapixels) ? metadata.defaultMegapixels : qwen ? 4 : 2,
  };
}

/** Read prior pixel presets without bringing pixel controls back into the UI. */
export function restoreComfyResolution(params: Record<string, unknown>, defaults: ComfyResolution): ComfyResolution {
  const request = params.request && typeof params.request === 'object' ? params.request as Record<string, unknown> : {};
  const size = typeof params.size === 'string' ? params.size : typeof request.size === 'string' ? request.size : '';
  const match = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(size);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  let legacy = defaults;
  if (width > 0 && height > 0 && Number.isFinite(width * height)) {
    const ratio = width / height;
    const closest = [...COMFY_ASPECT_RATIOS].sort((a, b) => {
      const [aw, ah] = a.split(':').map(Number);
      const [bw, bh] = b.split(':').map(Number);
      return Math.abs(Math.log(ratio / (aw / ah))) - Math.abs(Math.log(ratio / (bw / bh)));
    })[0];
    legacy = {
      aspectRatio: closest,
      // ResolutionSelector defines 1 MP as 1024 × 1024 and rounds the resulting dimensions.
      megapixels: Math.min(16, Math.max(0.1, Math.round(width * height / (1024 * 1024) * 100) / 100)),
    };
  }
  return {
    aspectRatio: supportedRatio(params.aspectRatio) ? params.aspectRatio : supportedRatio(request.aspectRatio) ? request.aspectRatio : legacy.aspectRatio,
    megapixels: validMegapixels(params.megapixels) ? params.megapixels : validMegapixels(request.megapixels) ? request.megapixels : legacy.megapixels,
  };
}
