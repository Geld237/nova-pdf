import { useEffect, useState } from 'react';
import { getPolicy } from '../policy';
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
interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  author?: string;
  version?: string;
  file: string;
}

export function ExtensionsSection() {
  const [list, setList] = useState<StoredExtension[]>([]);
  const [catalog, setCatalog] = useState<{ name: string; base: string; items: CatalogEntry[] } | null>(null);
  const [catErr, setCatErr] = useState('');
  const allowed = getPolicy().extensions?.allow !== false;
  const browse = async () => {
    setCatErr('');
    const url = getPolicy().extensions?.catalog ?? new URL('./extensions/catalog.json', location.href).href;
    try {
      const j = (await (await fetch(url, { cache: 'no-cache' })).json()) as { name?: string; extensions?: CatalogEntry[] };
      setCatalog({ name: j.name ?? 'Catalogue', base: url.replace(/[^/]*$/, ''), items: (j.extensions ?? []).filter((e) => e.id && e.name && /^[\w./-]+\.js$/.test(e.file)) });
    } catch {
      setCatErr('Catalogue indisponible (hors ligne ?).');
    }
  };
  const installFromCatalog = async (e: CatalogEntry, base: string) => {
    const ok = await ui.confirm(`Installer « ${e.name} »${e.author ? ` (${e.author})` : ''} ? Une extension a les mêmes droits que Nova PDF.`, { ok: 'Installer' });
    if (!ok) return;
    const code = await (await fetch(new URL(e.file, base).href)).text();
    for (const old of list.filter((x) => x.name === e.name)) await removeExtension(old.id);
    await addExtension(e.name, code);
  };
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
      {!allowed && <p className="banner">L'installation d'extensions est désactivée par {getPolicy().organisation ?? 'votre organisation'}.</p>}
      <div className="row">
        <button disabled={!allowed} onClick={browse}>Parcourir le catalogue</button>
        <button className="primary" disabled={!allowed} onClick={install}>Installer une extension (.js)…</button>
        <button onClick={() => download(new Blob([SAMPLE_EXTENSION], { type: 'text/javascript' }), 'exemple-extension-nova.js', 'text/javascript')}>Télécharger un exemple</button>
      </div>
      {catErr && <p className="error">{catErr}</p>}
      {catalog && (
        <div className="ext-catalog">
          <b>{catalog.name}</b>
          {catalog.items.map((e) => {
            const installed = list.some((x) => x.name === e.name);
            return (
              <div key={e.id} className="ext-row">
                <div>
                  <b>{e.name}</b> {e.version && <small className="muted">v{e.version}</small>}
                  <br />
                  <small className="muted">{e.description}</small>
                </div>
                <button disabled={!allowed} onClick={() => installFromCatalog(e, catalog.base).catch((err) => ui.alert?.((err as Error).message))}>{installed ? 'Réinstaller' : 'Installer'}</button>
              </div>
            );
          })}
        </div>
      )}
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
