import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { generateLocalImage, generateLocalVideo, listLocalVideoModels, testLocalVideoConnection } from '../server/providers/local-video.ts';
import { buildEditArgs, buildImageArgs, buildWanArgs } from '../server/providers/sd-cpp.ts';
import { ProviderService } from '../server/providers/store.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

const image = Buffer.from('fixture-image');
const value = (args: string[], name: string) => args[args.indexOf(name) + 1];

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sdcpp 시험-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = ['sdCli', 'wanLow', 'wanHigh', 'wanVae', 'wanT5', 'zImage', 'zLlm', 'zVae', 'klein', 'kleinVae'];
  await Promise.all(names.map(name => writeFile(path.join(root, name), 'fixture')));
  const notes = ['engine=sd-cpp', ...names.map(name => `${name}=${path.join(root, name)}`)].join('; ');
  const provider = { id: 'local-wan', kind: 'local-video' as const, enabled: true, name: 'Wan', baseUrl: 'sdcpp://local', notes };
  const config = path.join(root, 'config.json');
  await writeFile(config, JSON.stringify({ providers: [provider,
    { id: 'opendesign-account', kind: 'opendesign-account', enabled: false }] }));

  // 진짜 sd-cli 대신, 진행률을 찍고 결과 파일을 남기는 짧은 프로그램을 실행한다.
  const runs: Array<{ args: string[]; prompt: string; started: number; ended: number }> = [];
  const fake = { script: `process.stdout.write('  |==> | 1/2 -  22.31s/it - ETA 00:22\\r');setTimeout(()=>require('fs').copyFileSync(process.argv[1],process.argv[2]),400)` };
  const video = path.join(root, 'video.mp4');
  await writeFile(video, VALID_MP4_BUFFER);
  const original = childProcess.spawn;
  const mock = t.mock.method(childProcess, 'spawn', (file: string, args: string[], opts: childProcess.SpawnOptions) => {
    if (file !== path.join(root, 'sdCli')) return original(file, args, opts);
    const run = { args, prompt: '', started: Date.now(), ended: 0 };
    runs.push(run);
    void readFile(value(args, '--prompt-file'), 'utf8').then(text => { run.prompt = text; });
    const child = original(process.execPath, ['-e', fake.script, video, value(args, '-o')], opts);
    child.once('exit', () => { run.ended = Date.now(); });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  return { root, provider, config, fake, service: new ProviderService(config), runs,
    request: { baseUrl: provider.baseUrl, notes, model: 'local/wan2.2-lightx2v', prompt: '고양이가 걷는다' } };
}

test('Wan arguments keep the frame count, size and frames the model accepts', () => {
  const files = { sdcli: 'cli', wanlow: 'low', wanhigh: 'high', wanvae: 'vae', want5: 't5' };
  const build = (input: object) => buildWanArgs(files, { promptFile: 'p.txt', first: 'a.png', output: 'o.webm', ...input });
  assert.deepEqual([3, 4, 5, undefined, 12].map(duration => value(build({ duration }), '--video-frames')),
    ['49', '65', '81', '81', '81']);
  assert.deepEqual(['16:9', '9:16', '1:1', undefined].map(aspectRatio => {
    const args = build({ aspectRatio });
    return `${value(args, '-W')}x${value(args, '-H')}`;
  }), ['640x352', '352x640', '464x464', '640x352']);
  assert.equal(build({}).includes('--end-img'), false);
  assert.equal(value(build({ last: 'z.png' }), '--end-img'), 'z.png');
});

test('image arguments use one size per aspect ratio', () => {
  const files = { sdcli: 'cli', zimage: 'z', zllm: 'llm', zvae: 'vae' };
  assert.deepEqual(['16:9', '9:16', '1:1', '4:3', '3:4', 'auto'].map(aspectRatio => {
    const args = buildImageArgs(files, { promptFile: 'p.txt', output: 'o.png', aspectRatio });
    return `${value(args, '-W')}x${value(args, '-H')}`;
  }), ['1280x720', '720x1280', '960x960', '1088x816', '816x1088', '1280x720']);
});

test('the connection offers one model per kind and refuses H3 names and swapped kinds', async t => {
  const { provider, service, runs } = await fixture(t);
  assert.deepEqual(listLocalVideoModels(provider).map(m => [m.id, m.modality]),
    [['local/wan2.2-lightx2v', 'video'], ['local/z-image-turbo', 'image'], ['local/flux.2-klein-4b', 'image']]);
  assert.equal((await service.resolveModel('local/wan2.2-lightx2v', 'video')).provider.id, 'local-wan');
  assert.equal((await service.resolveModel('local/z-image-turbo', 'image')).provider.id, 'local-wan');
  await assert.rejects(service.resolveModel('local-h3', 'video'), /does not support/);
  await assert.rejects(service.generateImage({ model: 'local-h3-image', prompt: 'x', providerId: 'local-wan' }));
  await assert.rejects(service.resolveModel('local/z-image-turbo', 'video'), /support/);
  await assert.rejects(service.generateImage({ model: 'local/wan2.2-lightx2v', prompt: 'x' }), /support/);
  await assert.rejects(service.generateImage({ model: 'local/z-image-turbo', prompt: 'x', referenceImages: [image] }),
    { code: 'image_reference_model_conflict' });
  assert.equal(runs.length, 0);
});

test('images need no input and share one queue with video', async t => {
  const { request, root, runs } = await fixture(t);
  const picture = { ...request, model: 'local/z-image-turbo' };
  const [, drawn] = await Promise.all([generateLocalVideo({ ...request, image }), generateLocalImage(picture)]);
  assert.equal(drawn.outputs[0].mimeType, 'image/png');
  assert.deepEqual(runs.map(run => value(run.args, '-M')), ['vid_gen', 'img_gen']);
  assert.equal(runs[1].prompt, request.prompt);
  assert.ok(runs[1].started >= runs[0].ended);
  // 그림 파일이 없어도 영상은 만들 수 있어야 하고, 연결 시험은 빠진 항목을 알려야 한다.
  await rm(path.join(root, 'zVae'));
  await assert.rejects(generateLocalImage(picture), { message: 'Local model files are missing: zvae' });
  await generateLocalVideo({ ...request, image });
  const status = await testLocalVideoConnection({ ...request, id: 'local-wan', kind: 'local-video', name: 'Wan', enabled: true });
  assert.deepEqual([status.ok, status.message], [false, 'Local model files are missing: zvae']);
});

test('Wan checks the starting image and files before marking the job as sent', async t => {
  const { request, root, runs } = await fixture(t);
  let sent = 0;
  const beforeDispatch = async () => { sent++; };
  await assert.rejects(generateLocalVideo({ ...request, beforeDispatch }), { code: 'video_i2v_missing_first_frame' });
  await rm(path.join(root, 'wanVae'));
  await assert.rejects(generateLocalVideo({ ...request, image, beforeDispatch }),
    { message: 'Local model files are missing: wanvae' });
  assert.deepEqual([sent, runs.length], [0, 0]);
});

test('Wan passes the Korean prompt through a file, reports progress and cleans up', async t => {
  const { request, runs } = await fixture(t);
  const progress: string[] = [];
  const result = await generateLocalVideo({ ...request, image, lastImage: image, onProgress: text => { progress.push(text); } });
  assert.deepEqual(result.outputs, [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/webm' }]);
  assert.equal(runs[0].prompt, request.prompt);
  assert.equal(runs[0].args.includes(request.prompt), false);
  assert.deepEqual(progress, ['1/2 - 22.31s/it']);
  await assert.rejects(readFile(value(runs[0].args, '-i')), { code: 'ENOENT' });
});

test('Wan makes one clip at a time, and cancelling a waiting clip keeps the order', async t => {
  const { request, runs } = await fixture(t);
  const cancel = new AbortController();
  const first = generateLocalVideo({ ...request, image });
  const waiting = generateLocalVideo({ ...request, image, signal: cancel.signal });
  const third = generateLocalVideo({ ...request, image });
  while (!runs.length) await delay(5);
  cancel.abort(new Error('cancelled by test'));
  await assert.rejects(waiting, /cancelled by test/);
  assert.equal(runs[0].ended, 0, 'a waiting clip must stop without waiting for the running one');
  await Promise.all([first, third]);
  assert.equal(runs.length, 2);
  assert.ok(runs[1].started >= runs[0].ended);
});

test('cancelling a running clip stops the process', async t => {
  const { request, runs } = await fixture(t);
  const cancel = new AbortController();
  const running = generateLocalVideo({ ...request, image, signal: cancel.signal });
  while (!runs.length) await delay(5);
  cancel.abort(new Error('cancelled by test'));
  await assert.rejects(running, /cancelled by test/);
  assert.ok(runs[0].ended > 0);
});

test('reference images reach FLUX.2 klein in order, and it refuses to run without one', async t => {
  const { request, runs, service, root } = await fixture(t);
  const model = 'local/flux.2-klein-4b';
  const files = { sdcli: 'cli', klein: 'k', zllm: 'llm', kleinvae: 'vae' };
  const args = buildEditArgs(files, { promptFile: 'p.txt', output: 'o.png', refs: ['a.png', 'b.jpg'] });
  assert.deepEqual(args.slice(args.indexOf('-r'), args.indexOf('-r') + 4), ['-r', 'a.png', '-r', 'b.jpg']);
  let sent = 0;
  await assert.rejects(generateLocalImage({ ...request, model, beforeDispatch: async () => { sent++; } }), { code: 'image_i2i_missing_source' });
  await assert.rejects(generateLocalImage({ ...request, model, referenceImages: Array(5).fill(image), beforeDispatch: async () => { sent++; } }),
    { message: 'This model accepts up to 4 reference images.' });
  assert.deepEqual([sent, runs.length], [0, 0]);
  const second = path.join(root, '두 번째.png');
  await writeFile(second, VALID_PNG_BUFFER);
  const drawn = await service.generateImage({ model, prompt: '숲을 달린다', referenceImages: [VALID_PNG_BUFFER], consistencyImagePaths: [second] });
  assert.equal(drawn.modelId, model);
  assert.equal(value(runs[0].args, '--diffusion-model'), path.join(root, 'klein'));
  assert.deepEqual(runs[0].args.flatMap((arg, index) => arg === '-r' ? [path.basename(runs[0].args[index + 1])] : []), ['ref-0.png', 'ref-1.png']);
});

test('a model without a provider goes to the local provider that offers it, in either order', async t => {
  const { provider, config } = await fixture(t);
  const h3 = { id: 'local-minimax-h3', kind: 'local-video', enabled: true, name: 'H3', baseUrl: 'http://127.0.0.1:9', notes: 'engine=comfyui' };
  for (const providers of [[h3, provider], [provider, h3]]) {
    await writeFile(config, JSON.stringify({ providers }));
    const service = new ProviderService(config);
    const owner = async (nodeType: 'image' | 'video', model: string) => (await service.resolveNodeModelBinding({ nodeType, model })).providerId;
    assert.equal(await owner('video', 'local/wan2.2-lightx2v'), 'local-wan');
    assert.equal(await owner('image', 'local/z-image-turbo'), 'local-wan');
    assert.equal(await owner('image', 'local/flux.2-klein-4b'), 'local-wan');
    assert.equal(await owner('video', 'local/minimax-h3-fl2va'), 'local-minimax-h3');
  }
});

test('running out of graphics memory says so instead of showing the raw log', async t => {
  const { request, fake } = await fixture(t);
  fake.script = `console.error('[E] device memory precheck on CUDA0: need 6130.68 MB');process.exit(1)`;
  await assert.rejects(generateLocalVideo({ ...request, image }),
    { message: 'Not enough graphics memory. Close other programs that use the graphics card and try again.' });
});
