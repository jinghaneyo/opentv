import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '../server/projects/store.ts';
import { test } from 'node:test';
import * as THREE from 'three';
import type { Stage3DActor } from '../shared/types.ts';
import {
  ACTION_CUTS, actionCutIndex, actionFrameCount, createActionSequence, extendActionSequence,
  isActionSequence, poseAction, sampleAction,
} from '../shared/stage-action.ts';

// 서버 tsconfig에는 웹 전용 @shared 별칭이 없으므로 런타임에서 실제 리그를 불러온다.
const mannequinPath = '../web/src/components/workbenches/director3d/mannequin.ts';
const { createArticulatedMannequin, applyActorPose, applyFeet, updateMannequinTransform } = await import(mannequinPath);

const actors: Stage3DActor[] = [
  { id: 'first', label: 'A', color: '#22d3ee', position: [9, 8, 7], height: 2.2, rotation: [1, 2, 3] },
  { id: 'second', label: 'B', color: '#fb7185', position: [-9, 8, 7], uniformScale: 2 },
  { id: 'extra', label: 'C', color: '#fff', position: [0, 0, 0] },
];

test('기본 안무는 긴장과 가속, 펀치의 준비·반동, 빠른 측면 회피를 구분한다', () => {
  const sequence = createActionSequence(actors);
  const at = (frame: number, index = 0) => sampleAction(sequence, frame).actors[index];
  assert.ok(at(18).position[0] - at(36).position[0] > 0.2);
  assert.ok(at(54).poseJoints!.torsoLean! - at(36).poseJoints!.torsoLean! > 0.45);
  assert.ok(at(18, 1).poseJoints!.torsoLean! < 0 && at(36, 1).poseJoints!.torsoLean! > 0.2);
  assert.ok(at(110).position[0] - at(104).position[0] > (at(84).position[0] - at(78).position[0]) * 1.4);
  for (let frame = 72; frame < 120; frame++) {
    assert.ok(at(frame).poseJoints!.leftArmRaise! > 0.35);
    assert.ok(at(frame).poseJoints!.rightArmRaise! > 0.4);
  }
  assert.ok(at(132).position[0] < at(120).position[0] - 0.2);
  assert.ok(at(132).poseJoints!.torsoLean! < -0.25);
  assert.ok(at(140).position[0] > at(132).position[0]);
  assert.ok(at(140).poseJoints!.leftLegSwing! - at(132).poseJoints!.leftLegSwing! > 0.8);
  assert.ok(at(140).poseJoints!.leftArmRaise! < 0);
  assert.ok(at(143).poseJoints!.leftArmRaise! - at(141).poseJoints!.leftArmRaise! > 1);
  assert.ok(at(152, 1).position[0] > at(144, 1).position[0] + 0.45);
  assert.ok(at(152, 1).poseJoints!.torsoLean! < -0.5);
  assert.ok(at(152).poseJoints!.leftElbow! > at(144).poseJoints!.leftElbow! + 1);
  assert.deepEqual(sampleAction(sequence, 167).actors, sampleAction(sequence, 168).actors);
  assert.ok(at(174, 1).poseJoints!.leftArmRaise! < 0);
  assert.ok(at(179, 1).poseJoints!.leftArmRaise! > 1.4);
  assert.ok(at(179).position[2] >= 0.6 && at(184).position[2] >= 0.95);
  assert.ok(at(184).poseJoints!.torsoLean! > 0.7);
  assert.deepEqual(at(239).position, [-1.8, at(0).position[1], 0.3]);
  assert.deepEqual(at(239, 1).position, [0.5, at(0, 1).position[1], -0.2]);
  assert.deepEqual(at(239).poseJoints, at(0).poseJoints);
  assert.deepEqual(at(239, 1).poseJoints, at(0, 1).poseJoints);
});

test('C01~C04의 모든 프레임에서 두 배우의 전신과 분리된 손을 실제 리그로 확인한다', () => {
  const sequence = createActionSequence(actors);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  try {
    const rigs = sampleAction(sequence, 0).actors.map(actor => createArticulatedMannequin(actor, { showLabel: false }));
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.03, 100);
    const point = new THREE.Vector3();
    for (let frame = 0; frame < 240; frame++) {
      const sample = sampleAction(sequence, frame);
      camera.position.fromArray(sample.camera.position);
      camera.lookAt(...sample.camera.target);
      camera.fov = sample.camera.fov!;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      for (const [index, rig] of rigs.entries()) {
        updateMannequinTransform(rig, sample.actors[index]);
        applyActorPose(rig, sample.actors[index].posePreset, sample.actors[index].poseJoints);
        rig.bodyScaleGroup.traverse((object: THREE.Object3D) => {
          if (!(object instanceof THREE.Mesh)) return;
          object.geometry.computeBoundingBox();
          const box = object.geometry.boundingBox!;
          for (const x of [box.min.x, box.max.x]) {
            for (const y of [box.min.y, box.max.y]) {
              for (const z of [box.min.z, box.max.z]) {
                point.set(x, y, z).applyMatrix4(object.matrixWorld).project(camera);
                assert.ok(Math.abs(point.x) <= 0.95 && Math.abs(point.y) <= 0.95 && Math.abs(point.z) <= 1,
                  `F${frame} ${index}: full body ${point.toArray()}`);
              }
            }
          }
        });
      }
      const hands = rigs.map(rig => [rig.leftElbowPivot, rig.rightElbowPivot]
        .map(pivot => new THREE.Box3().setFromObject(pivot.children[2])));
      for (const a of hands[0]) {
        for (const b of hands[1]) assert.equal(a.intersectsBox(b), false, `F${frame}: overlapping hands`);
      }
    }
    const wristAt = (frame: number) => {
      const actor = sampleAction(sequence, frame).actors[0];
      updateMannequinTransform(rigs[0], actor);
      applyActorPose(rigs[0], actor.posePreset, actor.poseJoints);
      return rigs[0].leftElbowPivot.localToWorld(new THREE.Vector3(0.008, -0.28, 0));
    };
    const preparationSpeed = wristAt(140).distanceTo(wristAt(132)) / 8;
    const punchSpeed = wristAt(143).distanceTo(wristAt(141)) / 2;
    assert.ok(punchSpeed > preparationSpeed * 3, `punch ${punchSpeed}, preparation ${preparationSpeed}`);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('기존 무대를 보존하고 편집한 동작과 카메라를 디스크에서 다시 읽는다', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opentv-stage-action-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root, { settingsLocale: async () => 'ko-KR' });
  const { project, canvas } = await store.createProject({ name: '액션 시험' });
  const stage3d = { actors, cameras: [] };
  const { node } = await store.addNode(project.id, canvas.id, {
    type: 'stage3d', data: { label: '무대', stage3d },
  });
  const sequence = createActionSequence(actors);
  sequence.keys[0].camera.fov = 33;
  sequence.keys[0].actors[0].position[0] = -3.25;
  await store.updateCanvas(project.id, canvas.id, {
    nodes: [{ ...node, data: { ...node.data, stage3d: { ...stage3d, actionSequence: sequence } } }],
  });
  const loaded = await new ProjectStore(root, { hosted: true }).getCanvas(project.id, canvas.id);
  const restored = loaded.nodes[0].data.stage3d;
  assert.deepEqual(restored?.actors, actors);
  assert.ok(isActionSequence(restored?.actionSequence));
  for (const frame of [0, 72, 120, 144, 168, 239]) {
    assert.deepEqual(sampleAction(restored.actionSequence, frame), sampleAction(sequence, frame));
  }
  const extended = extendActionSequence(restored.actionSequence);
  const edited = sampleAction(extended, 1321);
  edited.actors[1].poseJoints!.rightElbow = 0.73;
  edited.camera.fov = 40;
  extended.keys.push(edited);
  extended.keys.sort((a, b) => a.frame - b.frame);
  await store.updateCanvas(project.id, canvas.id, {
    nodes: [{ ...node, data: { ...node.data, stage3d: { ...restored, actionSequence: extended } } }],
  });
  const reopened = await new ProjectStore(root, { hosted: true }).getCanvas(project.id, canvas.id);
  const final = reopened.nodes[0].data.stage3d;
  assert.deepEqual(final?.actors, actors);
  assert.ok(isActionSequence(final?.actionSequence));
  assert.equal(actionFrameCount(final.actionSequence), 1440);
  for (const frame of [0, 144, 239, 240, 1321, 1439]) {
    assert.deepEqual(sampleAction(final.actionSequence, frame), sampleAction(extended, frame));
  }
});

test('60초 확장은 편집된 첫 240프레임을 유지하고 20컷을 빠짐없이 샘플링한다', () => {
  const intro = createActionSequence(actors);
  intro.keys[0].camera.fov = 43;
  intro.keys.at(-1)!.actors[1].position[0] = 0.67;
  const original = structuredClone(intro);
  const sequence = extendActionSequence(intro);
  assert.deepEqual(intro, original);
  assert.equal(actionFrameCount(intro), 240);
  assert.equal(actionFrameCount(sequence), 1440);
  assert.deepEqual(extendActionSequence(sequence), sequence);
  assert.ok(isActionSequence(sequence));
  const lengths = [3, 2, 2, 3, 3, 4, 3, 3, 3, 4, 3, 3, 4, 3, 3, 4, 2, 3, 2, 3];
  const camera = new THREE.PerspectiveCamera(45, 854 / 480, 0.03, 100);
  let frame = 0;
  for (const [i, seconds] of lengths.entries()) {
    assert.equal(ACTION_CUTS[i], frame);
    if (i >= 4) {
      assert.deepEqual(sampleAction(sequence, frame - 1).actors, sampleAction(sequence, frame).actors);
    }
    for (let j = 0; j < seconds * 24; j++, frame++) {
      const sample = sampleAction(sequence, frame);
      if (frame < 240) assert.deepEqual(sample, sampleAction(original, frame));
      assert.equal(sample.frame, frame);
      assert.equal(actionCutIndex(frame), i);
      assert.equal(sample.camera.id, `action-camera-${i + 1}`);
      assert.equal(sample.camera.label, `C${String(i + 1).padStart(2, '0')}`);
      assert.deepEqual(sample.actors.map(a => a.id), sequence.actorIds);
      assert.ok(sample.actors[0].position[0] < sample.actors[1].position[0]);
      camera.position.fromArray(sample.camera.position);
      camera.lookAt(...sample.camera.target);
      camera.fov = sample.camera.fov!;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      assert.ok(sample.actors.some(actor => {
        const p = new THREE.Vector3(...actor.position);
        p.y += 1.25;
        p.project(camera);
        return Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1;
      }), `F${frame}`);
    }
  }
  assert.equal(frame, 1440);
  assert.equal(sampleAction(sequence, frame).frame, 1439);
  assert.ok(sampleAction(sequence, 668).actors[0].position[1] > 1);
  assert.deepEqual(sampleAction(sequence, 960).actors, sampleAction(sequence, 1031).actors);
  assert.notDeepEqual(sampleAction(sequence, 960).camera.position, sampleAction(sequence, 1031).camera.position);
});

test('확장 시퀀스에서 누락된 컷과 범위 초과 키를 거부하고 컷 경계를 보간하지 않는다', () => {
  const sequence = extendActionSequence(createActionSequence(actors));
  for (const cut of ACTION_CUTS.slice(4)) {
    assert.equal(isActionSequence({ ...sequence, keys: sequence.keys.filter(key => key.frame !== cut) }), false);
    const sparse = { ...sequence, keys: sequence.keys.filter(key => key.frame !== cut - 1) };
    const previous = sparse.keys.findLast(key => key.frame < cut)!;
    assert.deepEqual(sampleAction(sparse, cut - 1).camera, previous.camera);
  }
  const last = sequence.keys.pop()!;
  assert.ok(isActionSequence(sequence));
  assert.equal(actionFrameCount(sequence), 1440);
  assert.equal(sampleAction(sequence, 1439).frame, 1439);
  sequence.keys.push({ ...last, frame: 1440 });
  assert.equal(isActionSequence(sequence), false);
});

test('두 배우의 식별 정보를 보존하고 표준 체격의 240프레임 키를 만든다', () => {
  const original = structuredClone(actors);
  const sequence = createActionSequence(actors);
  assert.deepEqual(actors, original);
  assert.deepEqual(sequence.actorIds, ['first', 'second']);
  assert.ok(isActionSequence(sequence));
  assert.deepEqual(sequence.keys.map(key => key.frame), [...new Set(sequence.keys.map(key => key.frame))].sort((a, b) => a - b));
  for (const start of [0, 72, 120, 168, 239]) assert.ok(sequence.keys.some(key => key.frame === start));
  for (let frame = 0; frame < 240; frame++) {
    const key = sampleAction(sequence, frame);
    assert.equal(key.frame, frame);
    key.actors.forEach((actor, index) => {
      assert.equal(actor.id, actors[index].id);
      assert.equal(actor.color, actors[index].color);
      assert.equal(actor.label, actors[index].label);
      assert.equal(actor.height, 1.72);
      assert.deepEqual(actor.rotation, [0, actor.rotationY, 0]);
      assert.deepEqual(actor.scale, [1, 1, 1]);
      assert.equal(Object.keys(actor.poseJoints!).length, 9);
    });
    assert.ok(new THREE.Vector3(...key.actors[0].position).distanceTo(new THREE.Vector3(...key.actors[1].position)) > 1.2);
  }
  assert.throws(() => createActionSequence(actors.slice(0, 1)), /two distinct/);
  assert.throws(() => createActionSequence([actors[0], actors[0]]), /two distinct/);
});

test('프레임 샘플은 결정적이며 입력을 변경하지 않고 컷 경계를 보간하지 않는다', () => {
  const sequence = createActionSequence(actors);
  const original = structuredClone(sequence);
  for (const frame of [0, 36, 71, 72, 119, 120, 143, 144, 167, 168, 239]) {
    assert.deepEqual(sampleAction(sequence, frame), sampleAction(sequence, frame));
  }
  for (const cut of [72, 120, 168]) {
    const last = sequence.keys.find(key => key.frame === cut - 1)!;
    const next = sequence.keys.find(key => key.frame === cut)!;
    assert.deepEqual(sampleAction(sequence, cut - 1).camera, last.camera);
    assert.deepEqual(sampleAction(sequence, cut).camera, next.camera);
    assert.notEqual(last.camera.id, next.camera.id);
    const sparse = structuredClone(sequence);
    sparse.keys = sparse.keys.filter(key => key.frame !== cut - 1);
    const previous = sparse.keys.findLast(key => key.frame < cut)!;
    assert.deepEqual(sampleAction(sparse, cut - 1).camera, previous.camera);
  }
  const middle = sampleAction(sequence, 18);
  assert.ok(middle.actors[0].position[0] > original.keys[0].actors[0].position[0]);
  middle.actors[0].position[0] = 999;
  middle.actors[0].poseJoints!.headYaw = 999;
  middle.camera.position[0] = 999;
  assert.deepEqual(sequence, original);
  assert.equal(sampleAction(sequence, -1).frame, 0);
  assert.equal(sampleAction(sequence, 999).frame, 239);
  assert.equal(sampleAction(sequence, 143.9).frame, 143);
  assert.throws(() => sampleAction(sequence, NaN), /finite/);
});

test('저장된 시퀀스의 손상된 키와 비유한 좌표를 거부한다', () => {
  const sequence = createActionSequence(actors);
  assert.ok(isActionSequence(JSON.parse(JSON.stringify(sequence))));
  for (const corrupt of [
    (s: typeof sequence) => { s.keys[1].frame = 0; },
    (s: typeof sequence) => { s.keys.reverse(); },
    (s: typeof sequence) => { s.keys = s.keys.filter(key => key.frame !== 120); },
    (s: typeof sequence) => { s.keys[0].actors[0].position[0] = Infinity; },
    (s: typeof sequence) => { s.keys[0].actors[1].id = 'other'; },
    (s: typeof sequence) => { s.keys[0].camera.fov = NaN; },
    (s: typeof sequence) => { s.keys[0].actors[0].rotationY = NaN; },
    (s: typeof sequence) => { s.keys[0].actors[0].poseJoints!.leftElbow = NaN; },
    (s: typeof sequence) => { s.keys[0].actors[0].height = 2; },
  ]) {
    const copy = structuredClone(sequence);
    corrupt(copy);
    assert.equal(isActionSequence(copy), false);
  }
  for (const value of [null, undefined, {}, { actorIds: ['a', 'a'], keys: [] }]) assert.equal(isActionSequence(value), false);
});

test('실제 마네킹 리그에서 F144 손목 오차가 화면폭 2% 이내이고 전후 3프레임에 관통하지 않는다', (t) => {
  const sequence = createActionSequence(actors);
  // 라벨 텍스처만 합성 캔버스로 대체하고 관절과 변환은 실제 리그 코드를 사용한다.
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  try {
    const gaps: number[] = [];
    const handCorners = (mesh: THREE.Mesh<THREE.BoxGeometry>) => {
      assert.equal(mesh.geometry.type, 'BoxGeometry');
      const positions = mesh.geometry.getAttribute('position');
      return Array.from({ length: positions.count }, (_, index) =>
        new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld));
    };
    for (let frame = 141; frame <= 147; frame++) {
      const sample = sampleAction(sequence, frame);
      const a = createArticulatedMannequin(sample.actors[0]);
      const b = createArticulatedMannequin(sample.actors[1]);
      const leftWrist = a.leftElbowPivot.localToWorld(new THREE.Vector3(0.008, -0.28, 0));
      const rightWrist = b.rightElbowPivot.localToWorld(new THREE.Vector3(0.008, -0.28, 0));
      const leftCorners = handCorners(a.leftElbowPivot.children[2]);
      const rightCorners = handCorners(b.rightElbowPivot.children[2]);
      const gap = Math.min(...rightCorners.map(point => point.x)) - Math.max(...leftCorners.map(point => point.x));
      gaps.push(gap);
      assert.ok(gap >= 0, `F${frame}: hand geometry crossing ${gap}`);
      if (frame === 144) {
        const camera = new THREE.PerspectiveCamera(sample.camera.fov, 16 / 9, 0.1, 100);
        camera.position.fromArray(sample.camera.position);
        camera.lookAt(new THREE.Vector3(...sample.camera.target));
        camera.updateMatrixWorld(true);
        const l = leftWrist.clone().project(camera);
        const r = rightWrist.clone().project(camera);
        const screenFraction = Math.hypot(l.x - r.x, l.y - r.y) / 2;
        t.diagnostic(`F144 실제 손끝 X 간격 ${(gap * 1000).toFixed(3)}mm, 손목 간격 ${leftWrist.distanceTo(rightWrist).toFixed(4)}m, 화면폭 ${(screenFraction * 100).toFixed(3)}%`);
        assert.ok(screenFraction <= 0.02, `F144 screen gap: ${screenFraction}`);
        assert.ok(gap <= 0.002, `F144 hand tip gap: ${gap}`);
      }
    }
    assert.equal(gaps.indexOf(Math.min(...gaps)), 3);
    const contact = sampleAction(sequence, 144).actors[1];
    const reaction = sampleAction(sequence, 145).actors[1];
    assert.ok(reaction.position[0] > contact.position[0]);
    assert.ok(reaction.poseJoints!.torsoLean! < contact.poseJoints!.torsoLean!);
    const strides = Array.from({ length: 47 }, (_, i) => sampleAction(sequence, i + 72).actors[0].poseJoints!.leftLegSwing!);
    assert.ok(strides.some(s => s < -0.4) && strides.some(s => s > 0.4));
    for (let frame = 72; frame <= 118; frame += 3) {
      const rig = createArticulatedMannequin(sampleAction(sequence, frame).actors[0]);
      const left = new THREE.Box3().setFromObject(rig.leftKneePivot.children[2]).min.y;
      const right = new THREE.Box3().setFromObject(rig.rightKneePivot.children[2]).min.y;
      assert.ok(Math.abs(Math.min(left, right)) < 1e-7, `F${frame}: foot floor ${left}, ${right}`);
      assert.deepEqual(sampleAction(sequence, frame).actors[1].position, sequence.keys[0].actors[1].position);
    }
    for (let frame = 168; frame < 240; frame += 3) {
      for (const actor of sampleAction(sequence, frame).actors) {
        const rig = createArticulatedMannequin(actor);
        const left = new THREE.Box3().setFromObject(rig.leftKneePivot.children[2]).min.y;
        const right = new THREE.Box3().setFromObject(rig.rightKneePivot.children[2]).min.y;
        assert.ok(Math.min(left, right) >= -1e-7, `F${frame}: evade floor ${left}, ${right}`);
      }
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('planted feet hold their ground through all 60 seconds without breaking the contact shots', () => {
  const sequence = extendActionSequence(createActionSequence(actors));
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
  try {
    const rigs = sampleAction(sequence, 0).actors.map(actor => createArticulatedMannequin(actor, { showLabel: false }));
    const box = new THREE.Box3();
    let previous: { x: number; z: number; low: number }[] = [];
    let steps = 0;
    for (let frame = 0; frame < 1440; frame++) {
      const jumping = sampleAction(sequence, frame).actors.map((actor, index) => {
        updateMannequinTransform(rigs[index], actor);
        applyActorPose(rigs[index], actor.posePreset, actor.poseJoints);
        return Math.min(...[rigs[index].leftAnklePivot, rigs[index].rightAnklePivot].map(ankle => box.setFromObject(ankle, true).min.y)) > 0.03;
      });
      const pose = poseAction(sequence, frame);
      const feet = rigs.flatMap((rig, index) => {
        updateMannequinTransform(rig, pose.actors[index]);
        applyActorPose(rig, pose.actors[index].posePreset, pose.actors[index].poseJoints);
        applyFeet(rig, pose.feet![index]);
        return [rig.leftAnklePivot, rig.rightAnklePivot].map((ankle, side) => {
          const at = ankle.getWorldPosition(new THREE.Vector3());
          const goal = pose.feet![index][side].position;
          assert.ok(at.distanceTo(new THREE.Vector3(...goal)) < 0.001, `F${frame} ${index}: leg cannot reach its foot`);
          return { x: at.x, z: at.z, low: box.setFromObject(ankle, true).min.y };
        });
      });
      feet.forEach((foot, i) => {
        assert.ok(foot.low > -0.001, `F${frame} foot ${i}: below the floor ${foot.low}`);
        if (ACTION_CUTS.includes(frame)) return;
        const moved = Math.hypot(foot.x - previous[i].x, foot.z - previous[i].z);
        if (foot.low < 0.01 && previous[i].low < 0.01) assert.ok(moved < 0.01, `F${frame} foot ${i}: slid ${moved}`);
        if (previous[i].low < 0.01 && foot.low >= 0.01) steps++;
      });
      jumping.forEach((up, index) => assert.ok(up || Math.min(feet[index * 2].low, feet[index * 2 + 1].low) < 0.01,
        `F${frame} actor ${index}: both feet left the floor`));
      previous = feet;
      if ([144, 336, 365, 394, 1136].includes(frame)) {
        const wrist = (pivot: THREE.Group) => pivot.localToWorld(new THREE.Vector3(0.008, -0.28, 0));
        const [a, b] = frame === 365 ? [rigs[0].rightElbowPivot, rigs[1].leftElbowPivot]
          : [rigs[0].leftElbowPivot, rigs[1].rightElbowPivot];
        assert.ok(Math.abs(wrist(a).y - wrist(b).y) < 0.01, `F${frame}: hands miss each other`);
      }
    }
    assert.ok(steps > 40, `only ${steps} steps`);

    const hip = rigs[0].leftHipPivot.getWorldPosition(new THREE.Vector3()).toArray() as [number, number, number];
    const folded = { position: hip, yaw: 0, pitch: 0 };
    applyFeet(rigs[0], [folded, folded]);
    assert.ok(rigs[0].leftAnklePivot.matrixWorld.elements.every(Number.isFinite), 'a foot at the hip breaks the leg');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('works saved before planted feet keep their original motion', () => {
  const { plantedFeet, ...saved } = extendActionSequence(createActionSequence(actors));
  assert.equal(plantedFeet, true);
  assert.equal(isActionSequence(saved), true);
  for (const frame of [0, 100, 144, 182, 680, 1100]) assert.deepEqual(poseAction(saved, frame), sampleAction(saved, frame));
});

test('an edited leg can kick and an edited landing does not snap the feet', () => {
  const edit = (frame: number, change: (actor: Stage3DActor) => void) => {
    const sequence = createActionSequence(actors);
    const key = sampleAction(sequence, frame);
    change(key.actors[0]);
    sequence.keys = [...sequence.keys.filter(item => item.frame !== frame), key].sort((a, b) => a.frame - b.frame);
    return sequence;
  };
  const kick = poseAction(edit(30, actor => { actor.poseJoints!.leftLegSwing = Math.PI / 2; }), 30).feet![0];
  assert.ok(kick[0].position[1] > 0.7, `kick reaches only ${kick[0].position[1]}`);
  assert.ok(kick[1].position[1] < 0.06, `standing foot rose to ${kick[1].position[1]}`);

  const wide = edit(10, actor => { Object.assign(actor.poseJoints!, { leftLegSwing: 0.6, rightLegSwing: -0.6 }); });
  const hop = edit(30, actor => { actor.position[1] += 0.05; });
  for (const sequence of [wide, hop]) {
    for (let frame = 1; frame < 72; frame++) {
      const [before, after] = [frame - 1, frame].map(at => poseAction(sequence, at).feet![0]);
      after.forEach((foot, side) => {
        const moved = Math.hypot(...foot.position.map((value, axis) => value - before[side].position[axis]));
        assert.ok(moved < 0.1, `F${frame} foot ${side}: snapped ${moved}`);
      });
    }
  }
});
