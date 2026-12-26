import { useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Slider } from 'open-design-ui/slider';
import RiFilmLine from 'open-design-ui/icons/film-line';
import type { StageActionKey, StageActionSequence, Stage3DState, Stage3DPoseJoints } from '@shared/types';
import { ACTION_CUTS, actionCutIndex, actionFrameCount, createActionSequence, extendActionSequence, isActionSequence, poseAction, sampleAction } from '@shared/stage-action';
import { useI18n } from '@/store/useI18n';
import { actionPreview, exportAction, fps } from './actionPreview';
import { ActionProduction } from './ActionProduction';
import './actionEditor.css';

export function ActionEntry({ stage, disabled, onOpen, onError }: {
  stage: Stage3DState;
  disabled: boolean;
  onOpen: (sequence?: StageActionSequence) => void;
  onError: (message: string) => void;
}) {
  const copy = useI18n().stageActors;
  return (
    <div className="otv-action-entry">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="d3d-action"
        disabled={disabled}
        title={stage.actionSequence ? copy.actionOpen : copy.actionCreate}
        onClick={() => {
          if (stage.actionSequence !== undefined) {
            if (!isActionSequence(stage.actionSequence)) return onError(copy.actionInvalid);
          } else {
            if (stage.actors.length < 2 || stage.actors[0].id === stage.actors[1].id) {
              return onError(copy.actionMissing);
            }
            return onOpen(createActionSequence(stage.actors));
          }
          onOpen();
        }}
      >
        <RiFilmLine size={14} aria-hidden="true" />
        {isActionSequence(stage.actionSequence) && actionFrameCount(stage.actionSequence) > 240 ? copy.actionTitle60 : copy.actionTitle}
      </Button>
    </div>
  );
}

type Props = {
  nodeId: string;
  sequence: StageActionSequence;
  onCommit: (sequence: StageActionSequence) => void;
  onClose: () => void;
  joints: { key: keyof Stage3DPoseJoints; minDeg: number; maxDeg: number }[];
};

const degrees = 180 / Math.PI;

function withKey(sequence: StageActionSequence, key: StageActionKey): StageActionSequence {
  const keys = sequence.keys.filter(k => k.frame !== key.frame);
  return { ...sequence, keys: [...keys, key].sort((a, b) => a.frame - b.frame) };
}

export function ActionEditor({ sequence, nodeId, onCommit, onClose, joints }: Props) {
  const t = useI18n().stageActors;
  const frameCount = actionFrameCount(sequence);
  const cuts = ACTION_CUTS.filter(n => n < frameCount);
  const labels = [t.actionShot1, t.actionShot2, t.actionShot3, t.actionShot4, ...t.actionExtraShots];
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [cel, setCel] = useState(false);
  const [loop, setLoop] = useState(false);
  const [target, setTarget] = useState(0);
  const [draft, setDraft] = useState<StageActionKey>();
  const [progress, setProgress] = useState<number>();
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cutList = useRef<HTMLDivElement>(null);
  const preview = useRef<ReturnType<typeof actionPreview> | null>(null);
  const job = useRef<AbortController | null>(null);
  const first = useRef(sequence.keys[0]);
  const pose = draft?.frame === frame ? draft : sampleAction(sequence, frame);
  const shot = actionCutIndex(frame);
  const keyed = sequence.keys.some(k => k.frame === frame);
  const actor = pose.actors[target];
  const busy = progress !== undefined;

  useEffect(() => {
    const view = actionPreview(canvas.current!, first.current, cel);
    preview.current = view;
    return () => view.dispose();
  }, [cel]);
  useEffect(() => {
    // 조절 중인 값은 키로 저장했을 때와 같은 발 위치로 미리 보여 준다.
    preview.current?.draw(poseAction(draft?.frame === frame ? withKey(sequence, draft) : sequence, frame));
  }, [sequence, draft, frame, cel]);
  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    setFrame(current => Math.min(current, frameCount - 1));
    setDraft(undefined);
    setPlaying(false);
  }, [frameCount]);
  useEffect(() => {
    cutList.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [shot, frameCount]);

  const start = useRef(0);
  useEffect(() => {
    if (!playing) return;
    let id: number;
    const tick = (now: number) => {
      const elapsed = Math.max(0, Math.floor((now - start.current) * fps / 1000));
      if (elapsed >= frameCount && !loop) {
        setPlaying(false);
        setFrame(frameCount - 1);
        return;
      }
      setFrame(elapsed % frameCount);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, loop, frameCount]);

  function seek(next: number) {
    setDraft(undefined);
    setPlaying(false);
    setFrame(Math.max(0, Math.min(frameCount - 1, next)));
  }

  function commit(key?: StageActionKey) {
    setDraft(undefined);
    onCommit(key ? withKey(sequence, key) : { ...sequence, keys: sequence.keys.filter(k => k.frame !== frame) });
  }

  function field(label: string, value: number, min: number, max: number,
    change: (key: StageActionKey, value: number) => void, step = 1) {
    const edit = (v: number) => {
      const next = sampleAction(sequence, frame);
      change(next, v);
      return next;
    };
    return <div className="otv-action-field" key={label}>
      <span>{label}<output>{value.toFixed(step === 1 ? 0 : 2)}</output></span>
      <Slider label={label} min={min} max={max} step={step} value={value} disabled={playing || busy}
        onPreview={v => setDraft(edit(v))} onCommit={v => commit(edit(v))} />
    </div>;
  }

  async function save() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setFailed(false);
    setProgress(0);
    try {
      await exportAction(sequence, controller.signal, setProgress, cel);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      job.current = null;
      setProgress(undefined);
    }
  }

  return <div className="otv-action" data-testid="action-editor">
    <div className="otv-action-bar">
      <Button variant="secondary" size="sm" onClick={onClose}>{t.actionClose}</Button>
      <strong>{frameCount > 240 ? t.actionTitle60 : t.actionTitle}</strong>
      <span>{cel ? '1280 × 720' : '854 × 480'} · 24 fps</span>
      <Button size="sm" variant={cel ? 'primary' : 'secondary'} disabled={busy} aria-pressed={cel}
        data-testid="action-cel" onClick={() => setCel(!cel)}>{t.production.cel}</Button>
      {frameCount === 240 && <Button variant="secondary" size="sm" data-testid="action-extend" disabled={busy}
        onClick={() => {
          if (busy) return;
          setDraft(undefined);
          setPlaying(false);
          setFrame(240);
          onCommit(extendActionSequence(sequence));
        }}>{t.actionExtend}</Button>}
      {!busy && <ActionProduction frame={frame} sequence={sequence} nodeId={nodeId}
        capture={() => canvas.current!.toDataURL('image/png')} onPause={() => seek(frame)} />}
      {failed && <span role="alert">{t.actionError}</span>}
      {busy ? <>
        <span>{t.actionBusy} {progress}/{frameCount}</span>
        <Button size="sm" onClick={() => job.current?.abort()}>{t.actionCancel}</Button>
      </> : <Button size="sm" data-testid="action-export" onClick={() => { seek(frame); void save(); }}>
        {cel ? t.actionExport.replace('480p', '720p') : t.actionExport}</Button>}
    </div>
    <div className="otv-action-body">
      <div className="otv-action-screen">
        <canvas ref={canvas} aria-label={t.actionPreview} />
      </div>
      <aside className="otv-action-panel">
        <div className="otv-action-bar" role="group" aria-label={t.actionSelect}>
          {[...pose.actors.map(a => a.label), t.actionCamera].map((label, i) =>
            <Button key={i} size="xs" variant={target === i ? 'secondary' : 'plain'}
              aria-pressed={target === i} onClick={() => { setDraft(undefined); setTarget(i); }}>{label}</Button>)}
        </div>
        <p>{t.actionHint}</p>
        <fieldset disabled={playing || busy} key={target}>
          {['X', 'Y', 'Z'].map((axis, i) => field(t.actionJoints.position + ' ' + axis,
            (actor ?? pose.camera).position[i], -10, 10,
            (key, v) => { (key.actors[target] ?? key.camera).position[i] = v; }, 0.01))}
          {actor ? <>
            {field(t.actionJoints.yaw, (actor.rotationY ?? 0) * degrees, -180, 180, (key, v) => {
              key.actors[target].rotationY = v / degrees;
              key.actors[target].rotation = [0, v / degrees, 0];
            })}
            {joints.map(j => field(t.actionJoints[j.key], (actor.poseJoints?.[j.key] ?? 0) * degrees,
              j.minDeg, j.maxDeg, (key, v) => { key.actors[target].poseJoints![j.key] = v / degrees; }))}
          </> : <>
            {['X', 'Y', 'Z'].map((axis, i) => field(t.actionJoints.aim + ' ' + axis,
              pose.camera.target[i], -10, 10, (key, v) => { key.camera.target[i] = v; }, 0.01))}
            {field(t.actionJoints.fov, pose.camera.fov ?? 45, 10, 100, (key, v) => { key.camera.fov = v; })}
          </>}
        </fieldset>
      </aside>
    </div>
    <div className="otv-action-transport">
      <div className="otv-action-bar">
        <Button size="sm" variant="secondary" onClick={() => seek(frame - 1)} disabled={!frame} aria-label={t.actionPrev}>−1</Button>
        <Button size="sm" data-testid="action-play" onClick={() => {
          start.current = performance.now() - (frame === frameCount - 1 ? 0 : frame * 1000 / fps);
          setPlaying(!playing);
        }}>{playing ? t.actionPause : t.actionPlay}</Button>
        <Button size="sm" variant="secondary" onClick={() => seek(frame + 1)} disabled={frame === frameCount - 1} aria-label={t.actionNext}>+1</Button>
        <Button variant="plain" size="sm" aria-pressed={loop} onClick={() => {
          if (playing) start.current = performance.now() - frame * 1000 / fps;
          setLoop(!loop);
        }}>{t.actionLoop}</Button>
        <output data-testid="action-clock">F{String(frame).padStart(3, '0')} / {frameCount - 1} · {(frame / fps).toFixed(2)}s</output>
        <Button variant="secondary" size="sm" onClick={() => seek(144)}>{t.actionContact} · F144</Button>
        <Button variant="secondary" size="sm" data-testid="action-key" disabled={busy || playing || cuts.includes(frame)}
          onClick={() => commit(keyed ? undefined : pose)}>{keyed ? t.actionDeleteKey : t.actionAddKey}</Button>
      </div>
      <div className={`otv-action-cuts${cuts.length > 4 ? ' otv-action-cuts-extended' : ''}`} ref={cutList}>
        {cuts.map((n, i) => <Button key={n} variant="plain" size="sm" aria-pressed={i === shot}
          onClick={() => seek(n)}>C{String(i + 1).padStart(2, '0')} · {labels[i]}</Button>)}
      </div>
      <div className="otv-action-keys" aria-hidden="true">
        {sequence.keys.map(key => <i key={key.frame} style={{ left: key.frame / (frameCount - 1) * 100 + '%' }} />)}
      </div>
      <Slider label={t.actionFrame} min={0} max={frameCount - 1} step={1} value={frame} onPreview={seek} onCommit={seek} />
    </div>
  </div>;
}
