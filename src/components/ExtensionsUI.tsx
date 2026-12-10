import { useEffect, useState } from 'react';
import { clickInput } from '../platform';
import { addExtension, extensionError, extensionTools, listExtensions, onExtensions, removeExtension, toggleExtension, SAMPLE_EXTENSION, type StoredExtension } from '../extensions';
import { download } from '../pdf/tools';
import { ui } from '../dialogs';
import { Section } from './ToolSection';
import type { DocCtx } from './ToolsPanel';

export function useExtensionTools() {
  const [, force] = useState(0);
  useEffect(() => onExtensions(() => force((n) => n + 1)), []);
  return extensionTools();
}

/** Tuiles des outils ajoutés par les extensions. */
export function ExtensionTiles({ ctx }: { ctx: DocCtx }) {
  const tools = useExtensionTools();
  if (!tools.length) return null;
  return (
    <div className="tool-group">
      <h3 className="group">Extensions</h3>
      <div className="tool-grid">
        {tools.map((t) => (
          <button key={`${t.extension}:${t.id}`} className="tool-tile" title={t.description ?? t.label} onClick={async () => {
            try {
              await t.run({
                name: ctx.name, numPages: ctx.numPages, currentPage: ctx.currentPage, texts: ctx.texts,
                getBytes: ctx.getBytes, replace: ctx.replace, notify: ctx.notify, download,
              });
            } catch (e) {
              ctx.notify(`Extension « ${t.label} » : ${(e as Error).message}`);
            }
          }}>
            <span className="tile-ico" style={{ background: 'linear-gradient(160deg, #8e8e93, #48484a)' }}>🧩</span>
            <span className="tile-label">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Gestion des extensions installées. */
export function ExtensionsSection() {
  const [list, setList] = useState<StoredExtension[]>([]);
  useEffect(() => {
    const load = () => listExtensions().then(setList);
    load();
    return onExtensions(load);
  }, []);
  const install = () => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = '.js,text/javascript';
    i.onchange = async () => {
      const f = i.files?.[0];
      if (!f) return;
      const ok = await ui.confirm(`Installer « ${f.name} » ? Une extension a les mêmes droits que Nova PDF (elle peut lire vos documents ouverts). N'installez que des extensions de confiance.`, { ok: 'Installer' });
      if (ok) await addExtension(f.name, await f.text());
    };
    clickInput(i);
  };
  return (
    <Section id="extensions" title="Extensions">
      <p className="muted">Ajoutez vos propres outils avec un petit fichier JavaScript. Ils apparaissent dans la liste des outils, groupe « Extensions ».</p>
      <div className="row">
        <button className="primary" onClick={install}>Installer une extension (.js)…</button>
        <button onClick={() => download(new Blob([SAMPLE_EXTENSION], { type: 'text/javascript' }), 'exemple-extension-nova.js', 'text/javascript')}>Télécharger un exemple</button>
      </div>
      {list.length === 0 && <p className="muted">Aucune extension installée.</p>}
      {list.map((e) => (
        <div key={e.id} className="ext-row">
          <label className="check"><input type="checkbox" checked={e.enabled} onChange={(ev) => toggleExtension(e.id, ev.target.checked)} /> <b>{e.name}</b></label>
          <small className="muted">{extensionTools().filter((t) => t.extension === e.id).map((t) => t.label).join(', ') || (e.enabled ? 'aucun outil' : 'désactivée')}</small>
          {extensionError(e.id) && <small className="error">Erreur : {extensionError(e.id)}</small>}
          <button className="link danger" onClick={() => removeExtension(e.id)}>Supprimer</button>
        </div>
      ))}
    </Section>
  );
}
