import { useState } from 'react';
import { AUTHOR, CHANGELOG, markSeen, pendingNotes, seasonGreeting, type ReleaseNote } from '../whatsnew';
import { APP_VERSION } from '../update';

/** Fenêtre « Quoi de neuf » : une seule fois après une mise à jour. */
export function WhatsNew({ force, onClose }: { force?: boolean; onClose?: () => void }) {
  const [list] = useState<ReleaseNote[] | null>(() => (force ? CHANGELOG.slice(0, 1) : pendingNotes()));
  const [open, setOpen] = useState(true);
  if (!open || !list?.length) return null;
  const greet = seasonGreeting();
  const close = () => {
    markSeen();
    setOpen(false);
    onClose?.();
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal whatsnew" role="dialog" aria-labelledby="wn-title">
        <h2 id="wn-title">Nova PDF est à jour : version {APP_VERSION}</h2>
        {greet && <p className="wn-greet">{greet}</p>}
        {list.map((n) => (
          <section key={n.version}>
            <h3>
              Nouveautés de la version {n.version} <small className="muted">— {n.date}</small>
            </h3>
            <ul>
              {n.items.map((it, i) => (
                <li key={i}>{it}</li>
              ))}
            </ul>
          </section>
        ))}
        <p className="wn-sign">Mise à jour faite par {AUTHOR}.</p>
        <button className="primary" onClick={close} autoFocus>
          C'est parti !
        </button>
      </div>
    </div>
  );
}
