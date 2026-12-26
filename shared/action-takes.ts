import { ACTION_CUTS, actionFrameCount } from './stage-action.ts';
import type { StageActionSequence } from './types.ts';

export const VACE_MODELS = ['wan2.1_vace_1.3B_fp16.safetensors', 'wan2.1_vace_14B_fp16.safetensors'] as const;
export type ActionTake = {
  model?: typeof VACE_MODELS[number];
  runId: string;
  cut: string;
  packageSha256: string;
  revision: string;
  seed: number;
  assetId?: string;
  sha256?: string;
  control?: 'pose' | 'depth';
  steps?: number;
  selected?: boolean;
};

export function shotRange(index: number) {
  const start = ACTION_CUTS[index];
  return { start, frames: (ACTION_CUTS[index + 1] ?? 1440) - start, cut: 'C' + String(index + 1).padStart(2, '0') };
}

export function shotSource(sequence: StageActionSequence, index: number) {
  const { start, frames } = shotRange(index);
  const keys = sequence.keys.filter(key => key.frame >= start && key.frame < start + frames);
  return JSON.stringify(keys, (key, value) => key === 'label' || key === 'color' ? undefined : value);
}

export function matchTake(jobs: ActionTake[], meta: Record<string, unknown>, index: number, revision: string) {
  const { cut, start, frames } = shotRange(index);
  const job = jobs.find(j => j.runId === meta.runId && j.cut === cut && j.revision === revision);
  if (!job || job.assetId || job.packageSha256 !== meta.packageSha256 || meta.cut !== cut ||
    Object.keys(meta).length !== 14 || typeof meta.seconds !== 'number' || !Number.isFinite(meta.seconds) || meta.seconds < 0 ||
    meta.version !== 1 || meta.workflow !== 'wan-vace-1' || meta.model !== (job.model ?? VACE_MODELS[0]) ||
    meta.start !== start || meta.frames !== frames || meta.fps !== 24 || meta.seed !== job.seed ||
    typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(meta.sha256) ||
    !Number.isInteger(meta.steps) || Number(meta.steps) < 1 || Number(meta.steps) > 50 ||
    (meta.control !== 'depth' && meta.control !== 'pose')) throw new Error('invalid_take');
  return { ...job, sha256: meta.sha256, steps: Number(meta.steps), control: meta.control as 'depth' | 'pose' };
}

export function selectedTakes(sequence: StageActionSequence, jobs: ActionTake[], revisions: string[]) {
  const selection: Record<string, { runId: string; packageSha256: string; sha256: string }> = {};
  if (actionFrameCount(sequence) !== 1440) throw new Error('incomplete');
  for (const index of ACTION_CUTS.keys()) {
    const { cut } = shotRange(index);
    const matches = jobs.filter(j => j.selected && j.assetId && j.cut === cut && j.revision === revisions[index]);
    if (matches.length !== 1) throw new Error(cut);
    const { runId, packageSha256, sha256 } = matches[0];
    if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error(cut);
    selection[cut] = { runId, packageSha256, sha256 };
  }
  return selection;
}
