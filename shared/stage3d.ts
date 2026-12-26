import type { Stage3DActor, Stage3DCameraPin, Stage3DProp } from './types.ts';

export interface StageActionKey {
  frame: number;
  actors: [Stage3DActor, Stage3DActor];
  camera: Stage3DCameraPin;
}

export interface StageActionSequence {
  actorIds: [string, string];
  keys: StageActionKey[];
}

export interface Stage3DSnapshot {
  id: string;
  cameraId: string;
  label: string;
  assetPath: string;
  createdAt: string;
}

export interface Stage3DState {
  actionSequence?: StageActionSequence;
  glbRelativePath?: string;
  presetId?: string;
  lightingPreset?: 'studio' | 'cyber' | 'golden';
  showGrid?: boolean;
  activeCameraId?: string;
  startCameraId?: string;
  endCameraId?: string;
  cameras: Stage3DCameraPin[];
  actors: Stage3DActor[];
  props?: Stage3DProp[];
  backdropImagePath?: string;
  scenePrompt?: string;
  keyLightAngle?: number;
  ambientIntensity?: number;
  snapshots?: Stage3DSnapshot[];
}
