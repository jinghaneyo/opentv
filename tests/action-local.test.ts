import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalActionError, runLocalAction } from '../server/providers/action-local.ts';
import type { LocalActionRequest } from '../server/providers/action-local.ts';
import { localTransport, pollDelay } from '../server/providers/action-local-io.ts';
import { prepareWorkflow } from '../server/providers/action-local-workflow.ts';
import { actionWorkflow } from '../shared/action-workflow.ts';

const signal = new AbortController().signal;
const png = Buffer.from('89504e470d0a1a0a0000000049454e44', 'hex');
const wav = Buffer.from('524946460400000057415645666d7420', 'hex');
const mp4 = Buffer.from('000000186674797069736f6d0000000069736f6d', 'hex');
const webm = Buffer.from('1a45dfa300007765626d0000', 'hex');
const base: LocalActionRequest = { kind: 'text', port: 11434, model: 'qwen3:4b', prompt: 'A synthetic prompt' };
const encode = (value: unknown) => new Response(JSON.stringify(value));
const failure = (code: string) => (error: unknown) => error instanceof LocalActionError && error.code === code && error.message === code;
type Call = { url: URL; init: RequestInit };

function mock(handler: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const request = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: new URL(String(url)), init };
    assert.equal(call.url.origin, 'http://127.0.0.1:' + base.port);
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal);
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { request, calls };
}

function workflow(kind: 'image' | 'video' = 'image', reference = false) {
  return JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{MODEL}}' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
    '3': { class_type: 'RandomNoise', inputs: { noise_seed: '{{SEED}}' } },
    '4': { class_type: reference ? 'LoadImage' : 'EmptyLatentImage', inputs: reference ? { image: '{{IMAGE}}' } : { width: 512, height: 512, batch_size: 1 } },
    '5': { class_type: kind === 'image' ? 'SaveImage' : 'SaveVideo', inputs: kind === 'image' ? { images: ['4', 0], filename_prefix: 'sample' } : { video: ['4', 0], filename_prefix: 'sample', format: 'auto', 'format.codec': 'auto' } },
  });
}

function comfy(kind: 'image' | 'video', bytes: Uint8Array, filename: string, options: { reference?: boolean; file?: Record<string, unknown>; status?: Record<string, unknown> } = {}) {
  return mock(({ url, init }) => {
    if (url.pathname === '/upload/image') {
      assert.ok(init.body instanceof FormData);
      const uploaded = init.body.get('image') as File;
      assert.match(uploaded.name, /^opentv-action-[a-f0-9-]+\.png$/);
      assert.equal(uploaded.type, 'image/png');
      return encode({ name: uploaded.name, subfolder: '', type: 'input' });
    }
    if (url.pathname === '/prompt') return encode({ prompt_id: 'test-job' });
    if (url.pathname === '/history/test-job') return encode({ 'test-job': {
      status: options.status ?? { completed: true, status_str: 'success' },
      outputs: { '5': { images: [options.file ?? { filename, type: 'output', subfolder: '' }] } },
    } });
    assert.equal(url.pathname, '/view');
    assert.equal(url.searchParams.get('filename'), filename);
    assert.equal(url.searchParams.get('type'), 'output');
    return new Response(new Uint8Array(bytes));
  });
}

test('Ollama 로컬 모델 확인 후 비스트리밍 텍스트 요청', async () => {
  const fake = mock(({ url, init }) => {
    const body = JSON.parse(String(init.body));
    if (url.pathname.endsWith('/show')) { assert.deepEqual(body, { model: base.model }); return encode({ details: { family: 'qwen3' } }); }
    assert.deepEqual(body, { model: base.model, prompt: base.prompt, stream: false });
    return encode({ response: 'Synthetic answer', done: true });
  });
  assert.deepEqual(await runLocalAction(base, signal, fake.request), { text: 'Synthetic answer' });
  assert.deepEqual(fake.calls.map(call => call.url.pathname), ['/api/show', '/api/generate']);
});

test('명시적 클라우드 모델과 원격 별칭을 차단', async () => {
  for (const model of ['qwen3:cloud', 'qwen3:4b-cloud', 'https://external.example/model', 'qwen@external.example']) {
    const fake = mock(() => { throw new Error('Must not send'); });
    await assert.rejects(runLocalAction({ ...base, model }, signal, fake.request), failure('cloud_model_forbidden'));
    assert.equal(fake.calls.length, 0);
  }
  const fake = mock(() => encode({ remote_host: 'https://external.example', remote_model: 'private' }));
  await assert.rejects(runLocalAction(base, signal, fake.request), failure('cloud_model_forbidden'));
  assert.equal(fake.calls.length, 1);
});

test('Qwen3-TTS 호환 WAV 요청과 매직 바이트 확인', async () => {
  const fake = mock(({ url, init }) => {
    assert.equal(url.pathname, '/v1/audio/speech');
    assert.deepEqual(JSON.parse(String(init.body)), { model: 'Qwen3-TTS', input: base.prompt, voice: 'Vivian', response_format: 'wav' });
    return new Response(wav);
  });
  assert.deepEqual(await runLocalAction({ ...base, kind: 'audio', model: 'Qwen3-TTS' }, signal, fake.request), { bytes: new Uint8Array(wav), mime: 'audio/wav' });
});

test('ComfyUI PNG와 비디오 매직 바이트 및 JSON 타입 치환', async () => {
  for (const [kind, bytes, filename, mime] of [
    ['image', png, 'result.png', 'image/png'],
    ['video', mp4, 'result.mp4', 'video/mp4'],
    ['video', webm, 'result.webm', 'video/webm'],
  ] as const) {
    const fake = comfy(kind, bytes, filename);
    const prompt = 'A quote " and \\ newline\n{{MODEL}}';
    const result = await runLocalAction({ ...base, kind, model: 'model.safetensors', prompt, seed: 23, workflow: workflow(kind) }, signal, fake.request);
    assert.deepEqual(result, { bytes: new Uint8Array(bytes), mime });
    const posted = JSON.parse(String(fake.calls[0].init.body)).prompt;
    assert.equal(posted['2'].inputs.text, prompt);
    assert.equal(posted['3'].inputs.noise_seed, 23);
    assert.equal(posted['5'].inputs.filename_prefix, 'opentv-action');
  }
});

test('첫 PNG 참조 이미지를 업로드하고 서버 파일명만 LoadImage에 전달', async () => {
  const fake = comfy('image', png, 'result.png');
  await runLocalAction({ ...base, kind: 'image', model: 'model.safetensors', image: 'data:image/png;base64,' + png.toString('base64'), workflow: workflow('image', true) }, signal, fake.request);
  assert.equal(fake.calls[0].url.pathname, '/upload/image');
  const posted = JSON.parse(String(fake.calls[1].init.body)).prompt;
  assert.match(posted['4'].inputs.image, /^opentv-action-[a-f0-9-]+\.png$/);
});

test('사용자 JSON의 위험 노드·경로·숨은 입력·잘못된 타입을 네트워크 전 차단', async () => {
  const valid = JSON.parse(workflow());
  const malicious = [
    { ...valid, '9': { class_type: 'HTTPDownload', inputs: { url: 'https://external.example' } } },
    { ...valid, '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'C:\\private\\model.ckpt' } } },
    { ...valid, '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '../model.ckpt' } } },
    { ...valid, '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ['2', 0] } } },
    { ...valid, '5': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: '../../private' } } },
    { ...valid, '5': { class_type: 'SaveImage', inputs: { images: ['4', 0], secret_path: '/private' } } },
    { ...valid, '4': { class_type: 'LoadImage', inputs: { image: 'private.png' } } },
    { ...valid, '4': { class_type: 'EmptyLatentImage', inputs: { width: 16384, height: 512, batch_size: 1 } } },
    { ...valid, '3': { class_type: 'RandomNoise', inputs: { noise_seed: '{{PROMPT}}' } } },
  ];
  for (const value of malicious) {
    const fake = mock(() => { throw new Error('Must not send'); });
    await assert.rejects(runLocalAction({ ...base, kind: 'image', model: 'model.safetensors', workflow: JSON.stringify(value) }, signal, fake.request), failure('unsafe_workflow'));
    assert.equal(fake.calls.length, 0);
  }
});

test('리다이렉트·HTTP·연결·JSON·크기 오류를 구분하며 원문 오류를 노출하지 않음', async () => {
  for (const [handler, code] of [
    [() => new Response('private', { status: 302, headers: { Location: 'https://external.example' } }), 'redirect_forbidden'],
    [() => new Response('C:\\private\\token', { status: 500 }), 'http_error'],
    [() => { throw new Error('C:\\private\\token'); }, 'connection_failed'],
    [() => new Response('private invalid json'), 'invalid_response'],
    [() => new Response('{}', { headers: { 'content-length': '1048577' } }), 'response_too_large'],
    [() => new Response('x'.repeat(1048577)), 'response_too_large'],
  ] as const) {
    const fake = mock(handler);
    await assert.rejects(runLocalAction(base, signal, fake.request), failure(code));
    assert.equal(fake.calls.length, 1);
  }
});

test('ComfyUI 실패 상태·경로 우회·위장 미디어를 거부', async () => {
  for (const [fake, code] of [
    [comfy('image', png, 'result.png', { status: { status_str: 'error', messages: ['private traceback'] } }), 'generation_failed'],
    [comfy('image', png, 'result.png', { file: { filename: '../../private.png' } }), 'invalid_response'],
    [comfy('image', png, 'result.png', { file: { filename: 'result.png', subfolder: 'C:\\private' } }), 'invalid_response'],
    [comfy('image', Buffer.from('<script>private</script>'), 'result.png'), 'unsupported_media'],
    [comfy('video', png, 'result.mp4'), 'unsupported_media'],
  ] as const) {
    await assert.rejects(runLocalAction({ ...base, kind: 'image', model: 'model.safetensors', workflow: workflow() }, signal, fake.request), failure(code));
  }
});

test('중단된 요청·응답 스트림·폴링과 시간 초과를 취소', async () => {
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(runLocalAction(base, aborted.signal, mock(() => encode({})).request), failure('cancelled'));
  const controller = new AbortController();
  const fake = mock(() => new Promise<Response>(() => {}));
  const running = runLocalAction(base, controller.signal, fake.request);
  controller.abort();
  await assert.rejects(running, failure('cancelled'));
  const bodyController = new AbortController();
  const streaming = mock(() => new Response(new ReadableStream({ start(stream) { stream.enqueue(new Uint8Array([1])); } })));
  const reading = runLocalAction(base, bodyController.signal, streaming.request);
  setTimeout(() => bodyController.abort(), 10);
  await assert.rejects(reading, failure('cancelled'));
  const polling = new AbortController();
  const waiting = pollDelay(polling.signal);
  polling.abort();
  await assert.rejects(waiting, failure('cancelled'));
  const timeout = new AbortController();
  timeout.abort(new DOMException('Synthetic timeout', 'TimeoutError'));
  await assert.rejects(localTransport(base.port, timeout.signal, fake.request)('/prompt'), failure('timeout'));
});

test('입력 포트·모델·이미지와 업로드 응답을 검증', async () => {
  for (const port of [0, 65536, 11434.5, NaN]) {
    await assert.rejects(runLocalAction({ ...base, port }, signal, mock(() => encode({})).request), failure('invalid_request'));
  }
  for (const image of ['https://external.example/image.png', 'data:image/png;base64,eA==']) {
    await assert.rejects(runLocalAction({ ...base, kind: 'image', model: 'model.safetensors', workflow: workflow(), image }, signal), failure('invalid_request'));
  }
  const fake = mock(() => encode({ name: 'private.png', type: 'input' }));
  await assert.rejects(runLocalAction({ ...base, kind: 'image', model: 'model.safetensors', workflow: workflow('image', true), image: 'data:image/png;base64,' + png.toString('base64') }, signal, fake.request), failure('invalid_response'));
});

test('기본 SD1.5와 LTX-Video 2B 그래프는 허용목록을 통과하고 컷 프레임을 보장', () => {
  const replacements = { prompt: 'Synthetic action', model: 'sd15.safetensors', seed: 42, image: 'uploaded.png' };
  const image = prepareWorkflow(actionWorkflow('image', 72, ''), replacements, 'image');
  assert.equal(image['4'].inputs.width, 768);
  assert.equal(image['4'].inputs.height, 448);
  assert.equal(image['5'].inputs.seed, 42);
  for (const frames of [1, 9, 48, 72, 96, 240, 257]) {
    const raw = actionWorkflow('video', frames, 't5xxl_fp16.safetensors');
    const video = prepareWorkflow(raw, { ...replacements, model: 'ltx-video-2b-v0.9.5.safetensors' }, 'video');
    assert.equal(video['2'].inputs.clip_name, 't5xxl_fp16.safetensors');
    assert.equal(video['2'].inputs.type, 'ltxv');
    assert.equal(video['5'].inputs.image, 'uploaded.png');
    assert.equal(video['7'].class_type, 'LTXVImgToVideo');
    assert.equal(video['7'].inputs.width, 832);
    assert.equal(video['7'].inputs.height, 480);
    const length = Number(video['7'].inputs.length);
    assert.ok(length >= frames && length >= 9);
    assert.equal((length - 1) % 8, 0);
    assert.equal(video['6'].inputs.frame_rate, 24);
    assert.equal(video['12'].inputs.fps, 24);
    assert.equal(video['13'].inputs.format, 'mp4');
    assert.equal(video['13'].inputs['format.codec'], 'h264');
    assert.equal(video['13'].inputs['format.codec.encoding'], 'auto');
    assert.throws(() => prepareWorkflow(raw, { ...replacements, image: undefined }, 'video'), failure('unsafe_workflow'));
  }
  assert.throws(() => actionWorkflow('video', 258, 't5.safetensors'));
  assert.throws(() => actionWorkflow('video', 72, '../private.safetensors'));
  const invalid = JSON.parse(actionWorkflow('video', 72, 't5.safetensors'));
  invalid['13'].inputs['format.codec'] = { codec: 'h264', url: 'https://external.example' };
  assert.throws(() => prepareWorkflow(JSON.stringify(invalid), replacements, 'video'), failure('unsafe_workflow'));
});

test('SaveVideo 동적 API 입력은 문자열과 점 구분 키를 사용하고 필수 분기 입력을 검증', () => {
  const replacements = { prompt: 'Synthetic action', model: 'ltx.safetensors', seed: 42, image: 'uploaded.png' };
  const graph = JSON.parse(actionWorkflow('video', 72, 't5.safetensors'));
  const baseInputs = graph['13'].inputs;
  const prepare = (inputs: Record<string, unknown>) => prepareWorkflow(JSON.stringify({ ...graph, '13': { class_type: 'SaveVideo', inputs } }), replacements, 'video');
  for (const inputs of [
    baseInputs,
    { ...baseInputs, 'format.codec.encoding': 're-encode', 'format.codec.encoding.crf': 18 },
    { ...baseInputs, format: 'webm', 'format.codec': 'av1', 'format.codec.encoding': 're-encode', 'format.codec.encoding.crf': 63 },
    { video: ['12', 0], filename_prefix: 'sample', format: 'auto', 'format.codec': 'auto' },
    { video: ['12', 0], filename_prefix: 'sample', format: 'mp4', 'format.codec': 'h264' },
  ]) assert.doesNotThrow(() => prepare(inputs));
  for (const inputs of [
    { ...baseInputs, format: { format: 'mp4', codec: { codec: 'h264' } } },
    { video: ['12', 0], filename_prefix: 'sample', format: 'mp4', codec: 'h264' },
    { video: ['12', 0], filename_prefix: 'sample', format: 'mp4' },
    { ...baseInputs, 'format.codec': { codec: 'h264' } },
    { ...baseInputs, 'format.codec.encoding': { encoding: 'auto' } },
    { ...baseInputs, 'format.codec.encoding': 're-encode' },
    { ...baseInputs, 'format.codec.encoding': 're-encode', 'format.codec.encoding.crf': 52 },
    { ...baseInputs, 'format.codec.encoding': 'auto', 'format.codec.encoding.crf': 18 },
    { ...baseInputs, 'format.codec': 'auto' },
    { ...baseInputs, format: 'webm', 'format.codec': 'h264' },
    { ...baseInputs, 'format.codec.encoding.url': 'https://external.example' },
  ]) assert.throws(() => prepare(inputs), failure('unsafe_workflow'));
});

test('기본 영상 그래프를 /prompt에 평탄한 동적 API 입력으로 전송', async () => {
  const fake = mock(({ url, init }) => {
    if (url.pathname === '/upload/image') {
      assert.ok(init.body instanceof FormData);
      return encode({ name: (init.body.get('image') as File).name, subfolder: '', type: 'input' });
    }
    if (url.pathname === '/prompt') {
      const inputs = JSON.parse(String(init.body)).prompt['13'].inputs;
      assert.deepEqual(inputs, { video: ['12', 0], filename_prefix: 'opentv-action', format: 'mp4', 'format.codec': 'h264', 'format.codec.encoding': 'auto' });
      return encode({ prompt_id: 'video-job' });
    }
    if (url.pathname === '/history/video-job') return encode({ 'video-job': {
      status: { status_str: 'success', completed: true }, outputs: { '13': { images: [{ filename: 'action.mp4', type: 'output' }] } },
    } });
    assert.equal(url.pathname, '/view');
    return new Response(mp4);
  });
  const result = await runLocalAction({ ...base, kind: 'video', model: 'ltx.safetensors', workflow: actionWorkflow('video', 72, 't5.safetensors'), image: 'data:image/png;base64,' + png.toString('base64') }, signal, fake.request);
  assert.deepEqual(result, { bytes: new Uint8Array(mp4), mime: 'video/mp4' });
});
