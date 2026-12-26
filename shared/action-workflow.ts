export function actionWorkflow(kind: 'image' | 'video', frames: number, encoder: string): string {
  if (kind === 'image') return JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{MODEL}}' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, distorted anatomy', clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 448, batch_size: 1 } },
    '5': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed: '{{SEED}}', steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'opentv-action' } },
  }, null, 2);
  if (!Number.isInteger(frames) || frames < 1 || frames > 257) throw new Error('invalid_video_frames');
  if (!encoder || encoder.length > 240 || /[\\:%\x00-\x1f\x7f]/.test(encoder) ||
      encoder.split('/').some(part => !part || part === '.' || part === '..') ||
      !/\.(?:safetensors|ckpt|pt|pth|bin)$/i.test(encoder)) throw new Error('invalid_encoder_filename');
  const length = Math.max(9, Math.ceil((frames - 1) / 8) * 8 + 1);
  return JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{MODEL}}' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: encoder, type: 'ltxv' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}', clip: ['2', 0] } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, low quality, distorted anatomy, static image', clip: ['2', 0] } },
    '5': { class_type: 'LoadImage', inputs: { image: '{{IMAGE}}' } },
    '6': { class_type: 'LTXVConditioning', inputs: { positive: ['3', 0], negative: ['4', 0], frame_rate: 24 } },
    '7': { class_type: 'LTXVImgToVideo', inputs: { positive: ['6', 0], negative: ['6', 1], vae: ['1', 2], image: ['5', 0], width: 832, height: 480, length, batch_size: 1, strength: 1 } },
    '8': { class_type: 'LTXVScheduler', inputs: { steps: 20, max_shift: 2.05, base_shift: 0.95, stretch: true, terminal: 0.1, latent: ['7', 2] } },
    '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '10': { class_type: 'SamplerCustom', inputs: { model: ['1', 0], add_noise: true, noise_seed: '{{SEED}}', cfg: 3, positive: ['7', 0], negative: ['7', 1], sampler: ['9', 0], sigmas: ['8', 0], latent_image: ['7', 2] } },
    '11': { class_type: 'VAEDecode', inputs: { samples: ['10', 0], vae: ['1', 2] } },
    '12': { class_type: 'CreateVideo', inputs: { images: ['11', 0], fps: 24 } },
    '13': { class_type: 'SaveVideo', inputs: { video: ['12', 0], filename_prefix: 'opentv-action', format: 'mp4', 'format.codec': 'h264', 'format.codec.encoding': 'auto' } },
  }, null, 2);
}
