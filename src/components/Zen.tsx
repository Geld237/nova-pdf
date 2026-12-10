import { useEffect, useRef, useState } from 'react';
import { loadSetting, saveSetting } from '../memory';

/* Mode zen : lecture plein écran, ambiance sonore générée sur l'appareil, minuteur Pomodoro,
   et statistiques de lecture (temps, pages, régularité), gardées localement. */

// ------------------------------------------------------------------ statistiques
type Day = { ms: number; pages: number[] };
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const loadStats = () => loadSetting<Record<string, Day>>('readingStats', {});

/** Appelé régulièrement pendant la lecture (onglet visible). */
export function tickReading(ms: number, page: number, fp: string) {
  const s = loadStats();
  const k = dayKey();
  const d = s[k] ?? { ms: 0, pages: [] };
  d.ms += ms;
  const tag = (fp.length * 7919 + page) % 1e9; // page lue (anonymisée)
  if (!d.pages.includes(tag)) d.pages.push(tag);
  s[k] = d;
  // on garde 120 jours
  for (const key of Object.keys(s).sort().slice(0, -120)) delete s[key];
  saveSetting('readingStats', s);
}

export function readingSummary() {
  const s = loadStats();
  const today = s[dayKey()] ?? { ms: 0, pages: [] };
  let streak = 0;
  for (let i = 0; ; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const v = s[dayKey(d)];
    if (v && v.ms > 60000) streak++;
    else if (i > 0) break;
  }
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return { label: d.toLocaleDateString('fr-FR', { weekday: 'narrow' }), min: Math.round((s[dayKey(d)]?.ms ?? 0) / 60000) };
  });
  return { todayMin: Math.round(today.ms / 60000), todayPages: today.pages.length, streak, week };
}

// ------------------------------------------------------------------ ambiance sonore
type Ambience = 'aucune' | 'pluie' | 'océan' | 'bruit brun' | 'café';
function startAmbience(kind: Ambience): () => void {
  if (kind === 'aucune') return () => {};
  const ac = new AudioContext();
  const len = ac.sampleRate * 4;
  const buf = ac.createBuffer(2, len, ac.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'bruit brun' || kind === 'océan') {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w * (kind === 'café' ? 0.35 : 0.5);
    }
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = ac.createBiquadFilter();
  filter.type = kind === 'pluie' ? 'highpass' : 'lowpass';
  filter.frequency.value = kind === 'pluie' ? 900 : kind === 'café' ? 1200 : 500;
  const gain = ac.createGain();
  gain.gain.value = 0.18;
  src.connect(filter).connect(gain).connect(ac.destination);
  if (kind === 'océan') {
    // houle : volume qui monte et descend lentement
    const lfo = ac.createOscillator();
    const lg = ac.createGain();
    lfo.frequency.value = 0.09;
    lg.gain.value = 0.12;
    lfo.connect(lg).connect(gain.gain);
    lfo.start();
  }
  src.start();
  return () => ac.close();
}

/** Panneau flottant du mode zen. */
export function ZenOverlay({ onExit }: { onExit: () => void }) {
  const [amb, setAmb] = useState<Ambience>(() => loadSetting('zenAmbience', 'aucune'));
  const [pomo, setPomo] = useState<{ phase: 'travail' | 'pause'; end: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(true);
  const stopAmb = useRef<() => void>(() => {});
  useEffect(() => {
    stopAmb.current();
    stopAmb.current = startAmbience(amb);
    saveSetting('zenAmbience', amb);
  }, [amb]);
  useEffect(() => () => stopAmb.current(), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!pomo || now < pomo.end) return;
    const next = pomo.phase === 'travail' ? { phase: 'pause' as const, end: Date.now() + 5 * 60000 } : { phase: 'travail' as const, end: Date.now() + 25 * 60000 };
    setPomo(next);
    try {
      const ac = new AudioContext();
      const o = ac.createOscillator();
      o.frequency.value = next.phase === 'pause' ? 660 : 880;
      o.connect(ac.destination);
      o.start();
      setTimeout(() => ac.close(), 350);
    } catch {
      /* pas de son */
    }
  }, [now, pomo]);
  useEffect(() => {
    document.documentElement.requestFullscreen?.().catch(() => {});
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onExit();
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [onExit]);
  const st = readingSummary();
  const left = pomo ? Math.max(0, pomo.end - now) : 0;
  const max = Math.max(1, ...st.week.map((w) => w.min));
  return (
    <div className={`zen-widget ${open ? '' : 'small'}`}>
      <button className="zen-toggle" onClick={() => setOpen(!open)} title={open ? 'Réduire' : 'Ouvrir'}>{pomo ? `${pomo.phase === 'travail' ? '📖' : '☕'} ${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}` : '🧘'}</button>
      {open && (
        <div className="zen-body">
          <label>Ambiance
            <select value={amb} onChange={(e) => setAmb(e.target.value as Ambience)}>
              {(['aucune', 'pluie', 'océan', 'bruit brun', 'café'] as Ambience[]).map((a) => <option key={a}>{a}</option>)}
            </select>
          </label>
          <div className="row">
            {pomo ? <button onClick={() => setPomo(null)}>Arrêter le Pomodoro</button> : <button className="primary" onClick={() => setPomo({ phase: 'travail', end: Date.now() + 25 * 60000 })}>Pomodoro 25 / 5 min</button>}
          </div>
          <div className="zen-stats">
            <div><b>{st.todayMin}</b><small>min aujourd'hui</small></div>
            <div><b>{st.todayPages}</b><small>pages lues</small></div>
            <div><b>{st.streak}</b><small>jour(s) d'affilée</small></div>
          </div>
          <div className="zen-week" aria-label="Minutes de lecture des 7 derniers jours">
            {st.week.map((w, i) => (
              <div key={i} title={`${w.min} min`}>
                <span style={{ height: `${Math.round((w.min / max) * 40) + 2}px` }} />
                <small>{w.label}</small>
              </div>
            ))}
          </div>
          <button className="link" onClick={onExit}>Quitter le mode zen (Échap)</button>
        </div>
      )}
    </div>
  );
}
