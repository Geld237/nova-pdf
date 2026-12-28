import { useEffect, useMemo, useState } from 'react';
import { Section } from './ToolSection';
import { download } from '../pdf/tools';
import { extractAllText } from '../pdf/engine';
import { extractDois } from '../refs';
import { chat } from '../ai/llm';
import { clickInput } from '../platform';
import type { DocCtx } from './ToolsPanel';
import { fetchRef, formatRef, inText, loadRefs, openAlex, parseBibTeX, parseIdent, sameRef, saveRefs, toBibTeX, toRIS, type CiteStyle, type RefItem } from '../reflib';

/** Bibliothèque de références : import DOI / arXiv / ISBN / BibTeX, citations, rétractations, résumés. */
export function RefLibrary({ ctx, run }: { ctx: DocCtx; run: (label: string, fn: () => Promise<void>) => () => void }) {
  const [items, setItems] = useState<RefItem[]>([]);
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [style, setStyle] = useState<CiteStyle>('apa');
  const [open, setOpen] = useState<string | null>(null);
  const [prog, setProg] = useState('');

  useEffect(() => {
    loadRefs().then(setItems);
  }, []);
  const commit = async (next: RefItem[]) => {
    setItems(next);
    await saveRefs(next);
  };
  const addMany = async (got: RefItem[]) => {
    const cur = await loadRefs();
    let added = 0;
    for (const r of got)
      if (!cur.some((c) => sameRef(c, r))) {
        cur.unshift(r);
        added++;
      }
    await commit(cur);
    return added;
  };

  const shown = useMemo(() => {
    const n = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const k = n(q.trim());
    return k ? items.filter((r) => n(`${r.title} ${r.authors.map((a) => a.family).join(' ')} ${r.year ?? ''} ${r.container ?? ''} ${r.tags.join(' ')}`).includes(k)) : items;
  }, [items, q]);

  const addIds = async (ids: string[]) => {
    const got: RefItem[] = [];
    const errs: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      setProg(`${i + 1}/${ids.length}`);
      const id = parseIdent(ids[i]);
      if (!id) {
        errs.push(`${ids[i]} : non reconnu`);
        continue;
      }
      try {
        got.push(await fetchRef(id));
      } catch (e) {
        errs.push(`${ids[i]} : ${(e as Error).message}`);
      }
    }
    setProg('');
    const n = await addMany(got);
    ctx.notify(`${n} référence(s) ajoutée(s)${got.length - n ? `, ${got.length - n} déjà présente(s)` : ''}${errs.length ? `. ${errs.length} échec(s) : ${errs.slice(0, 2).join(' ; ')}` : ''}.`);
  };

  const checkAll = async (list: RefItem[]) => {
    const next = [...items];
    let retracted = 0;
    const withDoi = list.filter((r) => r.doi);
    for (let i = 0; i < withDoi.length; i++) {
      setProg(`OpenAlex ${i + 1}/${withDoi.length}`);
      const r = withDoi[i];
      try {
        const info = await openAlex(r.doi!);
        const k = next.findIndex((x) => x.id === r.id);
        next[k] = { ...next[k], retracted: info.retracted, citedBy: info.citedBy, oaUrl: info.oaUrl, abstract: next[k].abstract ?? info.abstract, checked: Date.now() };
        if (info.retracted) retracted++;
      } catch {
        /* non référencé */
      }
    }
    setProg('');
    await commit(next);
    ctx.notify(withDoi.length ? (retracted ? `⚠ ${retracted} article(s) rétracté(s) sur ${withDoi.length} vérifié(s).` : `${withDoi.length} article(s) vérifié(s) : aucune rétractation signalée.`) : 'Aucune référence avec DOI à vérifier.');
  };

  const bibliography = (list: RefItem[]) => {
    const sorted = style === 'apa' ? [...list].sort((a, b) => (a.authors[0]?.family ?? a.title).localeCompare(b.authors[0]?.family ?? b.title, 'fr')) : list;
    return sorted.map((r, i) => formatRef(r, style, i + 1)).join('\n\n');
  };

  return (
    <Section id="reflib" title="Bibliothèque de références">
      <p className="muted">Vos références, rangées sur cet appareil. Ajoutez-les par DOI, numéro arXiv, ISBN ou fichier BibTeX (Zotero, Google Scholar…). Seuls les identifiants sont envoyés à Crossref, DataCite, Open Library et OpenAlex.</p>
      <div className="row">
        <input value={input} placeholder="10.1038/… · arXiv 2401.01234 · ISBN" onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && input.trim() && run('Ajout', () => addIds(input.split(/[\s;]+(?=10\.|arxiv|\d{4}\.\d{4})/i).filter(Boolean)).then(() => setInput('')))()} />
        <button className="primary" disabled={!input.trim()} onClick={run('Ajout', () => addIds(input.split(/[\s;]+(?=10\.|arxiv|\d{4}\.\d{4})/i).filter(Boolean)).then(() => setInput('')))}>
          Ajouter
        </button>
      </div>
      <div className="row wrap">
        <button
          onClick={() => {
            const i = document.createElement('input');
            i.type = 'file';
            i.accept = '.bib,.bibtex,.txt';
            i.onchange = async () => {
              const f = i.files?.[0];
              if (!f) return;
              const n = await addMany(parseBibTeX(await f.text()));
              ctx.notify(`${n} référence(s) importée(s) depuis ${f.name}.`);
            };
            clickInput(i);
          }}
        >
          Importer un .bib
        </button>
        <button
          title="Repère les DOI cités dans le PDF ouvert et les ajoute (avec vérification des rétractations)"
          onClick={run('DOI du document', async () => {
            const texts = ctx.texts ?? (await extractAllText(ctx.pdf));
            const dois = extractDois(texts).slice(0, 60);
            if (!dois.length) return ctx.notify('Aucun DOI dans ce document.');
            const before = (await loadRefs()).length;
            await addIds(dois);
            const all = await loadRefs();
            await checkAll(all.slice(0, all.length - before));
          })}
        >
          Ajouter les articles cités dans ce PDF
        </button>
      </div>
      {prog && <small className="muted">{prog}</small>}

      {items.length > 0 && (
        <>
          <div className="row">
            <input value={q} placeholder={`Rechercher dans ${items.length} référence(s)`} onChange={(e) => setQ(e.target.value)} />
            <select value={style} onChange={(e) => setStyle(e.target.value as CiteStyle)} title="Style de citation">
              <option value="apa">APA 7</option>
              <option value="ieee">IEEE</option>
              <option value="vancouver">Vancouver</option>
            </select>
          </div>
          <ul className="reflib-list">
            {shown.slice(0, 200).map((r, i) => (
              <li key={r.id} className={r.retracted ? 'retracted' : ''}>
                <button className="link" onClick={() => setOpen(open === r.id ? null : r.id)} title="Détails">
                  {r.retracted && <b title="Article rétracté selon OpenAlex">⚠ RÉTRACTÉ · </b>}
                  {r.authors[0]?.family ?? '—'}
                  {r.authors.length > 1 ? ' et al.' : ''} ({r.year ?? 's. d.'}) — {r.title}
                </button>
                {open === r.id && (
                  <div className="reflib-detail">
                    <p className="cite">{formatRef(r, style, i + 1)}</p>
                    <small className="muted">
                      {r.container && `${r.container} · `}
                      {r.citedBy !== undefined && `cité ${r.citedBy} fois · `}
                      {r.checked ? `vérifié le ${new Date(r.checked).toLocaleDateString('fr-FR')}` : 'pas encore vérifié'}
                    </small>
                    {r.abstract && <p className="abstract">{r.abstract.length > 900 ? `${r.abstract.slice(0, 900)}…` : r.abstract}</p>}
                    {r.note && <p className="note"><b>Résumé IA :</b> {r.note}</p>}
                    <div className="row wrap">
                      <button onClick={() => navigator.clipboard.writeText(formatRef(r, style, i + 1)).then(() => ctx.notify('Référence copiée.'))}>Copier la référence</button>
                      <button onClick={() => navigator.clipboard.writeText(inText(r, style, i + 1)).then(() => ctx.notify(`Copié : ${inText(r, style, i + 1)}`))}>Copier l'appel {inText(r, style, i + 1)}</button>
                      {(r.doi || r.url) && <a className="btn" href={r.doi ? `https://doi.org/${r.doi}` : r.url} target="_blank" rel="noreferrer">Ouvrir</a>}
                      {r.oaUrl && <a className="btn" href={r.oaUrl} target="_blank" rel="noreferrer">Version libre</a>}
                      {r.doi && <button onClick={run('Vérification', () => checkAll([r]))}>Vérifier</button>}
                      {r.abstract && (
                        <button
                          onClick={run('Résumé', async () => {
                            const out = await chat(ctx.ai, [
                              { role: 'system', content: 'Résume ce résumé d’article scientifique en 3 phrases françaises simples : question, méthode, résultat principal. N’invente rien.' },
                              { role: 'user', content: `${r.title}\n\n${r.abstract}` },
                            ], () => {}, () => {}, undefined, 'Résumé d’article');
                            await commit(items.map((x) => (x.id === r.id ? { ...x, note: out.trim() } : x)));
                          })}
                        >
                          ✦ Résumer
                        </button>
                      )}
                      <button className="danger" onClick={() => commit(items.filter((x) => x.id !== r.id))}>Retirer</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="row wrap">
            <button onClick={run('Vérification', () => checkAll(shown))} title="Rétractations, nombre de citations, résumé et version en accès libre (OpenAlex)">Vérifier les rétractations</button>
            <button onClick={() => download(toBibTeX(shown), 'references.bib', 'application/x-bibtex;charset=utf-8')}>BibTeX</button>
            <button onClick={() => download(toRIS(shown), 'references.ris', 'application/x-research-info-systems;charset=utf-8')}>RIS</button>
            <button onClick={() => navigator.clipboard.writeText(bibliography(shown)).then(() => ctx.notify('Bibliographie copiée.'))}>Copier la bibliographie</button>
          </div>
        </>
      )}
    </Section>
  );
}
