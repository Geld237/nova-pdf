import { chat, cloudReady, type AiSettings } from './llm';

/* Traduction rapide : choix automatique du moteur le plus rapide disponible.
   1. Traducteur intégré au navigateur (Chrome, Edge : sur l'appareil, gratuit, quasi instantané) ;
   2. IA en ligne si elle est choisie dans ⚙ (plusieurs pages en parallèle) ;
   3. IA locale (plus lente). */

export const LANG_CODES: Record<string, string> = {
  anglais: 'en', français: 'fr', espagnol: 'es', allemand: 'de', italien: 'it', portugais: 'pt',
  néerlandais: 'nl', arabe: 'ar', chinois: 'zh', japonais: 'ja', russe: 'ru',
};

/** Abandonne une promesse trop lente (modèle du navigateur bloqué en téléchargement, etc.). */
const within = <T,>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('délai')), ms))]);

type TranslatorT = { translate: (t: string) => Promise<string> };
type TranslatorStatic = {
  availability: (o: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
  create: (o: { sourceLanguage: string; targetLanguage: string; monitor?: (m: EventTarget) => void }) => Promise<TranslatorT>;
};
type DetectorStatic = { create: () => Promise<{ detect: (t: string) => Promise<{ detectedLanguage: string; confidence: number }[]> }> };

/** Langue d'un texte : détecteur du navigateur, sinon mots fréquents. */
export async function detectLang(text: string): Promise<string> {
  const LD = (globalThis as unknown as { LanguageDetector?: DetectorStatic }).LanguageDetector;
  if (LD) {
    try {
      const r = await within((async () => (await LD.create()).detect(text.slice(0, 2000)))(), 2500);
      if (r[0]?.confidence > 0.5) return r[0].detectedLanguage.split('-')[0];
    } catch {
      /* détecteur indisponible */
    }
  }
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  const scores: [string, number][] = [
    ['fr', count(/\b(le|la|les|des|est|une|pour|dans|qui|que|et)\b/gi)],
    ['en', count(/\b(the|and|is|of|to|in|that|for|with)\b/gi)],
    ['es', count(/\b(el|los|las|del|por|para|una|que|es)\b/gi)],
    ['de', count(/\b(der|die|das|und|ist|nicht|mit|für|ein)\b/gi)],
    ['it', count(/\b(il|gli|della|che|per|una|sono|non)\b/gi)],
  ];
  return scores.sort((a, b) => b[1] - a[1])[0][0];
}

const cache = new Map<string, TranslatorT | null>();

/** Traducteur intégré au navigateur pour cette paire de langues, ou null. */
export async function browserTranslator(src: string, tgt: string, onDownload?: (r: number) => void, dontWait = false): Promise<TranslatorT | null> {
  const T = (globalThis as unknown as { Translator?: TranslatorStatic }).Translator;
  if (!T || src === tgt) return null;
  const k = `${src}>${tgt}`;
  if (cache.has(k)) return cache.get(k)!;
  try {
    const a = await within(T.availability({ sourceLanguage: src, targetLanguage: tgt }), 3000);
    if (a === 'unavailable' || a === 'no') {
      cache.set(k, null);
      return null;
    }
    // premier usage : le navigateur télécharge le modèle de langue (une seule fois)
    const ready = a === 'available' || a === 'readily';
    if (!ready && dontWait) {
      // téléchargement en arrière-plan : on traduit autrement en attendant
      T.create({ sourceLanguage: src, targetLanguage: tgt }).then((t) => cache.set(k, t)).catch(() => {});
      return null;
    }
    onDownload?.(0);
    const tr = await within(T.create({
      sourceLanguage: src,
      targetLanguage: tgt,
      monitor: (m) => m.addEventListener('downloadprogress', (e) => onDownload?.((e as unknown as { loaded: number }).loaded)),
    }), ready ? 8000 : 40000);
    await within(tr.translate('ok'), 8000); // vérifie qu'il répond vraiment
    cache.set(k, tr);
    return tr;
  } catch {
    cache.set(k, null);
    return null;
  }
}

export type Engine = 'navigateur' | 'en ligne' | 'IA locale';

export interface Translator {
  engine: Engine;
  /** pages traduites en même temps */
  parallel: number;
  translate: (text: string, signal?: AbortSignal, onToken?: (t: string) => void) => Promise<string>;
}

/** Choisit le moteur de traduction le plus rapide disponible. */
export async function makeTranslator(sample: string, lang: string, ai: AiSettings, onStatus?: (s: string) => void): Promise<Translator> {
  const tgt = LANG_CODES[lang] ?? 'en';
  const src = await detectLang(sample);
  const bt = await browserTranslator(src, tgt, (r) => onStatus?.(`Téléchargement du traducteur intégré du navigateur (une seule fois) : ${Math.round(r * 100)} %`), cloudReady(ai));
  if (bt)
    return {
      engine: 'navigateur',
      parallel: 4,
      translate: async (text) => {
        // par paragraphes : le traducteur intégré préfère les textes courts
        const parts = text.split(/(\n{2,})/);
        const out: string[] = [];
        for (const p of parts) out.push(/^\s*$/.test(p) ? p : await bt.translate(p));
        return out.join('');
      },
    };
  const sys = `Tu es un traducteur professionnel. Traduis fidèlement en ${lang}. Conserve les paragraphes, listes, chiffres et noms propres. Réponds uniquement par la traduction.`;
  return {
    engine: cloudReady(ai) ? 'en ligne' : 'IA locale',
    parallel: cloudReady(ai) ? 3 : 1,
    translate: async (text, signal, onToken) => {
      let out = '';
      await chat(ai, [{ role: 'system', content: sys }, { role: 'user', content: text.slice(0, 6000) }], (t) => { out += t; onToken?.(out); }, (s) => onStatus?.(s), signal, 'Traduction');
      return out.trim();
    },
  };
}

/** Exécute des tâches avec au plus `n` en même temps. */
export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>, stop?: () => boolean) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => {
    while (i < items.length && !stop?.()) await fn(items[i++]);
  }));
}
