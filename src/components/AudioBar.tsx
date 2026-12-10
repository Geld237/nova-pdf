import { useEffect, useState } from 'react';
import { audioStamp, deleteRecording, fmtMs, listRecordings, nowPlaying, onRecording, pausePlayback, playAt, recordingBlob, recordingState, startRecording, stopRecording, type Recording } from '../audioNotes';
import type { Annotation } from '../types';

export { audioStamp };

/** Bouton d'enregistrement dans la barre d'état (minuteur, arrêt, lecture en cours). */
export function AudioChip({ fp, docName, notify }: { fp: string; docName: string; notify: (m: string) => void }) {
  const [, force] = useState(0);
  useEffect(() => {
    const off = onRecording(() => force((n) => n + 1));
    const t = setInterval(() => (recordingState() || nowPlaying()) && force((n) => n + 1), 500);
    return () => {
      off();
      clearInterval(t);
    };
  }, []);
  const st = recordingState();
  const pl = nowPlaying();
  return (
    <span className="sb-item audio-chip">
      {st ? (
        <button className="rec on" title="Arrêter l'enregistrement" onClick={async () => { const r = await stopRecording(); if (r) notify(`Enregistrement gardé (${fmtMs(r.duration)}). Clic droit sur une annotation → Écouter.`); }}>
          ● {fmtMs(st.elapsed)} ⏹
        </button>
      ) : (
        <button className="rec" title="Enregistrer l'audio (cours, réunion) : les annotations posées pendant l'enregistrement y seront reliées" onClick={() => startRecording(fp, docName).then(() => notify('Enregistrement en cours : vos annotations sont reliées à l’audio.')).catch((e) => notify((e as Error).message))}>
          🎙
        </button>
      )}
      {pl && <button className="rec" title="Pause" onClick={pausePlayback}>⏸ {fmtMs(pl.t * 1000)}</button>}
    </span>
  );
}

/** Liste des enregistrements du document, avec les annotations reliées (Notes). */
export function RecordingsList({ fp, annotations, goTo }: { fp: string; annotations: Annotation[]; goTo: (p: number) => void }) {
  const [list, setList] = useState<Recording[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const load = () => listRecordings(fp).then(setList);
    load();
    return onRecording(load);
  }, [fp]);
  if (!list.length) return null;
  return (
    <details className="recordings" open>
      <summary>🎙 Enregistrements ({list.length})</summary>
      {list.map((r) => {
        const marks = annotations.filter((a) => a.audio?.rec === r.id).sort((a, b) => a.audio!.t - b.audio!.t);
        return (
          <div key={r.id} className="recording">
            <div className="row">
              <b>{r.name}</b>
              <small className="muted">{fmtMs(r.duration)}</small>
              <button className="link" onClick={async () => { if (!urls[r.id]) { const b = await recordingBlob(r.id); if (b) setUrls({ ...urls, [r.id]: URL.createObjectURL(b) }); } }}>Lecteur</button>
              <button className="link danger" onClick={() => deleteRecording(fp, r.id)}>Supprimer</button>
            </div>
            {urls[r.id] && <audio controls src={urls[r.id]} />}
            {marks.length > 0 && (
              <ul className="audio-marks">
                {marks.map((a) => (
                  <li key={a.id}>
                    <button className="link" onClick={() => { goTo(a.page); playAt(r.id, a.audio!.t); }}>▶ {fmtMs(a.audio!.t)}</button>
                    <span>p. {a.page + 1} · {a.text?.slice(0, 60) || a.kind}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </details>
  );
}
