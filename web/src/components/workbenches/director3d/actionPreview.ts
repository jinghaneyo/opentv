import * as THREE from 'three';
import type { StageActionSequence } from '@shared/types';
import { actionFrameCount, poseAction, type StageActionPose } from '@shared/stage-action';
import { disposeObject3D } from '@/utils/viewport3d';
import { dressCast } from './actionCast';
import { buildStation } from './actionStation';
import { actionImpact } from './actionImpact';
import { applyActorPose, applyFeet, createArticulatedMannequin, updateMannequinTransform } from './mannequin';

export const fps = 24;

// 손목에 붙인 검토용 표식은 편집한 관절을 따라가며 탐색과 출력에서 같은 위치를 사용한다.
function actionGuides(scene: THREE.Scene, rigs: ReturnType<typeof createArticulatedMannequin>[], cel: boolean) {
  const blue = 0x58d6ff;
  const gold = 0xffc951;
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.023, 0.66, 12),
    new THREE.MeshBasicMaterial({ color: gold }));
  rod.rotation.z = -Math.PI / 2;
  rigs[1].rightElbowPivot.add(rod);
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 20, 12),
    new THREE.MeshBasicMaterial({ color: blue, transparent: true, opacity: 0.76 }));
  orb.position.set(0.008, -0.28, 0);
  rigs[0].leftElbowPivot.add(orb);
  const shield = new THREE.Mesh(new THREE.RingGeometry(0.56, 0.6, 48),
    new THREE.MeshBasicMaterial({ color: gold, side: THREE.DoubleSide }));
  shield.rotation.y = Math.PI * 0.38;
  const wave = new THREE.Mesh(new THREE.RingGeometry(0.935, 1, 64),
    new THREE.MeshBasicMaterial({ color: 0xfff5d3, side: THREE.DoubleSide, transparent: true }));
  wave.rotation.x = -Math.PI / 2;
  wave.position.y = 0.016;
  const beams = [blue, gold].map(color => new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1),
    new THREE.MeshBasicMaterial({ color })));
  scene.add(shield, wave, ...beams);
  const meet = new THREE.Vector3(0, 1.28, -0.2);
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(.18, 2), new THREE.MeshBasicMaterial({ color: 0xfff8d4 }));
  core.position.copy(meet);
  scene.add(core);
  if (cel) {
    for (const beam of beams) {
      beam.add(new THREE.Mesh(new THREE.BoxGeometry(.22, .22, .99),
        new THREE.MeshBasicMaterial({ color: beam.material.color, transparent: true, opacity: .26, depthWrite: false })));
      beam.add(new THREE.Mesh(new THREE.BoxGeometry(.046, .046, 1.01),
        new THREE.MeshBasicMaterial({ color: 0xfffee2 })));
    }
    const inner = new THREE.Mesh(new THREE.RingGeometry(.72, .75, 8),
      new THREE.MeshBasicMaterial({ color: 0x81f6ff, side: THREE.DoubleSide }));
    core.add(inner);
  }
  const tip = new THREE.Vector3();
  const end = new THREE.Vector3();
  return (frame: number) => {
    const ramp = (a: number, b: number) => THREE.MathUtils.clamp((frame - a) / (b - a), 0, 1);
    rod.visible = frame >= 480 && (!cel || frame < 1368);
    rod.scale.y = 0.14 + 0.86 * ramp(504, 529);
    rod.position.set(0.008 + 0.23 * rod.scale.y, -0.28, 0);
    rod.material.color.setHex(gold).lerp(new THREE.Color(0x718292), ramp(1320, 1367));
    orb.visible = (frame >= 720 && frame < 923) || (frame >= 1104 && frame < 1200);
    orb.scale.setScalar(frame < 1104 ? ramp(720, 766) : 1 + 2.4 * ramp(1136, 1199));
    shield.visible = frame >= 813 && frame < 923;
    if (shield.visible) {
      rod.localToWorld(shield.position.set(0, 0.33, 0));
      shield.scale.setScalar(ramp(813, 851));
    }
    beams.forEach((beam, i) => {
      beam.visible = frame >= 864 && frame < 923;
      if (!beam.visible) return;
      (i ? shield : orb).getWorldPosition(tip);
      end.copy(tip).lerp(meet, ramp(864, 905));
      beam.position.lerpVectors(tip, end, 0.5);
      beam.scale.z = tip.distanceTo(end);
      beam.lookAt(meet);
    });
    wave.visible = frame >= 1200 && frame < 1248;
    wave.scale.setScalar(0.14 + 4 * ramp(1200, 1248));
    wave.material.opacity = 1 - ramp(1223, 1248);
    core.visible = cel && frame >= 901 && frame < 924;
    core.scale.setScalar(.15 + .5 * ramp(901, 915) + 2.5 * ramp(915, 923));
    core.rotation.z = frame * .26;
  };
}

// 검토본과 제어 영상은 같은 리그, 카메라와 키프레임 변환을 사용한다.
export function createActionStage(scene: THREE.Scene, initial: StageActionPose, aspect: number) {
  const camera = new THREE.PerspectiveCamera(40, aspect, 0.03, 100);
  const rigs = initial.actors.map(actor => createArticulatedMannequin(actor, { showLabel: false }));
  for (const rig of rigs) scene.add(rig.root);
  function update(pose: StageActionPose) {
    pose.actors.forEach((actor, index) => {
      updateMannequinTransform(rigs[index], actor);
      applyActorPose(rigs[index], actor.posePreset, actor.poseJoints);
      if (pose.feet) applyFeet(rigs[index], pose.feet[index]);
    });
    camera.position.set(...pose.camera.position);
    camera.lookAt(...pose.camera.target);
    camera.fov = pose.camera.fov ?? 40;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  return { camera, rigs, update };
}

export function actionPreview(canvas: HTMLCanvasElement, initial: StageActionPose, cel = false) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(cel ? 1280 : 854, cel ? 720 : 480, false);
  const scene = new THREE.Scene();
  const { camera, rigs, update } = createActionStage(scene, initial, canvas.width / canvas.height);
  const animateCast = cel ? dressCast(rigs) : undefined;
  const station = cel ? buildStation(scene, rigs) : undefined;
  const impact = cel ? actionImpact(scene, rigs, camera) : undefined;
  if (!cel) {
    scene.background = new THREE.Color(0x192834);
    scene.fog = new THREE.Fog(0x192834, 6, 19);
    const key = new THREE.DirectionalLight(0xfff2e0, 2.4);
    key.position.set(3, 5, 4);
    const rim = new THREE.DirectionalLight(0x9ecfff, 3);
    rim.position.set(-3, 3, -4);
    scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0x80869a, 1.7));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: 0x273441 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.005;
    scene.add(floor, new THREE.GridHelper(32, 32, 0x91b6bd, 0x536674));
  }
  const updateGuides = actionGuides(scene, rigs, cel);

  return {
    draw(pose: StageActionPose) {
      update(pose);
      animateCast?.(pose.frame);
      station?.(pose.frame);
      updateGuides(pose.frame);
      impact?.(pose.frame);
      renderer.render(scene, camera);
    },
    dispose() {
      disposeObject3D(scene);
      renderer.dispose();
    },
  };
}

// 미리보기 화면의 재생 속도와 상관없이 각 프레임을 정확히 한 번 기록한다.
export async function exportAction(
  sequence: StageActionSequence, signal: AbortSignal, progress: (value: number) => void, cel = false,
) {
  const { Output, BufferTarget, WebMOutputFormat, CanvasSource } = await import('mediabunny');
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  const frameCount = actionFrameCount(sequence);
  const preview = actionPreview(canvas, sequence.keys[0], cel);
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  try {
    const source = new CanvasSource(canvas, { codec: 'vp8', bitrate: cel ? 6_000_000 : 2_500_000 });
    output.addVideoTrack(source, { frameRate: fps });
    await output.start();
    for (let frame = 0; frame < frameCount; frame++) {
      signal.throwIfAborted();
      preview.draw(poseAction(sequence, frame));
      await source.add(frame / fps, 1 / fps);
      progress(frame + 1);
    }
    await output.finalize();
    signal.throwIfAborted();
    const buffer = output.target.buffer;
    if (!buffer) throw new Error('WebM');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buffer], { type: 'video/webm' }));
    a.download = cel ? 'opentv-action-cel-720p.webm' : 'opentv-action-480p.webm';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } finally {
    preview.dispose();
    if (output.state === 'started') await output.cancel();
  }
}
