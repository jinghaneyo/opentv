import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from './fixtures/server.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { actionBinding, localDefault, type ActionProductionSettings } from '../shared/action-production.ts';
import { handleLocalAction } from '../server/providers/action-route.ts';
import { localTransport } from '../server/providers/action-local-io.ts';

test('컷 설정을 우선하며 허용 범위 밖의 지정은 기본 모델로 대체하지 않는다', () => {
  const stage = localDefault('video');
  const paid = { target: 'paid' as const, provider: 'mock', model: 'paid-model', port: 0 };
  const settings: ActionProductionSettings = { policy: 'local', stages: { video: stage }, cuts: { C03: { video: paid } } };
  assert.deepEqual(actionBinding(settings, 'video', 'C03'), { binding: paid, allowed: false });
  assert.deepEqual(actionBinding(settings, 'video', 'C04'), { binding: stage, allowed: true });
  assert.equal(actionBinding({ ...settings, policy: 'mixed' }, 'video', 'C03').allowed, true);
  assert.equal(actionBinding({ ...settings, policy: 'paid' }, 'video', 'C04').allowed, false);
  assert.equal(actionBinding({ policy: 'paid' }, 'video').binding.model, '');
  assert.equal(actionBinding(settings, 'text', 'C03').binding.target, 'local');
  const damaged = JSON.parse('{"policy":"mixed","stages":{"video":{"target":"local","model":123}}}');
  assert.equal(actionBinding(damaged, 'video').allowed, false);
  for (const value of ['null', 'false', '0', '""']) {
    const broken = { policy: 'mixed' as const, stages: { video: paid }, cuts: { C03: { video: JSON.parse(value) } } };
    assert.equal(actionBinding(broken, 'video', 'C03').allowed, false);
  }
});

test('기본 HTTP 포트를 사용하는 로컬 주소도 같은 출처로 판정한다', async () => {
  const send = localTransport(80, new AbortController().signal, async url => {
    assert.equal(String(url), 'http://127.0.0.1/api/show');
    return new Response('ok');
  });
  assert.equal(new TextDecoder().decode(await send('/api/show')), 'ok');
});

test('로컬 경로는 잘못된 헤더, 본문 크기, JSON, 포트와 클라우드 모델을 전송 전에 거부한다', async () => {
  const call = (body: string, key = 'local', size = body.length) => handleLocalAction(new Request('http://localhost/api/action/local', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-opentv-action': key, 'content-length': String(size) }, body,
  }));
  assert.equal((await call('{}', '')).status, 400);
  assert.equal((await call('{}', 'local', 13 * 1024 * 1024)).status, 413);
  assert.equal((await call('{')).status, 400);
  const data = { kind: 'text', prompt: 'test', port: 0, model: 'test' };
  assert.equal((await call(JSON.stringify(data))).status, 422);
  const denied = await call(JSON.stringify({ ...data, port: 11434, model: 'test:cloud' }));
  assert.equal(denied.status, 422);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await denied.json(), { code: 'cloud_model_forbidden' });
});

test('독립 실행 API는 직접 연결만 허용하며 프록시와 다른 출처를 거부한다', async t => {
  const home = await mkdtemp(join(tmpdir(), 'opentv-action-route-'));
  const env = manageOpenDesignFixture(t, home);
  env.setEnvironment({ TEMP: home, TMP: home, TMPDIR: home, HOME: home, USERPROFILE: home, OPENTV_HOME: home, OPENTV_TELEMETRY: '0' });
  const studio = await createServer({
    projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'), templatesPath: join(home, 'templates.json'),
    enableWatcher: false, writeRuntimeState: false, skills: { homeDir: home },
  });
  env.trackStudio(studio);
  const call = (extra: Record<string, string>) => studio.app.request('/api/action/local', {
    method: 'POST', body: '{}',
    headers: { 'content-type': 'application/json', 'content-length': '2', 'x-opentv-action': 'local', ...extra },
  });
  const direct = await call({});
  assert.equal(direct.status, 422);
  assert.deepEqual(await direct.json(), { code: 'invalid_request' });
  assert.equal((await call({ 'x-forwarded-for': '127.0.0.1' })).status, 404);
  assert.equal((await call({ origin: 'https://example.invalid' })).status, 403);
});
