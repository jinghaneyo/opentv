import * as THREE from 'three';
import type { StageActionSequence } from '@shared/types';
import { actionFrameCount, sampleAction } from '@shared/stage-action';
import { disposeObject3D } from '@/utils/viewport3d';
import { createActionStage } from './actionPreview';
import type { MannequinRig } from './mannequin';

const WIDTH = 832;
const HEIGHT = 480;

const OPENPOSE_COLORS = [
  '#ff0000', '#ff5500', '#ffaa00', '#ffff00', '#aaff00', '#55ff00',
  '#00ff00', '#00ff55', '#00ffaa', '#00ffff', '#00aaff', '#0055ff',
  '#0000ff', '#5500ff', '#aa00ff', '#ff00ff', '#ff00aa', '#ff0055',
];

const OPENPOSE_LIMBS = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7],
  [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13],
  [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
] as const;

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  camera: THREE.PerspectiveCamera,
  rig: MannequinRig,
): void {
  if (!rig.root.visible) return;

  const project = (pivot: THREE.Object3D, x = 0, y = 0, z = 0) => {
    const point = new THREE.Vector3(x, y, z).applyMatrix4(pivot.matrixWorld).project(camera);
    if (!(point.z >= -1 && point.z <= 1)) return null;
    return {
      x: (point.x + 1) * ctx.canvas.width / 2,
      y: (1 - point.y) * ctx.canvas.height / 2,
    };
  };

  // COCO 18점 순서. 얼굴의 정면은 +X, 왼쪽은 -Z다.
  const points = [
    project(rig.headPivot, 0.148, 0.17, 0),
    project(rig.headPivot),
    project(rig.rightShoulderPivot),
    project(rig.rightElbowPivot),
    project(rig.rightElbowPivot, 0.008, -0.28, 0),
    project(rig.leftShoulderPivot),
    project(rig.leftElbowPivot),
    project(rig.leftElbowPivot, 0.008, -0.28, 0),
    project(rig.rightHipPivot),
    project(rig.rightKneePivot),
    project(rig.rightKneePivot, 0, -0.41, 0),
    project(rig.leftHipPivot),
    project(rig.leftKneePivot),
    project(rig.leftKneePivot, 0, -0.41, 0),
    project(rig.headPivot, 0.129, 0.185, 0.045),
    project(rig.headPivot, 0.129, 0.185, -0.045),
    project(rig.headPivot, 0, 0.175, 0.113),
    project(rig.headPivot, 0, 0.175, -0.113),
  ];

  ctx.save();
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  OPENPOSE_LIMBS.forEach(([from, to], index) => {
    const start = points[from];
    const end = points[to];
    if (!start || !end) return;
    ctx.strokeStyle = OPENPOSE_COLORS[index];
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  });
  points.forEach((point, index) => {
    if (!point) return;
    ctx.fillStyle = OPENPOSE_COLORS[index];
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}

function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png');
  });
}

export async function renderControls(
  sequence: StageActionSequence, start: number, frames: number, signal: AbortSignal,
  onFrame: (index: number, pose: Blob, depth: Blob) => void,
): Promise<void> {
  signal.throwIfAborted();
  if (!Number.isInteger(start) || !Number.isInteger(frames) || start < 0 || frames < 1 ||
      start + frames > actionFrameCount(sequence)) throw new RangeError('Invalid action frame range');
  const poses = Array.from({ length: frames }, (_, i) => sampleAction(sequence, start + i));
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  try {
    renderer.setSize(WIDTH, HEIGHT, false);
    renderer.setClearColor(0x000000, 1);
    const { camera, rigs, update } = createActionStage(scene, poses[0], WIDTH / HEIGHT);
    for (const rig of rigs) {
      // 발밑 선택 링과 방향 화살표는 깊이 입력에서 제외한다.
      for (const child of rig.root.children) child.visible = child === rig.bodyScaleGroup;
    }

    // 컷 전체에서 같은 거리 범위를 써서 동작에 따라 명암이 출렁이지 않게 한다.
    const bounds = new THREE.Box3();
    const body = new THREE.Box3();
    for (const pose of poses) {
      update(pose);
      for (const rig of rigs) {
        if (rig.root.visible) bounds.union(body.setFromObject(rig.pelvisPivot).applyMatrix4(camera.matrixWorldInverse));
      }
    }
    // 원근 카메라에서 1 / gl_FragCoord.w는 각 표면의 카메라 공간 거리다.
    scene.overrideMaterial = new THREE.ShaderMaterial({
      uniforms: { depthRange: { value: new THREE.Vector2(-bounds.max.z, -bounds.min.z) } },
      vertexShader: `
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec2 depthRange;
        void main() {
          float depth = (1.0 / gl_FragCoord.w - depthRange.x) / (depthRange.y - depthRange.x);
          gl_FragColor = vec4(vec3(1.0 - 0.8 * clamp(depth, 0.0, 1.0)), 1.0);
        }`,
    });

    for (const [index, pose] of poses.entries()) {
      signal.throwIfAborted();
      update(pose);
      renderer.render(scene, camera);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      for (const rig of rigs) drawSkeleton(ctx, camera, rig);
      const [skeleton, depth] = await Promise.all([png(canvas), png(renderer.domElement)]);
      signal.throwIfAborted();
      if (renderer.getContext().isContextLost()) throw new Error('WebGL context lost');
      onFrame(index, skeleton, depth);
    }
  } finally {
    scene.overrideMaterial?.dispose();
    disposeObject3D(scene);
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
