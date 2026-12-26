import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MannequinRig } from './mannequin';

// 철골과 유리 너머의 스카이라인은 정적인 부분만 한 번에 묶는다.
export function buildStation(scene: THREE.Scene, rigs: MannequinRig[]) {
  const sun = new THREE.DirectionalLight(0xffe6bf, 2.2);
  sun.position.set(-5, 7, 3);
  const rim = new THREE.DirectionalLight(0xffac70, 1.5);
  rim.position.set(3, 2, -6);
  scene.add(sun, rim, new THREE.HemisphereLight(0xfff6ed, 0x8d99c4, 1.6));
  const sky = document.createElement('canvas');
  sky.width = 1024;
  sky.height = 512;
  const c = sky.getContext('2d')!;
  const gradient = c.createLinearGradient(0, 0, 0, 512);
  for (const [t, color] of [[0, '#27305e'], [.28, '#7c5484'], [.52, '#e76860'], [.7, '#ffaf65'], [.85, '#ffeea2'], [1, '#ff9658']] as const) {
    gradient.addColorStop(t, color);
  }
  c.fillStyle = gradient;
  c.fillRect(0, 0, 1024, 512);
  c.fillStyle = '#fff6be';
  c.beginPath();
  c.arc(577, 408, 40, 0, 2 * Math.PI);
  c.fill();
  const random = (n: number) => (Math.sin(n * 343.67) + 1) * 0.5;
  for (let i = 0; i < 80; i++) {
    c.fillStyle = i % 3 ? '#ffc07744' : '#77345b30';
    c.fillRect(random(i) * 1090 - 110, 100 + random(3 * i + 1) * 300, 13 + random(17 * i) * 150, 1 + i % 5);
  }
  const skyMap = new THREE.CanvasTexture(sky);
  skyMap.colorSpace = THREE.SRGBColorSpace;
  const horizon = new THREE.Mesh(new THREE.PlaneGeometry(92, 46), new THREE.MeshBasicMaterial({ map: skyMap }));
  horizon.position.set(-4, 18, -32);
  scene.add(horizon);
  scene.background = new THREE.Color(0xffb268);
  const pieces: THREE.BufferGeometry[] = [];
  function box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, angle = 0) {
    const geo = new THREE.BoxGeometry(w, h, d);
    geo.rotateZ(angle);
    geo.translate(x, y, z);
    const tone = new THREE.Color(color);
    const colors = [];
    for (let j = 0; j < 24; j++) {
      const shade = j < 8 ? 0.71 : j < 12 ? 1.28 : 1;
      colors.push(tone.r * shade, tone.g * shade, tone.b * shade);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    pieces.push(geo);
  }
  for (let i = -34; i <= 34; i++) {
    const height = .8 + random(i + 10) * 3.3 + (i % 7 === 0 ? 1.3 : 0);
    box(i, height / 2 - .8, -23, 1.1, height, 1, 0xc16867);
    const h = .65 + random(i + 33) * 2.4;
    box(i * .88, h / 2 - .6, -16, .86, h, .9, 0x774965);
    for (let j = 0; j < 5; j++) {
      if ((i + j) % 3) box(i * .88 - .29 + j * .14, h - .82, -15.53, .068, .1, .01, 0xffbf75);
    }
  }
  for (let i = -9; i <= 9; i++) {
    const x = i * 3.2;
    box(x, 3, -6.6, .17, 6, .25, 0x222338);
    box(x + .1, 2.7, -6.46, .015, 5.4, .02, 0xe97b53);
    box(x + 1.6, 3, -6.6, .045, 6, .1, 0x572f44);
    box(x, .43, -6.46, .38, .86, .44, 0x242439);
    for (const side of [-1, 1]) box(x + side * .85, 4.42, -6.4, .09, 2.6, .11, 0x252437, -side * .71);
    box(x, 5.42, -1, .27, .36, 14, 0x171c30);
    box(x, 5.2, -2, .055, .05, 4, 0xffcc94);
    box(x, .45, -3.2, .055, .9, .055, 0x272537);
    for (let j = 0; j < 5; j++) box(x + j * .62, .043, -3.2, .48, .07, .09, 0xffbe6c);
  }
  for (const y of [1, 3.3, 4.97, 5.15]) box(0, y, -6.5, 68, .08, .12, 0x312036);
  for (const y of [.34, .6, .9]) box(0, y, -3.2, 60, .035, .06, 0x342339);
  box(0, .927, -3.2, 60, .013, .062, 0xffc580);
  box(0, 5.87, 0, 60, .36, 18, 0x161c32);
  box(0, -.085, 0, 70, .15, 14, 0x30334d);
  for (let i = -13; i <= 13; i++) {
    box(i * 1.6, -.006, 0, .014, .002, 14, 0x141b31);
    box(i * 1.6 + .012, -.006, 0, .008, .002, 14, 0x896170);
    box(i * .72, -.003, -2.2, .37, .003, .052, 0xffb366);
  }
  for (let i = -5; i <= 5; i++) box(0, -.006, i * 1.4, 60, .002, .014, 0x161d31);
  for (const z of [-2.36, 1.64]) box(0, -.003, z, 60, .002, .02, 0xe28e64);
  scene.add(new THREE.Mesh(mergeGeometries(pieces), new THREE.MeshBasicMaterial({ vertexColors: true })));
  for (const part of pieces) part.dispose();
  const shadows = rigs.map(() => {
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 32),
      new THREE.MeshBasicMaterial({ color: 0x101323, transparent: true, opacity: .77, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    scene.add(shadow);
    return shadow;
  });
  const dust = new THREE.BufferGeometry();
  const coords = new Float32Array(240 * 3);
  for (let i = 0; i < coords.length; i++) coords[i] = (random(i * 7) - .5) * [18, 7, 5][i % 3];
  dust.setAttribute('position', new THREE.BufferAttribute(coords, 3));
  const motes = new THREE.Points(dust, new THREE.PointsMaterial({ color: 0xffda91, size: .014, transparent: true, opacity: .7 }));
  scene.add(motes);
  return (frame: number) => {
    motes.position.set(Math.sin(frame * .006) * 2, .6 + .4 * Math.cos(frame * .012), -.9);
    rigs.forEach((rig, i) => {
      const pos = rig.root.position;
      shadows[i].position.set(pos.x - .16, .002, pos.z + .12);
      shadows[i].scale.set(.71, .19, 1);
      shadows[i].material.opacity = .72 / (1 + Math.max(pos.y, 0) * 4);
    });
  };
}
