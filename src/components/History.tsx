import { useEffect, useState } from 'react';
import type { Annotation } from '../types';

/* Fil d'historique : chaque état du document (contenu + annotations) est gardé en mémoire pendant la session ;
   on peut revenir à n'importe lequel, comme une « machine à remonter le temps » du PDF. */

export interface HistEntry {
  t: number;
  label: string;
  bytes: Uint8Array;
  annotations: Annotation[];
}

const store = new Map<string, HistEntry[]>();
const listeners = new Set<() => void>();
let pendingLabel = '';
/** Libellé de la prochaine modification du document (ex. « Pages réorganisées »). */
export const labelNext = (l: string) => (pendingLabel = l);

const KIND: Record<string, string> = {
  highlight: 'surlignage', underline: 'soulignement', strike: 'barré', ink: 'dessin', rect: 'rectangle', ellipse: 'ellipse', arrow: 'flèche',
  text: 'texte', note: 'note', image: 'image', redact: 'caviardage', whiteout: 'correcteur', measure: 'mesure', field: 'champ', textedit: 'texte modifié',
};

export function recordHistory(docId: string, bytes: Uint8Array, annotations: Annotation[]) {
  const list = store.get(docId) ?? [];
  const last = list[list.length - 1];
  if (last && last.bytes === bytes && last.annotations === annotations) return;
  let label = 'Ouverture du document';
  if (last) {
    if (last.bytes !== bytes) label = pendingLabel || 'Document modifié';
    else {
      const added = annotations.filter((a) => !last.annotations.some((b) => b.id === a.id));
      const removed = last.annotations.filter((a) => !annotations.some((b) => b.id === a.id));
      label = added.length && !removed.length ? `Ajout : ${added.map((a) => KIND[a.kind] ?? a.kind).slice(0, 3).join(', ')}${added.length > 3 ? '…' : ''} (p. ${added[0].page + 1})`
        : removed.length && !added.length ? `Suppression : ${removed.map((a) => KIND[a.kind] ?? a.kind).slice(0, 3).join(', ')}`
        : 'Annotation modifiée';
    }
  }
  pendingLabel = '';
  // des modifications rapprochées d'une même annotation sont regroupées
  if (last && label === 'Annotation modifiée' && list.length > 1 && list[list.length - 1].label === label && Date.now() - last.t < 4000) list.pop();
  list.push({ t: Date.now(), label, bytes, annotations });
  if (list.length > 200) list.splice(1, list.length - 200);
  store.set(docId, list);
  listeners.forEach((l) => l());
}

export function HistoryPanel({ docId, onRestore, onClose }: { docId: string; onRestore: (e: HistEntry) => void; onClose: () => void }) {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const list = [...(store.get(docId) ?? [])].reverse();
  return (
    <div className="modal-backdrop dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal history-panel" role="dialog" aria-label="Historique du document">
        <header className="row">
          <h3>Historique du document</h3>
          <span style={{ flex: 1 }} />
          <button className="icon" onClick={onClose} title="Fermer">✕</button>
        </header>
        <p className="muted">Tous les états depuis l'ouverture. Revenir à un état garde l'historique : vous pouvez revenir en avant ensuite.</p>
        <ol className="history-list">
          {list.map((e, i) => (
            <li key={e.t + ':' + i} className={i === 0 ? 'current' : ''}>
              <span className="h-dot" />
              <div className="h-body">
                <b>{e.label}</b>
                <small className="muted">{new Date(e.t).toLocaleTimeString('fr-FR')} · {e.annotations.length} annotation(s)</small>
              </div>
              {i === 0 ? <small className="muted">état actuel</small> : <button onClick={() => onRestore(e)}>Revenir ici</button>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
