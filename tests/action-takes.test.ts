import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActionSequence, extendActionSequence, ACTION_CUTS } from '../shared/stage-action.ts';
import { matchTake, selectedTakes, shotRange, shotSource, VACE_MODELS } from '../shared/action-takes.ts';

const seq = extendActionSequence(createActionSequence([
  { id: 'a', label: 'A', color: '#fff', position: [0,0,0] },
  { id: 'b', label: 'B', color: '#888', position: [0,0,0] },
]));
const revisions = ACTION_CUTS.map((_, i) => shotSource(seq, i));
const jobs = revisions.map((revision, index) => ({
  revision, cut: shotRange(index).cut, packageSha256: 'digest-' + index, runId: 'job-' + index,
  seed: 42, assetId: 'asset-' + index, sha256: 'a'.repeat(64), selected: true,
}));

test('C03 결과는 등록한 실행 한 번만 회수하며 다른 컷이나 변경된 입력을 거부한다', () => {
  const pending = { ...jobs[2], assetId: undefined };
  const meta = { runId: pending.runId, seed: pending.seed, packageSha256: pending.packageSha256,
    sha256: pending.sha256, seconds: 12, ...shotRange(2), version: 1, workflow: 'wan-vace-1',
    model: 'wan2.1_vace_1.3B_fp16.safetensors', fps: 24, control: 'depth', steps: 12 };
  assert.equal(matchTake([pending], meta, 2, revisions[2]).control, 'depth');
  const large = { ...pending, model: VACE_MODELS[1] };
  const largeMeta = { ...meta, model: VACE_MODELS[1] };
  assert.equal(matchTake([large], largeMeta, 2, revisions[2]).model, VACE_MODELS[1]);
  assert.throws(() => matchTake([large], meta, 2, revisions[2]));
  assert.throws(() => matchTake([pending], largeMeta, 2, revisions[2]));
  const result = matchTake([pending], { ...meta, sha256: 'b'.repeat(64) }, 2, revisions[2]);
  assert.equal(result.sha256, 'b'.repeat(64));
  assert.throws(() => matchTake([pending], { ...meta, sha256: '' }, 2, revisions[2]));
  assert.throws(() => matchTake([pending], { ...meta, seconds: undefined }, 2, revisions[2]));
  assert.throws(() => matchTake(jobs, meta, 2, revisions[2]));
  for (const patch of [{ cut: 'C02' }, { frames: 49 }, { seed: 3 }, { fps: 25 }, { runId: 'other' }, { packageSha256: 'other' }]) {
    assert.throws(() => matchTake([pending], { ...meta, ...patch }, 2, revisions[2]));
  }
  assert.throws(() => matchTake([pending], meta, 2, 'changed'));
});

test('C09 변경 시 그 컷만 이전 선택이 무효화되고 합성은 보류된다', () => {
  assert.equal(Object.keys(selectedTakes(seq, jobs, revisions)).length, 20);
  assert.equal(selectedTakes(seq, jobs, revisions).C03.sha256, jobs[2].sha256);
  const copy = structuredClone(seq);
  copy.keys.find(k => k.frame === ACTION_CUTS[8])!.actors[0].position[0] += 0.25;
  const changed = ACTION_CUTS.map((_, i) => shotSource(copy, i));
  assert.equal(changed.filter((r, i) => r !== revisions[i]).length, 1);
  assert.throws(() => selectedTakes(copy, jobs, changed), /C09/);
  assert.throws(() => selectedTakes(seq, [...jobs, jobs[1]], revisions), /C02/);
  assert.throws(() => selectedTakes(seq, jobs.slice(1), revisions), /C01/);
});
