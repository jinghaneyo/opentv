import { LocalActionError, record, safeRelativePath } from './action-local-io.ts';

type Rule = 'link' | 'number' | 'boolean' | 'text' | 'choice' | 'model' | 'image' | 'prefix' | 'videoFormat' | 'videoCodec' | 'videoEncoding';
type Schema = Record<string, Rule>;

// 내장 노드의 알려진 입력만 전송하여 URL·실행·임의 파일 노드를 차단한다.
const schemas: Record<string, Schema> = {
  CheckpointLoaderSimple: { ckpt_name: 'model' },
  CLIPLoader: { clip_name: 'model', type: 'choice', device: 'choice' },
  VAELoader: { vae_name: 'model' },
  CLIPTextEncode: { text: 'text', clip: 'link' },
  CLIPSetLastLayer: { clip: 'link', stop_at_clip_layer: 'number' },
  EmptyLatentImage: { width: 'number', height: 'number', batch_size: 'number' },
  LoadImage: { image: 'image', upload: 'choice' },
  VAEEncode: { pixels: 'link', vae: 'link' },
  VAEDecode: { samples: 'link', vae: 'link' },
  KSampler: { model: 'link', positive: 'link', negative: 'link', latent_image: 'link', seed: 'number', steps: 'number', cfg: 'number', sampler_name: 'choice', scheduler: 'choice', denoise: 'number' },
  SaveImage: { images: 'link', filename_prefix: 'prefix' },
  EmptyLTXVLatentVideo: { width: 'number', height: 'number', length: 'number', batch_size: 'number' },
  LTXVImgToVideo: { positive: 'link', negative: 'link', vae: 'link', image: 'link', width: 'number', height: 'number', length: 'number', batch_size: 'number', strength: 'number' },
  LTXVImgToVideoInplace: { vae: 'link', image: 'link', latent: 'link', strength: 'number', bypass: 'boolean' },
  LTXVConditioning: { positive: 'link', negative: 'link', frame_rate: 'number' },
  LTXVScheduler: { steps: 'number', max_shift: 'number', base_shift: 'number', stretch: 'boolean', terminal: 'number', latent: 'link' },
  ModelSamplingLTXV: { model: 'link', max_shift: 'number', base_shift: 'number', latent: 'link' },
  KSamplerSelect: { sampler_name: 'choice' },
  RandomNoise: { noise_seed: 'number' },
  CFGGuider: { model: 'link', positive: 'link', negative: 'link', cfg: 'number' },
  SamplerCustom: { model: 'link', add_noise: 'boolean', noise_seed: 'number', cfg: 'number', positive: 'link', negative: 'link', sampler: 'link', sigmas: 'link', latent_image: 'link' },
  SamplerCustomAdvanced: { noise: 'link', guider: 'link', sampler: 'link', sigmas: 'link', latent_image: 'link' },
  CreateVideo: { images: 'link', fps: 'number' },
  SaveVideo: { video: 'link', filename_prefix: 'prefix', format: 'videoFormat', 'format.codec': 'videoCodec', 'format.codec.encoding': 'videoEncoding', 'format.codec.encoding.crf': 'number' },
  SaveWEBM: { images: 'link', filename_prefix: 'prefix', codec: 'choice', fps: 'number', crf: 'number' },
};

function unsafe(): never { throw new LocalActionError('unsafe_workflow'); }

function videoCodec(value: unknown): boolean {
  return typeof value === 'string' && ['auto', 'h264', 'av1'].includes(value);
}

function videoFormat(value: unknown): boolean {
  return typeof value === 'string' && ['auto', 'mp4', 'webm'].includes(value);
}

function validateSaveVideo(inputs: Record<string, unknown>): void {
  if (!videoFormat(inputs.format) || !videoCodec(inputs['format.codec'])) unsafe();
  if (inputs.format === 'webm' && inputs['format.codec'] === 'h264') unsafe();
  const encoding = inputs['format.codec.encoding'];
  const crf = inputs['format.codec.encoding.crf'];
  if (inputs['format.codec'] === 'auto' && (encoding !== undefined || crf !== undefined)) unsafe();
  if (encoding === 're-encode') {
    if (typeof crf !== 'number' || crf > (inputs['format.codec'] === 'h264' ? 51 : 63)) unsafe();
  } else if (crf !== undefined) unsafe();
}

function numeric(key: string, value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const ranges: Record<string, [number, number]> = {
    width: [64, 2048], height: [64, 2048], length: [1, 257], batch_size: [1, 1],
    steps: [1, 150], seed: [0, Number.MAX_SAFE_INTEGER], noise_seed: [0, Number.MAX_SAFE_INTEGER],
    cfg: [0, 100], denoise: [0, 1], strength: [0, 1], terminal: [0, 1],
    fps: [1, 120], frame_rate: [1, 120], crf: [0, 63], 'format.codec.encoding.crf': [0, 63],
    max_shift: [0, 100], base_shift: [0, 100], stop_at_clip_layer: [-24, -1],
  };
  const range = ranges[key];
  return !!range && value >= range[0] && value <= range[1] &&
    (!['width', 'height', 'length', 'batch_size', 'steps', 'seed', 'noise_seed', 'stop_at_clip_layer'].includes(key) || Number.isSafeInteger(value));
}

export function prepareWorkflow(
  raw: string, replacements: { prompt: string; model: string; seed: number; image?: string }, kind: 'image' | 'video',
): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  if (raw.length > 256 * 1024) unsafe();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { unsafe(); }
  if (!record(parsed)) unsafe();
  const ids = Object.keys(parsed);
  if (!ids.length || ids.length > 128 || ids.some(id => !/^\d{1,8}$/.test(id))) unsafe();
  const output: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {};
  let hasOutput = false;
  for (const id of ids) {
    const node = parsed[id];
    if (!record(node) || typeof node.class_type !== 'string' || !Object.hasOwn(schemas, node.class_type) || !record(node.inputs)) unsafe();
    if (Object.keys(node).some(key => !['class_type', 'inputs', '_meta'].includes(key))) unsafe();
    const schema = schemas[node.class_type];
    const inputs: Record<string, unknown> = {};
    for (const [key, original] of Object.entries(node.inputs)) {
      if (!Object.hasOwn(schema, key)) unsafe();
      let value = original;
      if (typeof value === 'string') {
        if (value === '{{SEED}}') value = replacements.seed;
        else if (value === '{{IMAGE}}') value = replacements.image ?? unsafe();
        else value = value.replace(/\{\{(PROMPT|MODEL)\}\}/g, (_match, token: string) => token === 'PROMPT' ? replacements.prompt : replacements.model);
      }
      const rule = schema[key];
      if (rule === 'link') {
        if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || !ids.includes(value[0]) || value[0] === id || !Number.isInteger(value[1]) || value[1] < 0 || value[1] > 15) unsafe();
      } else if (rule === 'number') {
        if (!numeric(key, value)) unsafe();
      } else if (rule === 'boolean') {
        if (typeof value !== 'boolean') unsafe();
      } else if (rule === 'text') {
        if (typeof value !== 'string' || value.length > 100_000) unsafe();
      } else if (rule === 'model') {
        if (!safeRelativePath(value, true) || !/\.(?:safetensors|ckpt|pt|pth|bin)$/i.test(value)) unsafe();
      } else if (rule === 'image') {
        if (!replacements.image || value !== replacements.image) unsafe();
      } else if (rule === 'prefix') {
        if (!safeRelativePath(value)) unsafe();
        value = 'opentv-action';
      } else if (rule === 'videoFormat') {
        if (!videoFormat(value)) unsafe();
      } else if (rule === 'videoCodec') {
        if (!videoCodec(value)) unsafe();
      } else if (rule === 'videoEncoding') {
        if (value !== 'auto' && value !== 're-encode') unsafe();
      } else if (typeof value !== 'string' || !/^[a-zA-Z0-9_. -]{1,80}$/.test(value)) unsafe();
      inputs[key] = value;
    }
    if (node.class_type === 'SaveVideo') validateSaveVideo(inputs);
    if (kind === 'image' ? node.class_type === 'SaveImage' : ['SaveVideo', 'SaveWEBM'].includes(node.class_type)) hasOutput = true;
    output[id] = { class_type: node.class_type, inputs };
  }
  if (!hasOutput) unsafe();
  return output;
}
