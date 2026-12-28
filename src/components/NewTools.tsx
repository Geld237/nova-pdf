import { useEffect, useState } from 'react';
import { Section } from './ToolSection';
import { baseName, download } from '../pdf/tools';
import { extractAllText } from '../pdf/engine';
import { extractInvoice } from '../insights';
import type { DocCtx } from './ToolsPanel';
import type { FxData, FxIssue } from '../pdf/facturx';
import type { ConformanceReport } from '../pdf/conformance';
import type { FigureInfo } from '../pdf/accessible';
import { chat } from '../ai/llm';
import { clickInput } from '../platform';
import type { SyncTex } from '../synctex';

const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

const num = (s: string) => {
  const v = parseFloat(s.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(v) ? v : 0;
};
const fr = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Outils ajoutés en v1.7 : niveaux de gris, livret, découpe en deux, facture électronique, conformité. */
export function NewTools({ ctx, run }: { ctx: DocCtx; run: (label: string, fn: () => Promise<void>) => () => void }) {
  const base = baseName(ctx.name);
  const [grayProg, setGrayProg] = useState('');
  const [halfDir, setHalfDir] = useState<'vertical' | 'horizontal'>('vertical');
  // facture électronique
  const [fx, setFx] = useState<FxData | null>(null);
  const [issues, setIssues] = useState<FxIssue[] | null>(null);
  const [found, setFound] = useState<{ profile: string; data: FxData; issues: FxIssue[]; name: string; xml: string } | null>(null);
  // conformité
  const [conf, setConf] = useState<ConformanceReport | null>(null);
  // version accessible
  const [acc, setAcc] = useState<{ analysis: unknown; figures: FigureInfo[] } | null>(null);
  const [alts, setAlts] = useState<Record<string, string>>({});
  const [accProg, setAccProg] = useState('');
  // facile à lire
  const [easy, setEasy] = useState('');
  // SyncTeX
  const [stx, setStx] = useState<{ s: SyncTex; name: string; files: string[] } | null>(null);
  const [stxHit, setStxHit] = useState<{ file: string; line: number } | null>(null);
  const [stxArm, setStxArm] = useState(false);
  const [stxLine, setStxLine] = useState('');
  const [editor, setEditor] = useState<'vscode' | 'texstudio' | 'sublime'>('vscode');
  // partage chiffré
  const [pass, setPass] = useState('');

  const pickFile = (accept: string, fn: (f: File) => Promise<void>) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.onchange = () => {
      const f = i.files?.[0];
      if (f) fn(f).catch((e) => ctx.notify((e as Error).message));
    };
    clickInput(i);
  };

  // recherche inverse : un clic (capturé) dans une page
  useEffect(() => {
    if (!stxArm || !stx) return;
    const onClick = async (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest('[data-page]') as HTMLElement | null;
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      const page = Number(el.dataset.page);
      const vp = (await ctx.pdf.getPage(page + 1)).getViewport({ scale: 1 });
      const r = el.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * vp.width;
      const y = ((e.clientY - r.top) / r.height) * vp.height;
      const { inverseSearch } = await import('../synctex');
      const hit = inverseSearch(stx.s, page, x, y);
      setStxHit(hit);
      setStxArm(false);
      ctx.notify(hit ? `${hit.file.replace(/^.*[\\/]/, '')}, ligne ${hit.line}` : 'Aucune source à cet endroit.');
    };
    // le clic ne doit rien déclencher d'autre dans la page (outil, sélection, fermeture du panneau)
    const block = (e: Event) => {
      if ((e.target as HTMLElement).closest('[data-page]')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('pointerdown', block, true);
    document.addEventListener('mousedown', block, true);
    document.addEventListener('pointerup', block, true);
    document.body.classList.add('synctex-armed');
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('pointerdown', block, true);
      document.removeEventListener('mousedown', block, true);
      document.removeEventListener('pointerup', block, true);
      document.body.classList.remove('synctex-armed');
    };
  }, [stxArm, stx, ctx]);

  const setParty = (who: 'seller' | 'buyer', k: string, v: string) => fx && setFx({ ...fx, [who]: { ...fx[who], [k]: v } });
  const setTax = (i: number, k: 'rate' | 'base' | 'amount', v: string) => {
    if (!fx) return;
    const taxes = fx.taxes.map((t, j) => (j === i ? { ...t, [k]: num(v) } : t));
    setFx({ ...fx, taxes });
  };

  return (
    <>
      <Section id="grayscale" title="Niveaux de gris">
        <p className="muted">Convertit tout le document en noir et blanc (gris), par exemple pour imprimer sans encre de couleur. Le texte reste cherchable et copiable.</p>
        <button
          className="primary"
          onClick={run('Niveaux de gris', async () => {
            const { toGrayscale } = await import('../pdf/pageTools');
            const out = await toGrayscale(ctx.pdf, base, (i, n) => setGrayProg(`page ${Math.min(i + 1, n)}/${n}`));
            setGrayProg('');
            ctx.openNew(out, `${base}-gris.pdf`);
          })}
        >
          Créer la version en niveaux de gris
        </button>
        {grayProg && <small className="muted">{grayProg}</small>}
      </Section>

      <Section id="accessible" title="Version accessible (PDF/UA)">
        <p className="muted">
          Recrée le document sous forme de PDF balisé, lisible par les lecteurs d'écran (NVDA, VoiceOver, JAWS) : titres hiérarchisés, paragraphes, listes, tableaux avec en-têtes,
          images avec texte alternatif, langue et titre déclarés, ordre de lecture corrigé (colonnes), en-têtes et numéros de page écartés. La mise en page est recomposée sur une colonne.
        </p>
        <button
          onClick={run('Analyse de la structure', async () => {
            const { analyzeForAccessibility } = await import('../pdf/accessible');
            const a = await analyzeForAccessibility(ctx.pdf, (i, n) => setAccProg(`page ${Math.min(i + 1, n)}/${n}`));
            setAccProg('');
            setAcc({ analysis: a, figures: a.figures });
            setAlts({});
          })}
        >
          1. Analyser le document
        </button>
        {accProg && <small className="muted">{accProg}</small>}
        {acc && (
          <>
            <p className="muted">{acc.figures.length ? `${acc.figures.length} image(s) : décrivez chacune en une phrase (ce qu'elle montre et pourquoi elle compte). Laissez vide une image décorative.` : 'Aucune image à décrire.'}</p>
            {acc.figures.length > 0 && (
              <button
                onClick={run('Descriptions par l’IA', async () => {
                  const next = { ...alts };
                  for (const f of acc.figures) {
                    if (next[f.id]?.trim()) continue;
                    const out = await chat(ctx.ai, [{ role: 'user', content: 'Décris cette image en une seule phrase française de 25 mots maximum, comme texte alternatif pour une personne aveugle. Si c\'est un graphique, donne la tendance principale. Réponds seulement par la phrase.', images: [b64(f.data)] }], () => {}, () => {}, undefined, 'Texte alternatif');
                    next[f.id] = out.trim().replace(/^["«\s]+|["»\s]+$/g, '');
                    setAlts({ ...next });
                  }
                })}
              >
                ✦ Proposer les descriptions avec l'IA
              </button>
            )}
            <div className="fields">
              {acc.figures.map((f) => (
                <label key={f.id} className="alt-row">
                  <img src={f.url} alt="" style={{ maxWidth: 96, maxHeight: 72, objectFit: 'contain', background: '#fff', border: '1px solid var(--border, #ccc)' }} />
                  <span>Page {f.page + 1}</span>
                  <input value={alts[f.id] ?? ''} placeholder="Description de l'image" onChange={(e) => setAlts({ ...alts, [f.id]: e.target.value })} />
                </label>
              ))}
            </div>
            <button
              className="primary"
              onClick={run('Version accessible', async () => {
                const { accessibleVersion } = await import('../pdf/accessible');
                const r = await accessibleVersion(ctx.pdf, { title: base, alts, analysis: acc.analysis as never });
                ctx.openNew(r.bytes, `${base}-accessible.pdf`);
              })}
            >
              2. Créer la version accessible
            </button>
          </>
        )}
      </Section>

      <Section id="easyread" title="Facile à lire">
        <p className="muted">L'IA réécrit le document en langage simple (phrases courtes, mots courants, une idée par phrase, termes difficiles expliqués), selon les règles européennes « Facile à lire et à comprendre ». Le résultat est un PDF balisé en gros caractères. Relisez-le : une simplification peut perdre une nuance.</p>
        <button
          className="primary"
          onClick={run('Facile à lire', async () => {
            const texts = ctx.texts ?? (await extractAllText(ctx.pdf));
            const full = texts.map((t) => t.text).join('\n\n').replace(/[ \t]+/g, ' ').trim();
            if (!full) throw new Error('Aucun texte : lancez d’abord l’OCR.');
            const parts: string[] = [];
            for (let i = 0; i < full.length; i += 3500) parts.push(full.slice(i, i + 3500));
            let out = '';
            for (let k = 0; k < Math.min(parts.length, 12); k++) {
              setEasy(`${out}\n\n… partie ${k + 1}/${Math.min(parts.length, 12)}`);
              const r = await chat(ctx.ai, [
                { role: 'system', content: 'Tu réécris des textes en français « Facile à lire et à comprendre » (FALC). Règles : phrases de 15 mots maximum, une idée par phrase, mots courants, voix active, pas de sigles sans explication, chiffres en chiffres, pas de métaphores. Garde toutes les informations importantes, n\'ajoute rien. Utilise des titres courts en Markdown (## Titre) et des listes à puces quand c\'est utile. Réponds seulement par le texte réécrit.' },
                { role: 'user', content: parts[k] },
              ], (t) => setEasy((e) => e + t), () => {}, undefined, 'Facile à lire');
              out += (out ? '\n\n' : '') + r.trim();
              setEasy(out);
            }
            const { markdownBlocks, renderFlow } = await import('../pdf/flow');
            const blocks = markdownBlocks(`# ${base} — version facile à lire\n\n${out}`);
            ctx.openNew(await renderFlow(blocks, { title: `${base} — facile à lire`, lang: 'fr-FR', tagged: true, baseSize: 14 }), `${base}-facile-a-lire.pdf`);
          })}
        >
          Réécrire en « Facile à lire »
        </button>
        {easy && <pre className="ai-preview" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>{easy}</pre>}
      </Section>

      <Section id="synctex" title="LaTeX : aller au source (SyncTeX)">
        <p className="muted">Chargez le fichier <code>.synctex.gz</code> produit avec le PDF (<code>pdflatex -synctex=1</code>, latexmk, TeXstudio, Overleaf → Télécharger le source compilé). Cliquez ensuite dans la page pour connaître le fichier et la ligne du source, ou allez d'une ligne du source à la page.</p>
        <button
          onClick={() =>
            pickFile('.gz,.synctex', async (f) => {
              const { parseSyncTex, sourceFiles } = await import('../synctex');
              const s = parseSyncTex(new Uint8Array(await f.arrayBuffer()));
              if (!s.pages.size) throw new Error('Fichier SyncTeX vide ou illisible.');
              setStx({ s, name: f.name, files: sourceFiles(s) });
              ctx.notify(`SyncTeX chargé : ${s.pages.size} page(s), ${sourceFiles(s).length} fichier(s) source.`);
            })
          }
        >
          Charger le fichier SyncTeX
        </button>
        {stx && (
          <>
            <small className="muted">{stx.name} · {stx.files.map((f) => f.replace(/^.*[\\/]/, '')).join(', ')}</small>
            <div className="row">
              <button className={stxArm ? 'primary' : ''} onClick={() => setStxArm(!stxArm)}>{stxArm ? 'Cliquez dans la page…' : 'Page → source (cliquer dans la page)'}</button>
              <select value={editor} onChange={(e) => setEditor(e.target.value as typeof editor)} title="Éditeur">
                <option value="vscode">VS Code</option>
                <option value="texstudio">TeXstudio</option>
                <option value="sublime">Sublime Text</option>
              </select>
            </div>
            {stxHit && (
              <div className="banner">
                <b>{stxHit.file.replace(/^.*[\\/]/, '')}</b>, ligne <b>{stxHit.line}</b>
                <div className="row">
                  <button
                    onClick={async () => {
                      const { editorLink } = await import('../synctex');
                      window.open(editorLink(editor, stxHit.file, stxHit.line), '_blank');
                    }}
                  >
                    Ouvrir dans l'éditeur
                  </button>
                  <button onClick={() => navigator.clipboard.writeText(`${stxHit.file}:${stxHit.line}`).then(() => ctx.notify('Emplacement copié.'))}>Copier</button>
                </div>
              </div>
            )}
            <div className="row">
              <input value={stxLine} inputMode="numeric" placeholder="ligne du source" style={{ width: 110 }} onChange={(e) => setStxLine(e.target.value.replace(/\D/g, ''))} />
              <button
                disabled={!stxLine}
                onClick={async () => {
                  const { forwardSearch } = await import('../synctex');
                  const r = forwardSearch(stx.s, stx.files[0] ?? '', Number(stxLine));
                  if (!r) return ctx.notify('Ligne introuvable dans le PDF.');
                  ctx.goTo?.(r.page);
                  ctx.notify(`Ligne ${stxLine} → page ${r.page + 1}.`);
                }}
              >
                Source → page
              </button>
            </div>
          </>
        )}
      </Section>

      <Section id="sharenotes" title="Partager mes annotations (chiffré)">
        <p className="muted">
          Envoyez seulement vos annotations ({ctx.annotations.length}) dans un petit fichier chiffré (AES-256), à transmettre par mail ou messagerie ; donnez la phrase de passe par un autre canal.
          La personne ouvre le même PDF dans Nova, importe le fichier et retrouve vos notes, modifiables.
        </p>
        <input type="password" value={pass} placeholder="Phrase de passe (8 caractères ou plus)" autoComplete="new-password" onChange={(e) => setPass(e.target.value)} />
        <div className="row">
          <button
            className="primary"
            disabled={!ctx.annotations.length || pass.length < 8}
            onClick={run('Chiffrement', async () => {
              const { encryptNotes } = await import('../annShare');
              const out = await encryptNotes({ docId: ctx.pdf.fingerprints[0] ?? ctx.docId, docName: ctx.name, author: '', created: new Date().toISOString(), annotations: ctx.annotations }, pass);
              download(out, `${base}.novanotes`, 'application/json');
            })}
          >
            Exporter chiffré
          </button>
          <button
            disabled={pass.length < 8}
            onClick={() =>
              pickFile('.novanotes,.json', async (f) => {
                const { decryptNotes, mergeNotes } = await import('../annShare');
                const p = await decryptNotes(await f.text(), pass);
                const add = mergeNotes(ctx.annotations, p.annotations);
                ctx.addAnnotations(add);
                ctx.notify(`${add.length} annotation(s) importée(s)${p.docId !== (ctx.pdf.fingerprints[0] ?? ctx.docId) ? ` — attention, elles viennent d'un autre fichier (« ${p.docName} »)` : ''}.`);
              })
            }
          >
            Importer…
          </button>
        </div>
      </Section>

      <Section id="booklet" title="Livret">
        <p className="muted">Place les pages deux par deux sur des feuilles paysage, dans l'ordre d'un cahier : imprimez en recto verso (retournement sur le bord court), pliez au milieu, c'est prêt. Des pages blanches complètent si besoin.</p>
        <button
          className="primary"
          onClick={run('Livret', async () => {
            const { booklet } = await import('../pdf/pageTools');
            ctx.openNew(await booklet(await ctx.getBytes()), `${base}-livret.pdf`);
          })}
        >
          Créer le livret
        </button>
      </Section>

      <Section id="halves" title="Couper les pages en deux">
        <p className="muted">Idéal pour un scan de livre ouvert (deux pages sur une feuille) : chaque page devient deux pages.</p>
        <label className="check">
          <input type="radio" name="halves" checked={halfDir === 'vertical'} onChange={() => setHalfDir('vertical')} /> Gauche | droite
        </label>
        <label className="check">
          <input type="radio" name="halves" checked={halfDir === 'horizontal'} onChange={() => setHalfDir('horizontal')} /> Haut / bas
        </label>
        <button
          className="primary"
          onClick={run('Découpe des pages', async () => {
            const { splitPagesInHalf } = await import('../pdf/pageTools');
            ctx.openNew(await splitPagesInHalf(await ctx.getBytes(), halfDir), `${base}-coupé.pdf`);
          })}
        >
          Couper chaque page en deux
        </button>
      </Section>

      <Section id="facturx" title="Facture électronique (Factur-X)">
        <p className="muted">
          Factur-X associe la facture lisible (PDF/A-3) et ses données structurées (XML), lisibles par les logiciels comptables et les plateformes de facturation électronique. Nova lit la facture ouverte, vous vérifiez les champs, puis il produit le fichier.
        </p>
        <button
          onClick={run('Lecture de la facture', async () => {
            const { readFacturX, parseCII, profileOf, validate, draftFromInvoice } = await import('../pdf/facturx');
            const bytes = await ctx.getBytesRaw();
            const existing = await readFacturX(bytes);
            if (existing) {
              const data = parseCII(existing.xml);
              setFound({ profile: profileOf(existing.xml), data, issues: validate(data), name: existing.name, xml: existing.xml });
            } else setFound(null);
            const texts = ctx.texts ?? (await extractAllText(ctx.pdf));
            const full = texts.map((t) => t.text).join('\n');
            if (full.replace(/\s/g, '').length < 20) throw new Error("Pas de texte : lancez d'abord l'OCR (document scanné).");
            const draft = draftFromInvoice(extractInvoice(full));
            setFx(draft);
            setIssues(validate(draft));
          })}
        >
          Lire la facture ouverte
        </button>
        {found && (
          <div className={`banner ${found.issues.some((i) => i.level === 'erreur') ? 'warn' : 'ok'}`}>
            <b>Ce PDF contient déjà une facture électronique</b> ({found.name}, profil {found.profile}) : n° {found.data.number || '?'}, {found.data.seller.name || '?'} → {found.data.buyer.name || '?'}, {fr(found.data.totalTTC)} {found.data.currency}.
            <br />
            {found.issues.length ? found.issues.map((i, k) => <div key={k}>{i.level === 'erreur' ? '❌' : '⚠️'} {i.message}</div>) : '✅ Données cohérentes.'}
            <button onClick={() => download(found.xml, found.name, 'application/xml')}>Télécharger le XML</button>
          </div>
        )}
        {fx && (
          <div className="col fx-form">
            <div className="row">
              <label>N° de facture<input value={fx.number} onChange={(e) => setFx({ ...fx, number: e.target.value })} /></label>
              <label>Date<input type="date" value={fx.issueDate} onChange={(e) => setFx({ ...fx, issueDate: e.target.value })} /></label>
              <label>Échéance<input type="date" value={fx.dueDate ?? ''} onChange={(e) => setFx({ ...fx, dueDate: e.target.value || undefined })} /></label>
            </div>
            {(['seller', 'buyer'] as const).map((who) => (
              <fieldset key={who}>
                <legend>{who === 'seller' ? 'Vendeur' : 'Acheteur'}</legend>
                <label>Nom<input value={fx[who].name} onChange={(e) => setParty(who, 'name', e.target.value)} /></label>
                <div className="row">
                  <label>SIRET<input value={fx[who].siret ?? ''} onChange={(e) => setParty(who, 'siret', e.target.value)} /></label>
                  <label>N° TVA<input value={fx[who].vat ?? ''} onChange={(e) => setParty(who, 'vat', e.target.value)} placeholder="FR…" /></label>
                </div>
                <label>Adresse<input value={fx[who].line ?? ''} onChange={(e) => setParty(who, 'line', e.target.value)} /></label>
                <div className="row">
                  <label>Code postal<input value={fx[who].postcode ?? ''} onChange={(e) => setParty(who, 'postcode', e.target.value)} /></label>
                  <label>Ville<input value={fx[who].city ?? ''} onChange={(e) => setParty(who, 'city', e.target.value)} /></label>
                  <label>Pays<input value={fx[who].country ?? ''} maxLength={2} onChange={(e) => setParty(who, 'country', e.target.value.toUpperCase())} /></label>
                </div>
              </fieldset>
            ))}
            <fieldset>
              <legend>Montants ({fx.currency})</legend>
              {fx.taxes.map((t, i) => (
                <div className="row" key={i}>
                  <label>Taux TVA %<input value={t.rate} onChange={(e) => setTax(i, 'rate', e.target.value)} /></label>
                  <label>Base HT<input value={t.base} onChange={(e) => setTax(i, 'base', e.target.value)} /></label>
                  <label>TVA<input value={t.amount} onChange={(e) => setTax(i, 'amount', e.target.value)} /></label>
                </div>
              ))}
              <button className="small" onClick={() => setFx({ ...fx, taxes: [...fx.taxes, { rate: 20, base: 0, amount: 0 }] })}>+ Autre taux</button>
              <div className="row">
                <label>Total HT<input value={fx.totalHT} onChange={(e) => setFx({ ...fx, totalHT: num(e.target.value) })} /></label>
                <label>Total TVA<input value={fx.totalTVA} onChange={(e) => setFx({ ...fx, totalTVA: num(e.target.value) })} /></label>
                <label>Total TTC<input value={fx.totalTTC} onChange={(e) => setFx({ ...fx, totalTTC: num(e.target.value) })} /></label>
              </div>
              <label>IBAN<input value={fx.iban ?? ''} onChange={(e) => setFx({ ...fx, iban: e.target.value || undefined })} /></label>
            </fieldset>
            <button
              onClick={run('Vérification', async () => {
                const { validate } = await import('../pdf/facturx');
                setIssues(validate(fx));
              })}
            >
              Vérifier
            </button>
            {issues && (
              <div className={`banner ${issues.some((i) => i.level === 'erreur') ? 'warn' : 'ok'}`}>
                {issues.length ? issues.map((i, k) => <div key={k}>{i.level === 'erreur' ? '❌' : '⚠️'} {i.message}</div>) : '✅ Aucune anomalie détectée.'}
              </div>
            )}
            <button
              className="primary"
              disabled={!!issues?.some((i) => i.level === 'erreur')}
              onClick={run('Création de la facture électronique', async () => {
                const { makeFacturX, validate } = await import('../pdf/facturx');
                const v = validate(fx);
                setIssues(v);
                if (v.some((i) => i.level === 'erreur')) throw new Error('Corrigez d’abord les erreurs signalées.');
                const { unembeddedFonts } = await import('../pdf/pdfa');
                let src = await ctx.getBytes();
                const missing = await unembeddedFonts(src);
                if (missing.length) {
                  // polices non intégrées : interdites en PDF/A-3 → pages redessinées, texte toujours cherchable
                  const { rasterizeDoc } = await import('../pdf/pageTools');
                  const { openPdf } = await import('../pdf/engine');
                  const doc = await openPdf(src.slice(), () => null);
                  src = await rasterizeDoc(doc, `Facture ${fx.number}`);
                }
                const { bytes } = await makeFacturX(src, fx);
                download(bytes, `${base}-facturx.pdf`);
                ctx.notify(missing.length ? `Facture Factur-X téléchargée. Ses polices n'étant pas intégrées (${missing.slice(0, 3).join(', ')}), les pages ont été redessinées pour respecter PDF/A-3 ; le texte reste cherchable.` : 'Facture Factur-X (PDF/A-3 + XML) téléchargée.');
              })}
            >
              Créer la facture Factur-X
            </button>
            <small className="muted">Profil BASIC WL (en-tête et totaux). Nova contrôle les règles principales ; la validation officielle se fait sur la plateforme de dématérialisation qui recevra la facture.</small>
          </div>
        )}
      </Section>

      <Section id="conformance" title="Vérifier PDF/A et PDF/UA">
        <p className="muted">Repère les défauts courants qui empêchent l'archivage (PDF/A) ou l'accessibilité (PDF/UA) : polices non intégrées, chiffrement, absence de structure, images sans texte alternatif…</p>
        <button
          className="primary"
          onClick={run('Vérification de conformité', async () => {
            const { checkConformance } = await import('../pdf/conformance');
            setConf(await checkConformance(await ctx.getBytesRaw()));
          })}
        >
          Lancer la vérification
        </button>
        {conf && (
          <div className="conformance">
            {(
              [
                ['PDF/A (archivage)', conf.pdfa.declared ?? 'non déclaré', conf.pdfa.checks],
                ['PDF/UA (accessibilité)', conf.pdfua.declared ? 'déclaré' : 'non déclaré', conf.pdfua.checks],
              ] as const
            ).map(([title, decl, checks]) => (
              <div key={title}>
                <h4>
                  {title} <small className="muted">— {decl}</small>
                </h4>
                <ul className="checks">
                  {checks.map((c) => (
                    <li key={c.id} className={c.ok === null ? 'na' : c.ok ? 'ok' : 'ko'}>
                      <span>{c.ok === null ? '➖' : c.ok ? '✅' : '❌'}</span> {c.label}
                      {c.detail && <small className="muted"> — {c.detail}</small>}
                      {c.ok === false && c.fix && <div className="muted fix">→ {c.fix}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <small className="muted">Pré-vérification : elle ne remplace pas un validateur de référence (veraPDF), mais chaque ❌ est un vrai défaut.</small>
          </div>
        )}
      </Section>
    </>
  );
}
