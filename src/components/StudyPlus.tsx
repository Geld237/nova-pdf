import { useEffect, useRef, useState } from 'react';
import { chat, type AiSettings } from '../ai/llm';
import { listen, speechSupported } from '../voice';
import { loadSetting, saveSetting } from '../memory';
import { toIcs } from '../insights';
import { download } from '../pdf/tools';
import { allDecks, dueCards, type Deck } from '../study';
import type { PageText } from '../types';

const speak = (text: string) =>
  new Promise<void>((resolve) => {
    if (!('speechSynthesis' in window)) return resolve();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = speechSynthesis.getVoices().find((x) => x.lang.startsWith('fr'));
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'fr-FR';
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
    setTimeout(resolve, Math.min(20000, 1500 + text.length * 70)); // sécurité si la synthèse ne signale pas la fin
  });

/** Mode examen oral : l'IA pose une question à voix haute, écoute la réponse et la corrige. */
export function OralExam({ texts, ai, goTo, onExit }: { texts: PageText[]; ai: AiSettings; goTo: (p: number) => void; onExit: () => void }) {
  const [q, setQ] = useState<{ question: string; expected: string; page: number } | null>(null);
  const [answer, setAnswer] = useState('');
  const [listening, setListening] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState('');
  const [score, setScore] = useState({ asked: 0, total: 0 });
  const [voice, setVoice] = useState(true);
  const stopRef = useRef<(() => void) | null>(null);
  const abort = useRef<AbortController | null>(null);

  const next = async () => {
    setFeedback('');
    setAnswer('');
    setBusy('Préparation de la question…');
    abort.current = new AbortController();
    const pages = texts.filter((t) => t.text.trim().length > 200);
    const t = pages[Math.floor(Math.random() * pages.length)] ?? texts[0];
    try {
      const out = await chat(ai, [
        { role: 'system', content: "Tu es examinateur oral. Tu poses UNE question ouverte précise sur l'extrait, comme à un examen. Réponds exactement au format :\nQUESTION: …\nRÉPONSE: (réponse attendue en 1 à 3 phrases)" },
        { role: 'user', content: `Extrait (page ${t.page + 1}) :\n${t.text.slice(0, 3500)}` },
      ], () => {}, () => {}, abort.current.signal, 'Examen oral');
      const question = out.match(/QUESTION\s*:\s*([\s\S]*?)(?:\n\s*R[ÉE]PONSE|$)/i)?.[1]?.trim() ?? out.split('\n')[0];
      const expected = out.match(/R[ÉE]PONSE\s*:\s*([\s\S]*)$/i)?.[1]?.trim() ?? '';
      setQ({ question, expected, page: t.page });
      setBusy('');
      if (voice) await speak(question);
      if (voice && speechSupported()) startListening();
    } catch (e) {
      setBusy('');
      setFeedback(`⚠︎ ${(e as Error).message}`);
    }
  };

  const startListening = () => {
    setListening(true);
    let finalText = '';
    stopRef.current = listen({
      continuous: true,
      onText: (text, final) => {
        if (final) finalText = `${finalText} ${text}`.trim();
        setAnswer(final ? finalText : `${finalText} ${text}`.trim());
      },
      onEnd: () => setListening(false),
      onError: () => setListening(false),
    });
  };
  const stopListening = () => {
    stopRef.current?.();
    setListening(false);
  };

  const grade = async () => {
    if (!q) return;
    stopListening();
    setBusy('Correction…');
    try {
      const out = await chat(ai, [
        { role: 'system', content: "Tu es examinateur bienveillant. Compare la réponse de l'étudiant à la réponse attendue. Commence par « NOTE: x/5 », puis 2 à 4 phrases : ce qui est juste, ce qui manque, la bonne réponse." },
        { role: 'user', content: `Question : ${q.question}\nRéponse attendue : ${q.expected}\nRéponse de l'étudiant : ${answer || '(pas de réponse)'}` },
      ], () => {}, () => {}, undefined, 'Correction orale');
      const note = +(out.match(/NOTE\s*:\s*(\d)/i)?.[1] ?? 0);
      setScore((s) => ({ asked: s.asked + 1, total: s.total + note }));
      setFeedback(out);
      if (voice) speak(out.replace(/NOTE\s*:\s*(\d)\s*\/\s*5/i, 'Note : $1 sur 5.'));
    } catch (e) {
      setFeedback(`⚠︎ ${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  useEffect(() => () => {
    stopRef.current?.();
    abort.current?.abort();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }, []);

  return (
    <div className="panel study-panel oral">
      <header className="panel-head">
        <h2>Examen oral</h2>
        <button className="link" onClick={onExit}>Terminer</button>
      </header>
      <label className="check"><input type="checkbox" checked={voice} onChange={(e) => setVoice(e.target.checked)} /> Questions lues à voix haute et réponse au micro</label>
      {score.asked > 0 && <p className="muted">{score.asked} question(s) · moyenne {(score.total / score.asked).toFixed(1)}/5</p>}
      {!q && !busy && <button className="primary" onClick={next}>Commencer</button>}
      {busy && <p className="muted">⏳ {busy}</p>}
      {q && (
        <div className="oral-q">
          <p className="oral-question">{q.question}</p>
          <button className="cite" onClick={() => goTo(q.page)}>[p. {q.page + 1}]</button>
          <textarea aria-label="Votre réponse" rows={4} placeholder={speechSupported() ? 'Parlez, ou tapez votre réponse…' : 'Tapez votre réponse…'} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <div className="row">
            {speechSupported() && (listening ? <button onClick={stopListening}>⏹ Arrêter le micro</button> : <button onClick={startListening}>🎙 Répondre au micro</button>)}
            {!feedback && <button className="primary" disabled={!!busy} onClick={grade}>Corriger</button>}
            {feedback && <button className="primary" disabled={!!busy} onClick={next}>Question suivante</button>}
          </div>
          {feedback && <div className="oral-feedback">{feedback}</div>}
        </div>
      )}
    </div>
  );
}

/** Planning de révision jusqu'à la date d'examen : répartition des chapitres et des fiches, export agenda. */
export function RevisionPlan({ docName, chapters, numPages }: { docName: string; chapters: { title: string; page: number }[]; numPages: number }) {
  const [exam, setExam] = useState<string>(() => loadSetting('examDate', ''));
  const [minutes, setMinutes] = useState<number>(() => loadSetting('studyMinutes', 30));
  const [decks, setDecks] = useState<Deck[]>([]);
  useEffect(() => {
    allDecks().then(setDecks);
  }, []);
  const plan = (() => {
    if (!exam) return [];
    const end = new Date(`${exam}T09:00`);
    const start = new Date();
    start.setHours(9, 0, 0, 0);
    start.setDate(start.getDate() + 1);
    const days = Math.floor((end.getTime() - start.getTime()) / 86400000);
    if (days < 1) return [];
    // unités à étudier : chapitres du sommaire, sinon tranches de pages
    const units = chapters.length >= 2
      ? chapters.map((c, i) => ({ title: c.title, from: c.page, to: (chapters[i + 1]?.page ?? numPages) - 1 }))
      : Array.from({ length: Math.ceil(numPages / 10) }, (_, i) => ({ title: `Pages ${i * 10 + 1} à ${Math.min(numPages, i * 10 + 10)}`, from: i * 10, to: Math.min(numPages, i * 10 + 10) - 1 }));
    const learnDays = Math.max(1, Math.floor(days * 0.7)); // 70 % pour apprendre, le reste pour réviser
    const out: { date: Date; title: string; context: string }[] = [];
    units.forEach((u, i) => {
      const d = new Date(start);
      d.setDate(d.getDate() + Math.floor((i * learnDays) / units.length));
      out.push({ date: d, title: `Étudier : ${u.title}`, context: `${docName}, p. ${u.from + 1} à ${u.to + 1} · ${minutes} min · créer des fiches à la fin` });
    });
    const due = decks.reduce((n, d) => n + dueCards(d).length, 0);
    for (let k = learnDays; k < days; k++) {
      const d = new Date(start);
      d.setDate(d.getDate() + k);
      out.push({ date: d, title: k === days - 1 ? 'Veille d’examen : quiz complet et repos' : 'Révision : fiches du jour + quiz', context: `${due ? `${due} fiche(s) à revoir aujourd'hui · ` : ''}${minutes} min` });
    }
    out.push({ date: end, title: `Examen — ${docName}`, context: 'Bonne chance !' });
    return out.sort((a, b) => a.date.getTime() - b.date.getTime());
  })();
  return (
    <div className="revision-plan">
      <div className="row">
        <label>Date de l'examen <input type="date" value={exam} onChange={(e) => { setExam(e.target.value); saveSetting('examDate', e.target.value); }} /></label>
        <label>Minutes par jour <input type="number" min={10} max={240} step={5} value={minutes} onChange={(e) => { setMinutes(+e.target.value); saveSetting('studyMinutes', +e.target.value); }} style={{ width: 64 }} /></label>
      </div>
      {exam && !plan.length && <p className="muted">Choisissez une date à venir.</p>}
      {plan.length > 0 && (
        <>
          <ol className="plan-list">
            {plan.map((p, i) => (
              <li key={i}><b>{p.date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}</b> — {p.title}<small className="muted"> · {p.context}</small></li>
            ))}
          </ol>
          <button className="primary" onClick={() => download(new Blob([toIcs(plan, docName)], { type: 'text/calendar' }), 'planning-revision.ics', 'text/calendar')}>Ajouter le planning à mon agenda (.ics)</button>
        </>
      )}
    </div>
  );
}
