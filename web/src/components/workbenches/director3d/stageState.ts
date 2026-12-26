import type { Stage3DCameraPin, Stage3DState } from '@shared/types';
import { resolveStageActors } from '@/utils/stage3dActors';

export function resolveStageState(raw: Stage3DState | undefined, defaults: () => Stage3DCameraPin[], actorLabel: string): Stage3DState {
  const cameras =
    raw?.cameras && raw.cameras.length > 0 ? raw.cameras : defaults();
  const actors = resolveStageActors(raw?.actors, actorLabel);
  const activeCameraId =
    raw?.activeCameraId && cameras.some((c) => c.id === raw.activeCameraId)
      ? raw.activeCameraId
      : cameras[0]?.id;
  const startCameraId =
    raw?.startCameraId && cameras.some((c) => c.id === raw.startCameraId)
      ? raw.startCameraId
      : cameras[0]?.id;
  const endCameraId =
    raw?.endCameraId && cameras.some((c) => c.id === raw.endCameraId)
      ? raw.endCameraId
      : (cameras[1]?.id ?? cameras[0]?.id);

  return {
    glbRelativePath: raw?.glbRelativePath,
    presetId: raw?.presetId ?? 'interior-stage-room',
    lightingPreset: raw?.lightingPreset ?? 'studio',
    showGrid: raw?.showGrid ?? true,
    activeCameraId,
    startCameraId,
    endCameraId,
    cameras,
    actors,
    props: raw?.props ?? [],
    backdropImagePath: raw?.backdropImagePath,
    scenePrompt: raw?.scenePrompt ?? '',
    keyLightAngle: raw?.keyLightAngle ?? 42,
    ambientIntensity: raw?.ambientIntensity ?? 1,
    snapshots: raw?.snapshots ?? [],
    actionSequence: raw?.actionSequence,
  };
}
