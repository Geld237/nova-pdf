import { useEffect, useRef } from 'react';
import type { Definition } from '../insights';

const KIND: Record<Definition['kind'], string> = {
  définition: 'Défini dans le document',
  sigle: 'Sigle',
  référence: 'Référence citée',
  occurrence: 'Première mention',
};

/** Bulle de définition : sens d'un mot, d'un sigle ou d'une référence, tiré du document lui-même. */
export function DefinePopover({ x, y, term, def, goTo, explain, onClose }: {
  x: number;
  y: number;
  term: string;
  def: Definition | null;
  goTo: (p: number) => void;
  explain: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => window.addEventListener('pointerdown', down), 0);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const left = Math.min(Math.max(8, x - 160), window.innerWidth - 336);
  const top = y + 220 > window.innerHeight ? Math.max(8, y - 230) : y + 14;
  return (
    <div ref={ref} className="define-pop" style={{ left, top }} role="dialog" aria-label={`Définition de ${term}`}>
      <div className="define-head">
        <strong>{def?.term ?? term}</strong>
        {def && <small className="muted">{KIND[def.kind]}</small>}
      </div>
      {def ? (
        <>
          <p>{def.text}</p>
          <div className="row">
            <button className="link" onClick={() => { goTo(def.page); onClose(); }}>Aller à la page {def.page + 1}</button>
            <button className="link" onClick={() => { explain(); onClose(); }}>Expliquer avec l'IA</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">Ce document ne définit pas ce terme.</p>
          <button className="link" onClick={() => { explain(); onClose(); }}>Demander à l'IA</button>
        </>
      )}
    </div>
  );
}
