import { useRef, useState } from 'react';
import { describe, modifies, parsePlan, planWithAi, rotatePages, deletePages, type AgentStep } from '../agent';
import { ui } from '../dialogs';
import { openPdf, extractAllText, renderPageToCanvas } from '../pdf/engine';
import { addPageNumbers, addWatermark, baseName, download, extractPages, optimize, stripMeta } from '../pdf/tools';
import { compressRaster, cropPages } from '../pdf/advanced';
import { makeSearchable, ocrPages } from '../pdf/ocr';
import { writeFields } from '../pdf/forms';
import { protectPdf } from '../pdf/security';
import { DEFAULT_HF, addHeaderFooter } from '../pdf/headerFooter';
import { pdfToDocxRich, pdfToPptx, pdfToXlsx } from '../pdf/convertPlus';
import { toPdfAKeep } from '../pdf/pdfa';
import { certInfo, loadCert, signPdf } from '../pdf/pades';
import { extractInvoice, extractStatement } from '../insights';
import { toXlsx } from '../pdf/xlsx';
import { zipSync } from 'fflate';
import type { DocCtx } from './ToolsPanel';

const EXAMPLES = [
  'Compresse, ajoute un pied de page Bates et signe',
  'Supprime les pages 2 à 3 et pivote la dernière',
  'Filigrane « BROUILLON » puis exporte en Word',
  'Rends le document cherchable et convertis en PDF/A',
];

/** « Dites ce que vous voulez faire » : plan proposé, validé, puis exécuté outil par outil. */
export function AgentBox({ ctx }: { ctx: DocCtx }) {
  const [input, setInput] = useState('');
  const [plan, setPlan] = useState<{ step: AgentStep; on: boolean; state?: 'en cours' | 'ok' | 'erreur'; msg?: string }[] | null>(null);
  const [thinking, setThinking] = useState(false);
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const propose = async () => {
    const text = input.trim();
    if (!text) return;
    let steps = parsePlan(text, ctx.numPages);
    if (!steps.length) {
      setThinking(true);
      abort.current = new AbortController();
      try {
        steps = await planWithAi(text, ctx.numPages, ctx.ai, abort.current.signal);
      } catch (e) {
        ctx.notify(`L'IA n'a pas pu établir de plan : ${(e as Error).message}`);
      } finally {
        setThinking(false);
      }
    }
    if (!steps.length) {
      setPlan([]);
      return;
    }
    // la signature passe toujours en dernier sur le PDF, les exports après les modifications
    const order = (s: AgentStep) => (s.op === 'sign' ? 2 : s.op === 'protect' ? 1.5 : modifies(s) ? 1 : 3);
    steps = steps.map((s, i) => ({ s, i })).sort((a, b) => order(a.s) - order(b.s) || a.i - b.i).map((x) => x.s);
    setPlan(steps.map((step) => ({ step, on: true })));
  };

  const execute = async () => {
    if (!plan) return;
    const todo = plan.filter((p) => p.on);
    setRunning(true);
    const mark = (i: number, state: 'en cours' | 'ok' | 'erreur', msg?: string) =>
      setPlan((pl) => pl && pl.map((p, k) => (k === plan.indexOf(todo[i]) ? { ...p, state, msg } : p)));
    const base = baseName(ctx.name);
    let b: Uint8Array<ArrayBufferLike> = await ctx.getBytes();
    let changed = false;
    const outputs: Record<string, Uint8Array> = {};
    const view = () => openPdf(b.slice(), () => null);
    for (let i = 0; i < todo.length; i++) {
      const s = todo[i].step;
      mark(i, 'en cours');
      try {
        switch (s.op) {
          case 'ocr': {
            const d = await view();
            b = await makeSearchable(b, d, await ocrPages(d, Array.from({ length: d.numPages }, (_, k) => k), ctx.ocrLang, (m, r) => mark(i, 'en cours', `${Math.round(r * 100)} % ${m}`)));
            break;
          }
          case 'compress': {
            const before = b.length;
            const c = s.level === 'forte' ? await compressRaster(await view(), 110, 0.6) : await optimize(b);
            if (c.length < b.length) b = c;
            mark(i, 'en cours', `${Math.round(before / 1024)} → ${Math.round(b.length / 1024)} Ko`);
            break;
          }
          case 'watermark': b = await addWatermark(b, s.text, { color: '#d32f2f', opacity: 0.18, size: 64 }); break;
          case 'headerfooter': {
            const row: [string, string, string] = ['', s.text, ''];
            b = (await addHeaderFooter(b, { ...DEFAULT_HF, header: s.where === 'header' ? row : ['', '', ''], footer: s.where === 'footer' ? row : ['', '', ''], fileName: ctx.name })).bytes;
            break;
          }
          case 'bates': b = (await addHeaderFooter(b, { ...DEFAULT_HF, header: ['', '', ''], footer: ['', '', '{bates}'], bates: { ...DEFAULT_HF.bates, prefix: s.prefix }, fileName: ctx.name })).bytes; break;
          case 'pagenum': b = await addPageNumbers(b, { format: '{n} / {total}', position: 'bottom-center', size: 10, start: 1 }); break;
          case 'rotate': b = await rotatePages(b, s.pages, s.angle); break;
          case 'delete': b = await deletePages(b, s.pages); break;
          case 'extract': outputs[`${base}-extrait.pdf`] = await extractPages(b, s.pages); break;
          case 'crop': b = await cropPages(b, { top: s.mm, right: s.mm, bottom: s.mm, left: s.mm }, 'all'); break;
          case 'flatten': b = await writeFields(b, {}, true); break;
          case 'strip': b = await stripMeta(b); break;
          case 'pdfa': {
            const r = await toPdfAKeep(b, base);
            b = r.bytes;
            if (r.missingFonts.length) mark(i, 'en cours', `${r.missingFonts.length} police(s) non intégrée(s)`);
            break;
          }
          case 'protect': {
            const pw = s.password || (await ui.prompt('Mot de passe pour protéger le document :', '', { password: true }));
            if (!pw) throw new Error('aucun mot de passe');
            b = await protectPdf(b, pw, pw, { printing: true, modifying: false, copying: false, annotating: true, fillingForms: true, documentAssembly: false });
            break;
          }
          case 'sign': {
            const c = await loadCert();
            if (!c) throw new Error('aucun certificat : Outils → Signature numérique');
            const pw = await ui.prompt(`Mot de passe du certificat « ${c.label} » :`, '', { password: true });
            if (!pw) throw new Error('signature annulée');
            certInfo(c.p12, pw);
            b = await signPdf(b, c.p12, pw, { reason: 'Approbation du document' });
            break;
          }
          case 'convert': {
            const d = await view();
            if (s.to === 'docx') outputs[`${base}.docx`] = new Uint8Array(await (await pdfToDocxRich(d, base)).arrayBuffer());
            if (s.to === 'xlsx') outputs[`${base}.xlsx`] = await pdfToXlsx(d);
            if (s.to === 'pptx') outputs[`${base}.pptx`] = new Uint8Array(await (await pdfToPptx(d, base)).arrayBuffer());
            if (s.to === 'txt') outputs[`${base}.txt`] = new TextEncoder().encode((await extractAllText(d)).map((t) => t.text).join('\n\n\f'));
            if (s.to === 'png')
              for (let k = 0; k < d.numPages; k++) {
                const cv = await renderPageToCanvas(d, k, 150 / 72);
                const blob = await new Promise<Blob>((r) => cv.toBlob((x) => r(x!), 'image/png'));
                outputs[`${base}-p${k + 1}.png`] = new Uint8Array(await blob.arrayBuffer());
              }
            break;
          }
          case 'invoice': {
            const texts = ctx.texts ?? (await extractAllText(await view()));
            const inv = extractInvoice(texts.map((t) => t.text).join('\n'));
            const rows: (string | number)[][] = [['Type', 'Fournisseur', 'N°', 'Date', 'Échéance', 'HT', 'TVA', 'TTC', 'Devise', 'IBAN', 'SIRET']];
            rows.push([inv.type, inv.fournisseur, inv.numero, inv.date, inv.echeance, inv.ht ?? '', inv.tva ?? '', inv.ttc ?? '', inv.devise, inv.iban, inv.siret]);
            const sheets = [{ name: 'Facture', header: true, rows: rows.map((r) => r.map(String)) }];
            const lines = extractStatement(texts);
            if (lines.length) sheets.push({ name: 'Opérations', header: true, rows: [['Date', 'Libellé', 'Débit', 'Crédit', 'Page'], ...lines.map((l) => [l.date, l.libelle, l.debit?.toFixed(2) ?? '', l.credit?.toFixed(2) ?? '', String(l.page + 1)])] });
            outputs[`${base}-compta.xlsx`] = toXlsx(sheets);
            break;
          }
          case 'deadlines': window.dispatchEvent(new CustomEvent('nova:ask-ai', { detail: { action: 'deadlines', text: '' } })); break;
          case 'summary': window.dispatchEvent(new CustomEvent('nova:ask-ai', { detail: { action: 'summarize', text: '' } })); break;
          case 'grayscale': {
            const { toGrayscale } = await import('../pdf/pageTools');
            b = await toGrayscale(await view(), base);
            break;
          }
          case 'booklet': {
            const { booklet } = await import('../pdf/pageTools');
            b = await booklet(b);
            break;
          }
          case 'halves': {
            const { splitPagesInHalf } = await import('../pdf/pageTools');
            b = await splitPagesInHalf(b);
            break;
          }
          case 'accessible': {
            const { accessibleVersion } = await import('../pdf/accessible');
            outputs[`${base}-accessible.pdf`] = (await accessibleVersion(await view(), { title: base })).bytes;
            break;
          }
          case 'translate': window.dispatchEvent(new CustomEvent('nova:translate-doc', { detail: { lang: s.lang } })); break;
        }
        if (modifies(s)) changed = true;
        setPlan((pl) => pl && pl.map((p) => (p === todo[i] || (p.step === s) ? { ...p, state: 'ok' } : p)));
      } catch (e) {
        mark(i, 'erreur', (e as Error).message);
        setRunning(false);
        ctx.notify(`Arrêt à l'étape « ${describe(s)} » : ${(e as Error).message}`);
        return;
      }
    }
    if (changed) await ctx.replace(b, `Assistant : ${todo.filter((t) => modifies(t.step)).map((t) => describe(t.step)).join(', ')}`);
    const names = Object.keys(outputs);
    if (names.length === 1) {
      const n = names[0];
      const type = n.endsWith('.pdf') ? 'application/pdf' : n.endsWith('.png') ? 'image/png' : 'application/octet-stream';
      download(new Blob([outputs[n] as BlobPart], { type }), n, type);
    } else if (names.length > 1) download(new Blob([zipSync(outputs, { level: 0 }) as BlobPart], { type: 'application/zip' }), `${base}-resultats.zip`, 'application/zip');
    setRunning(false);
    ctx.notify(`Terminé : ${todo.length} étape(s)${changed ? ' — Ctrl+Z pour annuler' : ''}.`);
  };

  return (
    <div className="agent-box">
      <div className="agent-input">
        <span className="agent-spark" aria-hidden>✦</span>
        <input
          aria-label="Dites ce que vous voulez faire"
          placeholder="Dites ce que vous voulez faire…"
          value={input}
          onChange={(e) => { setInput(e.target.value); setPlan(null); }}
          onKeyDown={(e) => e.key === 'Enter' && propose()}
          disabled={running}
        />
        <button className="primary" disabled={!input.trim() || thinking || running} onClick={propose}>{thinking ? '…' : 'Préparer'}</button>
      </div>
      {!plan && !input && (
        <div className="chips">
          {EXAMPLES.map((e) => <button key={e} className="chip" onClick={() => { setInput(e); setPlan(null); }}>{e}</button>)}
        </div>
      )}
      {plan && plan.length === 0 && <p className="muted">Je n'ai pas compris. Essayez par exemple : « compresse et protège par mot de passe ».</p>}
      {plan && plan.length > 0 && (
        <div className="agent-plan">
          <small className="muted">Plan proposé — décochez ce que vous ne voulez pas :</small>
          <ol>
            {plan.map((p, i) => (
              <li key={i} className={p.state ? `st-${p.state.replace(' ', '-')}` : ''}>
                <label className="check">
                  <input type="checkbox" checked={p.on} disabled={running} onChange={(e) => setPlan(plan.map((x, k) => (k === i ? { ...x, on: e.target.checked } : x)))} />
                  {describe(p.step)}
                </label>
                <span className="agent-state">{p.state === 'ok' ? '✓' : p.state === 'erreur' ? '⚠︎' : p.state === 'en cours' ? '…' : ''} {p.msg}</span>
              </li>
            ))}
          </ol>
          <div className="row">
            <button className="primary" disabled={running || !plan.some((p) => p.on)} onClick={execute}>{running ? 'En cours…' : 'Exécuter'}</button>
            {!running && <button onClick={() => setPlan(null)}>Annuler</button>}
          </div>
        </div>
      )}
    </div>
  );
}
