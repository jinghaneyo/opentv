import { apiFetch, isApiMounted } from './transport';
import type { ModelModality } from '@shared/types';

export class ActionRequestError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export async function requestAction(input: {
  kind: ModelModality; model: string; port: number; prompt: string;
  seed?: number; workflow?: string; image?: string; voice?: string;
}, signal: AbortSignal): Promise<string | Blob> {
  if (isApiMounted()) throw new Error('standalone_only');
  const response = await apiFetch('/action/local', {
    method: 'POST', mode: 'same-origin', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-OpenTV-Action': 'local' },
    body: JSON.stringify(input), signal,
  });
  if (!response.ok) {
    const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : {};
    throw new ActionRequestError(body.code ?? 'connection_failed');
  }
  if (input.kind === 'text') {
    const { text } = await response.json();
    if (typeof text !== 'string') throw new Error('invalid_response');
    return text;
  }
  const blob = await response.blob();
  if (!blob.type.startsWith(input.kind + '/')) throw new Error('unsupported_media');
  return blob;
}
