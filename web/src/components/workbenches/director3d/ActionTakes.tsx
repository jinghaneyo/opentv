import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { ACTION_CUTS, actionCutIndex } from '@shared/stage-action';
import { matchTake, selectedTakes, shotRange, shotSource, VACE_MODELS, type ActionTake } from '@shared/action-takes';
import type { StageActionSequence } from '@shared/types';
import { actionBundle, hash } from './actionBundle';

function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function verifyVideo(file: File, frames: number) {
  const { Input, MP4, BlobSource } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: [MP4] });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || (await input.getTracks()).length !== 1 || await video.getCodec() !== 'avc' ||
        await video.getDisplayWidth() !== 832 || await video.getDisplayHeight() !== 480 ||
        (await video.computePacketStats()).packetCount !== frames ||
        Math.abs(await video.computeDuration() - frames / 24) > 0.001) throw new Error('invalid_video');
  } finally { input.dispose(); }
}

export function ActionTakes({ nodeId, frame, sequence, prompt, seed }: {
  nodeId: string; frame: number; sequence: StageActionSequence; prompt: string; seed: number;
}) {
  const t = useI18n().stageActors.production;
  const project = useAppStore(s => s.activeProjectId);
  const assets = useAppStore(s => project ? s.projectAssets[project] : undefined);
  const jobs = useAppStore(s => s.getActiveCanvas()?.nodes.find(n => n.id === nodeId)?.data.actionTakes) ?? [];
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<typeof VACE_MODELS[number]>(VACE_MODELS[0]);
  const [reference, setReference] = useState<File>();
  const [revision, setRevision] = useState('');
  const controller = useRef<AbortController | null>(null);
  const index = actionCutIndex(frame);
  const { cut, frames } = shotRange(index);
  const digest = (i: number) => hash(new TextEncoder().encode(shotSource(sequence, i)).buffer);
  // 자동 저장 응답은 같은 내용의 새 객체로 캔버스를 바꾼다. 객체가 아니라 내용이 바뀐 경우만 변경으로 본다.
  const source = shotSource(sequence, index);
  useEffect(() => {
    let active = true;
    void hash(new TextEncoder().encode(source).buffer)
      .then(value => { if (active) setRevision(value); })
      .catch(() => { if (active) setMessage(t.invalid); });
    return () => { active = false; controller.current?.abort(); };
  }, [source, index, t.invalid]);

  function save(next: ActionTake[]) {
    const store = useAppStore.getState();
    const node = store.getActiveCanvas()?.nodes.find(n => n.id === nodeId);
    if (store.activeProjectId !== project || !node ||
        (node.data.actionTakes && JSON.stringify(node.data.actionTakes) !== JSON.stringify(jobs))) {
      throw new Error('stale_job');
    }
    store.updateNode(nodeId, { actionTakes: next });
  }
  async function task(fn: (signal: AbortSignal) => Promise<void>) {
    if (controller.current || !revision) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setMessage('');
    try { await fn(current.signal); }
    catch { setMessage(current.signal.aborted ? '' : t.invalid); }
    finally { controller.current = null; setBusy(false); }
  }
  async function prepare(signal: AbortSignal) {
    const result = await actionBundle(sequence, frame, prompt, seed, signal, n => setMessage(n + ' / ' + frames), model, reference);
    const packageSha256 = await hash(await result.blob.arrayBuffer());
    signal.throwIfAborted();
    save([...jobs, { runId: result.runId, packageSha256, cut, seed, revision, model }]);
    download(result.blob, result.name);
    setMessage(result.name);
  }
  async function receive(files: File[], signal: AbortSignal) {
    const json = files.find(f => f.name === 'take.json');
    const video = files.find(f => f.name === 'take.mp4');
    if (!project || files.length !== 2 || !json || !video || json.size > 8192 || video.size > 128 * 1024 ** 2) {
      throw new Error('invalid_files');
    }
    const meta = JSON.parse(await json.text());
    const take = matchTake(jobs, meta, index, revision);
    if (meta.sha256 !== await hash(await video.arrayBuffer())) throw new Error('invalid_content');
    await verifyVideo(video, frames);
    signal.throwIfAborted();
    const asset = await api.uploadAsset(project, new File([video], cut + '-' + take.runId + '.mp4', { type: 'video/mp4' }), { category: 'video' });
    save(jobs.map(j => j.runId === take.runId ? { ...take, assetId: asset.id } : j));
    await useAppStore.getState().refreshProjectAssets(project);
    setMessage(t.saved);
  }
  async function selection(signal: AbortSignal) {
    const revisions = await Promise.all(ACTION_CUTS.map((_, i) => digest(i)));
    signal.throwIfAborted();
    const chosen = selectedTakes(sequence, jobs.filter(j => assets?.some(a => a.id === j.assetId)), revisions);
    download(new Blob([JSON.stringify(chosen, null, 2)], { type: 'application/json' }), 'selection.json');
  }
  return <details>
    <summary>Wan VACE · {cut} · 832×480</summary>
    <p>{t.bundleHint}</p>
    <fieldset disabled={busy || !revision}>
      <label>{t.model}<select value={model} onChange={e => setModel(e.target.value as typeof model)}>
        {VACE_MODELS.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <label>{t.reference}<input type="file" accept="image/png,image/jpeg,image/webp"
        onChange={e => setReference(e.target.files?.[0])}/></label>
      <Button size="sm" data-testid="action-bundle" disabled={!prompt.trim() || prompt.length > 4000}
        onClick={() => void task(prepare)}>{t.bundle}</Button>
      <label>{t.receive}<input type="file" accept=".json,.mp4" multiple onChange={e => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length) void task(signal => receive(files, signal));
      }}/></label>
      {jobs.filter(job => job.cut === cut && job.assetId).map(job => {
        const asset = assets?.find(a => a.id === job.assetId);
        const current = job.revision === revision;
        return <div key={job.runId}>
          <p>{job.runId.slice(0, 8)} · {job.model ?? VACE_MODELS[0]} · {job.control} · {job.steps} steps · Seed {job.seed}</p>
          {project && asset && <video controls preload="metadata" src={api.getAssetFileUrl(project, asset)}/>}
          <Button size="sm" disabled={!current || !asset || job.selected} onClick={() => void task(async () => {
            save(jobs.map(item => item.cut === cut ? { ...item, selected: item === job } : item));
          })}>{!current || !asset ? t.stale : job.selected ? t.chosen : t.choose}</Button>
        </div>;
      })}
      <Button size="sm" onClick={() => void task(selection)}>{t.selection}</Button>
    </fieldset>
    {busy && <Button size="sm" onClick={() => controller.current?.abort()}>{t.cancel}</Button>}
    <output role="status">{message}</output>
  </details>;
}
