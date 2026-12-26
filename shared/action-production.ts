import type { ModelModality } from './types.ts';

export type ActionBinding = {
  target: 'local' | 'paid';
  model: string;
  provider?: string;
  port: number;
  encoder?: string;
  voice?: string;
  seed?: number;
};

export type ActionProductionSettings = {
  policy: 'local' | 'paid' | 'mixed';
  stages?: Partial<Record<ModelModality, ActionBinding>>;
  cuts?: Record<string, Partial<Record<ModelModality, ActionBinding>>>;
};

export function localDefault(kind: ModelModality): ActionBinding {
  const model = { text: 'qwen3.5:4b', image: 'v1-5-pruned-emaonly.safetensors',
    video: 'ltx-video-2b-v0.9.5.safetensors', audio: 'Qwen3-TTS' }[kind];
  return { target: 'local', model, port: kind === 'text' ? 11434 : kind === 'audio' ? 0 : 8188,
    encoder: 't5xxl_fp8_e4m3fn.safetensors', voice: 'Vivian', seed: 42 };
}

export function actionBinding(settings: ActionProductionSettings, kind: ModelModality, cut?: string) {
  const override = cut ? settings.cuts?.[cut]?.[kind] : undefined;
  const chosen = override === undefined ? settings.stages?.[kind] : override;
  const binding: ActionBinding = chosen !== undefined ? chosen :
    (settings.policy === 'paid' ? { target: 'paid', model: '', port: 0 } : localDefault(kind));
  // 외부 프로젝트에서 가져온 잘못된 설정도 다른 모델로 자동 대체하지 않는다.
  if (!binding || !['local', 'paid'].includes(binding.target) || typeof binding.model !== 'string' ||
      typeof binding.port !== 'number' || (binding.provider !== undefined && typeof binding.provider !== 'string') ||
      (binding.voice !== undefined && typeof binding.voice !== 'string') ||
      (binding.encoder !== undefined && typeof binding.encoder !== 'string') ||
      (binding.seed !== undefined && typeof binding.seed !== 'number')) {
    return { binding: { ...localDefault(kind), model: '' }, allowed: false };
  }
  return { binding, allowed: settings.policy === 'mixed' || settings.policy === binding.target };
}
