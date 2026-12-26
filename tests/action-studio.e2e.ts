// 액션 제작 E2E. 시나리오와 기대값의 근거는 docs/20261226/E2E-시나리오.md에 있다.
// 평소 시험 명령은 .test.ts만 모으므로 이 파일은 직접 지정할 때만 실행된다.
//   npm run build
//   node --experimental-strip-types --test tests/action-studio.e2e.ts
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'node:util';
import type { ElementHandle } from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { ACTION_CUTS, sampleAction } from '../shared/stage-action.ts';
import type { AssetItem, CanvasNode, CanvasNodeData, StageActionSequence } from '../shared/types.ts';
import { koStageActors as ko } from '../web/src/i18n/stage3d.ts';
import { resolveChromeBinary } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const webDistDir = path.join(REPO, 'web/dist');
const chrome = resolveChromeBinary();
const python = process.platform === 'win32' ? 'python' : 'python3';
const PYTHON_FLAGS = ['-B', '-X', 'utf8'];
// 환경을 격리한 뒤에도 같은 ffmpeg와 Python을 찾도록 PATH를 함께 받아 둔다.
const tools = spawnSync(python, [...PYTHON_FLAGS, '-c',
  'import os, PIL, numpy, hashlib; hashlib.file_digest; print(os.environ["PATH"])'], { encoding: 'utf8' });
const missing = [
  !chrome && 'Chrome',
  !existsSync(path.join(webDistDir, 'index.html')) && 'web/dist (npm run build)',
  ...['ffmpeg', 'ffprobe'].filter(name => spawnSync(name, ['-version']).status !== 0),
  tools.status !== 0 && 'Python 3.11+ with Pillow and numpy',
].filter(Boolean);
const skip = missing.length ? 'Missing test environment: ' + missing.join(', ') : false;

const SECRET = 'e2e-synthetic-secret';
const DIALOG = 'dialog.otv-production';
const VACE = DIALOG + ' details';
const LOCKED = ' [locked]';
const copy = ko.production;
const PREFIX = 'opentv-action-e2e-';
const MARK = '.opentv-action-e2e';

async function until<T>(label: string, read: () => Promise<T | false | undefined>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== false && value !== undefined) return value;
    await delay(100);
  }
  throw new Error('Timed out: ' + label);
}

type Call = { path: string; body: Buffer };
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

// Ollama, ComfyUI, 음성 서버의 응답 형식만 흉내 낸다. 유료 공급자 주소도 여기로 향하게 해 호출 여부를 센다.
async function startServices(root: string) {
  const media = (name: string, ...args: string[]) => {
    const file = path.join(root, name);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', ...args, file]);
    return readFileSync(file);
  };
  const image = media('image.png', 'color=c=0x336699:s=768x448', '-frames:v', '1');
  const video = media('video.mp4', 'testsrc=s=832x480:r=24', '-frames:v', '49', '-pix_fmt', 'yuv420p');
  const audio = media('voice.wav', 'sine=440:d=1', '-ac', '1', '-ar', '24000');
  const calls: Call[] = [];
  let kind: 'image' | 'video' = 'image';
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const route = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    // 화면이 여는 모델 목록 조회는 생성도 과금도 아니므로 세지 않는다.
    if (route === '/relay/models') return res.end('{"data":[]}');
    calls.push({ path: route, body });
    if (route === '/api/show') return res.end('{"details":{"family":"qwen3"}}');
    if (route === '/api/generate') return res.end(JSON.stringify({ response: ko.actionHint, done: true }));
    if (route === '/v1/audio/speech') return res.end(audio);
    if (route === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1];
      return res.end(JSON.stringify({ name, subfolder: '', type: 'input' }));
    }
    if (route === '/prompt') {
      kind = body.includes('SaveVideo') ? 'video' : 'image';
      return res.end('{"prompt_id":"e2e-job"}');
    }
    if (route === '/history/e2e-job') {
      const files = [{ filename: kind === 'video' ? 'r.mp4' : 'r.png', type: 'output', subfolder: '' }];
      return res.end(JSON.stringify({ 'e2e-job': {
        status: { completed: true, status_str: 'success' }, outputs: { [kind === 'video' ? '13' : '7']: { images: files } },
      } }));
    }
    if (route === '/view') return res.end(kind === 'video' ? video : image);
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return { calls, server, port: (server.address() as AddressInfo).port };
}

async function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), PREFIX));
  writeFileSync(path.join(root, MARK), root);
  // 아래 도우미가 끝에 이 폴더를 지운다. 정해진 이름과 시험 표지가 모두 맞을 때만 넘긴다.
  assert.equal(path.dirname(root), path.resolve(tmpdir()));
  assert.ok(path.basename(root).startsWith(PREFIX));
  assert.equal(readFileSync(path.join(root, MARK), 'utf8'), root);
  const env = manageOpenDesignFixture(t, root);

  const downloads = path.join(root, 'downloads');
  const projectsDir = path.join(root, 'projects');
  for (const dir of [downloads, projectsDir]) mkdirSync(dir);
  const logs: string[] = [];
  const external: string[] = [];
  const pageErrors: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level];
    t.mock.method(console, level, (...args: unknown[]) => {
      logs.push(format(...args));
      original(...args);
    });
  }
  // 도우미는 등록의 역순으로 정리한다. 실패한 흐름에서도 서버가 끝난 뒤, 폴더를 지우기 전에 확인한다.
  env.trackStudio({ async close() {
    const files = [projectsDir, downloads].flatMap(dir => readdirSync(dir, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile());
    const leaks = files.filter(entry => readFileSync(path.join(entry.parentPath, entry.name)).includes(SECRET))
      .map(entry => entry.name);
    if (logs.some(line => line.includes(SECRET))) leaks.push('server log');
    assert.deepEqual({ external, pageErrors, leaks }, { external: [], pageErrors: [], leaks: [] });
  } });
  env.setEnvironment({
    HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root, TMPDIR: root,
    OPENTV_HOME: root, OPENTV_TELEMETRY: '0', DO_NOT_TRACK: '1', PATH: tools.stdout.trim(),
  });
  const services = await startServices(root);
  env.trackUpstream(services.server);
  const studio = await createServer({
    projectsDir, webDistDir, configPath: path.join(root, 'config.json'), templatesPath: path.join(root, 'templates.json'),
    enableWatcher: false, writeRuntimeState: false, tracking: { spmA: null }, prismCatalog: { env: 'off' }, skills: { homeDir: root },
  });
  env.trackStudio(studio);
  const { port } = await studio.listen(0, '127.0.0.1');
  // 새 노드는 기본 모델로 채워진다. 기본값을 다른 공급자로 두어야 사용자의 선택이 전달됐는지 구별된다.
  await studio.providers.updateUserSettings({ locale: 'ko-KR', defaultModels: { video: 'other-video' } });
  for (const [id, model, displayName] of [['other', 'other-video', 'Other Video'], ['relay', 'paid-video', 'Paid Video']]) {
    await studio.providers.upsertProvider({
      id, kind: 'openai-compatible', enabled: true, apiKey: SECRET, baseUrl: `http://127.0.0.1:${services.port}/relay`,
      customModels: [{ id: model, providerId: id, providerKind: 'openai-compatible', name: model,
        displayName, modality: 'video', categories: ['TEXT-TO-VIDEO'], costTier: 'standard' }],
    });
  }

  const browser = await env.launchBrowser({ executablePath: chrome!, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 920 });
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.hostname !== '127.0.0.1') external.push(url.origin);
  });
  const session = await page.browser().target().createCDPSession();
  await session.send('Browser.setDownloadBehavior', {
    behavior: 'allow', downloadPath: downloads, browserContextId: page.browserContext().id,
  });

  const api = async (route: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/projects/${route}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  async function newProject(data: Partial<CanvasNodeData> = {}) {
    const { project, canvas } = await studio.store.createProject({ name: 'Action E2E' });
    await studio.store.addNode(project.id, canvas.id, {
      type: 'stage3d', position: { x: 150, y: 120 }, data: { label: '3D stage', ...data },
    });
    const nodes = async (): Promise<CanvasNode[]> => (await api(`${project.id}/canvases/${canvas.id}`)).canvas.nodes;
    const stage = async () => (await nodes()).find(node => node.type === 'stage3d')!.data;
    return {
      nodes, stage,
      sequence: async () => (await stage()).stage3d?.actionSequence,
      assets: async (): Promise<AssetItem[]> => (await api(project.id + '/assets')).assets,
      async open() {
        // 서버에 저장된 뒤에도 브라우저가 응답을 받기 전에 떠나면 이탈 확인창이 떠서 이동이 멈춘다.
        await page.evaluate(() => (window as Window & { flushCanvasSaves?: () => Promise<boolean> }).flushCanvasSaves?.());
        await page.goto(`http://127.0.0.1:${port}/projects/${project.id}/canvas/${canvas.id}`);
        await page.waitForSelector('[data-testid="open-director-3d-btn"]');
        await page.click('[data-testid="open-director-3d-btn"]');
        await page.waitForSelector('[data-testid="d3d-action"]:enabled');
      },
    };
  }

  const text = (selector: string) => page.$eval(selector, el => el.textContent ?? '');
  const buttons = (scope: string) => page.$$eval(scope + ' button', (els, locked) =>
    els.map(el => el.textContent + (el.matches(':disabled') ? locked : '')), LOCKED);
  const press = (scope: string, label: string) => page.$$eval(scope + ' button', (els, start) => {
    const button = els.find(el => el.textContent?.trim().startsWith(start));
    if (!button || button.matches(':disabled')) throw new Error('Button is missing or disabled: ' + start);
    (button as HTMLButtonElement).click();
  }, label);
  const fill = (label: string, value: string | number) => page.evaluate((scope, start, next) => {
    const field = [...document.querySelectorAll(scope + ' label')]
      .find(el => el.textContent?.trim().startsWith(start) || el.textContent?.includes('· ' + start))
      ?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea');
    if (!field) throw new Error('Missing field: ' + start);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, next);
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }, DIALOG, label, String(value));

  return {
    root, downloads, services, page, newProject, text, buttons, press, fill,
    clock: () => text('[data-testid="action-clock"]'),
    status: () => text(DIALOG + ' > p[role="status"]'),
    async openAction() {
      await page.click('[data-testid="d3d-action"]');
      await page.waitForSelector('[data-testid="action-editor"] canvas');
    },
    async openProduction(cut: string) {
      if (await page.$(DIALOG)) await press(DIALOG, copy.close);
      await press('.otv-action-cuts', cut);
      await page.click('[data-testid="action-model"]');
      await page.waitForSelector(DIALOG + '[open]');
    },
    // 단추를 누른 뒤 저장된 파일을 돌려준다. 이름이 같으면 Chrome이 덮어쓰므로 저장 시각도 비교한다.
    async download(name: RegExp, start: () => Promise<unknown>, ms = 120_000) {
      const savedAt = (entry: string) => statSync(path.join(downloads, entry)).mtimeMs;
      const before = new Map(readdirSync(downloads).map(entry => [entry, savedAt(entry)]));
      await start();
      const file = await until('download ' + name, async () =>
        readdirSync(downloads).find(entry => name.test(entry) && before.get(entry) !== savedAt(entry)), ms);
      return path.join(downloads, file);
    },
  };
}
type Studio = Awaited<ReturnType<typeof setup>>;
type Project = Awaited<ReturnType<Studio['newProject']>>;

const lastFrame = (sequence?: StageActionSequence) => sequence?.keys.at(-1)?.frame;
async function startAction(studio: Studio, project: Project) {
  await project.open();
  await studio.openAction();
  return until('saved action', project.sequence);
}
async function extend(studio: Studio, project: Project) {
  await studio.page.click('[data-testid="action-extend"]');
  return until('60 second action', async () => {
    const sequence = await project.sequence();
    return lastFrame(sequence) === 1439 && sequence;
  });
}

function probe(file: string) {
  const { streams, format: container } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_name,width,height,nb_read_frames,r_frame_rate:format=duration', '-of', 'json', file,
  ], { encoding: 'utf8' }));
  // 스트림 전체를 비교하므로 소리 트랙이 끼어도 실패한다.
  return { streams, seconds: Number(container.duration) };
}
const videoSpec = (codec: string, width: number, height: number, frames: number) => ({
  streams: [{ codec_name: codec, width, height, r_frame_rate: '24/1', nb_read_frames: String(frames) }], seconds: frames / 24,
});

test('flow 1: an edited action survives reopening', { skip }, async t => {
  const studio = await setup(t);
  const { page, press, clock, text } = studio;
  const project = await studio.newProject();
  const near = (actual: number | undefined, expected: number) => actual !== undefined && Math.abs(actual - expected) < 1e-9;
  const keyX = (sequence?: StageActionSequence) => sequence?.keys.find(key => key.frame === 1)?.actors[0].position[0];
  const savedAt = (x: number) => until('position X ' + x, async () => {
    const sequence = await project.sequence();
    return near(keyX(sequence), x) && sequence;
  });

  assert.equal((await project.stage()).stage3d, undefined);
  await project.open();
  assert.equal(await text('[data-testid="d3d-action"]'), ko.actionTitle);
  await studio.openAction();
  const created = await until('saved action', project.sequence);
  assert.deepEqual(created.actorIds, ['actor-a', 'actor-b']);
  assert.equal(created.keys.length, 73);
  assert.equal(lastFrame(created), 239);
  assert.equal(await clock(), 'F000 / 239 · 0.00s');
  const actors = (await project.stage()).stage3d!.actors;
  assert.deepEqual(actors.map(actor => actor.position), [[-0.8, 0, 0.3], [0.8, 0, -0.3]]);

  await press('.otv-action-transport', ko.actionContact);
  assert.equal(await clock(), 'F144 / 239 · 6.00s');
  await press('.otv-action-cuts', 'C01');
  await press('.otv-action-transport', '+1');
  assert.equal(await clock(), 'F001 / 239 · 0.04s');
  assert.equal(await text('[data-testid="action-key"]'), ko.actionAddKey);
  await page.click('[data-testid="action-key"]');
  const keyed = await until('added key', async () => {
    const sequence = await project.sequence();
    return sequence?.keys.length === 74 && sequence;
  });
  assert.equal(await text('[data-testid="action-key"]'), ko.actionDeleteKey);
  assert.ok(near(keyX(keyed), -3.4922222222222223), String(keyX(keyed)));

  await page.focus('.otv-action-field input');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  assert.equal(await text('.otv-action-field output'), '-3.44');
  await savedAt(-3.44);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await savedAt(-3.45);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Z');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  const edited = await savedAt(-3.44);
  assert.equal(edited.keys.length, 74);

  const extended = await extend(studio, project);
  assert.equal(extended.keys.length, 155);
  assert.equal(await clock(), 'F240 / 1439 · 10.00s');
  assert.equal((await studio.buttons('.otv-action-cuts')).length, 20);
  assert.equal(await page.$('[data-testid="action-extend"]'), null);
  for (let frame = 0; frame < 240; frame++) {
    assert.deepEqual(sampleAction(extended, frame), sampleAction(edited, frame), 'F' + frame);
  }

  await press('.otv-action', ko.actionClose);
  await project.open();
  assert.equal(await text('[data-testid="d3d-action"]'), ko.actionTitle60);
  await studio.openAction();
  assert.equal(await clock(), 'F000 / 1439 · 0.00s');
  const reopened = (await project.stage()).stage3d!;
  assert.deepEqual(reopened.actionSequence, extended);
  assert.deepEqual(reopened.actors, actors);

  const damaged = { ...created, keys: created.keys.filter(key => key.frame !== 120) };
  const broken = await studio.newProject({ stage3d: { actors, cameras: [], actionSequence: damaged } });
  await broken.open();
  await page.click('[data-testid="d3d-action"]');
  await page.waitForSelector('.otv-toast');
  assert.ok((await text('.otv-toast')).includes(ko.actionInvalid));
  assert.equal(await page.$('[data-testid="action-editor"]'), null);
  assert.deepEqual(await broken.sequence(), damaged);
});

test('flow 2: review videos match the export specification', { skip }, async t => {
  const studio = await setup(t);
  const { page, text } = studio;
  const project = await studio.newProject();
  const before = await startAction(studio, project);
  const start = () => page.click('[data-testid="action-export"]');
  const inProgress = (total: number) => page.waitForFunction((busy, count) =>
    new RegExp(busy + ' [1-9]\\d*/' + count).test(document.querySelector('.otv-action-bar')?.textContent ?? ''),
  {}, ko.actionBusy, total);

  const draft = await studio.download(/^opentv-action-480p\.webm$/, async () => {
    await start();
    await inProgress(240);
  });
  assert.deepEqual(probe(draft), videoSpec('vp8', 854, 480, 240));

  await page.waitForSelector('[data-testid="action-export"]');
  await page.click('[data-testid="action-cel"]');
  assert.equal(await text('[data-testid="action-export"]'), ko.actionExport.replace('480p', '720p'));
  const files = readdirSync(studio.downloads);
  await start();
  await inProgress(240);
  await studio.press('.otv-action-bar', ko.actionCancel);
  await page.waitForSelector('[data-testid="action-export"]');
  await delay(1500);
  assert.deepEqual(readdirSync(studio.downloads), files);
  assert.equal(await page.$('.otv-action-bar [role="alert"]'), null);

  const cel = await studio.download(/^opentv-action-cel-720p\.webm$/, start);
  assert.deepEqual(probe(cel), videoSpec('vp8', 1280, 720, 240));
  assert.deepEqual(await project.sequence(), before);

  await page.waitForSelector('[data-testid="action-export"]');
  await page.click('[data-testid="action-cel"]');
  await extend(studio, project);
  const full = await studio.download(/^opentv-action-480p.*\.webm$/, start, 300_000);
  assert.deepEqual(probe(full), videoSpec('vp8', 854, 480, 1440));
});

test('flow 3: local results become project assets', { skip }, async t => {
  const studio = await setup(t);
  const { page, services, press, fill, text } = studio;
  const project = await studio.newProject();
  await startAction(studio, project);
  await studio.openProduction('C03');
  assert.equal(await text(DIALOG + ' strong'), 'C03 · F120 · 48f / 24 fps');
  assert.equal(await page.$('[data-testid="action-run"]:enabled'), null);

  // 결과 요소가 나타날 때까지 기다린 뒤 그동안 서비스가 받은 요청만 돌려준다.
  async function generate(prompt: string, result: string) {
    const from = services.calls.length;
    await fill(copy.prompt, prompt);
    await page.waitForSelector('[data-testid="action-run"]:enabled');
    await press(DIALOG, copy.run);
    await page.waitForSelector(DIALOG + ' ' + result);
    return services.calls.slice(from);
  }
  async function keep(count: number) {
    await page.waitForSelector(DIALOG + ' > fieldset:enabled');
    await press(DIALOG, copy.asset);
    return until('saved asset', async () => {
      const assets = await project.assets();
      return assets.length === count && assets;
    });
  }
  const paths = (calls: Call[]) => calls.map(call => call.path);
  const graph = (calls: Call[]): Graph => JSON.parse(calls.find(call => call.path === '/prompt')!.body.toString()).prompt;

  await fill(copy.kind, 'text');
  await fill(copy.port, services.port);
  const script = await generate(copy.bundleHint, 'textarea[readonly]');
  assert.deepEqual(paths(script), ['/api/show', '/api/generate']);
  assert.deepEqual(JSON.parse(script[1].body.toString()), { model: 'qwen3.5:4b', prompt: copy.bundleHint, stream: false });
  assert.equal(await page.$eval(DIALOG + ' textarea[readonly]', el => (el as HTMLTextAreaElement).value), ko.actionHint);

  await fill(copy.kind, 'image');
  await fill(copy.port, services.port);
  const picture = await generate(ko.hint, 'img');
  assert.deepEqual(paths(picture), ['/prompt', '/history/e2e-job', '/view']);
  const { 4: size, 5: sampler } = graph(picture);
  assert.deepEqual([size.inputs.width, size.inputs.height, sampler.inputs.seed], [768, 448, 42]);
  await page.waitForFunction(selector => document.querySelector<HTMLImageElement>(selector)?.naturalWidth === 768, {}, DIALOG + ' img');
  await keep(1);

  await fill(copy.kind, 'video');
  await fill(copy.port, services.port);
  const clip = await generate(ko.actionMissing, 'video');
  assert.deepEqual(paths(clip), ['/upload/image', '/prompt', '/history/e2e-job', '/view']);
  const upload = clip[0].body;
  const png = upload.subarray(upload.indexOf(Buffer.from('89504e470d0a1a0a', 'hex')));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [854, 480]);
  assert.equal(graph(clip)['5'].inputs.image, /filename="([^"]+)"/.exec(upload.toString('latin1'))?.[1]);
  assert.equal(graph(clip)['7'].inputs.length, 49);
  await keep(2);

  await fill(copy.kind, 'audio');
  await fill(copy.prompt, ko.actionShot2);
  await delay(200);
  assert.equal(await page.$('[data-testid="action-run"]:enabled'), null, 'speech must not run without a port');
  await fill(copy.port, services.port);
  const voice = await generate(ko.actionShot2, 'audio');
  assert.deepEqual(paths(voice), ['/v1/audio/speech']);
  assert.deepEqual(JSON.parse(voice[0].body.toString()), {
    model: 'Qwen3-TTS', input: ko.actionShot2, voice: 'Vivian', response_format: 'wav',
  });
  const assets = await keep(3);
  assert.deepEqual(assets.map(asset => asset.kind).sort(), ['audio', 'image', 'video']);
  assert.ok(assets.every(asset => path.basename(asset.relativePath).startsWith('C03-')));

  const failure = async (code: string) => {
    await press(DIALOG, copy.run);
    await until(code, async () => (await studio.status()).includes(code));
    assert.ok((await studio.status()).startsWith(copy.error));
  };
  await page.waitForSelector(DIALOG + ' > fieldset:enabled');
  const from = services.calls.length;
  await fill(copy.kind, 'text');
  await fill(copy.port, 1);
  await failure('connection_failed');
  await fill(copy.port, services.port);
  await fill(copy.model, 'qwen3:cloud');
  await failure('cloud_model_forbidden');
  assert.deepEqual(services.calls.slice(from), []);
});

test('flow 4: a paid model only creates a draft node', { skip }, async t => {
  const studio = await setup(t);
  const { page, services, press, fill, text } = studio;
  const project = await studio.newProject();
  await startAction(studio, project);
  await studio.openProduction('C03');
  await fill(copy.policy, 'mixed');
  await page.click(DIALOG + ' input[type="checkbox"]');
  await press(DIALOG, copy.paid);
  const option = await until('paid model option', () => page.$$eval(DIALOG + ' option', els =>
    els.find(el => el.textContent === 'relay · Paid Video · standard')?.getAttribute('value') ?? undefined));
  await fill(copy.model, option);
  await fill(copy.prompt, ko.hint);
  await page.waitForSelector('[data-testid="action-run"]:enabled');
  await press(DIALOG, copy.prepare);
  assert.equal(await until('notice', async () => (await studio.status()) || undefined), copy.ready);
  const node = await until('saved node', async () => (await project.nodes()).find(item => item.type === 'video'));
  const { label, prompt, providerId, model, mode, status, outputAssets } = node.data;
  assert.deepEqual({ label, prompt, providerId, model, mode, status, outputs: outputAssets?.length ?? 0 }, {
    label: 'C03 · Paid Video', prompt: ko.hint, providerId: 'relay', model: 'paid-video',
    mode: 'text-to-video', status: 'idle', outputs: 0,
  });
  await delay(1500);
  assert.deepEqual(services.calls, []);

  await until('saved model settings', async () => (await project.stage()).actionProduction?.cuts?.C03);
  await project.open();
  await studio.openAction();
  for (const [cut, override, run] of [['C03', true, copy.prepare], ['C04', false, copy.run]] as const) {
    await studio.openProduction(cut);
    assert.ok((await text(DIALOG + ' strong')).startsWith(cut));
    assert.equal(await page.$eval(DIALOG + ' input[type="checkbox"]', el => (el as HTMLInputElement).checked), override);
    assert.equal(await text('[data-testid="action-run"]'), run);
    assert.equal(await page.$eval(DIALOG + ' textarea', el => (el as HTMLTextAreaElement).value), '');
  }
});

test('flow 5: twenty selected takes become one 60 second video', { skip }, async t => {
  const studio = await setup(t);
  const { page, press, fill, text, root } = studio;
  const takes = path.join(root, 'takes');
  const cutName = (index: number) => 'C' + String(index + 1).padStart(2, '0');
  const message = () => text(VACE + ' output');
  const ready = () => page.waitForSelector(VACE + ' fieldset:enabled');

  async function openCut(index: number) {
    await studio.openProduction(cutName(index));
    await page.$eval(VACE, el => { (el as HTMLDetailsElement).open = true; });
    await ready();
  }
  async function bundle(prompt: string) {
    await fill(copy.prompt, prompt);
    await page.waitForSelector('[data-testid="action-bundle"]:enabled');
    const zip = await studio.download(/\.zip$/, () => press(VACE, copy.bundle));
    await until('ZIP name', async () => (await message()) === path.basename(zip));
    await ready();
    return zip;
  }
  function render(zip: string, gray: number): { folder: string; frames: number; inputs: number; reference: boolean; depth: number } {
    return JSON.parse(execFileSync(python,
      [...PYTHON_FLAGS, path.join(REPO, 'tests/fixtures/action_fake_gpu.py'), zip, takes, String(gray)], { encoding: 'utf8' }));
  }
  // 직전 저장의 응답이 도착하는 중에도 작업이 끊기지 않아야 하므로 저장 뒤에 일부러 쉬지 않는다.
  async function receive(folder: string) {
    const before = await message();
    const input = (await page.$$(VACE + ' input[type="file"]')).at(-1) as ElementHandle<HTMLInputElement>;
    await input.uploadFile(path.join(folder, 'take.json'), path.join(folder, 'take.mp4'));
    const result = await until('import result', async () => {
      const next = await message();
      return next !== '' && next !== before && next;
    });
    await ready();
    return result;
  }
  async function choose() {
    await press(VACE, copy.choose);
    await until('selected take', async () => (await studio.buttons(VACE)).some(label => label.startsWith(copy.chosen)));
  }
  async function selectionRejected() {
    const files = readdirSync(studio.downloads);
    await press(VACE, copy.selection);
    await until('rejected selection', async () => (await message()) === copy.invalid);
    assert.deepEqual(readdirSync(studio.downloads), files);
  }

  const project = await studio.newProject();
  await startAction(studio, project);
  await extend(studio, project);
  const grays = ACTION_CUTS.map((_, index) => 10 + 11 * index);
  let first = '';
  for (const [index, gray] of grays.entries()) {
    const cut = cutName(index);
    const frames = (ACTION_CUTS[index + 1] ?? 1440) - ACTION_CUTS[index];
    await openCut(index);
    const zip = await bundle(copy.video + ' ' + cut);
    assert.match(path.basename(zip), new RegExp(`^${cut}-[0-9a-f-]{36}\\.zip$`));
    const take = render(zip, gray);
    assert.deepEqual([take.frames, take.inputs, take.reference], [frames, frames + 1, false], cut);
    assert.ok(take.depth > 0, cut + ': empty depth frames');
    if (index === 0) first = take.folder;
    if (index === 1) {
      assert.equal(await receive(first), copy.invalid);
      assert.equal((await project.assets()).length, 1);
    }
    assert.equal(await receive(take.folder), copy.saved, cut);
    await choose();
    if (index === 0) await selectionRejected();
  }
  assert.equal((await project.assets()).length, 20);
  await until('twenty selections', async () =>
    (await project.stage()).actionTakes?.filter(take => take.selected && take.assetId).length === 20);

  await press(DIALOG, copy.close);
  await press('.otv-action-cuts', 'C09');
  await page.focus('.otv-action-field input');
  await page.keyboard.press('ArrowRight');
  await openCut(8);
  assert.ok((await studio.buttons(VACE)).includes(copy.stale + LOCKED));
  await openCut(9);
  assert.ok((await studio.buttons(VACE)).includes(copy.chosen + LOCKED));
  await selectionRejected();

  await openCut(8);
  grays[8] = 200;
  const replacement = render(await bundle(copy.video + ' C09 v2'), grays[8]);
  assert.equal(await receive(replacement.folder), copy.saved);
  await choose();
  await until('replacement selection', async () => (await project.stage()).actionTakes?.some(take =>
    take.selected && path.basename(replacement.folder) === 'C09-' + take.runId));
  await project.open();
  await studio.openAction();
  await openCut(8);
  const labels = await studio.buttons(VACE);
  assert.ok(labels.includes(copy.stale + LOCKED) && labels.includes(copy.chosen + LOCKED), labels.join(', '));

  const selection = await studio.download(/^selection\.json$/, () => press(VACE, copy.selection));
  const chosen: Record<string, { runId: string }> = JSON.parse(readFileSync(selection, 'utf8'));
  assert.deepEqual(Object.keys(chosen).sort(), ACTION_CUTS.map((_, index) => cutName(index)));
  assert.equal('C09-' + chosen.C09.runId, path.basename(replacement.folder));

  const output = path.join(root, 'pilot.mp4');
  const assembled = spawnSync(python,
    [...PYTHON_FLAGS, 'scripts/action_assemble.py', '--takes', takes, '--selection', selection, '--output', output],
    { cwd: REPO, encoding: 'utf8' });
  assert.equal(assembled.status, 0, assembled.stderr);
  assert.deepEqual(probe(output), videoSpec('h264', 1280, 720, 1440));
  const pixels = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  for (const [index, start] of ACTION_CUTS.entries()) {
    const level = pixels[start * 3];
    assert.ok(Math.abs(level - grays[index]) <= 4, `${cutName(index)} opens at ${level}, expected ${grays[index]}`);
  }

  const cast = await studio.newProject();
  await startAction(studio, cast);
  await openCut(2);
  const [reference] = await page.$$(VACE + ' input[type="file"]');
  await (reference as ElementHandle<HTMLInputElement>).uploadFile(path.join(root, 'image.png'));
  const withReference = render(await bundle(copy.reference), 90);
  assert.deepEqual([withReference.frames, withReference.inputs, withReference.reference], [48, 49, true]);
});
