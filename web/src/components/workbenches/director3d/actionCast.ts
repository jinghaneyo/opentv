import * as THREE from 'three';
import { dressHead } from './actionFace';
import type { MannequinRig } from './mannequin';

// 각 관절을 원점으로 삼은 mm 단면. 각도는 정면(+X)에서 오른쪽(+Z)으로 잰다.
type Ring = [y: number, rx: number, rz: number, x?: number, z?: number];
type Seam = [y: number, start: number, end: number];
type Piece = (color: number, rings: Ring[], power?: number) =>
  (color: number, seams: Seam[], lift?: number) => void;

// 같은 관절에서 움직이는 원단과 장식을 정점 색으로 합치고 닫힌 입체에만 윤곽을 넣는다.
function garment(pivot: THREE.Group, cloth: THREE.Material, ink: THREE.Material, sew: (piece: Piece) => void) {
  const xyz: number[] = [];
  const colors: number[] = [];
  const faces: number[] = [];
  const outline: number[] = [];
  const tint = new THREE.Color();
  function vertex(x: number, y: number, z: number) {
    xyz.push(x / 1000, y / 1000, z / 1000);
    colors.push(tint.r, tint.g, tint.b);
  }
  function strip(base: number, width: number, loop: boolean) {
    for (let i = 0; i < (loop ? width : width - 1); i++) {
      const a = base + i;
      const b = base + (i + 1) % width;
      faces.push(a, a + width, b, b, a + width, b + width);
    }
  }
  sew((color, rings, power = 1) => {
    const sides = 20;
    const first = xyz.length / 3;
    const start = faces.length;
    const curve = (v: number) => Math.sign(v) * Math.abs(v) ** power;
    tint.setHex(color);
    rings.forEach(([y, rx, rz, x = 0, z = 0], row) => {
      for (let i = 0; i < sides; i++) {
        const a = i * Math.PI * 2 / sides;
        vertex(x + rx * curve(Math.cos(a)), y, z + rz * curve(Math.sin(a)));
      }
      if (row) strip(first + (row - 1) * sides, sides, true);
    });
    const last = xyz.length / 3 - sides;
    for (let i = 1; i < sides - 1; i++) {
      faces.push(first, first + i, first + i + 1, last, last + i + 1, last + i);
    }
    outline.push(...faces.slice(start));

    // 절개선 사이를 보간해 천의 굴곡을 따르는 배색과 지퍼를 붙인다.
    return (accent, seams, lift = 1.6) => {
      tint.setHex(accent);
      const base = xyz.length / 3;
      const width = 1 + Math.max(2, ...seams.map(([, a, b]) => Math.ceil(Math.abs(b - a) / 9)));
      // 대각선 장식이 곡면 안으로 파고들지 않도록 단면 경계와 각도 변화마다 세분한다.
      const rows: Seam[] = [seams[0]];
      for (let i = 1; i < seams.length; i++) {
        const [y0, a0, b0] = seams[i - 1];
        const [y1, a1, b1] = seams[i];
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(a1 - a0), Math.abs(b1 - b0)) / 8));
        const heights = rings.map(([y]) => y).filter(y => y > y0 && y < y1);
        for (let j = 1; j < steps; j++) heights.push(THREE.MathUtils.lerp(y0, y1, j / steps));
        heights.push(y1);
        for (const y of heights.sort((a, b) => a - b)) {
          if (rows[rows.length - 1][0] === y) continue;
          const t = (y - y0) / (y1 - y0);
          rows.push([y, THREE.MathUtils.lerp(a0, a1, t), THREE.MathUtils.lerp(b0, b1, t)]);
        }
      }
      rows.forEach(([y, a, b], row) => {
        const upper = rings.findIndex(([height], i) => i > 0 && height >= y);
        const lo = rings[upper - 1];
        const hi = rings[upper];
        const t = (y - lo[0]) / (hi[0] - lo[0]);
        const at = (i: number) => THREE.MathUtils.lerp(lo[i] ?? 0, hi[i] ?? 0, t);
        for (let i = 0; i < width; i++) {
          const theta = THREE.MathUtils.degToRad(Math.min(a, b) + Math.abs(b - a) * i / (width - 1));
          vertex(at(3) + (at(1) + lift) * curve(Math.cos(theta)), y, at(4) + (at(2) + lift) * curve(Math.sin(theta)));
        }
        if (row) strip(base + (row - 1) * width, width, false);
      });
    };
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, cloth);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const shell = new THREE.BufferGeometry();
  const normal = geometry.getAttribute('normal');
  const expanded = geometry.getAttribute('position').clone();
  for (let i = 0; i < expanded.count; i++) {
    expanded.setXYZ(i, expanded.getX(i) + normal.getX(i) * 0.003,
      expanded.getY(i) + normal.getY(i) * 0.003, expanded.getZ(i) + normal.getZ(i) * 0.003);
  }
  shell.setAttribute('position', expanded);
  shell.setIndex(outline);
  pivot.add(mesh, new THREE.Mesh(shell, ink));
}

const leather = 0x182033;
const carbon = 0x0c1121;
const steel = 0x3d5168;
const ivory = 0xfff3d5;
const brass = 0xffb438;

function dressBody(rig: MannequinRig, teal: boolean) {
  const dye = teal ? 0x00afad : 0xf04220;
  const trim = teal ? 0x05606c : 0x96202a;
  const flash = teal ? 0x70ffee : 0xffb436;
  const pants = teal ? 0x1c273c : 0x29273a;
  const ramp = new THREE.DataTexture(new Uint8Array([20, 20, 45, 45, 110, 180, 255, 255]), 8, 1, THREE.RedFormat);
  ramp.needsUpdate = true;
  const cloth = new THREE.MeshToonMaterial({ gradientMap: ramp, vertexColors: true });
  const ink = new THREE.MeshBasicMaterial({ color: 0x0a0d1b, side: THREE.BackSide });
  const fit = (pivot: THREE.Group, sew: (piece: Piece) => void) => garment(pivot, cloth, ink, sew);
  const waist = teal ? 132 : 151;
  const chest = teal ? 178 : 199;
  const depth = teal ? 104 : 119;

  fit(rig.pelvisPivot, piece => {
    piece(pants, [[-100, 55, 100], [-73, 93, 162], [-25, 115, 184, -9], [42, 111, 178, -9], [96, 94, waist + 4]]);
  });
  fit(rig.spinePivot, piece => {
    piece(carbon, [[-39, 103, 164], [32, 103, waist + 15], [120, 94, waist]]);
    const belt = piece(leather, [[12, 111, waist + 23], [58, 107, waist + 16]], 0.8);
    belt(brass, [[18, -13, 13], [53, -13, 13]]);
    belt(carbon, [[24, -8, 8], [47, -8, 8]], 3);
    for (const side of [-1, 1]) {
      belt(steel, [[14, 43 * side, 51 * side], [56, 43 * side, 51 * side]]);
    }
    const hem = teal ? 103 : 59;
    piece(trim, [[hem - 19, 106, waist + 18], [hem + 15, 105, waist + 16]]);
    const coat = piece(dye, [[hem, 108, waist + 19], [hem + 27, 114, waist + 23],
      [171, depth, waist], [238, depth + 5, waist + 17, 2], [313, depth + 19, chest, 11],
      [379, depth + 12, chest + 12, 6], [437, 98, chest + 12], [473, 82, 155], [502, 61, 70]]);
    coat(leather, [[hem, -4, 4], [171, -4, 4], [238, -4, 4], [313, -5, 5],
      [379, -15, 15], [437, -24, 24], [473, -29, 29], [502, -35, 35]]);
    coat(brass, [[hem, -1, 1], [171, -1, 1], [238, -1, 1], [313, -1, 1]], 3.5);
    for (const s of [-1, 1]) {
      coat(trim, [[hem, 42 * s, 133 * s], [171, 55 * s, 126 * s], [238, 66 * s, 114 * s],
        [313, 86 * s, 97 * s]]);
      coat(ivory, [[313, 6 * s, 7 * s], [344, 10 * s, 32 * s], [379, 39 * s, 88 * s],
        [417, 81 * s, 103 * s], [437, 95 * s, 105 * s]]);
      coat(brass, [[313, 5 * s, 7 * s], [379, 15 * s, 18 * s], [437, 24 * s, 27 * s],
        [473, 29 * s, 33 * s]], 3.5);
      coat(ivory, [[264, 179 * s, 180 * s], [313, 155 * s, 170 * s], [379, 119 * s, 148 * s],
        [433, 110 * s, 119 * s]]);
    }
    const collar = piece(trim, [[450, 76, 84], [497, 91, 106, -10], [teal ? 536 : 527, 85, 102, -15]]);
    collar(flash, [[512, -180, 180], [521, -180, 180]]);
  });

  for (const s of [-1, 1]) {
    const upper = s < 0 ? rig.leftShoulderPivot : rig.rightShoulderPivot;
    const lower = s < 0 ? rig.leftElbowPivot : rig.rightElbowPivot;
    const hip = s < 0 ? rig.leftHipPivot : rig.rightHipPivot;
    const knee = s < 0 ? rig.leftKneePivot : rig.rightKneePivot;
    const ankle = s < 0 ? rig.leftAnklePivot : rig.rightAnklePivot;
    const bulk = teal ? 0 : 8;
    fit(upper, piece => {
      const sleeve = piece(dye, [[-296, 48, 46], [-254, 57, 56], [-233, 54, 53],
        [-212, 63, 60], [-122, 66 + bulk, 60 + bulk], [-65, 74 + bulk, 68 + bulk],
        [-12, 85 + bulk, 80 + bulk, 0, -10 * s], [35, 72 + bulk, 66 + bulk, 0, -14 * s],
        [64, 41, 38, 0, -18 * s], [71, 12, 12, 0, -18 * s]]);
      sleeve(trim, [[-214, -180, 180], [-166, -180, 180]]);
      sleeve(ivory, [[-163, -180, 180], [-137, -180, 180]]);
      sleeve(brass, [[-189, -180, 180], [-180, -180, 180]], 3.6);
      sleeve(leather, [[-114, 87 * s, 93 * s], [-65, 54 * s, 126 * s], [-12, 64 * s, 116 * s],
        [13, 88 * s, 92 * s]]);
      sleeve(flash, [[-91, 89 * s, 91 * s], [-53, 73 * s, 107 * s], [-18, 89 * s, 91 * s]], 3.8);
    });
    fit(lower, piece => {
      piece(trim, [[-180, 40, 40], [-113, 53, 51], [-78, 62, 58], [-24, 57, 54],
        [13, 51, 50], [39, 35, 34], [48, 12, 12]]);
      const bracer = piece(leather, [[-247, 42, 39], [-181, 47, 46], [-110, 61, 58], [-89, 64, 61]], 0.83);
      bracer(steel, [[-217, 82 * s, 98 * s], [-181, 42 * s, 138 * s], [-115, 44 * s, 136 * s]]);
      bracer(flash, [[-193, 87 * s, 93 * s], [-151, 78 * s, 102 * s], [-113, 78 * s, 102 * s]], 4);
      bracer(brass, [[-241, -180, 180], [-227, -180, 180]]);
      // 손 중심과 주먹 접촉면은 액션 시퀀스의 손목 좌표와 일치한다.
      piece(leather, [[-321, 34, 27, 8], [-309, 47, 37, 8], [-268, 47, 35, 8], [-231, 33, 30]], 0.74);
      piece(steel, [[-305, 13, 12, 34, -23 * s], [-280, 22, 20, 36, -24 * s], [-247, 9, 9, 25, -17 * s]]);
      for (const x of [-22, -2, 18, 38]) {
        piece(trim, [[-320, 7, 12, x, 14 * s], [-314, 10, 17, x, 19 * s], [-294, 8, 11, x, 24 * s]]);
      }
    });
    fit(hip, piece => {
      const leg = piece(pants, [[-429, 59, 57], [-377, 68, 63], [-333, 72, 69],
        [-301, 67, 68], [-265, 78, 74], [-164, 91 + bulk, 83 + bulk, 4],
        [-69, 101 + bulk, 90 + bulk, -5], [-6, 98 + bulk, 90 + bulk, -10], [63, 61, 62, -9]]);
      leg(leather, [[-368, 59 * s, 121 * s], [-333, 52 * s, 128 * s], [-301, 55 * s, 125 * s],
        [-265, 51 * s, 129 * s], [-164, 45 * s, 135 * s], [-69, 53 * s, 127 * s]]);
      leg(dye, [[-300, 87 * s, 93 * s], [-265, 79 * s, 101 * s], [-164, 79 * s, 101 * s],
        [-69, 79 * s, 101 * s]], 4);
      leg(carbon, [[-205, -180, 180], [-170, -180, 180]], 6);
      leg(brass, [[-199, 78 * s, 102 * s], [-176, 78 * s, 102 * s]], 8);
    });
    fit(knee, piece => {
      piece(pants, [[-336, 42, 40], [-222, 61, 53, -6], [-137, 70, 64, -9],
        [-60, 64, 60], [4, 63, 59], [47, 46, 44], [58, 17, 17]]);
      const pad = piece(leather, [[-81, 18, 32, 34], [-46, 24, 53, 44], [13, 31, 54, 44],
        [48, 19, 39, 36]], 0.77);
      pad(steel, [[-50, -10, 10], [-23, -52, 52], [14, -57, 57], [30, -24, 24]]);
      const boot = piece(carbon, [[-425, 44, 47], [-352, 49, 44], [-309, 55, 49],
        [-253, 62, 57, -6], [-222, 66, 60, -6]]);
      boot(dye, [[-262, -180, 180], [-253, -180, 180], [-232, -180, 180]]);
      boot(ivory, [[-345, -27, 27], [-331, -32, 32]]);
      boot(steel, [[-317, -34, 34], [-303, -38, 38]]);
    });
    fit(ankle, piece => {
      piece(leather, [[-37, 89, 52, 45], [-9, 89, 53, 45], [13, 76, 52, 32],
        [31, 54, 46, 10], [58, 44, 42]], 0.62);
      const sole = piece(carbon, [[-50, 90, 54, 45], [-29, 90, 55, 45]], 0.6);
      sole(teal ? ivory : brass, [[-42, -180, 180], [-31, -180, 180]]);
    });
  }
}

export function dressCast(rigs: MannequinRig[]): (frame: number) => void {
  const animate = rigs.map((rig, index) => {
    rig.root.traverse(node => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Sprite) node.visible = false;
    });
    dressBody(rig, index === 0);
    return dressHead(rig.headPivot, index === 0);
  });
  return frame => {
    for (const update of animate) update(frame);
  };
}
