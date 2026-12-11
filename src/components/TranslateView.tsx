import { useEffect, useRef, useState } from 'react';
import { translatePdfLayout } from '../pdf/layoutTranslate';
import { makeTranslator, pool, type Translator } from '../ai/translate';
import { get, set } from 'idb-keyval';
import { AbortedError, type AiSettings } from '../ai/llm';
import type { PDFDocumentProxy } from '../pdf/engine';
import { textToPdf, toDocx } from '../pdf/advanced';
import { baseName, download } from '../pdf/tools';
import type { PageText } from '../types';
import { Thumb } from './Thumb';

const LANGS = ['anglais', 'français', 'espagnol', 'allemand', 'italien', 'portugais', 'néerlandais', 'arabe', 'chinois', 'japonais', 'russe'];

/** Traduction de tout le document, page originale et traduction côte à côte. */
export function TranslateView({
  pdf, texts, ai, fingerprint, name, startPage, initialLang, getBytes, onClose,
}: {
  pdf: PDFDocumentProxy;
  texts: PageText[];
  ai: AiSettings;
  fingerprint: string;
  name: string;
  startPage: number;
  initialLang?: string;
  getBytes: () => Promise<Uint8Array>;
  onClose: () => void;
}) {
  const [lang, setLang] = useState(initialLang ?? 'anglais');
  const [tr, setTr] = useState<Record<number, string>>({});
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  const ctrl = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const key = `tr:${fingerprint}:${lang}`;

  useEffect(() => {
    get(key).then((v) => setTr((v as Record<number, string>) ?? {})).catch(() => setTr({}));
  }, [key]);

  useEffect(() => {
    const el = scroller.current?.querySelector(`[data-tp="${startPage}"]`);
    el?.scrollIntoView({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [engine, setEngine] = useState('');
  const translatePage = async (i: number, acc: Record<number, string>, t: Translator) => {
    const src = texts[i]?.text ?? '';
    if (!src.trim()) return { ...acc, [i]: '' };
    setTr((x) => ({ ...x, [i]: '…' }));
    const out = await t.translate(src, ctrl.current?.signal, (partial) => setTr((x) => ({ ...x, [i]: partial })));
    setTr((x) => ({ ...x, [i]: out }));
    acc[i] = out;
    await set(key, { ...acc }).catch(() => {});
    return acc;
  };

  const runAll = async (from: number) => {
    setRunning(true);
    setError(null);
    stop.current = false;
    ctrl.current = new AbortController();
    const acc = { ...tr };
    try {
      const sample = texts.slice(from, from + 3).map((t) => t.text).join(' ');
      const t = await makeTranslator(sample, lang, ai, setStatus);
      setEngine(t.engine);
      const todo = texts.map((x) => x.page).filter((i) => i >= from && !(acc[i] && acc[i] !== '…'));
      let done = 0;
      // plusieurs pages à la fois quand le moteur le permet (traducteur intégré, IA en ligne)
      await pool(todo, t.parallel, async (i) => {
        setStatus(`Page ${i + 1} / ${texts.length} · ${done} faite(s) · moteur : ${t.engine}`);
        if (t.parallel === 1) scroller.current?.querySelector(`[data-tp="${i}"]`)?.scrollIntoView({ block: 'nearest' });
        await translatePage(i, acc, t);
        done++;
      }, () => stop.current);
    } catch (e) {
      if (e instanceof AbortedError) setTr((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v !== '…')));
      else setError((e as Error).message);
    } finally {
      setRunning(false);
      setStatus('');
    }
  };

  const done = texts.filter((t) => tr[t.page] && tr[t.page] !== '…').length;
  const asTexts = (): PageText[] => texts.map((t) => ({ page: t.page, text: tr[t.page] ?? '' }));

  return (
    <div className="overlay translate-view">
      <header className="overlay-bar">
        <b>Traduction côte à côte</b>
        <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={running}>
          {LANGS.map((l) => <option key={l}>{l}</option>)}
        </select>
        {engine && <small className="muted" title="Le plus rapide disponible : traducteur intégré du navigateur, puis IA en ligne, puis IA locale">Moteur : {engine}</small>}
        {running ? (
          <button className="stop-btn" onClick={() => { stop.current = true; ctrl.current?.abort(); }}>⏹ Arrêter</button>
        ) : (
          <button className="primary" onClick={() => runAll(0)}>{done ? 'Continuer la traduction' : 'Traduire tout le document'}</button>
        )}
        <small className="muted">{done}/{texts.length} pages {status && `· ${status.slice(0, 50)}`}</small>
        <span className="spacer" />
        <button
          disabled={running}
          title="Le texte traduit remplace l'original à sa place : colonnes, images et couleurs conservées (langues à alphabet latin)"
          onClick={async () => {
            setRunning(true);
            setError(null);
            ctrl.current = new AbortController();
            try {
              const bytes = await translatePdfLayout(await getBytes(), pdf, lang, ai, (i, n) => setStatus(`mise en page : page ${i + 1}/${n}`), ctrl.current.signal);
              download(bytes, `${baseName(name)}-${lang}-mise-en-page.pdf`);
              setStatus('PDF traduit téléchargé');
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setRunning(false);
            }
          }}
        >
          PDF traduit (mise en page conservée)
        </button>
        <button disabled={!done} onClick={async () => download(await toDocx(asTexts(), `${baseName(name)} (${lang})`), `${baseName(name)}-${lang}.docx`)}>Word</button>
        <button disabled={!done} onClick={async () => download(await textToPdf(asTexts().map((t) => t.text).join('\n\n'), `${baseName(name)} (${lang})`), `${baseName(name)}-${lang}.pdf`)}>PDF</button>
        <button className="icon" onClick={onClose} title="Fermer">✕</button>
      </header>
      {error && <p className="error" style={{ padding: '0 16px' }}>{error}</p>}
      <div className="tv-body" ref={scroller}>
        {texts.map((t) => (
          <div key={t.page} className="tv-row" data-tp={t.page}>
            <div className="tv-orig">
              <Thumb doc={pdf} page={t.page} width={480} />
              <small>Page {t.page + 1}</small>
            </div>
            <div className="tv-trans">
              {tr[t.page] ? (
                tr[t.page].split(/\n{1,}/).map((para, i) => <p key={i}>{para}</p>)
              ) : (
                <button disabled={running} onClick={async () => { setRunning(true); try { ctrl.current = new AbortController(); const tt = await makeTranslator(t.text, lang, ai, setStatus); setEngine(tt.engine); await translatePage(t.page, { ...tr }, tt); } catch (e) { setError((e as Error).message); } setRunning(false); }}>
                  Traduire cette page
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
