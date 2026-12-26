import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runLocalAction } from '../server/providers/action-local.ts';

type DirectCall = { url: URL; options: http.RequestOptions; body: string | Uint8Array | undefined };
const signal = new AbortController().signal;
const base = { kind: 'text' as const, port: 11434, model: 'qwen3:4b', prompt: 'Synthetic prompt' };

function directMock(t: TestContext, respond: (call: DirectCall) => string | Uint8Array) {
  const calls: DirectCall[] = [];
  t.mock.method(Socket.prototype, 'connect', () => { throw new Error('실제 소켓 접속 금지'); });
  const globalFetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('전역 fetch 사용 금지'); });
  const request = t.mock.method(http, 'request', ((url: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    assert.equal(url.origin, 'http://127.0.0.1:' + base.port);
    assert.equal(options.agent, false);
    assert.ok(options.signal);
    const req = new EventEmitter();
    return Object.assign(req, { end(body: DirectCall['body']) {
      const call = { url, options, body };
      calls.push(call);
      const bytes = respond(call);
      const response = Object.assign(new PassThrough(), { statusCode: 200, rawHeaders: [] });
      queueMicrotask(() => {
        callback(response as unknown as http.IncomingMessage);
        response.end(bytes);
      });
      return req;
    } });
  }) as typeof http.request);
  syncBuiltinESMExports();
  t.after(() => {
    request.mock.restore();
    syncBuiltinESMExports();
    assert.equal(globalFetch.mock.callCount(), 0);
  });
  return calls;
}

test('기본 텍스트 전송은 전역 fetch와 프록시 agent 없이 loopback HTTP를 사용', async t => {
  const calls = directMock(t, ({ url, options, body }) => {
    assert.equal(options.method, 'POST');
    assert.equal((options.headers as Record<string, string>)['content-type'], 'application/json');
    assert.equal(typeof body, 'string');
    if (url.pathname === '/api/show') {
      assert.deepEqual(JSON.parse(String(body)), { model: base.model });
      return JSON.stringify({ details: {} });
    }
    assert.equal(url.pathname, '/api/generate');
    assert.deepEqual(JSON.parse(String(body)), { model: base.model, prompt: base.prompt, stream: false });
    return JSON.stringify({ response: 'Synthetic answer' });
  });
  assert.deepEqual(await runLocalAction(base, signal), { text: 'Synthetic answer' });
  assert.equal(calls.length, 2);
});

test('기본 참조 이미지 업로드는 multipart 헤더와 바이트를 직접 전송', async t => {
  const png = Buffer.from('89504e470d0a1a0a0000000049454e44', 'hex');
  const calls = directMock(t, ({ url, options, body }) => {
    if (url.pathname === '/upload/image') {
      assert.ok(body instanceof Uint8Array);
      const contentType = (options.headers as Record<string, string>)['content-type'];
      assert.match(contentType, /^multipart\/form-data; boundary=/);
      const boundary = contentType.split('boundary=')[1];
      const multipart = Buffer.from(body);
      assert.ok(multipart.includes(png));
      const text = multipart.toString('utf8');
      assert.ok(text.startsWith('--' + boundary + '\r\n'));
      assert.ok(text.includes('--' + boundary + '--'));
      assert.match(text, /name="type"\r\n\r\ninput/);
      assert.match(text, /name="overwrite"\r\n\r\nfalse/);
      const name = /filename="(opentv-action-[a-f0-9-]+\.png)"/.exec(text)?.[1];
      assert.ok(name);
      return JSON.stringify({ name, type: 'input' });
    }
    if (url.pathname === '/prompt') return JSON.stringify({ prompt_id: 'synthetic-job' });
    if (url.pathname === '/history/synthetic-job') return JSON.stringify({ 'synthetic-job': {
      status: { completed: true }, outputs: { '2': { images: [{ filename: 'synthetic.png', type: 'output' }] } },
    } });
    assert.equal(url.pathname, '/view');
    return png;
  });
  const workflow = JSON.stringify({
    '1': { class_type: 'LoadImage', inputs: { image: '{{IMAGE}}' } },
    '2': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'synthetic' } },
  });
  const result = await runLocalAction({ ...base, kind: 'image', model: 'synthetic.safetensors', workflow, image: 'data:image/png;base64,' + png.toString('base64') }, signal);
  assert.deepEqual(result, { bytes: new Uint8Array(png), mime: 'image/png' });
  assert.deepEqual(calls.map(call => call.url.pathname), ['/upload/image', '/prompt', '/history/synthetic-job', '/view']);
});
