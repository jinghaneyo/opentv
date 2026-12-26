import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { ModelModality, StageActionSequence } from '@shared/types';
import { ACTION_CUTS, actionCutIndex, actionFrameCount } from '@shared/stage-action';
import { actionBinding, localDefault, type ActionBinding, type ActionProductionSettings } from '@shared/action-production';
import { actionWorkflow } from '@shared/action-workflow';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { ActionRequestError, requestAction } from '@/api/action-local';
import { isApiMounted } from '@/api/transport';
import { api } from '@/api/client';
import { ActionTakes } from './ActionTakes';
import './actionProduction.css';

type Props = {
  nodeId: string; frame: number; sequence: StageActionSequence;
  capture: () => string; onPause: () => void;
};

export function ActionProduction(props: Props) {
  const t = useI18n().stageActors.production;
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" data-testid="action-model" onClick={() => { props.onPause(); setOpen(true); }}>{t.title}</Button>
    {open && <ProductionDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function ProductionDialog({ frame, nodeId, sequence, capture, close }: Props & { close: () => void }) {
  const t = useI18n().stageActors.production;
  const models = useAppStore(s => s.models);
  const project = useAppStore(s => s.activeProjectId);
  const saved = useAppStore(s => s.getActiveCanvas()?.nodes.find(n => n.id === nodeId)?.data.actionProduction);
  const [settings, setSettings] = useState<ActionProductionSettings>(saved ?? { policy: 'local' });
  const [kind, setKind] = useState<ModelModality>('video');
  const [prompt, setPrompt] = useState('');
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<string | File>();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    dialog.current?.showModal();
    return () => job.current?.abort();
  }, []);
  useEffect(() => {
    const src = result instanceof File ? URL.createObjectURL(result) : '';
    setUrl(src);
    return () => { if (src) URL.revokeObjectURL(src); };
  }, [result]);
  const index = actionCutIndex(frame);
  const cut = 'C' + String(index + 1).padStart(2, '0');
  const frames = (ACTION_CUTS[index + 1] ?? actionFrameCount(sequence)) - ACTION_CUTS[index];
  const override = settings.cuts?.[cut]?.[kind] !== undefined;
  const { binding, allowed } = actionBinding(settings, kind, cut);
  const local = binding.target === 'local';
  const visual = kind === 'image' || kind === 'video';
  const modes = { video: ['text-to-video', 'image-to-video', 'first-last-frame', 'reference-to-video'],
    image: ['text-to-image', 'image-to-image'], audio: ['text-to-speech'], text: [] }[kind];
  const choices = models.filter(m => m.modality === kind && m.available !== false &&
    m.providerKind !== 'local-video' && m.providerKind !== 'local-agent' &&
    (!m.supportedModes?.length || !modes.length || modes.some(mode => m.supportedModes?.includes(mode))));
  const selected = choices.find(m => m.id === binding.model && m.providerId === binding.provider);
  const mode = modes.find(value => selected?.supportedModes?.includes(value)) ?? modes[0];

  function update(next: ActionBinding | undefined, perCut = override) {
    setMessage('');
    setSettings(perCut ? { ...settings, cuts: { ...settings.cuts, [cut]: { ...settings.cuts?.[cut], [kind]: next } } }
      : { ...settings, stages: { ...settings.stages, [kind]: next } });
  }
  function patch(change: Partial<ActionBinding>) { update({ ...binding, ...change }); }
  function save() {
    useAppStore.getState().updateNode(nodeId, { actionProduction: settings });
    setMessage(t.saved);
  }
  async function run() {
    if (!allowed || !prompt.trim() || busy) return;
    save();
    if (!local) {
      if (!selected) return;
      const node = useAppStore.getState().addNode(kind === 'text' ? 'script' : kind, { data: {
        label: cut + ' · ' + selected.displayName, prompt, providerId: selected.providerId, model: selected.id,
        ...(mode && { mode }), ...(kind === 'audio' && { dialogueText: prompt }),
      } });
      setMessage(node ? t.ready : t.error);
      return;
    }
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setMessage(t.busy);
    try {
      const data = await requestAction({
        kind, model: binding.model, port: binding.port, prompt,
        ...(kind === 'audio' && { voice: binding.voice }),
        ...(visual && { seed: binding.seed, workflow: actionWorkflow(kind, frames, binding.encoder ?? '') }),
        ...(kind === 'video' && { image: capture() }),
      }, controller.signal);
      controller.signal.throwIfAborted();
      setResult(typeof data === 'string' ? data : new File([data], cut + '-' + Date.now() + '.' + data.type.split('/')[1], { type: data.type }));
      setMessage('');
    } catch (error) {
      const code = error instanceof ActionRequestError && /^[a-z_]+$/.test(error.code) ? error.code : '';
      setMessage(controller.signal.aborted ? '' : t.error + ' ' + code);
    } finally {
      job.current = null;
      setBusy(false);
    }
  }
  async function storeResult(file: File) {
    if (!project || busy) return;
    setBusy(true);
    try {
      await api.uploadAsset(project, file, { category: file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'audio' });
      await useAppStore.getState().refreshProjectAssets(project);
      setMessage(t.saved);
    } catch { setMessage(t.error); } finally { setBusy(false); }
  }
  const unavailable = local ? isApiMounted() || !binding.model.trim() || !binding.port : !selected;
  return <dialog ref={dialog} className="otv-production" aria-label={t.title} onKeyDown={e => e.stopPropagation()} onCancel={close}>
    <div className="otv-action-bar"><strong>{cut} · F{frame} · {frames}f / 24 fps</strong>
      <Button size="sm" onClick={close}>{t.close}</Button></div>
    <fieldset disabled={busy}>
      <label>{t.policy}<select value={settings.policy} onChange={e => {
        setSettings({ ...settings, policy: e.target.value as ActionProductionSettings['policy'] });
        setMessage('');
      }}>{(['local', 'paid', 'mixed'] as const).map(p => <option key={p} value={p}>{t[p]}</option>)}</select></label>
      <label>{t.kind}<select value={kind} onChange={e => { setKind(e.target.value as ModelModality); setMessage(''); }}>
        {(['text','image','video','audio'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
      </select></label>
      <div><label style={{ display: 'inline' }}><input type="checkbox" checked={override}
        onChange={e => update(e.target.checked ? binding : undefined, true)} /> {t.override}</label></div>
      <div className="otv-action-bar">{(['local','paid'] as const).map(target =>
        <Button key={target} size="sm" variant={binding.target === target ? 'primary' : 'secondary'}
          disabled={settings.policy !== 'mixed' && settings.policy !== target}
          onClick={() => { if (!allowed || target !== binding.target) update(target === 'local' ? localDefault(kind) : { target, model: '', port: 0 }); }}>
          {t[target]}</Button>)}</div>
      {!allowed ? <p>{t.blocked}</p> : local ? <>
        <label>{kind === 'text' ? 'Ollama' : visual ? 'ComfyUI' : 'OpenAI TTS API'} · 127.0.0.1 · {t.port}
          <input type="number" min="1" max="65535" value={binding.port || ''} onChange={e => patch({ port: Number(e.target.value) })} /></label>
        <label>{t.model}<input value={binding.model} onChange={e => patch({ model: e.target.value })}/></label>
        {visual && <label>Seed<input type="number" min="0" value={binding.seed ?? 42} onChange={e => patch({ seed: Number(e.target.value) })}/></label>}
        {kind === 'video' && <><label>{t.encoder}<input value={binding.encoder ?? ''} onChange={e => patch({ encoder: e.target.value })}/></label>
          <span>{t.frame} · 832×480 · {Math.ceil((frames - 1) / 8) * 8 + 1}f</span></>}
        {kind === 'image' && <span>SD 1.5 · 768×448</span>}
        {kind === 'audio' && <label>{t.voice}<input value={binding.voice ?? ''} onChange={e => patch({ voice: e.target.value })}/></label>}
        {isApiMounted() && <p>{t.standalone}</p>}
      </> : <>
        <label>{t.model}<select value={selected ? choices.indexOf(selected) : -1} onChange={e => {
          const choice = choices[Number(e.target.value)];
          patch({ model: choice.id, provider: choice.providerId });
        }}>
          <option disabled value={-1}>{t.missing} {binding.model}</option>
          {choices.map((m,i) => <option key={i} value={i}>{m.providerId} · {m.displayName} · {m.costTier}</option>)}
        </select></label>
        <span>{mode} · {t.notice}</span>
      </>}
      <label>{t.prompt}<textarea rows={3} value={prompt} onChange={e => setPrompt(e.target.value)}/></label>
      <div className="otv-action-bar"><Button size="sm" variant="secondary" onClick={save}>{t.save}</Button>
        <Button size="sm" data-testid="action-run" disabled={!allowed || unavailable || !prompt.trim()} onClick={() => void run()}>
          {local ? t.run : t.prepare}</Button></div>
    </fieldset>
    {kind === 'video' && allowed && local && !isApiMounted() &&
      <ActionTakes nodeId={nodeId} frame={frame} sequence={sequence} prompt={prompt} seed={binding.seed ?? 42} />}
    <p role="status">{message}</p>
    {busy && job.current && <Button size="sm" onClick={() => job.current?.abort()}>{t.cancel}</Button>}
    {typeof result === 'string' && <textarea aria-label={t.text} rows={6} readOnly value={result}/>}
    {result instanceof File && url && <>
      {result.type.startsWith('image/') ? <img src={url} alt={cut}/> :
        result.type.startsWith('video/') ? <video controls src={url}/> : <audio controls src={url}/>}
      <div className="otv-action-bar"><a href={url} download={result.name}>{t.download}</a>
        <Button size="sm" disabled={busy} onClick={() => void storeResult(result)}>{t.asset}</Button></div>
    </>}
  </dialog>;
}
