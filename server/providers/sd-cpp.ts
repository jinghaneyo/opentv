import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseLocalVideoNotes } from '../../shared/local-video-engine.ts';
import { NodeValidationError, validationMessage } from '../../shared/node-validation.ts';
import type { ProviderConfig, ProviderTestResult } from '../../shared/types.ts';
import { runCommand, spawnManaged, stopAndCloseChild } from '../child-processes.ts';
import { readH3Output, writeH3Input } from './h3-cli.ts';
import type { H3NcnnGenerateInput } from './h3-ncnn.ts';
import { localFailure, localFileFailure } from './local-diagnostics.ts';
import { KLEIN_MODEL, MAX_REFERENCES } from './local-video-models.ts';

const FPS = 16;
const MAX_SECONDS = 5;
// ponytail: 8GB 그래픽카드에서 확인한 크기와 메모리 한도로 고정한다. 영상 832x480은 이 한도에서 메모리가
// 모자라 실패하므로, 더 큰 카드를 쓰게 되면 두 값을 함께 늘린다.
const MAX_VRAM_GB = '6';
type Sizes = Record<string, [width: number, height: number]>;
const VIDEO_SIZES: Sizes = { '16:9': [640, 352], '9:16': [352, 640], '1:1': [464, 464] };
const IMAGE_SIZES: Sizes = {
  '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960], '4:3': [1088, 816], '3:4': [816, 1088],
};
const VIDEO_FILES = ['sdcli', 'wanlow', 'wanhigh', 'wanvae', 'want5'] as const;
const IMAGE_FILES = ['sdcli', 'zimage', 'zllm', 'zvae'] as const;
// 글을 읽는 모델(zllm)은 두 그림 모델이 함께 쓴다.
const EDIT_FILES = ['sdcli', 'klein', 'zllm', 'kleinvae'] as const;
type Files<Key extends string> = Record<Key, string>;
type RunOptions = Pick<H3NcnnGenerateInput, 'beforeDispatch' | 'notes' | 'prompt' | 'aspectRatio' | 'seed' | 'signal' | 'onProgress'>;

/** 연결 메모에 적힌 실행 파일과 모델 파일 경로를 읽는다. 하나라도 없으면 어느 항목인지 알린다. */
function modelFiles<Key extends string>(notes: string | undefined, keys: readonly Key[]): Files<Key> {
  const saved = parseLocalVideoNotes(notes);
  const missing = keys.filter(key => !saved[key] || !existsSync(saved[key]));
  if (missing.length) throw localFailure(new Error(`Local model files are missing: ${missing.join(', ')}`), 'weights');
  return Object.fromEntries(keys.map(key => [key, saved[key]])) as Files<Key>;
}

function commonArgs(sizes: Sizes, input: { promptFile: string; output: string; aspectRatio?: string; seed?: number }) {
  const [width, height] = sizes[input.aspectRatio ?? ''] ?? sizes['16:9'];
  return [
    '--mmap', '--cfg-scale', '1', '--sampling-method', 'euler', '--prompt-file', input.promptFile,
    '-W', String(width), '-H', String(height), '--flash-attn', 'off,diffusion=on',
    '--vae-tiling', '--vae-tile-size', '256x256', '--offload-to-cpu', '--max-vram', MAX_VRAM_GB,
    '-s', String(input.seed ?? Math.floor(Math.random() * 2_147_483_647)),
    '-o', input.output, '--disable-image-metadata',
  ];
}

export function buildImageArgs(files: Files<typeof IMAGE_FILES[number]>, input: Parameters<typeof commonArgs>[1]): string[] {
  return [
    '-M', 'img_gen', '--diffusion-model', files.zimage, '--llm', files.zllm, '--vae', files.zvae, '--steps', '8',
    ...commonArgs(IMAGE_SIZES, input),
  ];
}

export function buildEditArgs(files: Files<typeof EDIT_FILES[number]>, input: Parameters<typeof commonArgs>[1] & { refs: string[] }): string[] {
  return [
    '-M', 'img_gen', '--diffusion-model', files.klein, '--llm', files.zllm, '--vae', files.kleinvae, '--steps', '4',
    ...input.refs.flatMap(ref => ['-r', ref]),
    ...commonArgs(IMAGE_SIZES, input),
  ];
}

export function buildWanArgs(files: Files<typeof VIDEO_FILES[number]>, input: Parameters<typeof commonArgs>[1] & {
  first: string; last?: string; duration?: number;
}): string[] {
  const seconds = Math.min(MAX_SECONDS, Math.max(1, input.duration ?? MAX_SECONDS));
  // Wan은 4의 배수에 1을 더한 장수만 만든다.
  const frames = Math.round((seconds * FPS) / 4) * 4 + 1;
  return [
    '-M', 'vid_gen',
    '--diffusion-model', files.wanlow, '--high-noise-diffusion-model', files.wanhigh,
    '--t5xxl', files.want5, '--vae', files.wanvae,
    // LightX2V 4단계 모델의 고정 일정: 큰 움직임 2단계, 세부 2단계.
    '--high-noise-steps', '2', '--steps', '2', '--sigmas', '1.0,0.9375001,0.8333333,0.625,0.0000', '--scheduler', 'discrete',
    '-i', input.first, ...(input.last ? ['--end-img', input.last] : []),
    '--video-frames', String(frames), '--fps', String(FPS),
    ...commonArgs(VIDEO_SIZES, input),
  ];
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * 임시 폴더를 만들어 sd-cli를 한 번 실행한다. 그래픽카드 메모리가 한 작업 분량뿐이라
 * 그림과 영상을 통틀어 앞 작업이 끝난 뒤에 다음 작업을 시작한다.
 */
function inTurn<Result>(opts: RunOptions, sdcli: string,
  prepare: (dir: string, promptFile: string) => Promise<{ args: string[]; read: () => Promise<Result> }>): Promise<Result> {
  const ahead = queue;
  const { signal } = opts;
  const run = (async () => {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      void ahead.then(() => resolve());
    });
    await opts.beforeDispatch?.();
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-sdcpp-'));
    const stopping: Array<Promise<void>> = [];
    try {
      // Windows에서 한글 지시문이 깨지지 않도록 인자 대신 파일로 넘긴다.
      const promptFile = path.join(dir, 'prompt.txt');
      await writeFile(promptFile, opts.prompt);
      const { args, read } = await prepare(dir, promptFile);
      signal?.throwIfAborted();
      await runSdCli(sdcli, args, opts, stopping);
      return await read();
    } finally {
      await Promise.all(stopping);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  })();
  // 기다리다 취소한 작업이 있어도, 그 앞에서 돌고 있는 작업은 계속 기다린다.
  queue = Promise.allSettled([ahead, run]);
  return run;
}

function runSdCli(sdcli: string, args: string[], { signal, onProgress }: RunOptions, stopping: Array<Promise<void>>) {
  return new Promise<void>((resolve, reject) => {
    const child = spawnManaged(sdcli, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const onAbort = () => {
      stopping.push(stopAndCloseChild(child));
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const read = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-2000);
      const step = text.match(/\d+\/\d+ - +[\d.]+(?:s\/it|it\/s)/g)?.at(-1);
      if (step) void onProgress?.(step.replace(/ +/g, ' '));
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', error => reject(localFailure(new Error(`Failed to launch sd-cli: ${error.message}`), 'executable')));
    child.on('close', code => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else if (/memory precheck|out of memory|OutOfDeviceMemory/i.test(tail)) {
        reject(new Error('Not enough graphics memory. Close other programs that use the graphics card and try again.'));
      }
      else reject(new Error(`sd-cli exited with code ${code}: ${tail.trim() || 'no output'}`));
    });
  });
}

export async function generateViaWan(opts: H3NcnnGenerateInput) {
  const { image, lastImage, signal } = opts;
  if (!image) {
    const code = 'video_i2v_missing_first_frame';
    throw new NodeValidationError(validationMessage(code, 'en-US'), code);
  }
  const files = modelFiles(opts.notes, VIDEO_FILES);
  return inTurn(opts, files.sdcli, async (dir, promptFile) => {
    const first = await writeH3Input(dir, 'first', await opts.resolveMedia(image, 'first.png', signal));
    const last = lastImage && await writeH3Input(dir, 'last', await opts.resolveMedia(lastImage, 'last.png', signal));
    const output = path.join(dir, 'output.webm');
    return {
      args: buildWanArgs(files, { ...opts, promptFile, first, last: last || undefined, output }),
      read: async () => ({
        outputs: [{ buffer: await readH3Output(output), mimeType: 'video/webm' }],
        predictionId: `wan-${Date.now().toString(36)}`,
      }),
    };
  });
}

/** 글로만 그릴 때는 Z-Image, 참고 그림 속 인물을 이어 갈 때는 FLUX.2 klein을 쓴다. */
export async function generateSdCppImage(opts: RunOptions & Pick<H3NcnnGenerateInput, 'resolveMedia'> & {
  model: string; referenceImages?: Array<string | Buffer>;
}) {
  const images = opts.referenceImages ?? [];
  const edit = opts.model === KLEIN_MODEL;
  if (edit && !images.length) {
    const code = 'image_i2i_missing_source';
    throw new NodeValidationError(validationMessage(code, 'en-US'), code);
  }
  if (images.length > MAX_REFERENCES) {
    throw new NodeValidationError(`This model accepts up to ${MAX_REFERENCES} reference images.`);
  }
  const files = edit ? modelFiles(opts.notes, EDIT_FILES) : modelFiles(opts.notes, IMAGE_FILES);
  return inTurn(opts, files.sdcli, async (dir, promptFile) => {
    const output = path.join(dir, 'output.png');
    const refs = await Promise.all(images.map(async (image, index) =>
      writeH3Input(dir, `ref-${index}`, await opts.resolveMedia(image, 'ref.png', opts.signal))));
    const input = { ...opts, promptFile, output, refs };
    return {
      args: 'klein' in files ? buildEditArgs(files, input) : buildImageArgs(files, input),
      read: async () => ({
        outputs: [{ buffer: await readFile(output).catch(localFileFailure('output')), mimeType: 'image/png' }],
        predictionId: `sdcpp-${Date.now().toString(36)}`,
      }),
    };
  });
}

export async function testSdCppConnection(provider: ProviderConfig, modelCount: number, startedAt: number): Promise<ProviderTestResult> {
  try {
    const { sdcli } = modelFiles(provider.notes, [...new Set([...VIDEO_FILES, ...IMAGE_FILES, ...EDIT_FILES])]);
    await runCommand(sdcli, ['--version'], { timeout: 10_000 });
    return { ok: true, message: 'Local image and video models are ready', modelCount, latencyMs: Date.now() - startedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Local models are not ready';
    return { ok: false, message, latencyMs: Date.now() - startedAt };
  }
}
