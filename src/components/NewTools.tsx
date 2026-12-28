import { useState } from 'react';
import { Section } from './ToolSection';
import { baseName, download } from '../pdf/tools';
import { extractAllText } from '../pdf/engine';
import { extractInvoice } from '../insights';
import type { DocCtx } from './ToolsPanel';
import type { FxData, FxIssue } from '../pdf/facturx';
import type { ConformanceReport } from '../pdf/conformance';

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
