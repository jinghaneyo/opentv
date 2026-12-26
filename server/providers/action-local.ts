import { randomUUID } from 'node:crypto';
import { loopbackFetch } from '../loopback-fetch.ts';
import { LocalActionError, checkAbort, json, localTransport, mediaMime, pollDelay, post, record, safeRelativePath } from './action-local-io.ts';
import { prepareWorkflow } from './action-local-workflow.ts';

export { LocalActionError } from './action-local-io.ts';
export type { LocalActionErrorCode } from './action-local-io.ts';

export type LocalActionRequest = {
  kind: 'text' | 'image' | 'video' | 'audio';
  port: number;
  model: string;
  prompt: string;
  workflow?: string;
  voice?: string;
  image?: string;
  seed?: number;
};

function validate(input: LocalActionRequest): void {
  if (!input || !['text', 'image', 'video', 'audio'].includes(input.kind) ||
      !Number.isInteger(input.port) || input.port < 1 || input.port > 65535 ||
      typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 100_000 ||
      typeof input.model !== 'string' || !input.model.trim() || input.model.length > 240 ||
      (input.seed !== undefined && (!Number.isSafeInteger(input.seed) || input.seed < 0)) ||
      (input.voice !== undefined && (typeof input.voice !== 'string' || !/^[a-zA-Z0-9_. -]{1,80}$/.test(input.voice))) ||
      (input.workflow !== undefined && typeof input.workflow !== 'string') ||
      (input.image !== undefined && typeof input.image !== 'string')) throw new LocalActionError('invalid_request');
  if (input.kind === 'text' && (/(?:[:/-]cloud)(?:$|[:/.-])/i.test(input.model) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*(?::[a-zA-Z0-9_.-]+)?$/.test(input.model) ||
      input.model.split('/').some(part => part === '..' || part === '.'))) throw new LocalActionError('cloud_model_forbidden');
  if (input.kind === 'audio' && !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,239}$/.test(input.model)) throw new LocalActionError('invalid_request');
}

function pngReference(image: string): Uint8Array {
  const prefix = 'data:image/png;base64,';
  if (!image.startsWith(prefix) || image.length > 14 * 1024 * 1024) throw new LocalActionError('invalid_request');
  const encoded = image.slice(prefix.length);
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new LocalActionError('invalid_request');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded || bytes.length > 10 * 1024 * 1024 || mediaMime(bytes) !== 'image/png') throw new LocalActionError('invalid_request');
  return bytes;
}

function outputPath(entry: Record<string, unknown>, kind: 'image' | 'video', workflow: Record<string, { class_type: string }>): string | undefined {
  if (!record(entry.outputs)) return undefined;
  const keys = kind === 'image' ? ['images'] : ['videos', 'video', 'images', 'gifs', 'files'];
  for (const [id, output] of Object.entries(entry.outputs)) {
    if (!Object.hasOwn(workflow, id) || !record(output)) continue;
    const node = workflow[id].class_type;
    if (kind === 'image' ? node !== 'SaveImage' : !['SaveVideo', 'SaveWEBM'].includes(node)) continue;
    for (const key of keys) {
      const files = output[key];
      if (!Array.isArray(files)) continue;
      for (const file of files) {
        if (!record(file) || !safeRelativePath(file.filename)) throw new LocalActionError('invalid_response');
        if (file.type !== undefined && file.type !== 'output') throw new LocalActionError('invalid_response');
        if (file.subfolder !== undefined && file.subfolder !== '' && !safeRelativePath(file.subfolder, true)) throw new LocalActionError('invalid_response');
        const extension = kind === 'image' ? /\.(png|jpe?g|webp)$/i : /\.(mp4|webm)$/i;
        if (!extension.test(file.filename)) continue;
        const query = new URLSearchParams({ filename: file.filename, type: 'output' });
        if (typeof file.subfolder === 'string' && file.subfolder) query.set('subfolder', file.subfolder);
        return '/view?' + query.toString();
      }
    }
  }
  return undefined;
}

async function comfyAction(input: LocalActionRequest, signal: AbortSignal, send: ReturnType<typeof localTransport>) {
  const kind = input.kind === 'video' ? 'video' : 'image';
  if (!input.workflow) throw new LocalActionError('unsafe_workflow');
  const reference = input.image ? pngReference(input.image) : undefined;
  const replacements = { prompt: input.prompt, model: input.model, seed: input.seed ?? 0, image: reference ? 'opentv-reference.png' : undefined };
  let workflow = prepareWorkflow(input.workflow, replacements, kind);
  if (reference) {
    const name = `opentv-action-${randomUUID()}.png`;
    const body = new FormData();
    body.set('image', new Blob([new Uint8Array(reference)], { type: 'image/png' }), name);
    body.set('type', 'input');
    body.set('overwrite', 'false');
    const uploaded = json(await send('/upload/image', { method: 'POST', body }));
    if (uploaded.name !== name || (uploaded.subfolder !== undefined && uploaded.subfolder !== '') ||
        (uploaded.type !== undefined && uploaded.type !== 'input')) throw new LocalActionError('invalid_response');
    workflow = prepareWorkflow(input.workflow, { ...replacements, image: name }, kind);
  }
  const queued = json(await send('/prompt', post({ prompt: workflow })));
  if (queued.error || (record(queued.node_errors) && Object.keys(queued.node_errors).length)) throw new LocalActionError('generation_failed');
  if (typeof queued.prompt_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(queued.prompt_id)) throw new LocalActionError('invalid_response');
  while (true) {
    checkAbort(signal);
    const history = json(await send('/history/' + queued.prompt_id));
    const entry = history[queued.prompt_id];
    if (entry !== undefined && !record(entry)) throw new LocalActionError('invalid_response');
    if (record(entry)) {
      const status = record(entry.status) ? entry.status : {};
      if (status.status_str === 'error' || status.status_str === 'failed') throw new LocalActionError('generation_failed');
      if (status.completed === true || status.status_str === 'success') {
        const path = outputPath(entry, kind, workflow);
        if (!path) throw new LocalActionError('unsupported_media');
        const bytes = await send(path, {}, kind === 'video' ? 128 * 1024 * 1024 : 32 * 1024 * 1024);
        const mime = mediaMime(bytes);
        if (!mime?.startsWith(kind + '/')) throw new LocalActionError('unsupported_media');
        return { bytes, mime };
      }
    }
    await pollDelay(signal);
  }
}

const directRequest: typeof fetch = async (url, init = {}) => {
  if (typeof url !== 'string') throw new LocalActionError('invalid_request');
  if (init.body instanceof FormData) {
    const serialized = new Request(url, init);
    return loopbackFetch(url, { ...init, headers: serialized.headers, body: new Uint8Array(await serialized.arrayBuffer()) });
  }
  return loopbackFetch(url, init);
};

export async function runLocalAction(
  input: LocalActionRequest, signal: AbortSignal, request: typeof fetch = directRequest,
): Promise<{ text: string } | { bytes: Uint8Array; mime: string }> {
  validate(input);
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]);
  checkAbort(boundedSignal);
  const send = localTransport(input.port, boundedSignal, request);
  if (input.kind === 'text') {
    const info = json(await send('api/show', post({ model: input.model })));
    const details = record(info.details) ? info.details : {};
    if (info.remote_host || info.remote_model || details.remote_host || details.remote_model) throw new LocalActionError('cloud_model_forbidden');
    if (info.error) throw new LocalActionError('generation_failed');
    const output = json(await send('api/generate', post({ model: input.model, prompt: input.prompt, stream: false })));
    if (output.error) throw new LocalActionError('generation_failed');
    if (typeof output.response !== 'string' || !output.response.trim()) throw new LocalActionError('invalid_response');
    return { text: output.response };
  }
  if (input.kind === 'audio') {
    const bytes = await send('/v1/audio/speech', post({ model: input.model, input: input.prompt, voice: input.voice ?? 'Vivian', response_format: 'wav' }), 32 * 1024 * 1024);
    if (mediaMime(bytes) !== 'audio/wav') throw new LocalActionError('unsupported_media');
    return { bytes, mime: 'audio/wav' };
  }
  return comfyAction(input, boundedSignal, send);
}
