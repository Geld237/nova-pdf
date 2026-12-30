import { clickInput } from '../platform';
import { OLLAMA_SUGGESTED } from '../ai/llm';
import { cloudAllowed, getPolicy } from '../policy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AbortedError, aiDiagnostics, chat, lastEngine, customCpuModelName, gpuMarkedBroken, listOllamaModels, resetGpuFlag, setCustomCpuModel, CPU_MODELS, WEBLLM_MODELS, webGpuAvailable, type AiSettings, type ChatMessage } from '../ai/llm';
import { Bm25Index, chunkPages, type Chunk } from '../ai/retrieval';
import { loadSetting, saveSetting } from '../memory';
import { findContradictions, findDeadlines, toIcs, type Contradiction, type Deadline } from '../insights';
import { download } from '../pdf/tools';
import { readability, readabilityMarkdown } from '../readability';
import { isTauri } from '../platform';
import { MindMap, parseOutline, type MapNode } from './MindMap';
import { CloudSettings } from './CloudSettings';
import { CLOUD_PRESETS } from '../ai/llm';
import type { Annotation, PageText } from '../types';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  map?: MapNode;
  deadlines?: Deadline[];
  contra?: Contradiction[];
}

const DEFAULT_RULES = `Paiement à 30 jours maximum
Pas de clause d'exclusivité
Préavis de résiliation de 3 mois maximum
Responsabilité plafonnée au montant du contrat
Pas de reconduction tacite de plus d'un an
Tribunal compétent : mon pays`;

/** Échéances repérées : cases à cocher et export vers l'agenda. */
function DeadlineList({ items, docName, goTo }: { items: Deadline[]; docName: string; goTo: (p: number) => void }) {
  const [on, setOn] = useState<Set<number>>(() => new Set(items.map((_, i) => i).filter((i) => !/passée/.test(items[i].title))));
  if (!items.length) return <p>Aucune échéance datée trouvée dans le document.</p>;
  return (
    <div className="deadlines">
      <p><b>{items.length} échéance(s)</b> repérée(s) :</p>
      <ul>
        {items.map((d, i) => (
          <li key={i}>
            <label className="check">
              <input type="checkbox" checked={on.has(i)} onChange={(e) => { const n = new Set(on); if (e.target.checked) n.add(i); else n.delete(i); setOn(n); }} />
              <b>{d.date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</b> — {d.title}
            </label>
            <button className="link" onClick={() => goTo(d.page)}>[p. {d.page + 1}]</button>
            <small className="muted">{d.context}</small>
          </li>
        ))}
      </ul>
      <button className="primary" disabled={!on.size} onClick={() => {
        const ics = toIcs(items.filter((_, i) => on.has(i)), docName);
        download(new Blob([ics], { type: 'text/calendar' }), `echeances-${docName.replace(/\.pdf$/i, '')}.ics`, 'text/calendar');
      }}>Ajouter à mon agenda (.ics, rappels 7 j et 1 j avant)</button>
    </div>
  );
}

/** Récupère une page web et en extrait le texte lisible (source pour l'analyse multi-documents). */
async function fetchWebPage(url: string): Promise<CorpusDoc> {
  let html: string;
  try {
    if (isTauri) {
      const { fetch: tf } = await import('@tauri-apps/plugin-http');
      html = await (await tf(url, { method: 'GET' })).text();
    } else {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      html = await r.text();
    }
  } catch {
    throw new Error(
      isTauri
        ? `Impossible de lire ${url} (hors ligne ou adresse invalide).`
        : `Le site refuse d'être lu depuis le navigateur (protection CORS). Utilisez l'application de bureau, ou copiez le texte de la page et collez-le dans ce champ.`,
    );
  }
  const d = new DOMParser().parseFromString(html, 'text/html');
  d.querySelectorAll('script,style,noscript,nav,footer,header,aside,form,svg,iframe').forEach((e) => e.remove());
  const main = d.querySelector('article') ?? d.querySelector('main') ?? d.body;
  const blocks = Array.from(main?.querySelectorAll('h1,h2,h3,h4,p,li,td,blockquote,pre') ?? []).map((e) => e.textContent?.replace(/\s+/g, ' ').trim() ?? '').filter((t) => t.length > 1);
  const text = (blocks.length > 3 ? blocks.join('\n') : main?.textContent?.replace(/\s+/g, ' ') ?? '').trim();
  if (text.length < 40) throw new Error('Aucun texte lisible sur cette page.');
  return textDoc(`web:${url}`, `🌐 ${d.title?.trim() || new URL(url).hostname}`, text);
}

/** Découpe un long texte en « pages » de ~2500 caractères pour l'indexation. */
function textDoc(id: string, name: string, text: string): CorpusDoc {
  const texts: PageText[] = [];
  for (let i = 0, k = 0; i < text.length; k++) {
    let end = Math.min(text.length, i + 2500);
    const nl = text.lastIndexOf('\n', end);
    if (end < text.length && nl > i + 1200) end = nl;
    texts.push({ page: k, text: text.slice(i, end) });
    i = end;
  }
  return { id, name, texts };
}

interface Props {
  texts: PageText[] | null;
  currentPage: number;
  annotations: Annotation[];
  settings: AiSettings;
  setSettings: (s: AiSettings) => void;
  goTo: (p: number) => void;
  onToNotes: (text: string) => void;
  /** Documents pour les questions multi-documents (onglets ouverts ou bibliothèque). */
  corpus: (scope: 'tabs' | 'library') => Promise<CorpusDoc[]>;
  openAt: (docId: string, page: number) => void;
  docName?: string;
  /** chapitres du document (sommaire) : le résumé avance chapitre par chapitre */
  chapters?: { title: string; page: number }[];
}

export interface CorpusDoc {
  id: string;
  name: string;
  texts: PageText[];
}

type Scope = 'doc' | 'tabs' | 'library';

const SYSTEM =
  "Tu es l'assistant de lecture de Nova PDF. Tu réponds dans la langue de l'utilisateur, de façon précise et concise. " +
  "Tu t'appuies uniquement sur les extraits du document fournis. Après chaque affirmation, cite la page entre crochets, " +
  "par exemple [p. 3]. Si l'information n'est pas dans les extraits, dis-le.";

const BUDGET = 5500; // caractères de contexte par appel (petits modèles locaux)

export function AIPanel(p: Props) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; ratio: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [lang, setLang] = useState('anglais');
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [diag, setDiag] = useState<Awaited<ReturnType<typeof aiDiagnostics>> | null>(null);
  useEffect(() => {
    if (showSettings) aiDiagnostics(p.settings.ollamaUrl).then(setDiag);
  }, [showSettings, p.settings.ollamaUrl]);
  const abort = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stopped = useRef(false);
  const stop = () => {
    stopped.current = true;
    abort.current?.abort();
    setProgress(null);
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);
  const [scope, setScope] = useState<Scope>('doc');
  const [corpusDocs, setDocs] = useState<CorpusDoc[]>([]);
  const [webDocs, setWebDocs] = useState<CorpusDoc[]>([]);
  const docs = useMemo(() => [...corpusDocs, ...webDocs], [corpusDocs, webDocs]);
  const [webUrl, setWebUrl] = useState('');
  const [webBusy, setWebBusy] = useState(false);
  const [role, setRole] = useState('client / acheteur');
  const [rules, setRules] = useState<string>(() => loadSetting('clauseRules', DEFAULT_RULES));
  const [rulesOpen, setRulesOpen] = useState(false);
  // résumé de la page affichée, mis à jour au fil de la lecture
  const [live, setLive] = useState<boolean>(() => loadSetting('liveSummary', false));
  const [liveText, setLiveText] = useState<Record<number, string>>({});
  useEffect(() => {
    if (!live || !p.texts || liveText[p.currentPage] != null) return;
    const page = p.currentPage;
    const txt = p.texts[page]?.text ?? '';
    if (txt.trim().length < 80) {
      setLiveText((m) => ({ ...m, [page]: 'Page sans texte suffisant.' }));
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      chat(p.settings, [{ role: 'system', content: 'Résume la page en UNE phrase de 25 mots maximum, dans la langue du texte.' }, { role: 'user', content: txt.slice(0, 4000) }], () => {}, () => {}, ctrl.signal, 'Résumé de la page')
        .then((out) => setLiveText((m) => ({ ...m, [page]: out.trim() })))
        .catch(() => {});
    }, 1200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [live, p.currentPage, p.texts]); // eslint-disable-line react-hooks/exhaustive-deps
  const addWeb = async () => {
    const v = webUrl.trim();
    if (!v) return;
    setError(null);
    setWebBusy(true);
    try {
      const d = /^https?:\/\//i.test(v) ? await fetchWebPage(v) : /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v) ? await fetchWebPage(`https://${v}`) : textDoc(`txt:${Date.now()}`, `📝 Texte collé (${v.slice(0, 24)}…)`, v);
      setWebDocs((w) => [...w.filter((x) => x.id !== d.id), d]);
      setSelected((s) => new Set([...s, d.id]));
      setWebUrl('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWebBusy(false);
    }
  };
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (scope === 'doc') return;
    p.corpus(scope).then((d) => {
      setDocs(d);
      // bibliothèque : on interroge tous les documents ; onglets : les 8 premiers
      setSelected(new Set((scope === 'library' ? d : d.slice(0, 8)).map((x) => x.id)));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  const active = docs.filter((d) => selected.has(d.id));
  const multiIndex = useMemo(() => {
    if (scope === 'doc' || !active.length) return null;
    const chunks: (Chunk & { doc: number })[] = [];
    active.forEach((d, k) => chunkPages(d.texts).forEach((c) => chunks.push({ ...c, id: chunks.length, doc: k })));
    return new Bm25Index(chunks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, docs, selected]);
  const legend = active.map((d, k) => `D${k + 1} = « ${d.name} »`).join('\n');

  const index = useMemo(() => (p.texts ? new Bm25Index(chunkPages(p.texts)) : null), [p.texts]);
  const totalChars = p.texts?.reduce((n, t) => n + t.text.length, 0) ?? 0;

  const update = (s: Partial<AiSettings>) => {
    const next = { ...p.settings, ...s };
    p.setSettings(next);
    saveSetting('ai', next);
  };

  /** Lance un appel au modèle et affiche la réponse en streaming. */
  const run = async (userLabel: string, messages: ChatMessage[], silentUser = false): Promise<string> => {
    if (stopped.current) return '';
    setError(null);
    setBusy(true);
    abort.current = new AbortController();
    if (!silentUser) setMsgs((m) => [...m, { role: 'user', content: userLabel }]);
    setMsgs((m) => [...m, { role: 'assistant', content: '' }]);
    try {
      const out = await chat(
        p.settings,
        messages,
        (t) =>
          setMsgs((m) => {
            const c = [...m];
            c[c.length - 1] = { role: 'assistant', content: c[c.length - 1].content + t };
            return c;
          }),
        (text, ratio) => setProgress(ratio >= 1 ? null : { text, ratio }),
        abort.current.signal,
        userLabel,
      );
      setProgress(null);
      return out;
    } catch (e) {
      if (e instanceof AbortedError || stopped.current) {
        stopped.current = true;
        setMsgs((m) => {
          const last = m[m.length - 1];
          if (last?.role !== 'assistant') return m;
          return last.content ? [...m.slice(0, -1), { ...last, content: `${last.content} … (arrêté)` }] : m.slice(0, -1);
        });
      } else {
        setMsgs((m) => (m[m.length - 1]?.content === '' ? m.slice(0, -1) : m));
        setError((e as Error).message);
      }
      setProgress(null);
      return '';
    } finally {
      setBusy(false);
    }
  };

  const pagesText = (pages: PageText[]) => pages.map((t) => `[p. ${t.page + 1}]\n${t.text}`).join('\n\n');

  const summarizeDoc = async () => {
    stopped.current = false;
    if (!p.texts) return;
    const ch = (p.chapters ?? []).filter((c) => c.page >= 0).sort((a, b) => a.page - b.page);
    const useChapters = ch.length >= 2 && totalChars > BUDGET / 2;
    if (totalChars <= BUDGET && !useChapters) {
      await run('Résume ce document', [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Document :\n${pagesText(p.texts)}\n\nFais un résumé structuré (titre, 5 à 8 points clés, conclusion), avec les pages citées.` },
      ]);
      return;
    }
    // Résumé progressif : chapitre par chapitre (ou par groupes de pages), affiché au fur et à mesure, puis synthèse.
    const groups: PageText[][] = [];
    const titles: string[] = [];
    if (useChapters) {
      for (let i = 0; i < ch.length; i++) {
        const end = i + 1 < ch.length ? ch[i + 1].page : p.texts.length;
        const pages = p.texts.filter((t) => t.page >= ch[i].page && t.page < Math.max(end, ch[i].page + 1));
        if (!pages.length) continue;
        // un long chapitre est découpé pour tenir dans la mémoire du modèle
        let part: PageText[] = [];
        let size = 0;
        let k = 0;
        for (const t of pages) {
          if (size + t.text.length > BUDGET && part.length) {
            groups.push(part);
            titles.push(`${ch[i].title}${++k > 1 ? ` (suite ${k})` : ''}`);
            part = [];
            size = 0;
          }
          part.push({ ...t, text: t.text.slice(0, BUDGET) });
          size += Math.min(t.text.length, BUDGET);
        }
        if (part.length) {
          groups.push(part);
          titles.push(`${ch[i].title}${k ? ` (suite ${k + 1})` : ''}`);
        }
      }
    }
    if (!groups.length) {
    let cur: PageText[] = [];
    let n = 0;
    for (const t of p.texts) {
      if (n + t.text.length > BUDGET && cur.length) {
        groups.push(cur);
        cur = [];
        n = 0;
      }
      cur.push({ ...t, text: t.text.slice(0, BUDGET) });
      n += Math.min(t.text.length, BUDGET);
    }
    if (cur.length) groups.push(cur);
    }
    const MAX = useChapters ? 24 : 10;
    const idx = groups.length > MAX ? Array.from({ length: MAX }, (_, i) => Math.floor((i * groups.length) / MAX)) : groups.map((_, i) => i);
    const picked = idx.map((i) => groups[i]);
    setMsgs((m) => [...m, { role: 'user', content: `Résume ce document (${p.texts!.length} pages, ${useChapters ? `chapitre par chapitre` : `en ${picked.length} parties`})` }]);
    const partials: string[] = [];
    for (let i = 0; i < picked.length; i++) {
      const g = picked[i];
      const range = `p. ${g[0].page + 1}–${g[g.length - 1].page + 1}`;
      const label = useChapters ? `📖 ${titles[idx[i]]} (${range}) — ${i + 1}/${picked.length}` : `📄 Partie ${i + 1}/${picked.length} (${range})`;
      const out = await run(label, [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Extrait :\n${pagesText(g)}\n\nRésume cet extrait en 3 à 5 puces, en citant les pages.` },
      ]);
      if (!out) return;
      partials.push(`${label}\n${out}`);
    }
    await run('✦ Synthèse finale', [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Voici les résumés partiels d'un document :\n\n${partials.join('\n\n').slice(0, BUDGET * 1.2)}\n\nRédige la synthèse globale : une phrase d'ensemble, puis 6 à 8 points clés avec pages citées.` },
    ]);
  };

  const pageAction = (instruction: string, label: string) => {
    stopped.current = false;
    const t = p.texts?.[p.currentPage];
    if (!t?.text) {
      setError("Cette page n'a pas de texte extractible (scan ?). Lancez l'OCR dans Outils.");
      return;
    }
    return run(label, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Page ${p.currentPage + 1} :\n${t.text.slice(0, BUDGET)}\n\n${instruction}` },
    ]);
  };

  const explainSelection = () => {
    stopped.current = false;
    const sel = window.getSelection()?.toString().trim();
    if (!sel) {
      setError('Sélectionnez d’abord un passage dans le document.');
      return;
    }
    const ctx = p.texts?.[p.currentPage]?.text.slice(0, 3000) ?? '';
    run(`Explique : « ${sel.slice(0, 120)}${sel.length > 120 ? '…' : ''} »`, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Contexte (page ${p.currentPage + 1}) :\n${ctx}\n\nExplique simplement ce passage, définis les termes techniques et donne un exemple :\n« ${sel} »` },
    ]);
  };

  // Commandes reçues du menu contextuel (« Expliquer », « Traduire », « Résumer »)
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { action: 'explain' | 'translate' | 'ask' | 'proofread' | 'rephrase' | 'summarize' | 'deadlines' | 'contradictions' | 'mindmap'; text: string };
      stopped.current = false;
      setScope('doc');
      if (d.action === 'summarize') summarizeDoc();
      else if (d.action === 'deadlines') deadlines();
      else if (d.action === 'contradictions') contradictions();
      else if (d.action === 'mindmap') mindMap();
      else if (d.action === 'explain') {
        const ctx = p.texts?.[p.currentPage]?.text.slice(0, 3000) ?? '';
        run(`Explique : « ${d.text.slice(0, 120)}${d.text.length > 120 ? '…' : ''} »`, [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Contexte (page ${p.currentPage + 1}) :\n${ctx}\n\nExplique simplement ce passage, définis les termes techniques et donne un exemple :\n« ${d.text} »` },
        ]);
      } else if (d.action === 'proofread') {
        run(`Corriger : « ${d.text.slice(0, 80)}${d.text.length > 80 ? '…' : ''} »`, [
          { role: 'system', content: "Tu es correcteur professionnel. Corrige l'orthographe, la grammaire, la ponctuation et la typographie du texte, dans sa langue, sans changer le sens ni le style. Réponds d'abord par le texte corrigé, puis une ligne vide, puis « Corrections : » et la liste courte des changements." },
          { role: 'user', content: d.text },
        ]);
      } else if (d.action === 'rephrase') {
        run(`Reformuler : « ${d.text.slice(0, 80)}${d.text.length > 80 ? '…' : ''} »`, [
          { role: 'system', content: "Tu reformules des textes dans leur langue d'origine. Propose trois versions numérotées : 1. plus claire et simple, 2. plus formelle, 3. plus concise. Garde le sens exact. Réponds uniquement par les trois versions." },
          { role: 'user', content: d.text },
        ]);
      } else if (d.action === 'translate') {
        run(`Traduire : « ${d.text.slice(0, 80)}… »`, [
          { role: 'system', content: 'Tu es un traducteur. Traduis fidèlement en français si le texte est dans une autre langue, sinon en anglais. Réponds uniquement par la traduction.' },
          { role: 'user', content: d.text },
        ]);
      } else setInput(d.text);
    };
    window.addEventListener('nova:ai', h);
    return () => window.removeEventListener('nova:ai', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.texts, p.currentPage, p.settings]);

  const flashcards = () => {
    stopped.current = false;
    const hl = p.annotations.filter((a) => a.text && (a.kind === 'highlight' || a.kind === 'note'));
    const source = hl.length
      ? hl.map((a) => `[p. ${a.page + 1}] ${a.text}`).join('\n')
      : p.texts?.[p.currentPage]?.text ?? '';
    run(hl.length ? `Fiches de révision à partir de mes ${hl.length} surlignages` : `Fiches de révision (page ${p.currentPage + 1})`, [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `${source.slice(0, BUDGET)}\n\nCrée 6 à 10 fiches de révision au format :\nQ : question\nR : réponse courte [p. N]` },
    ]);
  };

  /** Extrait représentatif du document qui tient dans le budget (début de chaque page). */
  const sampleDoc = () => {
    if (!p.texts) return '';
    const per = Math.max(200, Math.floor(BUDGET / Math.max(1, p.texts.length)));
    return p.texts.map((t) => `[p. ${t.page + 1}] ${t.text.slice(0, per)}`).join('\n').slice(0, BUDGET);
  };

  const mindMap = async () => {
    stopped.current = false;
    if (!p.texts) return;
    const ch = (p.chapters ?? []).filter((c) => c.page >= 0).slice(0, 30);
    const out = await run('Carte mentale du document', [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `${ch.length ? `Sommaire :\n${ch.map((c) => `- ${c.title} [p. ${c.page + 1}]`).join('\n')}\n\n` : ''}Document :\n${sampleDoc()}\n\n` +
          'Construis la carte mentale de ce document. Réponds UNIQUEMENT par un plan Markdown :\n# Sujet central (quelques mots)\n## Branche principale (4 à 7 branches)\n- idée (2 à 4 par branche, 8 mots maximum) [p. N]\n  - détail éventuel [p. N]',
      },
    ]);
    if (!out) return;
    const tree = parseOutline(out, p.chapters?.[0]?.title ?? 'Document');
    if (!tree.children.length) return;
    setMsgs((m) => {
      const c = [...m];
      c[c.length - 1] = { ...c[c.length - 1], map: tree };
      return c;
    });
  };

  const deadlines = () => {
    if (!p.texts) return;
    setMsgs((m) => [...m, { role: 'user', content: 'Échéances du document' }, { role: 'assistant', content: '', deadlines: findDeadlines(p.texts!) }]);
  };

  const contradictions = async () => {
    if (!p.texts) return;
    stopped.current = false;
    const found = findContradictions(p.texts);
    const text = found.length
      ? `${found.length} incohérence(s) possible(s) :\n\n| Sujet | Valeurs trouvées |\n|---|---|\n${found.map((c) => `| ${c.subject} | ${c.values.map((v) => `${v.value} [p. ${v.page + 1}]`).join(' · ')} |`).join('\n')}`
      : 'Aucune incohérence de chiffres, de durées ou de montants repérée entre les pages.';
    setMsgs((m) => [...m, { role: 'user', content: 'Repérer les incohérences' }, { role: 'assistant', content: text, contra: found }]);
  };

  const verifyContradictions = (found: Contradiction[]) =>
    run('Vérifier ces incohérences', [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Voici des valeurs différentes trouvées pour un même sujet dans un document :\n${found.map((c) => `- ${c.subject} :\n${c.values.map((v) => `  • ${v.value} (p. ${v.page + 1}) : « ${v.context} »`).join('\n')}`).join('\n')}\n\nPour chacune, dis s'il s'agit d'une vraie contradiction ou d'une différence normale (sujets différents), et ce qu'il faut corriger.` },
    ]);

  const checkRules = async () => {
    stopped.current = false;
    if (!p.texts) return;
    saveSetting('clauseRules', rules);
    const lines = rules.split('\n').map((l) => l.trim()).filter(Boolean);
    const sys = `${SYSTEM} Tu vérifies un contrat par rapport aux règles personnelles de l'utilisateur. Tu n'es pas un avocat.`;
    const ask = `Mes règles :\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\nTableau Markdown : | Règle | Verdict (✅ respectée / ❌ non respectée / ⚠️ non traitée) | Clause et page | Que demander |`;
    const sample = p.texts.map((t) => `[p. ${t.page + 1}] ${t.text}`).join('\n').slice(0, BUDGET);
    await run(`Vérifier avec ma grille (${lines.length} règles)`, [{ role: 'system', content: sys }, { role: 'user', content: `Contrat :\n${sample}\n\n${ask}` }]);
  };

  const contractReview = async () => {
    stopped.current = false;
    if (!p.texts) return;
    const groups: PageText[][] = [];
    let cur: PageText[] = [];
    let n = 0;
    for (const t of p.texts) {
      if (n + t.text.length > BUDGET && cur.length) {
        groups.push(cur);
        cur = [];
        n = 0;
      }
      cur.push({ ...t, text: t.text.slice(0, BUDGET) });
      n += Math.min(t.text.length, BUDGET);
    }
    if (cur.length) groups.push(cur);
    const sys = `${SYSTEM} Tu es juriste et tu relis un contrat en défendant les intérêts de la partie suivante : ${role}. Tu n'es pas un avocat : signale ce qui mérite une vérification professionnelle.`;
    const ask = 'Tableau Markdown des clauses à risque ou défavorables : | Clause | Page | Risque (élevé / moyen / faible) | Pourquoi | Suggestion de modification |. Puis signale les clauses habituelles absentes.';
    if (groups.length === 1) {
      await run(`Revue de contrat (point de vue : ${role})`, [{ role: 'system', content: sys }, { role: 'user', content: `Contrat :\n${pagesText(groups[0])}\n\n${ask}` }]);
      return;
    }
    const picked = groups.slice(0, 10);
    setMsgs((m) => [...m, { role: 'user', content: `Revue de contrat (point de vue : ${role}, ${picked.length} parties)` }]);
    const partial: string[] = [];
    for (let i = 0; i < picked.length; i++) {
      const g = picked[i];
      const out = await run(`Partie ${i + 1}/${picked.length} (p. ${g[0].page + 1}–${g[g.length - 1].page + 1})`, [
        { role: 'system', content: sys },
        { role: 'user', content: `Extrait du contrat :\n${pagesText(g)}\n\nListe en puces les clauses à risque pour ${role} : clause, page, niveau de risque, raison.` },
      ], true);
      if (!out) return;
      partial.push(out);
    }
    await run('✦ Tableau des risques', [
      { role: 'system', content: sys },
      { role: 'user', content: `Analyses partielles :\n${partial.join('\n\n').slice(0, BUDGET * 1.3)}\n\n${ask}` },
    ], true);
  };

  const MULTI_SYSTEM =
    "Tu es l'assistant de recherche de Nova PDF. Tu compares et croises plusieurs documents. Réponds dans la langue de l'utilisateur. " +
    "Appuie-toi uniquement sur les extraits fournis et cite chaque affirmation sous la forme [D2, p. 4] (document, page). " +
    "Signale clairement les contradictions et les différences entre documents.";

  const askMulti = async (q: string) => {
    if (!multiIndex) return;
    const ctx = multiIndex.search(q, 10) as (Chunk & { doc: number })[];
    // au moins un extrait par document si possible
    // au moins un extrait par document, quand il y en a peu (comparaison) ; sinon les plus pertinents
    if (active.length <= 6)
    for (let k = 0; k < active.length; k++)
      if (!ctx.some((c) => c.doc === k)) {
        const first = (multiIndex.chunks as (Chunk & { doc: number })[]).find((c) => c.doc === k);
        if (first) ctx.push(first);
      }
    let used = 0;
    const extracts = ctx
      .filter((c) => (used += Math.min(c.text.length, 700)) <= BUDGET + 600)
      .map((c) => `[D${c.doc + 1}, p. ${c.page + 1}]\n${c.text.slice(0, 700)}`)
      .join('\n---\n');
    await run(q, [
      { role: 'system', content: MULTI_SYSTEM },
      { role: 'user', content: `Documents :\n${legend}\n\nExtraits :\n${extracts}\n\nQuestion : ${q}` },
    ]);
  };

  /** Analyse document par document puis synthèse (comparaison de contrats, revue de littérature). */
  const crossAnalysis = async (kind: 'contracts' | 'review') => {
    stopped.current = false;
    if (active.length < 2) {
      setError('Sélectionnez au moins deux documents.');
      return;
    }
    const grid =
      kind === 'contracts'
        ? 'parties, objet, durée et date d’effet, prix et modalités de paiement, résiliation et préavis, responsabilité et garanties, confidentialité, pénalités, clauses inhabituelles'
        : 'question / objectif, méthode, échantillon ou données, principaux résultats, limites, apport';
    setMsgs((m) => [...m, { role: 'user', content: kind === 'contracts' ? `Comparer ${active.length} contrats` : `Revue de littérature (${active.length} documents)` }]);
    const parts: string[] = [];
    for (let k = 0; k < active.length; k++) {
      const d = active[k];
      let text = '';
      for (const t of d.texts) {
        if (text.length > BUDGET) break;
        text += `[p. ${t.page + 1}] ${t.text}\n`;
      }
      const out = await run(`D${k + 1} — ${d.name}`, [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Document « ${d.name} » :\n${text.slice(0, BUDGET)}\n\nExtrais en puces courtes : ${grid}. Cite les pages. Écris « non précisé » si absent.` },
      ], true);
      if (!out) return;
      parts.push(`D${k + 1} « ${d.name} » :\n${out}`);
    }
    await run('Synthèse comparative', [
      { role: 'system', content: MULTI_SYSTEM },
      {
        role: 'user',
        content: `${parts.join('\n\n').slice(0, BUDGET * 1.4)}\n\n${
          kind === 'contracts'
            ? 'Fais un tableau Markdown comparant les contrats ligne par ligne (une colonne par document), puis liste les différences importantes et les points de vigilance.'
            : 'Fais un tableau Markdown de synthèse (une ligne par document), puis rédige une synthèse : convergences, divergences, lacunes de la littérature.'
        }`,
      },
    ], true);
  };

  const ask = async (override?: string) => {
    stopped.current = false;
    const q = (override ?? input).trim();
    if (scope !== 'doc') {
      if (!q) return;
      setInput('');
      await askMulti(q);
      return;
    }
    if (!q || !index) return;
    setInput('');
    let ctx = index.search(q, 6);
    if (!ctx.length) ctx = index.chunks.filter((c) => c.page === p.currentPage).slice(0, 4);
    let used = 0;
    const extracts = ctx
      .filter((c) => (used += c.text.length) <= BUDGET)
      .map((c) => `[p. ${c.page + 1}]\n${c.text}`)
      .join('\n---\n');
    const history = msgs.slice(-4).map((m) => ({ role: m.role, content: m.content.slice(0, 800) }) as ChatMessage);
    await run(q, [
      { role: 'system', content: SYSTEM },
      ...history,
      { role: 'user', content: `Extraits du document :\n${extracts}\n\nQuestion : ${q}` },
    ]);
  };

  return (
    <div className="panel ai-panel">
      <header className="panel-head">
        <h2>Assistant IA local</h2>
        <button className="icon" title="Réglages" onClick={() => setShowSettings((s) => !s)}>
          ⚙
        </button>
      </header>
      <div className="ai-scroll" ref={scrollRef}>
      <p className="privacy">🔒 Tout reste sur votre appareil : aucun texte n'est envoyé sur Internet.</p>

      <div className="seg">
        <button className={scope === 'doc' ? 'active' : ''} onClick={() => setScope('doc')}>Ce document</button>
        <button className={scope === 'tabs' ? 'active' : ''} onClick={() => setScope('tabs')}>Onglets ouverts</button>
        <button className={scope === 'library' ? 'active' : ''} onClick={() => setScope('library')}>Bibliothèque</button>
      </div>
      {scope !== 'doc' && (
        <div className="corpus">
          {docs.length === 0 && <p className="muted">Aucun document {scope === 'tabs' ? 'ouvert' : 'dans la bibliothèque'}. Vous pouvez ajouter des pages web ci-dessous.</p>}
          {docs.map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox"
                checked={selected.has(d.id)}
                onChange={(e) => {
                  const n = new Set(selected);
                  if (e.target.checked) n.add(d.id);
                  else n.delete(d.id);
                  setSelected(n);
                }}
              />
              <b>D{active.findIndex((a) => a.id === d.id) + 1 || '–'}</b> {d.name} <small className="muted">({d.texts.length} p.)</small>
            </label>
          ))}
          <div className="row web-src">
            <input
              aria-label="Adresse d'une page web ou texte à ajouter"
              placeholder="＋ Page web (https://…) ou texte collé"
              value={webUrl}
              onChange={(e) => setWebUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addWeb()}
            />
            <button disabled={webBusy || !webUrl.trim()} onClick={addWeb}>{webBusy ? '…' : 'Ajouter'}</button>
          </div>
          <div className="row">
            <button disabled={busy || active.length < 2} onClick={() => crossAnalysis('contracts')}>Comparer (contrats)</button>
            <button disabled={busy || active.length < 2} onClick={() => crossAnalysis('review')}>Revue de littérature</button>
          </div>
        </div>
      )}

      {showSettings && (
        <div className="ai-settings">
          {diag && (
            <ul className="diag">
              <li className={diag.webgpu ? 'ok' : 'ko'}>{diag.webgpu ? '✓' : '✗'} Carte graphique accessible (WebGPU)</li>
              {diag.webgpu && <li className="ok">{diag.f16 ? '✓ Calcul 16 bits disponible' : '✓ Mode 32 bits utilisé automatiquement'}</li>}
              <li className={diag.ollama ? 'ok' : diag.ollamaBlocked ? 'ko' : 'muted'}>
                {diag.ollama
                  ? `✓ Ollama détecté (${diag.ollamaModels.length ? diag.ollamaModels.join(', ') : 'aucun modèle installé'})`
                  : diag.ollamaBlocked
                    ? '✗ Ollama est lancé mais refuse l’accès depuis cette page'
                    : '– Ollama non détecté'}
              </li>
            </ul>
          )}
          {diag?.ollama && !diag.ollamaModels.length && (
            <p className="warn">Ollama n'a aucun modèle : ouvrez un terminal et tapez « ollama pull qwen2.5:3b ».</p>
          )}
          {diag?.ollamaBlocked && (
            <p className="warn">
              Pour autoriser Nova PDF (version web) : fermez Ollama, puis dans un terminal tapez <code>setx OLLAMA_ORIGINS "*"</code> (Windows) ou{' '}
              <code>launchctl setenv OLLAMA_ORIGINS "*"</code> (Mac), et relancez Ollama. L'application de bureau n'a pas besoin de ce réglage.
            </p>
          )}
          {diag && !diag.webgpu && !diag.ollama && (
            <p className="warn">
              Aucun moteur local disponible. Installez <a href="https://ollama.com/download" target="_blank" rel="noreferrer">Ollama</a> (gratuit), puis
              lancez « ollama pull qwen2.5:3b » : Nova PDF l'utilisera automatiquement.
            </p>
          )}
          <label>
            Moteur
            <select value={p.settings.provider} disabled={!!getPolicy().ai?.lock} title={getPolicy().ai?.lock ? `Réglage fixé par ${getPolicy().organisation ?? 'votre organisation'}` : undefined} onChange={(e) => update({ provider: e.target.value as AiSettings['provider'] })}>
              <option value="auto">Automatique (recommandé)</option>
              <option value="webllm">Carte graphique (WebGPU) — rapide</option>
              <option value="cpu">Processeur — fonctionne partout, plus lent</option>
              <option value="ollama">Ollama sur cet ordinateur</option>
              {cloudAllowed() && <option value="cloud">En ligne (clé gratuite : Gemini, Groq, Mistral…) — rapide, tous appareils</option>}
            </select>
          </label>
          {p.settings.provider === 'cloud' && <CloudSettings s={p.settings} update={(x) => update({ cloudPreset: p.settings.cloudPreset ?? CLOUD_PRESETS[0].id, cloudUrl: p.settings.cloudUrl ?? CLOUD_PRESETS[0].url, cloudModel: p.settings.cloudModel ?? CLOUD_PRESETS[0].model, ...x })} />}
          {p.settings.provider === 'auto' && (
            <p className="muted">Ollama s'il est installé, sinon la carte graphique, sinon le processeur. Bascule automatiquement si la carte graphique plante.</p>
          )}
          {gpuMarkedBroken() && (
            <p className="warn">
              La carte graphique a planté lors d'un essai précédent : le processeur est utilisé.{' '}
              <button className="link" onClick={() => { resetGpuFlag(); aiDiagnostics(p.settings.ollamaUrl).then(setDiag); }}>Réessayer la carte graphique</button>
            </p>
          )}
          {(p.settings.provider === 'webllm' || p.settings.provider === 'auto') && (
            <label>
              Modèle (carte graphique)
              <select value={p.settings.webllmModel} onChange={(e) => update({ webllmModel: e.target.value })}>
                {WEBLLM_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>
          )}
          {(p.settings.provider === 'cpu' || p.settings.provider === 'auto') && (
            <>
              <label>
                Modèle (processeur)
                <select value={p.settings.cpuModel} onChange={(e) => update({ cpuModel: e.target.value })}>
                  {CPU_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </label>
              <button
                onClick={() => {
                  const i = document.createElement('input');
                  i.type = 'file';
                  i.accept = '.gguf';
                  i.onchange = () => {
                    setCustomCpuModel(i.files?.[0]);
                    setError(null);
                    setDiag((d) => (d ? { ...d } : d));
                  };
                  clickInput(i);
                }}
              >
                Utiliser un fichier modèle .gguf de mon ordinateur…
              </button>
              {customCpuModelName() && <small className="muted">Modèle personnalisé : {customCpuModelName()}</small>}
            </>
          )}
          {p.settings.provider === 'webllm' && !webGpuAvailable() && <p className="warn">WebGPU indisponible ici : choisissez « Automatique » ou « Processeur ».</p>}
          {p.settings.provider !== 'ollama' ? (
            <p className="muted">Le modèle est téléchargé une seule fois puis conservé sur l'appareil.</p>
          ) : (
            <>
              <label>
                Adresse
                <input value={p.settings.ollamaUrl} onChange={(e) => update({ ollamaUrl: e.target.value })} />
              </label>
              <label>
                Modèle
                <input list="ollama-models" value={p.settings.ollamaModel} onChange={(e) => update({ ollamaModel: e.target.value })} />
                <datalist id="ollama-models">
                  {ollamaModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                  {OLLAMA_SUGGESTED.filter((m) => !ollamaModels.includes(m.id)).map((m) => (
                    <option key={m.id} value={m.id} label={m.label} />
                  ))}
                </datalist>
              </label>
              <details>
                <summary>Modèles conseillés</summary>
                <ul className="muted" style={{ fontSize: 12.5, paddingLeft: 16 }}>
                  {OLLAMA_SUGGESTED.map((m) => (
                    <li key={m.id}>
                      <code>ollama pull {m.id}</code> — {m.label}
                    </li>
                  ))}
                </ul>
              </details>
              <button
                onClick={() =>
                  listOllamaModels(p.settings.ollamaUrl)
                    .then(setOllamaModels)
                    .catch(() => setError('Ollama injoignable (voir README pour OLLAMA_ORIGINS).'))
                }
              >
                Détecter les modèles
              </button>
            </>
          )}
        </div>
      )}

      <div className="ai-actions" style={{ display: scope === 'doc' ? undefined : 'none' }}>
        <button disabled={busy || !p.texts} onClick={summarizeDoc}>Résumer le document</button>
        <button disabled={busy || !p.texts} onClick={() => pageAction('Résume cette page en 3 à 5 puces.', `Résume la page ${p.currentPage + 1}`)}>
          Résumer la page
        </button>
        <button disabled={busy} onClick={explainSelection}>Expliquer la sélection</button>
        <button disabled={busy || !p.texts} onClick={flashcards}>Fiches de révision</button>
        <button disabled={busy || !p.texts} onClick={mindMap}>Carte mentale</button>
        <span className="translate">
          <button disabled={busy || !p.texts} onClick={contractReview}>Revue de contrat pour</button>
          <select aria-label="Point de vue de la revue" value={role} onChange={(e) => setRole(e.target.value)}>
            {['client / acheteur', 'prestataire / vendeur', 'salarié', 'employeur', 'locataire', 'bailleur', 'partie neutre'].map((r) => <option key={r}>{r}</option>)}
          </select>
        </span>
        <button disabled={busy || !p.texts} onClick={() => setRulesOpen(!rulesOpen)}>Ma grille de clauses…</button>
        {rulesOpen && (
          <div className="rules-box">
            <small className="muted">Vos exigences, une par ligne. Chaque contrat est comparé à cette grille (mémorisée sur cet appareil).</small>
            <textarea aria-label="Ma grille de clauses" rows={6} value={rules} onChange={(e) => setRules(e.target.value)} />
            <div className="row">
              <button className="primary" disabled={busy || !p.texts} onClick={checkRules}>Vérifier ce contrat avec ma grille</button>
              <button className="link" onClick={() => setRules(DEFAULT_RULES)}>Exemple</button>
            </div>
          </div>
        )}
        <button disabled={busy || !p.texts} onClick={deadlines}>Échéances → agenda</button>
        <button disabled={busy || !p.texts} onClick={contradictions}>Repérer les incohérences</button>
        <button disabled={busy || !p.texts} onClick={() => p.texts && setMsgs((m) => [...m, { role: 'user', content: 'Lisibilité du document' }, { role: 'assistant', content: readabilityMarkdown(readability(p.texts!)) }])}>Lisibilité</button>
        <label className="check live-toggle"><input type="checkbox" checked={live} onChange={(e) => { setLive(e.target.checked); saveSetting('liveSummary', e.target.checked); }} /> Résumé de la page affichée</label>
        <button
          disabled={busy || !p.texts}
          onClick={() => pageAction('Liste les chiffres, dates, noms et définitions importants de cette page, sous forme de tableau Markdown.', `Données clés de la page ${p.currentPage + 1}`)}
        >
          Extraire les données
        </button>
        <span className="translate">
          <button disabled={busy || !p.texts} onClick={() => pageAction(`Traduis fidèlement cette page en ${lang}, en conservant la structure des paragraphes.`, `Traduire la page ${p.currentPage + 1} en ${lang}`)}>
            Traduire la page en
          </button>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {['anglais', 'français', 'espagnol', 'allemand', 'italien', 'portugais', 'arabe', 'chinois'].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </span>
      </div>

      {live && p.texts && (
        <div className="live-summary" aria-live="polite">
          <small>Page {p.currentPage + 1}</small> {liveText[p.currentPage] ?? '…'}
        </div>
      )}
      {(progress || busy) && (
        <div className="busy-row">
          <div className="progress">
            <div className="bar" style={{ width: `${Math.round((progress?.ratio ?? 0) * 100)}%` }} />
            <small>{progress?.text || 'Réflexion en cours…'}</small>
          </div>
          <button className="stop-btn" onClick={stop} title="Arrêter">⏹ Arrêter</button>
        </div>
      )}
      {error && (
        <div className="error">
          {error}
          {p.settings.provider !== 'cloud' && cloudAllowed() && (
            <div><button className="link" onClick={() => { update({ provider: 'cloud', cloudPreset: p.settings.cloudPreset ?? CLOUD_PRESETS[0].id, cloudUrl: p.settings.cloudUrl ?? CLOUD_PRESETS[0].url, cloudModel: p.settings.cloudModel ?? CLOUD_PRESETS[0].model }); setShowSettings(true); setError(null); }}>
              L'IA locale ne fonctionne pas sur cet appareil ? Utiliser l'IA en ligne (gratuite, rapide) →
            </button></div>
          )}
        </div>
      )}

      <div className="messages">
        {msgs.length === 0 && (
          <p className="empty">
            Posez une question sur le document. Les réponses citent les pages, cliquez sur <b>[p. N]</b> pour y aller.
          </p>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.deadlines ? <DeadlineList items={m.deadlines} docName={p.docName ?? 'document.pdf'} goTo={p.goTo} /> : m.map ? <MindMap tree={m.map} goTo={p.goTo} /> : <Cited text={m.content || '…'} goTo={p.goTo} openDoc={(k, page) => active[k] && !active[k].id.includes(':') ? p.openAt(active[k].id, page) : undefined} />}
            {m.role === 'assistant' && m.content && !(busy && i === msgs.length - 1) && (
              <div className="msg-actions">
                <button className="link" onClick={() => p.onToNotes(m.content)}>→ Ajouter aux notes</button>
                <button className="link" onClick={() => navigator.clipboard?.writeText(m.content)}>Copier</button>
                {m.contra && m.contra.length > 0 && <button className="link" onClick={() => verifyContradictions(m.contra!)}>Faire vérifier par l'IA</button>}
              </div>
            )}
          </div>
        ))}
      </div>

      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        {msgs.length === 0 && (
          <div className="chips">
            {(scope === 'doc'
              ? ['Résume ce document en 5 points', 'Quelles sont les idées principales ?', `Explique la page ${p.currentPage + 1}`]
              : ['Quels points communs entre ces documents ?', 'Quelles différences importantes ?']
            ).map((q) => (
              <button key={q} type="button" className="chip" disabled={busy || !p.texts} onClick={() => ask(q)}>{q}</button>
            ))}
          </div>
        )}
        <div className="composer-box">
          <textarea
            rows={1}
            placeholder={scope !== 'doc' ? 'Posez une question sur ces documents…' : p.texts ? 'Posez une question sur ce document…' : 'Lecture du document…'}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                ask();
              }
            }}
          />
          {busy ? (
            <button type="button" className="send stop" onClick={stop} title="Arrêter">
              <span className="stop-square" />
            </button>
          ) : (
            <button type="submit" className="send" disabled={!input.trim() || (scope === 'doc' ? !p.texts : !active.length)} title="Envoyer (Entrée)">
              ↑
            </button>
          )}
        </div>
        <small className="composer-hint">
          {lastEngine() ? `Moteur : ${lastEngine()} · ` : ''}Entrée pour envoyer · Maj+Entrée pour aller à la ligne
        </small>
      </form>
    </div>
  );
}

/** Rend les citations [p. N] cliquables. */
function Cited({ text, goTo, openDoc }: { text: string; goTo: (p: number) => void; openDoc: (doc: number, page: number) => void }) {
  const parts = text.split(/(\[(?:D\d+\s*,\s*)?p\.?\s*\d+(?:\s*[-–,]\s*\d+)*\])/gi);
  return (
    <div className="cited">
      {parts.map((part, i) => {
        const m = part.match(/\[(?:D(\d+)\s*,\s*)?p\.?\s*(\d+)/i);
        return m ? (
          <button key={i} className="cite" onClick={() => (m[1] ? openDoc(+m[1] - 1, +m[2] - 1) : goTo(parseInt(m[2], 10) - 1))}>
            {part}
          </button>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </div>
  );
}
