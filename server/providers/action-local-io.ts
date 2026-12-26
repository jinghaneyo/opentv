export type LocalActionErrorCode =
  | 'invalid_request' | 'cloud_model_forbidden' | 'unsafe_workflow'
  | 'connection_failed' | 'timeout' | 'cancelled' | 'redirect_forbidden'
  | 'http_error' | 'response_too_large' | 'invalid_response'
  | 'generation_failed' | 'unsupported_media';

export class LocalActionError extends Error {
  readonly code: LocalActionErrorCode;

  constructor(code: LocalActionErrorCode) {
    super(code);
    this.name = 'LocalActionError';
    this.code = code;
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new LocalActionError(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
  }
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  checkAbort(signal);
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      try { checkAbort(signal); } catch (error) { reject(error); }
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function localTransport(port: number, signal: AbortSignal, request: typeof fetch) {
  const origin = new URL(`http://127.0.0.1:${port}`).origin;
  return async (path: string, init: RequestInit = {}, limit = 1024 * 1024): Promise<Uint8Array> => {
    checkAbort(signal);
    const url = new URL(path, origin + '/');
    if (url.origin !== origin) throw new LocalActionError('invalid_request');
    let response: Response;
    try {
      response = await abortable(request(url.href, { ...init, signal, redirect: 'manual' }), signal);
    } catch (error) {
      checkAbort(signal);
      if (error instanceof LocalActionError) throw error;
      throw new LocalActionError('connection_failed');
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new LocalActionError('redirect_forbidden');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new LocalActionError('http_error');
    }
    const length = response.headers.get('content-length');
    if (length && Number(length) > limit) {
      await response.body?.cancel();
      throw new LocalActionError('response_too_large');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new LocalActionError('invalid_response');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await abortable(reader.read(), signal);
        if (next.done) break;
        size += next.value.byteLength;
        if (size > limit) throw new LocalActionError('response_too_large');
        chunks.push(next.value);
      }
    } catch (error) {
      void reader.cancel().catch(() => undefined);
      checkAbort(signal);
      if (error instanceof LocalActionError) throw error;
      throw new LocalActionError('connection_failed');
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  };
}

export function json(bytes: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (record(value)) return value;
  } catch {
    throw new LocalActionError('invalid_response');
  }
  throw new LocalActionError('invalid_response');
}

export function post(value: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

export function safeRelativePath(value: unknown, allowFolders = false): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 &&
    !/[\\:%\x00-\x1f\x7f]/.test(value) && !value.startsWith('/') &&
    (allowFolders || !value.includes('/')) && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

export function mediaMime(bytes: Uint8Array): string | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 8 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (b.length >= 3 && b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF') {
    if (b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (b.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  }
  if (b.length >= 16 && b.toString('ascii', 4, 8) === 'ftyp' &&
      /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(b.toString('ascii', 8, 12))) return 'video/mp4';
  if (b.length >= 8 && b.subarray(0, 4).toString('hex') === '1a45dfa3' && b.subarray(4, 128).includes('webm')) return 'video/webm';
  return undefined;
}

export async function pollDelay(signal: AbortSignal): Promise<void> {
  checkAbort(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await abortable(new Promise<void>(resolve => { timer = setTimeout(resolve, 500); }), signal);
  } finally {
    clearTimeout(timer);
  }
}
