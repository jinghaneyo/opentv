import * as THREE from 'three';
import type { MannequinRig } from './mannequin';

export function actionImpact(scene: THREE.Scene, rigs: MannequinRig[], camera: THREE.PerspectiveCamera) {
  const burst = new THREE.Group();
  scene.add(burst);
  const spikes = Array.from({ length: 32 }, (_, i) => {
    const spike = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 3),
      new THREE.MeshBasicMaterial({ color: i % 3 === 0 ? 0xff8d35 : 0xfff2ac }));
    burst.add(spike);
    return spike;
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(.965, 1, 44),
    new THREE.MeshBasicMaterial({ color: 0xfff3cb, transparent: true, side: THREE.DoubleSide }));
  burst.add(ring);
  const key = new THREE.PointLight(0xffbe6b, 0, 3);
  burst.add(key);
  const target = new THREE.Vector3();
  const hand = new THREE.Vector3(.008, -.28, 0);
  return (frame: number) => {
    const hit = [144, 336, 365, 394, 893, 1136, 1200].find(n => frame >= n && frame < n + 10);
    burst.visible = hit !== undefined;
    if (!hit) return;
    const t = (frame - hit) / 10;
    const big = hit >= 893;
    const size = big ? 2.3 : 1;
    const a = rigs[0], b = rigs[1];
    (hit === 365 ? a.rightElbowPivot : a.leftElbowPivot).localToWorld(burst.position.copy(hand));
    (hit === 365 ? b.leftElbowPivot : b.rightElbowPivot).localToWorld(target.copy(hand));
    burst.position.lerp(target, .5);
    burst.position.z += .25;
    burst.quaternion.copy(camera.quaternion);
    key.intensity = 3.5 * size * (1 - t) ** 4;
    ring.scale.setScalar(size * (.045 + t * .69));
    ring.material.opacity = (1 - t) ** 3;
    spikes.forEach((spike, i) => {
      const theta = i * 2.4;
      const r = size * (.1 + Math.pow(t, .65) * (.37 + .75 * (i % 7) / 6));
      spike.position.set(Math.sin(theta) * r, Math.cos(theta) * r - t * t * .32, 0);
      spike.rotation.z = -theta;
      spike.scale.set(.016 * (1 - t), size * (.05 + i % 5 * .05) * (1 - t), .008);
    });
    camera.position.y += Math.sin(t * 25) * .037 * size * (1 - t);
    camera.rotation.z += Math.cos(t * 17) * .017 * size * (1 - t);
  };
}
