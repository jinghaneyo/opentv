import { actionCutIndex, sampleAction } from '@shared/stage-action';
import { shotRange, VACE_MODELS } from '@shared/action-takes';
import type { StageActionSequence } from '@shared/types';
import { renderControls } from './actionControls';

export async function hash(data: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    n => n.toString(16).padStart(2, '0')).join('');
}

export async function actionBundle(sequence: StageActionSequence, frame: number, prompt: string, seed: number,
  signal: AbortSignal, progress: (n: number) => void,
  model: typeof VACE_MODELS[number] = VACE_MODELS[0], reference?: File) {
  const index = actionCutIndex(frame);
  const { cut, start, frames } = shotRange(index);
  if (!prompt.trim() || prompt.length > 4000 || !Number.isSafeInteger(seed) || seed < 0) throw new Error('invalid_input');
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const cameras = [];
  const inputs: Record<string, string> = {};
  const writes: Promise<void>[] = [];
  async function add(name: string, blob: Blob) {
    const data = await blob.arrayBuffer();
    zip.file(name, data, { createFolders: false });
    inputs[name] = await hash(data);
  }
  if (reference) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(reference.type) || reference.size > 12 * 1024 ** 2) {
      throw new Error('invalid_reference');
    }
    const bitmap = await createImageBitmap(reference);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 832;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas');
      const scale = Math.min(832 / bitmap.width, 480 / bitmap.height);
      const w = bitmap.width * scale, h = bitmap.height * scale;
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, 832, 480);
      ctx.drawImage(bitmap, (832 - w) / 2, (480 - h) / 2, w, h);
      await add('reference.png', await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('png')), 'image/png')));
    } finally { bitmap.close(); }
  }
  for (let i = 0; i < frames; i++) {
    const { position, target, fov } = sampleAction(sequence, start + i).camera;
    cameras.push({ frame: start + i, position, target, fov });
  }
  await renderControls(sequence, start, frames, signal, (i, pose, depth) => {
    const suffix = '/' + String(i).padStart(4, '0') + '.png';
    writes.push(add('pose' + suffix, pose), add('depth' + suffix, depth));
    progress(i + 1);
  });
  await Promise.all(writes);
  signal.throwIfAborted();
  const runId = crypto.randomUUID();
  const manifest = { version: 1, workflow: 'wan-vace-1', runId, cut, start, frames, fps: 24,
    width: 832, height: 480, model, prompt, seed, cameras, inputs };
  zip.file('job.json', JSON.stringify(manifest));
  const blob = await zip.generateAsync({ type: 'blob' });
  signal.throwIfAborted();
  return { blob, runId, name: cut + '-' + runId + '.zip' };
}
