import type { Stage3DActor, Stage3DCameraPin, Stage3DPoseJoints, StageActionKey, StageActionSequence } from './types.ts';

export const ACTION_CUTS = [
  0, 72, 120, 168, 240, 312, 408, 480, 552, 624,
  720, 792, 864, 960, 1032, 1104, 1200, 1248, 1320, 1368,
];
const INTRO_FRAMES = ACTION_CUTS[4];
const FULL_FRAMES = 1440;

export function actionCutIndex(frame: number): number {
  return ACTION_CUTS.findLastIndex(start => frame >= start);
}

// 컷 시작 키는 필수이므로 끝 키를 삭제해도 마지막 컷으로 길이를 판별할 수 있다.
export function actionFrameCount(sequence: StageActionSequence): number {
  return (sequence.keys.at(-1)?.frame ?? 0) >= INTRO_FRAMES ? FULL_FRAMES : INTRO_FRAMES;
}
const JOINTS = ['headYaw', 'headPitch', 'torsoLean', 'leftArmRaise', 'rightArmRaise',
  'leftElbow', 'rightElbow', 'leftLegSwing', 'rightLegSwing'] as const;
type Joints = Required<Stage3DPoseJoints>;
type Vector = [number, number, number];

const GUARD: Joints = {
  headYaw: 0, headPitch: -0.03, torsoLean: 0.08,
  leftArmRaise: 0.72, rightArmRaise: 0.8, leftElbow: 1.1, rightElbow: 1,
  leftLegSwing: 0.18, rightLegSwing: -0.18,
};
const CONTACT: Joints = { ...GUARD, torsoLean: 0.12, leftArmRaise: 1.35, leftElbow: 0.25 };
const BLOCK: Joints = { ...GUARD, torsoLean: 0.12, rightArmRaise: 1.35, rightElbow: 0.25 };

// mannequin.ts의 어깨(0, .43, ±.215), 상완 .29, 손목 .28과 XYZ 회전 순서다.
const wristX = Math.sin(1.35) * 0.29 + Math.sin(1.6) * 0.28 + Math.cos(1.6) * 0.008;
const wristY = (-Math.cos(1.35) * 0.29 - Math.cos(1.6) * 0.28 + Math.sin(1.6) * 0.008) * Math.cos(0.08);
// 손 박스의 회전된 모서리까지 포함해 두 손끝 사이에 약 1mm를 남긴다.
const CONTACT_X = wristX * Math.cos(0.12) + (0.43 + wristY) * Math.sin(0.12) + 0.044;

// 발 메시의 바운딩 박스 최저점을 기준으로 보폭 사이에도 지면 높이를 유지한다.
const shinAngle = (swing: number) => swing + (swing < 0 ? -0.32 : -0.14);
function groundHeight(joints: Stage3DPoseJoints): number {
  const footY = (swing: number) => {
    const bend = shinAngle(swing);
    return 0.88 - 0.42 * Math.cos(swing) + 0.045 * Math.sin(bend) - 0.431 * Math.cos(bend)
      - 0.09 * Math.abs(Math.sin(bend)) - 0.029 * Math.abs(Math.cos(bend));
  };
  return -Math.min(footY(joints.leftLegSwing ?? 0), footY(joints.rightLegSwing ?? 0));
}

function actor(source: Stage3DActor, position: Vector, yaw: number, joints: Joints): Stage3DActor {
  return {
    id: source.id, label: source.label, color: source.color,
    position: [position[0], position[1] + groundHeight(joints), position[2]],
    rotationY: yaw, rotation: [0, yaw, 0], height: 1.72,
    scale: [1, 1, 1], uniformScale: 1, visible: true,
    posePreset: 'idle', poseJoints: { ...joints },
  };
}

function camera(cut: number, progress: number): Stage3DCameraPin {
  const positions: Vector[] = [[-1.4, 2.15, 7.2], [-1.4, 1.7, 6.8], [0.65, 1.8, 5.5], [-0.4, 2.5, 6.8]];
  const fovs = [48, 44, 42, 50];
  const position = [...positions[cut]] as Vector;
  position[0] += progress * (cut === 1 ? 1.4 : cut === 2 ? -0.3 : 0.35);
  const fov = fovs[cut] - progress * 2;
  return { id: `action-camera-${cut + 1}`, label: `C0${cut + 1}`, position,
    target: [cut === 0 ? -1.4 : cut === 1 ? -1.4 + progress * 1.4 : 0, 1.12, 0], fov, aspectRatio: '16:9' };
}

export function createActionSequence(actors: Stage3DActor[]): StageActionSequence {
  if (actors.length < 2 || !actors[0].id || !actors[1].id || actors[0].id === actors[1].id) {
    throw new Error('Action sequence requires two distinct actors');
  }
  const keys: StageActionKey[] = [];
  const add = (frame: number, a: Vector, b: Vector, aj: Joints, bj: Joints, ay = 0, by = Math.PI) => {
    const cut = actionCutIndex(frame);
    const end = ACTION_CUTS[cut + 1];
    keys.push({ frame, actors: [actor(actors[0], a, ay, aj), actor(actors[1], b, by, bj)],
      camera: camera(cut, (frame - ACTION_CUTS[cut]) / (end - ACTION_CUTS[cut])) });
  };
  add(0, [-3.5, 0, 0], [0.7, 0, 0], GUARD, GUARD);
  add(18, [-3.36, 0, 0], [0.78, 0, 0],
    { ...GUARD, torsoLean: 0.24, leftLegSwing: 0.4, rightLegSwing: -0.32, leftArmRaise: 0.95, rightElbow: 1.35 },
    { ...GUARD, torsoLean: -0.16, rightArmRaise: 1.05, leftLegSwing: -0.28, rightLegSwing: 0.3 });
  add(36, [-3.57, 0, 0], [0.62, 0, 0],
    { ...GUARD, torsoLean: -0.17, headPitch: 0.08, leftLegSwing: -0.3, rightLegSwing: 0.36, rightArmRaise: 1.02 },
    { ...GUARD, torsoLean: 0.25, leftArmRaise: 0.95, rightElbow: 1.35 });
  add(54, [-3.63, 0, 0], [0.73, 0, 0],
    { ...GUARD, torsoLean: 0.32, leftLegSwing: 0.48, rightLegSwing: -0.4, leftArmRaise: 1.02, leftElbow: 1.35 },
    { ...GUARD, torsoLean: -0.1, headPitch: 0.05, rightArmRaise: 1.05 });
  add(71, [-3.5, 0, 0], [0.7, 0, 0], GUARD, GUARD);
  // A만 앞으로 달리고 B는 제자리에서 공격을 기다린다.
  for (let frame = 72; frame <= 118; frame++) {
    const progress = (frame - 72) / 46;
    const settle = Math.min(1, (118 - frame) / 5);
    const swing = Math.cos((frame - 72) * Math.PI / 9 + progress * progress * 2) * (0.48 + progress * 0.22);
    const run = { ...GUARD, torsoLean: 0.08 + (0.2 + progress * 0.15) * settle,
      leftLegSwing: 0.18 + (swing - 0.18) * settle, rightLegSwing: -0.18 + (-swing + 0.18) * settle,
      leftArmRaise: 0.72 - swing * 0.45 * settle, rightArmRaise: 0.8 + swing * 0.45 * settle,
      leftElbow: 1.1 + 0.25 * settle, rightElbow: 1 + 0.35 * settle };
    const x = -3.5 + Math.pow(progress, 1.4) * 2.8;
    add(frame, [x, 0, 0], [0.7, 0, 0], run, GUARD);
  }
  add(119, [-0.7, 0, 0], [0.7, 0, 0], GUARD, GUARD);
  add(120, [-0.7, 0, 0], [0.7, 0, 0], GUARD, GUARD);
  add(132, [-0.94, 0, 0], [0.73, 0, 0],
    { ...GUARD, torsoLean: -0.28, headPitch: 0.08, leftArmRaise: -0.55, leftElbow: 1.5,
      rightArmRaise: 1.02, leftLegSwing: -0.42, rightLegSwing: 0.36 },
    { ...GUARD, torsoLean: 0.2, rightArmRaise: 1.08, rightElbow: 0.65 });
  add(140, [-0.84, 0, 0], [0.71, 0, 0],
    { ...GUARD, torsoLean: -0.12, leftArmRaise: -0.35, leftElbow: 1.4,
      rightArmRaise: 1.02, leftLegSwing: 0.46, rightLegSwing: -0.34 }, BLOCK);
  add(141, [-0.8, 0, 0], [CONTACT_X + 0.06, 0, 0],
    { ...CONTACT, torsoLean: 0.01, leftArmRaise: 0.05, leftElbow: 1.1, leftLegSwing: 0.42, rightLegSwing: -0.32 }, BLOCK);
  add(142, [-0.75, 0, 0], [CONTACT_X + 0.04, 0, 0],
    { ...CONTACT, torsoLean: 0.07, leftArmRaise: 0.65, leftElbow: 0.7, leftLegSwing: 0.34, rightLegSwing: -0.28 }, BLOCK);
  add(143, [-CONTACT_X - 0.025, 0, 0], [CONTACT_X + 0.02, 0, 0],
    { ...CONTACT, leftArmRaise: 1.15, leftElbow: 0.35, leftLegSwing: 0.25, rightLegSwing: -0.22 }, BLOCK);
  add(144, [-CONTACT_X, 0, 0], [CONTACT_X, 0, 0], CONTACT, BLOCK);
  add(145, [-CONTACT_X - 0.015, 0, 0], [CONTACT_X + 0.1, 0, 0],
    { ...CONTACT, leftArmRaise: 1.1, leftElbow: 0.6 },
    { ...BLOCK, torsoLean: -0.08, headPitch: 0.18, rightArmRaise: 1.15, rightElbow: 0.55 });
  add(147, [-0.69, 0, 0], [0.94, 0, 0],
    { ...GUARD, torsoLean: -0.08, leftArmRaise: 0.9, leftElbow: 1.3, leftLegSwing: -0.22, rightLegSwing: 0.28 },
    { ...GUARD, torsoLean: -0.4, headPitch: 0.3, rightArmRaise: 1.5, leftArmRaise: 1.15,
      leftLegSwing: -0.5, rightLegSwing: 0.42 });
  add(152, [-0.78, 0, 0], [1.17, 0, 0],
    { ...GUARD, torsoLean: -0.13, leftElbow: 1.4, leftLegSwing: -0.3, rightLegSwing: 0.3 },
    { ...GUARD, torsoLean: -0.56, headPitch: 0.32, leftArmRaise: 1.25, rightArmRaise: 1.6,
      leftLegSwing: 0.48, rightLegSwing: -0.4 });
  add(159, [-0.83, 0, 0], [1.02, 0, 0], GUARD,
    { ...GUARD, torsoLean: -0.24, headPitch: 0.12, leftLegSwing: -0.3, rightLegSwing: 0.32 });
  add(167, [-0.8, 0, 0], [0.85, 0, 0], GUARD, GUARD);
  add(168, [-0.8, 0, 0], [0.85, 0, 0], GUARD, GUARD);
  add(174, [-0.83, 0, 0.16], [0.95, 0, 0],
    { ...GUARD, torsoLean: 0.32, leftLegSwing: -0.42, rightLegSwing: 0.4 },
    { ...GUARD, torsoLean: -0.22, leftArmRaise: -0.5, leftElbow: 1.4,
      rightArmRaise: 1.05, leftLegSwing: -0.4, rightLegSwing: 0.32 }, -0.2);
  add(179, [-0.95, 0, 0.6], [0.57, 0, 0],
    { ...GUARD, torsoLean: 0.66, headPitch: 0.18, leftLegSwing: 0.58, rightLegSwing: -0.5 },
    { ...CONTACT, torsoLean: 0.4, leftArmRaise: 1.5, leftElbow: 0.08, leftLegSwing: 0.58, rightLegSwing: -0.46 }, -0.4);
  add(184, [-1.14, 0, 0.96], [0.38, 0, 0],
    { ...GUARD, torsoLean: 0.78, headPitch: 0.22, leftArmRaise: 0.4, rightArmRaise: 1.1,
      leftLegSwing: -0.48, rightLegSwing: 0.52 },
    { ...CONTACT, torsoLean: 0.36, leftArmRaise: 1.6, leftElbow: 0.08, leftLegSwing: 0.42, rightLegSwing: -0.38 }, -0.6);
  add(192, [-1.3, 0, 1.08], [0.1, 0, 0],
    { ...GUARD, torsoLean: 0.42, headPitch: 0.12, leftLegSwing: 0.4, rightLegSwing: -0.3 },
    { ...GUARD, torsoLean: 0.18, leftElbow: 1.4 }, -0.4);
  add(204, [-1.45, 0, 0.8], [-0.05, 0, 0], { ...GUARD, rightArmRaise: 0.2 }, GUARD, -0.4);
  add(216, [-1.6, 0, 0.6], [0.2, 0, -0.1], GUARD, GUARD, -0.2);
  add(239, [-1.8, 0, 0.3], [0.5, 0, -0.2], GUARD, GUARD);
  return { actorIds: [actors[0].id, actors[1].id], plantedFeet: true, keys };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const vector = (a: Vector, b: Vector, t: number): Vector => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const angle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

export function extendActionSequence(sequence: StageActionSequence): StageActionSequence {
  if (actionFrameCount(sequence) === FULL_FRAMES) return sequence;
  const keys = [...sequence.keys];
  let pair = sampleAction(sequence, INTRO_FRAMES - 1).actors;
  // 카메라는 컷마다 전환하고, 첫 자세는 직전 컷의 두 배우를 그대로 잇는다.
  function shot(number: number, from: Vector, to: Vector, target: Vector, fov: number, endFov = fov) {
    const start = ACTION_CUTS[number - 1];
    const end = (ACTION_CUTS[number] ?? FULL_FRAMES) - 1;
    function add(frame: number) {
      const t = (frame - start) / (end - start);
      keys.push({ frame, actors: structuredClone(pair), camera: {
        id: `action-camera-${number}`, label: `C${String(number).padStart(2, '0')}`,
        position: vector(from, to, t), target: [...target], fov: lerp(fov, endFov, t), aspectRatio: '16:9',
      } });
    }
    add(start);
    return (frame: number, ax: number, bx: number, a: Joints, b: Joints, liftA = 0, liftB = 0) => {
      pair = [actor(pair[0], [ax, liftA, 0], 0, a), actor(pair[1], [bx, liftB, 0], Math.PI, b)];
      add(frame);
    };
  }
  const rest = { ...GUARD, torsoLean: 0.02, leftArmRaise: 0.15, rightArmRaise: 0.12, leftElbow: 0.4, rightElbow: 0.3 };
  const recoil = { ...GUARD, torsoLean: -0.24, headPitch: 0.1, leftLegSwing: 0.48 };
  const crouch = { ...GUARD, torsoLean: 0.86, headPitch: 0.43, leftLegSwing: 0.6, rightLegSwing: -0.48 };
  const drawn = { ...GUARD, rightArmRaise: 0.91, rightElbow: 0.86 };
  const high = { ...drawn, rightArmRaise: 2.32, rightElbow: 0.43, torsoLean: -0.15 };
  const low = { ...drawn, rightArmRaise: 0.79, rightElbow: 0.16, torsoLean: 0.42 };
  const stride = (swing: number): Joints => ({ ...GUARD, torsoLean: 0.3,
    leftLegSwing: swing, rightLegSwing: -swing, leftArmRaise: -swing, rightArmRaise: swing, rightElbow: 1.3 });

  const breath = shot(5, [-2.3, 1.65, 3.5], [1.5, 1.6, 3.4], [-0.55, 1.3, 0], 35);
  breath(272, -1.85, 0.8, rest, { ...rest, headPitch: -0.12 });
  breath(311, -1.55, 0.8, { ...GUARD, torsoLean: 0.23 }, GUARD);

  const exchange = shot(6, [0, 1.35, 4], [0, 1.35, 4], [0, 1, 0], 37);
  exchange(325, -0.93, 0.75, { ...GUARD, leftArmRaise: -0.42 }, BLOCK);
  exchange(336, -CONTACT_X, CONTACT_X, CONTACT, BLOCK);
  exchange(339, -0.67, 0.84, CONTACT, recoil);
  exchange(352, -0.65, 1, GUARD, { ...GUARD, leftArmRaise: -0.49 });
  exchange(365, -CONTACT_X, CONTACT_X, BLOCK, CONTACT);
  exchange(368, -0.86, 0.66, recoil, CONTACT);
  exchange(383, -1, 0.69, { ...GUARD, leftArmRaise: -0.35 }, GUARD);
  exchange(394, -CONTACT_X, CONTACT_X, CONTACT, BLOCK);
  exchange(397, -0.67, 0.84, CONTACT, recoil);
  exchange(407, -0.67, 1.15, GUARD, GUARD);

  const retreat = shot(7, [0.2, 1.45, 3.7], [1.3, 1.9, 5.6], [1, 1, 0], 43);
  retreat(429, -0.3, 1.86, stride(0.3), { ...GUARD, leftLegSwing: -0.38, rightLegSwing: 0.32 });
  retreat(451, 0, 2.25, GUARD, { ...GUARD, leftLegSwing: 0.42 });
  retreat(479, 0, 2.35, GUARD, rest);

  const draw = shot(8, [1.35, 1.2, 1.95], [1.65, 1.35, 1.45], [1.93, 1.2, 0], 46, 39);
  draw(504, 0, 2.35, GUARD, { ...rest, rightElbow: 1.45 });
  draw(529, -0.1, 2.35, recoil, drawn);
  draw(551, -0.2, 2.3, GUARD, { ...drawn, headPitch: 0.08 });

  const sweep = shot(9, [-0.9, 0.54, 4.15], [1.4, 0.7, 3.9], [0.56, 1.06, 0], 44);
  sweep(575, -0.16, 1.85, GUARD, high);
  sweep(587, -0.23, 1.42, crouch, { ...BLOCK, torsoLean: 0.34 });
  sweep(596, -0.46, 1.25, crouch, low);
  sweep(623, -0.76, 1.23, { ...crouch, leftArmRaise: -0.48 }, drawn);

  const leap = shot(10, [0.4, 1.43, 6], [-1.6, 1.8, 6], [-0.5, 1.47, 0], 42);
  leap(648, -0.8, 1.17, crouch, drawn);
  for (let i = 1; i <= 8; i++) {
    const t = i / 8;
    leap(648 + i * 5, -0.8 - t * 1.72, 1.17, i === 8 ? crouch : {
      ...GUARD, torsoLean: -0.18, leftArmRaise: 2.15, rightArmRaise: -0.5,
      leftLegSwing: 0.9 * (1 - t), rightLegSwing: -0.79 * t,
    }, { ...drawn, headPitch: Math.sin(t * Math.PI) * 0.46 }, 4.4 * t * (1 - t));
  }
  leap(719, -2.55, 1.34, GUARD, drawn);

  const charge = shot(11, [-1.4, 1.47, 1.67], [-1.52, 1.45, 1.1], [-2.02, 1.32, -0.14], 36);
  charge(749, -2.55, 1.34, { ...GUARD, headPitch: -0.25, leftElbow: 1.54 }, drawn);
  charge(791, -2.55, 1.34, CONTACT, drawn);
  const shield = shot(12, [-0.82, 1.44, 1.25], [-1, 1.53, 1.5], [1.04, 1.31, 0], 34);
  shield(813, -2.55, 1.56, CONTACT, low);
  shield(838, -2.55, 1.67, CONTACT, BLOCK);
  shield(863, -2.55, 1.67, CONTACT, { ...BLOCK, rightElbow: 0.42 });

  const wave = shot(13, [0, 2.23, 6.1], [-0.6, 1.57, 5.6], [0, 1, 0], 44);
  wave(893, -2.1, 1.78, { ...CONTACT, torsoLean: 0.31 }, BLOCK);
  wave(915, -2.1, 1.78, CONTACT, BLOCK);
  wave(923, -2.48, 2.1, recoil, { ...drawn, torsoLean: -0.25 });
  wave(959, -2.53, 2.27, GUARD, drawn);
  const still = shot(14, [-2.4, 1.3, 4.8], [2.4, 1.85, 4.8], [0, 1, 0], 42);
  still(1031, -2.53, 2.27, GUARD, drawn);

  const sprint = shot(15, [-2.8, 1.52, 4.8], [1.4, 1.32, 3.8], [0, 1, 0], 44, 37);
  sprint(1051, -2.54, 2.28, crouch, low);
  for (let i = 1; i <= 8; i++) {
    const swing = i % 2 ? 0.52 : -0.52;
    sprint(1051 + i * 6, lerp(-2.54, -0.85, i / 8), lerp(2.28, 0.85, i / 8), stride(swing), stride(-swing));
  }
  sprint(1103, -0.8, 0.8, GUARD, drawn);
  const clash = shot(16, [0.5, 1.2, 4.1], [0, 1.25, 2.24], [0, 1.26, 0], 42, 31);
  clash(1122, -0.76, 0.76, { ...GUARD, leftArmRaise: -0.25 }, { ...drawn, rightArmRaise: -0.25 });
  clash(1136, -CONTACT_X, CONTACT_X, CONTACT, BLOCK);
  clash(1160, -CONTACT_X, CONTACT_X, CONTACT, BLOCK);
  clash(1199, -0.9, 0.9, recoil, recoil, 0.12, 0.12);

  const impact = shot(17, [0, 0.25, 5], [0, 0.25, 5], [0, 0.86, 0], 43);
  impact(1224, -1.57, 1.57, recoil, recoil, 0.61, 0.61);
  impact(1247, -2, 2, { ...recoil, rightArmRaise: 1.66 }, high, 0.51, 0.51);
  const land = shot(18, [0, 1.68, 6], [0, 1.68, 6], [0, 1, 0], 40);
  land(1263, -2.42, 2.42, crouch, low);
  land(1281, -2.64, 2.61, { ...crouch, torsoLean: 0.59 }, { ...low, torsoLean: 0.61 });
  land(1319, -2.64, 2.61, GUARD, drawn);
  const fade = shot(19, [1.36, 1.32, 1.95], [1.73, 1.2, 1.42], [2.18, 1.21, -0.18], 39);
  fade(1347, -2.64, 2.61, rest, { ...drawn, headPitch: -0.3 });
  fade(1367, -2.64, 2.61, rest, { ...rest, rightArmRaise: 0.55, rightElbow: 0.78 });
  const settle = shot(20, [0.2, 1.59, 4.8], [-1.4, 2.15, 7.2], [0, 1.12, 0], 41, 48);
  settle(1402, -2.64, 2.61, rest, rest);
  settle(1439, -2.64, 2.61, rest, rest);
  return { ...sequence, keys };
}

export function sampleAction(sequence: StageActionSequence, frame: number): StageActionKey {
  if (!Number.isFinite(frame)) throw new Error('Action frame must be finite');
  const at = Math.max(0, Math.min(actionFrameCount(sequence) - 1, Math.floor(frame)));
  const index = sequence.keys.findLastIndex(key => key.frame <= at);
  const a = sequence.keys[index];
  if (!a) throw new Error('Action sequence requires a first frame');
  const next = sequence.keys[index + 1];
  // 다음 컷의 카메라와 배우 키를 이전 컷으로 끌어오지 않는다.
  const b = next && !ACTION_CUTS.includes(next.frame) ? next : a;
  const t = a === b ? 0 : (at - a.frame) / (b.frame - a.frame);
  return {
    frame: at,
    actors: a.actors.map((source, i) => {
      const target = b.actors[i];
      const yaw = angle(source.rotationY ?? 0, target.rotationY ?? 0, t);
      const joints: Stage3DPoseJoints = {};
      for (const joint of JOINTS) joints[joint] = lerp(source.poseJoints?.[joint] ?? 0, target.poseJoints?.[joint] ?? 0, t);
      const position = vector(source.position, target.position, t);
      position[1] = Math.max(position[1], groundHeight(joints));
      return { ...source, position, rotationY: yaw,
        rotation: [0, yaw, 0], scale: [...(source.scale ?? [1, 1, 1])] as Vector, poseJoints: joints };
    }) as [Stage3DActor, Stage3DActor],
    camera: { ...a.camera, position: vector(a.camera.position, b.camera.position, t),
      target: vector(a.camera.target, b.camera.target, t), fov: lerp(a.camera.fov ?? 45, b.camera.fov ?? 45, t) },
  };
}

// mannequin.ts의 골반·허벅지·정강이·발목 높이다. REACH는 무릎이 완전히 펴지지 않게 남긴 다리 길이다.
const HIP = 0.88;
const THIGH = 0.42;
const SHIN = 0.41;
const ANKLE = 0.05;
const REACH = 0.81;

/** 발목의 월드 좌표와 발바닥의 방향·기울기(라디안). 기울기 0은 바닥에 평평한 상태다. */
export interface StageFoot { position: Vector; yaw: number; pitch: number }
export type StageActionPose = StageActionKey & { feet?: [StageFoot, StageFoot][] };
type Ground = [x: number, z: number];
type Step = { from: Ground; to: Ground; turn: [number, number]; start: number; frames: number };

const gap = (a: Ground, b: Ground) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 한 컷 안에서 디딘 발은 고정하고, 몸이 멀어지면 도착할 자리로 한 발씩 옮긴다.
// 컷마다 따로 계산해야 다른 컷을 고쳐도 이 컷의 동작이 바뀌지 않는다.
function plantFeet(poses: Stage3DActor[]): { y: number; feet: [StageFoot, StageFoot] }[] {
  const clamp = (frame: number) => Math.max(0, Math.min(poses.length - 1, frame));
  const swings = poses.map(({ poseJoints: j }) => [j?.leftLegSwing ?? 0, j?.rightLegSwing ?? 0]);
  const strides = swings.map(pair => pair.map(s => THIGH * Math.sin(s) + SHIN * Math.sin(shinAngle(s))));
  // 달릴 때보다 크게(50~70도) 든 다리는 발차기로 보고 그 발만 원래 자세로 둔다.
  const kicks = swings.map(pair => pair.map(s => Math.max(0, Math.min(1, (Math.abs(s) - 0.87) / 0.35))));
  // 든 다리는 도약인지 판단할 때 곧게 편 것으로 본다. 그래야 남은 발로 버틴다.
  const floor = poses.map((pose, f) => {
    const [leftLegSwing, rightLegSwing] = swings[f].map((s, side) => s * (1 - kicks[f][side]));
    return groundHeight({ ...pose.poseJoints, leftLegSwing, rightLegSwing });
  });
  const lift = poses.map((pose, f) => pose.position[1] - floor[f]);
  // 달리기 키의 빠른 다리 흔들림을 평균해 자세가 의도한 보폭과 몸 높이만 남긴다.
  const smooth = (value: (f: number) => number, f: number) => {
    let sum = 0;
    for (let i = -9; i < 9; i++) sum += value(clamp(f + i));
    return sum / 18;
  };
  // 골반에서 앞으로 x만큼 떨어진 발의 바닥 좌표다. 왼쪽은 -Z다.
  const under = (f: number, x: number, side: number): Ground => {
    const { position: [px, , pz], rotationY: yaw = 0 } = poses[f];
    const z = side ? 0.105 : -0.105;
    return [px + x * Math.cos(yaw) + z * Math.sin(yaw), pz - x * Math.sin(yaw) + z * Math.cos(yaw)];
  };
  const home = poses.map((_, f) => [0, 1].map(side => under(f, smooth(i => strides[i][side], f), side)));

  const at = [...home[0]];
  const facing = [poses[0].rotationY ?? 0, poses[0].rotationY ?? 0];
  const steps: (Step | undefined)[] = [undefined, undefined];
  // 발을 뗀 정도. 0은 디딘 자리, 1은 원래 다리 자세다.
  let release = lift[0] > 0.03 ? 1 : 0;
  let drawn: StageFoot[] = [];
  const track = poses.map((pose, f) => {
    const base = lift[f] + smooth(i => floor[i], f);
    const loose = [0, 1].map((side): StageFoot => {
      const swing = swings[f][side];
      const [x, z] = under(f, strides[f][side], side);
      const y = base + HIP - THIGH * Math.cos(swing) - SHIN * Math.cos(shinAngle(swing));
      return { position: [x, Math.max(ANKLE, y), z], yaw: pose.rotationY ?? 0, pitch: shinAngle(swing) };
    });
    const flying = lift[f] > 0.03;
    for (const side of [0, 1]) {
      const step = steps[side];
      if (release && !flying) {
        // 직전에 그린 자리에 그대로 착지한다.
        at[side] = [drawn[side].position[0], drawn[side].position[2]];
        facing[side] = drawn[side].yaw;
        steps[side] = undefined;
      } else if (step && f >= step.start + step.frames) {
        at[side] = step.to;
        facing[side] = step.turn[1];
        steps[side] = undefined;
      }
    }
    release = flying ? Math.min(1, Math.max(release + 1 / 12, (lift[f] - 0.03) / 0.12)) : 0;
    const speed = gap(under(f, 0, 0), under(clamp(f + 6), 0, 0)) / 6;
    const late = at.map((foot, side) => gap(foot, home[clamp(f + 6)][side]));
    for (const side of late[0] >= late[1] ? [0, 1] : [1, 0]) {
      // 도약이 아니면 한 발은 늘 땅을 디딘다.
      if (flying || steps[side] || steps[1 - side] || late[side] < 0.1) continue;
      // 한 걸음에 약 0.8m를 가도록 5~12프레임 동안 옮기되, 디딘 발이 닿는 동안에 끝낸다.
      let frames = Math.max(5, Math.min(12, Math.round(0.8 / speed)));
      while (frames > 5 && gap(at[1 - side], under(clamp(f + frames), 0, 1 - side)) > 0.45) frames--;
      // 도약이나 다른 발의 발차기 전에 끝낼 수 없는 걸음은 시작하지 않는다.
      if (lift[clamp(f + frames)] > 0.03 || kicks.slice(f, f + frames + 1).some(kick => kick[1 - side])) continue;
      const land = clamp(f + frames + Math.round(frames / 2));
      steps[side] = { from: at[side], to: home[land][side], turn: [facing[side], poses[land].rotationY ?? 0], start: f, frames };
    }
    // 들려 있던 발이 착지할 때 한 프레임에 떨어지지 않게, 낮은 발이 닿는 만큼씩만 내린다.
    const sink = Math.max(0.06, Math.min(...drawn.map(foot => foot.position[1])) - ANKLE);
    const feet = loose.map((free, side): StageFoot => {
      const step = steps[side] ?? { from: at[side], to: at[side], turn: [facing[side], facing[side]], start: f, frames: 1 };
      const t = (f - step.start) / step.frames;
      const ease = t * t * (3 - 2 * t);
      const arc = Math.sin(t * Math.PI);
      const wide = Math.min(1, gap(step.from, step.to) / 0.6);
      const loosened = Math.max(release, kicks[f][side]);
      const height = Math.max(ANKLE + arc * (0.07 + 0.12 * wide), (drawn[side]?.position[1] ?? 0) - sink);
      const planted: Vector = [lerp(step.from[0], step.to[0], ease), height, lerp(step.from[1], step.to[1], ease)];
      return { position: vector(planted, free.position, loosened),
        yaw: angle(angle(step.turn[0], step.turn[1], t), free.yaw, loosened), pitch: lerp(-0.5 * wide * arc, free.pitch, loosened) };
    }) as [StageFoot, StageFoot];
    drawn = feet;
    return { base, feet };
  });
  // 발이 닿는 높이까지 골반을 낮춘다. 급히 주저앉지 않도록 앞뒤 프레임에 나누어 움직이고,
  // 다리가 닿지 않을 만큼 빠른 이동에서도 약 0.3m까지만 낮춘다.
  const drop = track.map(({ base, feet }, f) => Math.max(0, ...feet.map(({ position: [x, y, z] }, side) => {
    const away = Math.min(0.62, gap([x, z], under(f, 0, side)));
    return base + HIP - y - Math.sqrt(REACH * REACH - away * away);
  })));
  return track.map(({ base, feet }, f) => {
    let most = drop[f];
    for (let i = 1; i <= 12; i++) most = Math.max(most, drop[clamp(f - i)] - i * 0.015, drop[clamp(f + i)] - i * 0.015);
    return { y: base - most, feet };
  });
}

/** 화면과 영상에 그릴 자세다. 편집 키로 저장할 값은 `sampleAction`에서 얻는다. */
export function poseAction(sequence: StageActionSequence, frame: number): StageActionPose {
  const key = sampleAction(sequence, frame);
  if (!sequence.plantedFeet) return key;
  const cut = actionCutIndex(key.frame);
  const start = ACTION_CUTS[cut];
  const poses = Array.from({ length: (ACTION_CUTS[cut + 1] ?? FULL_FRAMES) - start }, (_, i) => sampleAction(sequence, start + i).actors);
  const tracks = [0, 1].map(i => plantFeet(poses.map(pair => pair[i]))[key.frame - start]);
  // 맞붙은 거리에서는 두 배우의 골반을 같은 만큼 낮춰 안무가 정한 손 높이를 유지한다.
  const [a, b] = key.actors.map(source => source.position);
  const close = Math.max(0, Math.min(1, (1.7 - gap([a[0], a[2]], [b[0], b[2]])) / 0.4));
  const drops = tracks.map((track, i) => key.actors[i].position[1] - track.y);
  const actors = key.actors.map((source, i) => ({ ...source,
    position: [source.position[0], source.position[1] - lerp(drops[i], Math.max(...drops), close), source.position[2]] }));
  return { ...key, actors: actors as [Stage3DActor, Stage3DActor], feet: tracks.map(track => track.feet) };
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finiteVector = (value: unknown): value is Vector => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const finiteJoints = (value: unknown) => record(value) && JOINTS.every(joint => Number.isFinite(value[joint]));

export function isActionSequence(value: unknown): value is StageActionSequence {
  if (!record(value) || !Array.isArray(value.actorIds) || value.actorIds.length !== 2 ||
    !value.actorIds.every(id => typeof id === 'string' && id.length > 0) || value.actorIds[0] === value.actorIds[1] ||
    (value.plantedFeet !== undefined && value.plantedFeet !== true) ||
    !Array.isArray(value.keys) || value.keys.length < 4 || value.keys.length > FULL_FRAMES) return false;
  const ids = value.actorIds;
  const keys = value.keys;
  let previous = -1;
  for (const key of keys) {
    if (!record(key) || !Number.isInteger(key.frame) || Number(key.frame) <= previous || Number(key.frame) >= FULL_FRAMES ||
      !Array.isArray(key.actors) || key.actors.length !== 2 || !record(key.camera)) return false;
    previous = Number(key.frame);
    if (!key.actors.every((a, i) => record(a) && a.id === ids[i] && typeof a.label === 'string' && typeof a.color === 'string' &&
      finiteVector(a.position) && finiteVector(a.rotation) && a.rotationY === a.rotation[1] &&
      a.height === 1.72 && a.uniformScale === 1 && finiteVector(a.scale) && a.scale.every((s: number) => s === 1) &&
      a.visible === true && a.posePreset === 'idle' && finiteJoints(a.poseJoints))) return false;
    const c = key.camera;
    if (typeof c.id !== 'string' || typeof c.label !== 'string' || !finiteVector(c.position) || !finiteVector(c.target) ||
      !Number.isFinite(c.fov) || Number(c.fov) <= 0 || Number(c.fov) >= 180 || c.aspectRatio !== '16:9' ||
      (c.focalLengthMm !== undefined && (!Number.isFinite(c.focalLengthMm) || Number(c.focalLengthMm) <= 0))) return false;
  }
  return ACTION_CUTS.every(frame => (previous < INTRO_FRAMES && frame >= INTRO_FRAMES)
    || keys.some((key: StageActionKey) => key.frame === frame));
}
