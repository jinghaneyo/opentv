import { LocalActionError, runLocalAction } from './action-local.ts';

// 이 경로는 독립 실행 중인 로컬 스튜디오의 세션·출처 검사 뒤에만 등록한다.
export async function handleLocalAction(req: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const fail = (code: string, status = 400) => Response.json({ code }, { status, headers });
  if (req.headers.get('X-OpenTV-Action') !== 'local' ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json') return fail('invalid_request');
  const size = Number(req.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > 12 * 1024 * 1024) return fail('invalid_size', 413);
  let input;
  try { input = await req.json(); } catch { return fail('invalid_request'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('invalid_request');
  try {
    const result = await runLocalAction(input, req.signal);
    if ('text' in result) return Response.json(result, { headers });
    return new Response(new Uint8Array(result.bytes), { headers: { ...headers, 'Content-Type': result.mime } });
  } catch (error) {
    if (error instanceof LocalActionError) return fail(error.code, 422);
    return fail('generation_failed', 502);
  }
}
