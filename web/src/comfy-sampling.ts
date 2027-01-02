import type { GenParams } from './types.ts';

export interface ComfySamplingDefaults { steps: number; cfg: number; sampler: string; scheduler: string; denoise: number }

export interface ComfySamplingValues {
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  denoise: number | null;
}

export const COMFY_SAMPLING_FIELDS = ['steps', 'cfg', 'sampler', 'scheduler', 'denoise'] as const;

/** 从任务/预设参数中恢复采样字段；无法识别的值按未设置（使用工作流默认）处理。 */
export function restoreComfySampling(params: Record<string, unknown>): ComfySamplingValues {
  return {
    steps: typeof params.steps === 'number' && Number.isFinite(params.steps) ? params.steps : null,
    cfg: typeof params.cfg === 'number' && Number.isFinite(params.cfg) ? params.cfg : null,
    sampler: typeof params.sampler === 'string' && params.sampler ? params.sampler : null,
    scheduler: typeof params.scheduler === 'string' && params.scheduler ? params.scheduler : null,
    denoise: typeof params.denoise === 'number' && Number.isFinite(params.denoise) ? params.denoise : null,
  };
}

export function comfySamplingErrors(params: GenParams): string[] {
  const errors: string[] = [];
  const { steps, cfg, sampler, scheduler, denoise } = params;
  if (steps !== undefined && (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1 || steps > 100)) {
    errors.push('生成步数须为 1 至 100 的整数');
  }
  if (cfg !== undefined && (typeof cfg !== 'number' || !Number.isFinite(cfg) || cfg < 0 || cfg > 30)) {
    errors.push('CFG 须为 0 至 30 之间的数值');
  }
  if (sampler !== undefined && (typeof sampler !== 'string' || !sampler.trim() || sampler.trim().length > 64)) {
    errors.push('请检查采样器名称');
  }
  if (scheduler !== undefined && (typeof scheduler !== 'string' || !scheduler.trim() || scheduler.trim().length > 64)) {
    errors.push('请检查调度器名称');
  }
  if (denoise !== undefined && (typeof denoise !== 'number' || !Number.isFinite(denoise) || denoise <= 0 || denoise > 1)) {
    errors.push('降噪强度须大于 0 且不超过 1');
  }
  return errors;
}
