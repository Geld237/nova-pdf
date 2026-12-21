import { useRef, useState } from 'react';
import { Section } from './ToolSection';
import { chat, type AiSettings } from '../ai/llm';
import { PII_LABELS, detectPii, type PiiHit, type PiiKind } from '../pii';
import { extractAllText } from '../pdf/engine';
import type { Annotation } from '../types';
import type { DocCtx } from './ToolsPanel';

const DEFAULT: PiiKind[] = ['email', 'phone', 'iban', 'card', 'nir', 'siret', 'address', 'name'];

/** Anonymisation : repère les données personnelles et propose de les caviarder. */
export function PiiTool({ ctx, ai }: { ctx: DocCtx; ai: AiSettings }) {
  const [kinds, setKinds] = useState<Set<PiiKind>>(new Set(DEFAULT));
  const [extra, setExtra] = useState('');
  const [useAi, setUseAi] = useState(false);
  const [hits, setHits] = useState<PiiHit[] | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  const scan = async () => {
    const controller = new AbortController();
    ctrl.current = controller;
    setError(null);
    setBusy('Analyse…');
    try {
      let terms = extra.split(/[,\n;]/).map((t) => t.trim()).filter(Boolean);
      let aiError: string | null = null;
      if (useAi) {
        const pages = ctx.texts ?? (await extractAllText(ctx.pdf));
        const chunks: string[] = [];
        for (const page of pages) {
          let start = 0;
          while (start < page.text.length) {
            let end = Math.min(start + 6000, page.text.length);
            if (end < page.text.length) {
              const boundary = page.text.lastIndexOf(' ', end);
              if (boundary > start + 3000) end = boundary;
            }
            chunks.push(page.text.slice(start, end));
            start = end;
          }
        }
        if (!chunks.length) aiError = 'Aucun texte exploitable pour la recherche de noms.';
        for (let i = 0; i < chunks.length && !aiError; i++) {
          setBusy(`Recherche des noms avec l’IA locale (${i + 1}/${chunks.length})…`);
          try {
            const out = await chat(
              ai,
              [
                { role: 'system', content: 'Extrais uniquement les noms exacts de personnes et d’organisations privées. Un nom par ligne, sans titre, numéro, guillemets ni commentaire.' },
                { role: 'user', content: `Noms cités dans ce passage :\n${chunks[i]}` },
              ],
              () => {},
              () => {},
              controller.signal,
              'Détection des noms',
            );
            terms.push(
              ...out
                .split('\n')
                .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["'“‘]+|["'”’]+$/g, '').replace(/[.,;:!?]+$/g, '').trim())
                .filter((line) => line.length > 2 && line.length < 60),
            );
          } catch (e) {
            if (controller.signal.aborted) throw e;
            aiError = e instanceof Error ? e.message : String(e);
          }
        }
        if (aiError) setError(`IA locale indisponible : ${aiError}. La détection locale continue sans IA.`);
      }
      const res = await detectPii(
        ctx.pdf,
        kinds,
        [...new Set(terms)],
        (p) => setBusy(`Analyse de la page ${p + 1}/${ctx.numPages}…`),
        controller.signal,
      );
      setHits(res);
      setKeep(new Set(res.map((h) => h.id)));
    } catch (e) {
      setError(controller.signal.aborted ? 'Analyse interrompue.' : `Analyse impossible : ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const apply = () => {
    const anns: Annotation[] = (hits ?? [])
      .filter((h) => keep.has(h.id))
      .flatMap((h) =>
        h.rects.map((r) => ({
          id: `${h.id}-${Math.random().toString(36).slice(2, 6)}`,
          page: h.page,
          kind: 'redact' as const,
          color: '#000000',
          opacity: 1,
          strokeWidth: 1,
          rect: r,
          text: `${PII_LABELS[h.kind]} : ${h.text}`,
          createdAt: Date.now(),
        })),
      );
    ctx.addAnnotations(anns);
    ctx.notify(`${anns.length} zone(s) à caviarder ajoutée(s). Vérifiez puis enregistrez : la suppression devient définitive.`);
    setHits(null);
  };

  const groups = (hits ?? []).reduce<Record<string, PiiHit[]>>((g, h) => ((g[h.kind] ??= []).push(h), g), {});

  return (
    <Section id="pii" title="Anonymiser (données personnelles)">
      <p className="muted">Repère les données sensibles localement. Les noms complets sont détectés par heuristique : vérifiez la liste avant caviardage. Pour les noms isolés, utilisez l’IA locale ou « Autres termes ».</p>
      <div className="perm-grid">
        {(Object.keys(PII_LABELS) as PiiKind[]).map((k) => (
          <label key={k} className="check">
            <input
              type="checkbox"
              checked={kinds.has(k)}
              onChange={(e) => {
                const n = new Set(kinds);
                if (e.target.checked) n.add(k);
                else n.delete(k);
                setKinds(n);
              }}
            />
            {PII_LABELS[k]}
          </label>
        ))}
      </div>
      <label>
        Autres termes à masquer (séparés par des virgules)
        <input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Dupont, ACME SARL, n° dossier 4521…" />
      </label>
      <label className="check">
        <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Trouver aussi les noms avec l'IA locale
      </label>
      <button className="primary" disabled={!!busy} onClick={scan}>{busy ?? 'Analyser le document'}</button>
      {busy && <button className="stop-btn" onClick={() => ctrl.current?.abort()}>⏹ Arrêter l’analyse</button>}
      {error && <p className="error">{error}</p>}
      {hits && (
        <>
          <p className="muted">{hits.length} élément(s) trouvé(s). Décochez ceux à conserver.</p>
          <div className="pii-list">
            {Object.entries(groups).map(([k, list]) => (
              <div key={k}>
                <b>{PII_LABELS[k as PiiKind]} ({list.length})</b>
                {list.map((h) => (
                  <label key={h.id} className="check">
                    <input
                      type="checkbox"
                      checked={keep.has(h.id)}
                      onChange={(e) => {
                        const n = new Set(keep);
                        if (e.target.checked) n.add(h.id);
                        else n.delete(h.id);
                        setKeep(n);
                      }}
                    />
                    <span>{h.text}</span> <small className="muted">p. {h.page + 1}</small>
                  </label>
                ))}
              </div>
            ))}
          </div>
          {hits.length > 0 && <button className="primary" onClick={apply}>Caviarder {keep.size} élément(s)</button>}
        </>
      )}
    </Section>
  );
}
