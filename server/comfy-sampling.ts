/** 由前端覆盖的 ComfyUI KSampler 采样参数；未指定时保留工作流默认值。 */
export interface ComfySamplingParams {
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
  denoise?: number;
}

export type ComfySamplingDefaults = Required<ComfySamplingParams>;

/** 校验并整理采样参数覆盖；未提供的字段保持 undefined，由工作流默认值生效。 */
export function parseComfySamplingParams(params: Record<string, unknown>): ComfySamplingParams {
  const result: ComfySamplingParams = {};
  if (params.steps !== undefined) {
    const value = params.steps;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) throw new Error('生成步数须为 1–100 的整数');
    result.steps = value;
  }
  if (params.cfg !== undefined) {
    const value = params.cfg;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 30) throw new Error('CFG 须为 0–30 之间的数值');
    result.cfg = value;
  }
  if (params.sampler !== undefined) {
    const value = typeof params.sampler === 'string' ? params.sampler.trim() : '';
    if (!value || value.length > 64) throw new Error('采样器名称不能为空，且不超过 64 个字符');
    result.sampler = value;
  }
  if (params.scheduler !== undefined) {
    const value = typeof params.scheduler === 'string' ? params.scheduler.trim() : '';
    if (!value || value.length > 64) throw new Error('调度器名称不能为空，且不超过 64 个字符');
    result.scheduler = value;
  }
  if (params.denoise !== undefined) {
    const value = params.denoise;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) throw new Error('降噪强度须大于 0 且不超过 1');
    result.denoise = value;
  }
  return result;
}

export const COMFY_SAMPLING_FIELDS = ['steps', 'cfg', 'sampler', 'scheduler', 'denoise'] as const;
