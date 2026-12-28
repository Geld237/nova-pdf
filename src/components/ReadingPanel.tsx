import { useEffect, useRef, useState } from 'react';
import type { PageText } from '../types';
import { chat, type AiSettings } from '../ai/llm';
import { Podcast } from './Podcast';
import { listen, speechSupported } from '../voice';
import { PIPER_VOICES, PiperPlayer, piperDownload, piperStored, type PiperVoice } from '../piper';

interface Extra {
  ai: AiSettings;
  docName: string;
  onToNotes: (t: string) => void;
  onTranslate: () => void;
  onPresent: () => void;
  dyslexia: boolean;
  ruler: boolean;
  setDyslexia: (v: boolean) => void;
  setRuler: (v: boolean) => void;
}

/** Mode lecture : texte remis en forme (reflow) + lecture à voix haute. */
export function ReadingPanel({ texts, currentPage, goTo, ...x }: { texts: PageText[] | null; currentPage: number; goTo: (p: number) => void } & Extra) {
  const [size, setSize] = useState(17);
  const [serif, setSerif] = useState(true);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState('');
  const [rate, setRate] = useState(1);
  const piper = useRef<PiperPlayer | null>(null);
  const [piperMsg, setPiperMsg] = useState('');
  const [speaking, setSpeaking] = useState(false);
  /** mot en cours de lecture : page + position dans le texte de la page */
  const [spoken, setSpoken] = useState<{ page: number; start: number; end: number } | null>(null);
  const [follow, setFollow] = useState(true);
  // niveau de lecture : le passage est réécrit par l'IA locale, sans changer le sens
  const [level, setLevel] = useState<'original' | 'simple' | 'enfant' | 'expert'>('original');
  const [rewritten, setRewritten] = useState<Record<string, string>>({});
  const [rewriting, setRewriting] = useState(false);
  const rwCtrl = useRef<AbortController | null>(null);
  const LEVELS = {
    simple: 'Réécris ce texte en langage simple et clair (niveau collège) : phrases courtes, mots courants, termes techniques expliqués entre parenthèses.',
    enfant: 'Réécris ce texte pour un enfant de 10 ans : phrases très courtes, exemples concrets, aucun jargon.',
    expert: 'Réécris ce texte pour un spécialiste : vocabulaire technique précis, plus dense, sans explications de base.',
  } as const;
  const rwKey = `${currentPage}:${level}`;
  // écoute mains libres (voiture, casque) : lecture + commandes vocales
  const [handsFree, setHandsFree] = useState(false);
  const [heard, setHeard] = useState('');
  const hfStop = useRef<(() => void) | null>(null);
  const pageNow = useRef(currentPage);
  pageNow.current = currentPage;
  const say = (t: string) => {
    const u = new SpeechSynthesisUtterance(t);
    const v = voices.find((x) => x.name === voice);
    if (v) { u.voice = v; u.lang = v.lang; }
    speechSynthesis.speak(u);
  };
  const command = async (raw: string) => {
    const c = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    setHeard(raw);
    const num = c.match(/(?:page|chapitre)\s+(\d+)/);
    if (/\b(stop|arrete|termine)\b/.test(c)) { speechSynthesis.cancel(); setSpeaking(false); }
    else if (/\bpause\b/.test(c)) speechSynthesis.pause();
    else if (/reprend|continue|lecture/.test(c)) { if (speechSynthesis.paused) speechSynthesis.resume(); else speak(pageNow.current); }
    else if (/repete|encore/.test(c)) speak(pageNow.current);
    else if (num) { const p = Math.max(0, Math.min((texts?.length ?? 1) - 1, +num[1] - 1)); goTo(p); speak(p); }
    else if (/suivant|apres|prochaine/.test(c)) { const p = Math.min((texts?.length ?? 1) - 1, pageNow.current + 1); goTo(p); speak(p); }
    else if (/precedent|avant|retour/.test(c)) { const p = Math.max(0, pageNow.current - 1); goTo(p); speak(p); }
    else if (/resum/.test(c) && texts?.[pageNow.current]) {
      speechSynthesis.cancel();
      say('Je résume la page.');
      try {
        const out = await chat(x.ai, [{ role: 'system', content: 'Résume oralement en 3 phrases simples, sans liste ni symbole.' }, { role: 'user', content: texts[pageNow.current].text.slice(0, 4000) }], () => {}, () => {}, undefined, 'Résumé vocal');
        say(out);
      } catch (e) {
        say("Le résumé n'est pas disponible.");
      }
    }
  };
  const toggleHandsFree = () => {
    if (handsFree) {
      hfStop.current?.();
      hfStop.current = null;
      setHandsFree(false);
      return;
    }
    setHandsFree(true);
    speak(currentPage);
    const loop = () => {
      hfStop.current = listen({
        continuous: true,
        onText: (t, fin) => fin && command(t),
        onEnd: () => hfStop.current && setTimeout(loop, 300), // l'écoute redémarre tant que le mode est actif
        onError: () => {},
      });
    };
    loop();
  };
  useEffect(() => () => hfStop.current?.(), []);
  useEffect(() => {
    if (level === 'original' || rewritten[rwKey] != null || !texts?.[currentPage]?.text.trim()) return;
    rwCtrl.current?.abort();
    const ctrl = new AbortController();
    rwCtrl.current = ctrl;
    setRewriting(true);
    let acc = '';
    chat(
      x.ai,
      [
        { role: 'system', content: `${LEVELS[level]} Garde exactement le sens, les chiffres et les noms ; réponds uniquement par le texte réécrit, dans la langue d'origine.` },
        { role: 'user', content: texts[currentPage].text.slice(0, 5000) },
      ],
      (t) => {
        acc += t;
        setRewritten((r) => ({ ...r, [rwKey]: acc }));
      },
      () => {},
      ctrl.signal,
      'Niveau de lecture',
    )
      .then((out) => setRewritten((r) => ({ ...r, [rwKey]: out || acc })))
      .catch(() => setRewritten((r) => { const c = { ...r }; delete c[rwKey]; return c; }))
      .finally(() => !ctrl.signal.aborted && setRewriting(false));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rwKey, texts]);
  const tts = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    if (!tts) return;
    const load = () => {
      const v = speechSynthesis.getVoices();
      setVoices(v);
      if (!voice) setVoice(v.find((x) => x.lang.startsWith('fr'))?.name ?? v[0]?.name ?? '');
    };
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
    return () => {
      speechSynthesis.removeEventListener('voiceschanged', load);
      speechSynthesis.cancel();
      piper.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopAll = () => {
    speechSynthesis.cancel();
    piper.current?.stop();
    piper.current = null;
    setSpeaking(false);
    setSpoken(null);
    window.dispatchEvent(new CustomEvent('nova:tts-word', { detail: null }));
  };

  /** Voix naturelle Piper : lecture phrase par phrase, la phrase lue est surlignée. */
  const speakPiper = async (fromPage: number, id: PiperVoice) => {
    if (!texts) return;
    stopAll();
    if (!(await piperStored()).includes(id)) {
      if (!confirm('Cette voix (≈ 60 Mo) va être téléchargée une seule fois, puis fonctionnera sans connexion. Continuer ?')) return;
      try {
        await piperDownload(id, (pct) => setPiperMsg(`Téléchargement de la voix : ${pct} %`));
      } catch {
        setPiperMsg('Téléchargement impossible (connexion ?). Utilisez une voix du système.');
        return;
      }
    }
    setPiperMsg('');
    const parts: { text: string; onStart?: () => void }[] = [];
    for (const t of texts.slice(fromPage))
      for (const sm of t.text.matchAll(/[^.!?\n]+[.!?]?/g)) {
        const s = sm[0].trim();
        if (s.length < 2) continue;
        const start = sm.index! + (sm[0].length - sm[0].trimStart().length);
        parts.push({ text: s, onStart: () => (goTo(t.page), setSpoken({ page: t.page, start, end: start + s.length })) });
      }
    const pl = new PiperPlayer(id, rate);
    piper.current = pl;
    setSpeaking(true);
    pl.play(parts, () => stopAll(), (e) => (setPiperMsg(`Voix naturelle indisponible : ${e.message}`), stopAll()));
  };

  const speak = (fromPage: number) => {
    if (!texts) return;
    if (voice.startsWith('piper:')) return void speakPiper(fromPage, voice.slice(6) as PiperVoice);
    speechSynthesis.cancel();
    const v = voices.find((x) => x.name === voice);
    const queue = texts.slice(fromPage);
    queue.forEach((t, i) => {
      // découpe en phrases : plus robuste sur les longs textes
      const sentences = [...t.text.matchAll(/[^.!?\n]+[.!?]?/g)];
      sentences.forEach((sm, j) => {
        const s = sm[0];
        const lead = s.length - s.trimStart().length;
        const offset = sm.index! + lead;
        const u = new SpeechSynthesisUtterance(s.trim());
        // surlignage mot à mot (événements de frontière de mot de la synthèse vocale)
        u.onboundary = (ev) => {
          if (ev.name && ev.name !== 'word') return;
          const start = offset + ev.charIndex;
          const rest = t.text.slice(start);
          const len = ev.charLength || rest.match(/^[\p{L}\p{N}'’-]+/u)?.[0].length || 1;
          setSpoken({ page: t.page, start, end: start + len });
          const word = t.text.slice(start, start + len);
          const nth = (t.text.slice(0, start).match(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length;
          window.dispatchEvent(new CustomEvent('nova:tts-word', { detail: { page: t.page, word, nth } }));
        };
        if (v) {
          u.voice = v;
          u.lang = v.lang;
        }
        u.rate = rate;
        if (j === 0) u.onstart = () => goTo(t.page);
        if (i === queue.length - 1 && j === sentences.length - 1)
          u.onend = () => {
            setSpeaking(false);
            setSpoken(null);
            window.dispatchEvent(new CustomEvent('nova:tts-word', { detail: null }));
          };
        speechSynthesis.speak(u);
      });
    });
    setSpeaking(true);
  };

  const page = texts?.[currentPage];
  const paragraphs = (page?.text ?? '')
    .split(/\n(?=[A-ZÀ-Ý0-9•\-–])/)
    .map((s) => s.replace(/-\n(\w)/g, '$1').replace(/\n/g, ' ').trim())
    .filter(Boolean);

  return (
    <div className="panel reading-panel">
      <header className="panel-head">
        <h2>Mode lecture</h2>
      </header>
      <div className="col">
        <button onClick={x.onTranslate} disabled={!texts}>🌐 Traduction côte à côte du document</button>
        <button onClick={x.onPresent}>▶ Mode présentation (plein écran, laser)</button>
        <button onClick={() => window.dispatchEvent(new CustomEvent('nova:zen'))}>🧘 Mode zen (ambiance, Pomodoro, statistiques)</button>
        {tts && speechSupported() && (
          <button className={handsFree ? 'primary' : ''} disabled={!texts} onClick={toggleHandsFree}>
            {handsFree ? '⏹ Quitter l\'écoute mains libres' : '🚗 Écoute mains libres (voiture, casque)'}
          </button>
        )}
        {handsFree && <small className="muted">Dites : « pause », « reprends », « répète », « page suivante », « page 12 », « résume », « stop ».{heard ? ` Entendu : « ${heard} »` : ''}</small>}
      </div>
      <details>
        <summary>Confort de lecture</summary>
        <label className="check">
          <input type="checkbox" checked={x.dyslexia} onChange={(e) => x.setDyslexia(e.target.checked)} /> Police adaptée à la dyslexie (OpenDyslexic)
        </label>
        <label className="check">
          <input type="checkbox" checked={x.ruler} onChange={(e) => x.setRuler(e.target.checked)} /> Règle de lecture (masque au-dessus et au-dessous de la ligne)
        </label>
      </details>
      <Podcast texts={texts} ai={x.ai} docName={x.docName} onToNotes={x.onToNotes} />
      {tts ? (
        <div className="tts">
          <div className="row">
            {speaking ? (
              <>
                <button onClick={() => (piper.current ? piper.current.pause() : speechSynthesis.paused ? speechSynthesis.resume() : speechSynthesis.pause())}>⏯ Pause</button>
                <button onClick={stopAll}>
                  ⏹ Stop
                </button>
              </>
            ) : (
              <button className="primary" disabled={!texts} onClick={() => speak(currentPage)}>
                ▶ Lire à voix haute depuis la page {currentPage + 1}
              </button>
            )}
          </div>
          <div className="row">
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {voices.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
              <optgroup label="Voix naturelles hors ligne (Piper)">
                {PIPER_VOICES.map((v) => (
                  <option key={v.id} value={`piper:${v.id}`}>
                    {v.label}
                  </option>
                ))}
              </optgroup>
            </select>
            {piperMsg && <small className="muted">{piperMsg}</small>}
            <label className="check"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Suivre le mot lu</label>
            <label>
              Vitesse <input type="range" min={0.6} max={2} step={0.1} value={rate} onChange={(e) => setRate(+e.target.value)} /> {rate.toFixed(1)}×
            </label>
          </div>
        </div>
      ) : (
        <p className="muted">La synthèse vocale n'est pas disponible dans ce navigateur.</p>
      )}
      <div className="row">
        <label>
          Taille <input type="range" min={13} max={28} value={size} onChange={(e) => setSize(+e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={serif} onChange={(e) => setSerif(e.target.checked)} /> Police à empattements
        </label>
      </div>
      <div className="row level-row">
        <label>
          Niveau de lecture
          <select aria-label="Niveau de lecture" value={level} onChange={(e) => setLevel(e.target.value as typeof level)}>
            <option value="original">Texte original</option>
            <option value="simple">Simplifié</option>
            <option value="enfant">Très simple (10 ans)</option>
            <option value="expert">Expert</option>
          </select>
        </label>
        {rewriting && <small className="muted">Réécriture…</small>}
      </div>
      <article className="reflow" style={{ fontSize: size, fontFamily: x.dyslexia ? 'OpenDyslexic, sans-serif' : serif ? 'Georgia, "Times New Roman", serif' : undefined, letterSpacing: x.dyslexia ? '0.03em' : undefined, wordSpacing: x.dyslexia ? '0.12em' : undefined }}>
        <h3>Page {currentPage + 1}</h3>
        {!texts && <p>Extraction du texte…</p>}
        {texts && !paragraphs.length && <p className="muted">Pas de texte sur cette page (scan ? lancez l'OCR).</p>}
        {level !== 'original' && texts?.[currentPage] ? (
          <div className="rewritten" aria-live="polite">
            <small className="muted">Version « {{ simple: 'simplifiée', enfant: 'très simple', expert: 'expert' }[level]} » réécrite par l'IA locale — vérifiez sur l'original.</small>
            {(rewritten[rwKey] ?? '').split(/\n{2,}|\n(?=[-•*\d])/).filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}
            {!rewritten[rwKey] && rewriting && <p className="muted">…</p>}
          </div>
        ) : spoken && spoken.page === currentPage && page ? (
          <p className="tts-live">
            {page.text.slice(0, spoken.start)}
            <mark className="tts-word" ref={(el) => { if (follow) el?.scrollIntoView({ block: 'nearest' }); }}>{page.text.slice(spoken.start, spoken.end)}</mark>
            {page.text.slice(spoken.end)}
          </p>
        ) : (
          paragraphs.map((p, i) => <p key={i}>{p}</p>)
        )}
      </article>
    </div>
  );
}
