import { detectLocalVideoEngine } from '../../shared/local-video-engine.ts';
import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { MissingProviderCredentialsError } from './errors.ts';
import { unavailableLocalImage } from './local-image.ts';
import type { LocalVideoEngine } from './local-video.ts';

const h3Models = [
  { id: 'local/minimax-h3-fl2va', aliases: ['local-h3', 'local/h3', 'minimax-h3-local'], modality: 'video' },
  { id: 'local/minimax-h3-ref2va', aliases: ['local-h3-ref', 'local/h3-ref2va'], modality: 'video' },
  { id: 'local/minimax-h3-image', aliases: ['local-h3-image', 'local/h3-image'], modality: 'image' },
];

export function localH3Model(raw: string) {
  const key = raw.trim().toLowerCase();
  return h3Models.find(m => m.id === key || m.aliases.includes(key));
}

export function providerH3Model(provider: ProviderConfig, raw: string) {
  const model = localH3Model(raw);
  if (!model || model.id === raw) return model;
  // Registered IDs are authoritative. Only unmatched aliases name built-in models.
  return provider.customModels?.find(m => m.id === raw) ?? model;
}

// A short alias may already belong to an explicitly configured compatible server.
// Never move a saved binding to another endpoint when its provider disappears.
export function routedH3Model(providers: ProviderConfig[], raw: string, providerId?: string, modality?: string) {
  const model = localH3Model(raw);
  if (!model) return;
  const bound = providers.find(p => p.id === providerId);
  const staleHint = providerId === 'atlascloud' || providerId === 'opendesign-account';
  if (providerId && !staleHint && !bound?.enabled) {
    if (modality === 'image' && model.modality === 'image' && (providerId === 'local-minimax-h3' ||
      (bound?.kind === 'local-video' && providerH3Model(bound, raw)?.id === model.id))) unavailableLocalImage(providerId);
    throw new MissingProviderCredentialsError('Bound provider is unavailable or disabled. No fallback is authorized.');
  }
  if (bound && !staleHint && bound.kind !== 'local-video') {
    if (bound.kind === 'openai-compatible') return;
    throw new MissingProviderCredentialsError('Bound provider does not support local H3. No fallback is authorized.');
  }
  if (!providerId && !raw.toLowerCase().startsWith('local/')) {
    const alias = raw.toLowerCase();
    // A compatible /models catalog can also own a short alias. Do not probe
    // unrelated services or send the prompt until the user selects a route.
    const dynamic = (model.modality === 'image' || modality === 'text') && providers.some(p =>
      p.enabled && p.kind === 'openai-compatible' && Boolean(p.baseUrl?.trim()));
    if (dynamic || providers.some(p => p.enabled && p.kind !== 'local-video' && p.customModels?.some(m =>
      m.id.toLowerCase() === alias || m.aliases?.some(a => a.toLowerCase() === alias))) || providers.some(p => p.enabled && p.kind === 'local-video' && p.customModels?.some(m => (m.id !== raw && (m.id.toLowerCase() === alias || m.aliases?.some(a => a.toLowerCase() === alias)))))) {
      throw new MissingProviderCredentialsError('Ambiguous local alias. Select a provider before generating.');
    }
  }
  const owners = providers.filter(p => p.kind === 'local-video' && p.enabled &&
    model.id !== raw && p.customModels?.some(m => m.id === raw));
  if (bound?.kind !== 'local-video' && owners.length > 1) {
    throw new MissingProviderCredentialsError('Ambiguous local model. Select a provider before generating.');
  }
  const owner = bound?.kind === 'local-video' ? bound : owners[0];
  return { id: (owner && providerH3Model(owner, raw))?.id ?? model.id, ownerId: owner?.id };
}

export const KLEIN_MODEL = 'local/flux.2-klein-4b';
// 8GB 그래픽카드에서 네 장은 되고 여덟 장은 메모리가 모자라 실패한다.
export const MAX_REFERENCES = 4;
const sdCppModels: Array<Omit<ModelDescriptor, 'providerId'>> = [{
  id: 'local/wan2.2-lightx2v',
  name: 'Wan 2.2 Local (Image-to-Video)',
  displayName: 'Wan 2.2 · Local Free',
  providerKind: 'local-video',
  modality: 'video',
  categories: ['IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'LOCAL'],
  description: 'Turns a starting image into a silent clip of up to 5 seconds on this PC. $0 cloud cost.',
  costTier: 'budget-10x',
  priceUsd: 0,
  priceUnit: 'second',
  priceLabel: 'Local · Free',
  supportedModes: ['image-to-video', 'first-last-frame'],
  defaultParams: { duration: 5, resolution: '360p' },
  capabilities: {
    durations: [3, 4, 5], defaultDuration: 5,
    resolutions: ['360p'], defaultResolution: '360p',
    aspectRatios: ['16:9', '9:16', '1:1'], defaultAspectRatio: '16:9',
  },
  estimatedSeconds: 257,
  supportsAudioOutput: false,
  supportsFirstLastFrame: true,
}, {
  id: 'local/z-image-turbo',
  name: 'Z-Image Turbo Local (Text-to-Image)',
  displayName: 'Z-Image Turbo · Local Free',
  providerKind: 'local-video',
  modality: 'image',
  categories: ['TEXT-TO-IMAGE', 'LOCAL'],
  description: 'Draws a new image from text on this PC. Reference images are not supported. $0 cloud cost.',
  costTier: 'budget-10x',
  priceUsd: 0,
  priceUnit: 'image',
  priceLabel: 'Local · Free',
  supportedModes: ['text-to-image'],
  defaultParams: { resolution: '1K' },
  capabilities: {
    resolutions: ['1K'], defaultResolution: '1K',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'], defaultAspectRatio: '16:9',
  },
  estimatedSeconds: 40,
}, {
  id: KLEIN_MODEL,
  name: 'FLUX.2 klein Local (Image-to-Image)',
  displayName: 'FLUX.2 klein · Local Free',
  providerKind: 'local-video',
  modality: 'image',
  categories: ['IMAGE-TO-IMAGE', 'LOCAL'],
  description: 'Draws a new scene on this PC that keeps the people in your reference images. $0 cloud cost.',
  costTier: 'budget-10x',
  priceUsd: 0,
  priceUnit: 'image',
  priceLabel: 'Local · Free',
  supportedModes: ['image-to-image'],
  supportsReferenceImages: true,
  defaultParams: { resolution: '1K' },
  capabilities: {
    maxInputImages: MAX_REFERENCES,
    resolutions: ['1K'], defaultResolution: '1K',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'], defaultAspectRatio: '16:9',
  },
  estimatedSeconds: 30,
}];

export function buildLocalVideoModels(
  provider: ProviderConfig,
  engine: LocalVideoEngine,
): ModelDescriptor[] {
  const providerId = provider.id || 'local-minimax-h3';
  if (engine === 'sd-cpp') return sdCppModels.map(model => ({ ...model, providerId }));
  const isNcnn = engine === 'h3-ncnn';
  const isTela = engine === 'tela';
  const curated: ModelDescriptor[] = [
    {
      id: h3Models[0].id,
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (FL2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (FL2VA)'
          : 'MiniMax H3 Local (FL2VA)',
      displayName: 'MiniMax H3 · Local Free (FL2VA)',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted unquantized BF16 MiniMax H3 via h3-ncnn-vulkan (4 GB RAM + 6 GB VRAM friendly, video + stereo audio). $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 via your BYO Tela CUDA server (video + stereo audio, INT8/INT4/NVFP4). $0 cloud cost.'
          : 'Locally hosted MiniMax H3 video+audio generation (Text-to-Video, Image-to-Video & First/Last Frame). $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: [...h3Models[0].aliases],
      supportsAudioOutput: true,
      supportsFirstLastFrame: true,
      featured: true,
    },
    {
      id: h3Models[1].id,
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (Ref2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (Ref2VA)'
          : 'MiniMax H3 Local (Ref2VA)',
      displayName: 'MiniMax H3 Ref2VA · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['REFERENCE-TO-VIDEO', 'CHARACTER-CONSISTENCY', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted MiniMax H3 Ref2VA via h3-ncnn-vulkan for multi-image character and scene consistency. $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 Ref2VA via your BYO Tela CUDA server for multi-image character and scene consistency. $0 cloud cost.'
          : 'Locally hosted MiniMax H3 reference-to-video model for multi-image character and scene consistency. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['reference-to-video', 'image-to-video'],
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: [...h3Models[1].aliases],
      supportsAudioOutput: true,
      supportsReferenceImages: true,
      featured: true,
    },
    {
      id: h3Models[2].id,
      name: isTela ? 'MiniMax H3 / Ideogram Local · Tela CUDA' : 'MiniMax H3 Local Image',
      displayName: 'MiniMax H3 Image · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'image',
      categories: ['TEXT-TO-IMAGE', 'LOCAL'],
      description: isTela
        ? 'Locally hosted still image generation & reference editing via your BYO Tela server. $0 cloud cost.'
        : 'Locally hosted MiniMax H3 still image generation. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'image',
      priceLabel: 'Local · Free',
      supportedModes: isTela ? ['text-to-image', 'image-to-image'] : ['text-to-image'],
      aliases: [...h3Models[2].aliases],
    },
  ];

  const seen = new Set(curated.map((m) => m.id));
  for (const custom of provider.customModels ?? []) {
    if (!custom?.id || seen.has(custom.id)) continue;
    seen.add(custom.id);
    curated.push({
      ...custom,
      providerId,
      providerKind: 'local-video',
      priceUsd: custom.priceUsd ?? 0,
      priceLabel: custom.priceLabel ?? 'Local · Free',
      costTier: custom.costTier ?? 'budget-10x',
    });
  }
  return curated.filter(m => m.modality === 'video' || (m.modality === 'image' && !isNcnn && engine !== 'h3c'));
}

/** 켜진 로컬 제공업체가 여럿일 때, 이 모델을 실제로 가진 쪽인지 알려 준다. */
export function offersLocalModel(provider: ProviderConfig, id: string) {
  return [...buildLocalVideoModels(provider, detectLocalVideoEngine(provider)), ...provider.customModels ?? []].some(m => m.id === id);
}
