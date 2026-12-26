import * as THREE from 'three';

type Point = [number, number, number];

// 가닥의 단면을 납작하게 유지하고 끝을 좁혀 실루엣에서도 머릿결이 읽히게 한다.
function lockGeometry(points: Point[], width: number, thickness = 0.42): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const vertices: number[] = [];
  const indices: number[] = [];
  const segments = 12;
  const sides = 8;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const center = curve.getPoint(t);
    const tangent = curve.getTangent(t);
    const lateral = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(1, 0, 0));
    if (lateral.lengthSq() < 0.01) lateral.crossVectors(tangent, new THREE.Vector3(0, 1, 0));
    lateral.normalize();
    const normal = new THREE.Vector3().crossVectors(lateral, tangent).normalize();
    const radius = width * (0.48 + Math.sin(t * Math.PI) * 0.65) * (1 - t) + 0.0002;
    for (let j = 0; j < sides; j++) {
      const a = j / sides * Math.PI * 2;
      vertices.push(
        center.x + lateral.x * Math.cos(a) * radius + normal.x * Math.sin(a) * radius * thickness,
        center.y + lateral.y * Math.cos(a) * radius + normal.y * Math.sin(a) * radius * thickness,
        center.z + lateral.z * Math.cos(a) * radius + normal.z * Math.sin(a) * radius * thickness,
      );
      if (i < segments) {
        const v = i * sides + j;
        const next = i * sides + (j + 1) % sides;
        indices.push(v, v + sides, next, next, v + sides, next + sides);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function headGeometry(): THREE.BufferGeometry {
  const profile = [
    [0.055, 0.030, 0.030, 0.037],
    [0.076, 0.019, 0.057, 0.059],
    [0.111, 0.009, 0.083, 0.080],
    [0.160, 0.010, 0.096, 0.092],
    [0.205, 0.009, 0.098, 0.094],
    [0.252, 0.000, 0.087, 0.083],
    [0.284, -0.010, 0.062, 0.059],
    [0.300, -0.014, 0.002, 0.002],
  ];
  const vertices: number[] = [];
  const indices: number[] = [];
  const sides = 40;
  for (let i = 0; i < profile.length; i++) {
    const [y, x, depth, width] = profile[i]!;
    for (let j = 0; j < sides; j++) {
      const a = j / sides * Math.PI * 2;
      vertices.push(x! + depth! * Math.cos(a), y!, width! * Math.sin(a));
      if (i < profile.length - 1) {
        const v = i * sides + j;
        const next = i * sides + (j + 1) % sides;
        indices.push(v, v + sides, next, next, v + sides, next + sides);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function hairCap(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 40, 16);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const a = Math.atan2(z, x);
    const v = Math.acos(THREE.MathUtils.clamp(position.getY(i), -1, 1)) / Math.PI;
    const angle = v * (1.60 - Math.cos(a) * 0.53);
    position.setXYZ(i, -0.009 + Math.cos(a) * Math.sin(angle) * 0.111,
      0.190 + Math.cos(angle) * 0.122, Math.sin(a) * Math.sin(angle) * 0.102);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** +X가 정면인 성인 배우의 머리를 장착하며 콜백은 기존 메시만 움직인다. */
export function dressHead(head: THREE.Group, teal: boolean): (frame: number) => void {
  const skin = new THREE.MeshToonMaterial({ color: teal ? '#f4c4a5' : '#e1ab87' });
  const skinShade = new THREE.MeshToonMaterial({ color: teal ? '#c78176' : '#b27562' });
  const hair = new THREE.MeshToonMaterial({ color: teal ? '#101e31' : '#3d2523' });
  const hairLight = new THREE.MeshToonMaterial({ color: teal ? '#29485d' : '#664238' });
  const ink = new THREE.MeshBasicMaterial({ color: '#141622', side: THREE.DoubleSide });
  const outline = new THREE.MeshBasicMaterial({ color: '#10121e', side: THREE.BackSide });
  const white = new THREE.MeshBasicMaterial({ color: '#fff5e7', side: THREE.DoubleSide });
  const iris = new THREE.MeshToonMaterial({ color: teal ? '#258d86' : '#b47a35', side: THREE.DoubleSide });
  const sphere = new THREE.SphereGeometry(1, 20, 14);

  const addMesh = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const outlined = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = addMesh(parent, geometry, material);
    geometry.computeBoundingBox();
    const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
    const border = addMesh(mesh, geometry, outline);
    border.scale.setScalar(1.023);
    border.position.copy(center).multiplyScalar(-0.023);
    border.castShadow = false;
    return mesh;
  };
  const ellipsoid = (parent: THREE.Object3D, material: THREE.Material, at: Point, scale: Point) => {
    const mesh = addMesh(parent, sphere, material);
    mesh.position.set(...at);
    mesh.scale.set(...scale);
    return mesh;
  };
  const stroke = (parent: THREE.Object3D, points: Point[], radius: number, material = ink) =>
    addMesh(parent, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(
      points.map((p) => new THREE.Vector3(...p)),
    ), 12, radius, 5, false), material);
  const neck = outlined(head, new THREE.CylinderGeometry(0.047, 0.054, 0.15, 20), skin);
  neck.position.set(-0.012, 0.035, 0);
  outlined(head, headGeometry(), skin);

  for (const side of [-1, 1]) {
    const ear = ellipsoid(head, skin, [-0.007, 0.163, side * 0.094], [0.022, 0.034, 0.014]);
    ear.rotation.x = side * 0.13;
    ellipsoid(head, skinShade, [0.000, 0.162, side * 0.106], [0.010, 0.021, 0.0025]);
  }

  // 눈의 표면을 얼굴 곡률에 맞추어 정면과 측면에서 모두 피부에 밀착시킨다.
  const surfaceX = (z: number, y = 0.190) => {
    const forehead = THREE.MathUtils.clamp((y - 0.205) / 0.047, 0, 1);
    const width = 0.094 - forehead * 0.011;
    return 0.009 * (1 - forehead) + (0.098 - forehead * 0.011)
      * Math.sqrt(Math.max(0.01, 1 - (z / width) ** 2));
  };
  const eyes: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(0, 0.190, side * 0.046);
    head.add(eye);
    eyes.push(eye);
    const almond = (scale: number, offset: number, material: THREE.Material) => {
      const shape = new THREE.Shape();
      shape.moveTo(-0.027, -0.002);
      shape.bezierCurveTo(-0.013, 0.017, 0.008, 0.018, 0.027, 0.006);
      shape.bezierCurveTo(0.013, -0.012, -0.009, -0.014, -0.027, -0.002);
      const geometry = new THREE.ShapeGeometry(shape, 12);
      const vertices = geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const z = vertices.getX(i) * scale * side;
        const y = vertices.getY(i) * scale;
        vertices.setXYZ(i, surfaceX(side * 0.046 + z) + offset, y, z);
      }
      geometry.computeVertexNormals();
      addMesh(eye, geometry, material);
    };
    almond(1.10, 0.0020, ink);
    almond(0.93, 0.0026, white);
    const irisX = surfaceX(side * 0.042);
    ellipsoid(eye, iris, [irisX + 0.004, 0.001, -side * 0.004], [0.0028, 0.0118, 0.009]);
    ellipsoid(eye, ink, [irisX + 0.0065, 0.002, -side * 0.004], [0.0014, 0.0090, 0.0035]);
    ellipsoid(eye, white, [irisX + 0.0075, 0.0065, -side * 0.007], [0.0012, 0.0032, 0.0023]);
    stroke(head, [
      [surfaceX(side * 0.021, 0.217) + 0.003, 0.217, side * 0.021],
      [surfaceX(side * 0.047, 0.229) + 0.003, 0.229, side * 0.047],
      [surfaceX(side * 0.071, 0.230) + 0.003, 0.230, side * 0.071],
    ], teal ? 0.0031 : 0.0042);
  }

  const nose = new THREE.BufferGeometry();
  nose.setAttribute('position', new THREE.Float32BufferAttribute([
    0.104, 0.209, 0, 0.103, 0.155, -0.012, 0.135, 0.160, 0,
    0.103, 0.155, 0.012, 0.108, 0.145, 0,
  ], 3));
  nose.setIndex([0, 2, 1, 0, 3, 2, 1, 2, 4, 2, 3, 4]);
  nose.computeVertexNormals();
  addMesh(head, nose, skin);
  stroke(head, [[0.116, 0.150, -0.009], [0.119, 0.147, 0], [0.116, 0.150, 0.009]], 0.0012,
    new THREE.MeshBasicMaterial({ color: '#a86a60' }));
  stroke(head, [[0.090, 0.115, -0.021], [0.095, 0.112, 0], [0.090, 0.115, 0.021]], 0.0016);
  stroke(head, [[0.089, 0.107, -0.012], [0.091, 0.105, 0], [0.089, 0.107, 0.012]], 0.0011,
    new THREE.MeshBasicMaterial({ color: '#b87670' }));

  outlined(head, hairCap(), hair);
  const addLock = (parent: THREE.Object3D, points: Point[], width: number, light = false) =>
    outlined(parent, lockGeometry(points, width), light ? hairLight : hair);
  for (let i = 0; i < 7; i++) {
    const z = (i - 3) * 0.024;
    const side = z < 0 ? -1 : 1;
    const tipY = teal ? 0.205 + Math.abs(z) * 0.38 : 0.219 + Math.abs(z) * 0.34;
    addLock(head, [
      [0.031, 0.298 - Math.abs(z) * 0.35, z * 0.72],
      [0.081, 0.267, z],
      [0.103 - Math.abs(z) * 0.30, 0.240, z + side * 0.004],
      [0.105 - Math.abs(z) * 0.30, tipY, z + side * 0.012],
    ], teal ? 0.018 : 0.020, i === 1 || i === 5);
  }
  for (const side of [-1, 1]) {
    addLock(head, [[0.005, 0.278, side * 0.077], [0.025, 0.230, side * 0.097],
      [0.035, teal ? 0.142 : 0.172, side * 0.092]], 0.023);
    addLock(head, [[-0.061, 0.273, side * 0.062], [-0.102, 0.219, side * 0.079],
      [-0.095, 0.148, side * 0.064]], 0.027, true);
  }

  const ponytail = new THREE.Group();
  if (teal) {
    ponytail.position.set(-0.095, 0.260, 0);
    head.add(ponytail);
    ellipsoid(ponytail, new THREE.MeshToonMaterial({ color: '#2ac6b4' }),
      [-0.012, 0, 0], [0.018, 0.027, 0.029]);
    addLock(ponytail, [[-0.018, 0.004, 0], [-0.103, 0.010, 0.003],
      [-0.182, -0.060, 0.004], [-0.208, -0.162, 0.013]], 0.043);
    addLock(ponytail, [[-0.022, 0.013, -0.011], [-0.109, 0.017, -0.015],
      [-0.171, -0.047, -0.018], [-0.210, -0.136, -0.006]], 0.020, true);
    addLock(ponytail, [[-0.019, -0.005, 0.018], [-0.084, -0.005, 0.030],
      [-0.148, -0.083, 0.027], [-0.168, -0.176, 0.020]], 0.025);
  } else {
    addLock(head, [[-0.050, 0.292, 0.014], [-0.114, 0.273, 0.005],
      [-0.134, 0.224, -0.012]], 0.027);
    addLock(head, [[-0.015, 0.300, -0.033], [-0.066, 0.319, -0.038],
      [-0.093, 0.291, -0.042]], 0.022, true);
  }

  return (frame: number) => {
    const cycle = ((frame + (teal ? 31 : 103)) % 173 + 173) % 173;
    const blink = cycle < 6 ? Math.max(0.08, Math.abs(cycle - 3) / 3) : 1;
    for (const eye of eyes) eye.scale.y = blink;
    if (teal) {
      ponytail.rotation.z = Math.sin(frame * 0.13) * 0.16 + Math.sin(frame * 0.039) * 0.08;
      ponytail.rotation.y = Math.sin(frame * 0.095 + 0.8) * 0.17;
    }
  };
}
