import type { PageText } from './types';

/* Lisibilité d'un document : score (Flesch pour l'anglais, Kandel-Moles pour le français),
   phrases trop longues et mots difficiles, avec la page. */

const VOWELS = /[aeiouyàâäéèêëîïôöùûüœæ]+/gi;
const syllables = (w: string) => {
  const s = w.toLowerCase().replace(/e$/, '').match(VOWELS)?.length ?? 1;
  return Math.max(1, s);
};

export interface Readability {
  lang: 'fr' | 'en';
  score: number;
  level: string;
  words: number;
  sentences: number;
  avgSentence: number;
  longSentences: { page: number; words: number; text: string }[];
  hardWords: { word: string; count: number }[];
  passive: number;
}

export function readability(texts: PageText[]): Readability {
  const all = texts.map((t) => t.text).join(' ');
  const fr = (all.match(/\b(le|la|les|des|est|une|pour|dans|qui|que)\b/gi)?.length ?? 0) >= (all.match(/\b(the|and|is|of|to|in|that|for)\b/gi)?.length ?? 0);
  let words = 0, syl = 0, sentences = 0, passive = 0;
  const long: Readability['longSentences'] = [];
  const freq = new Map<string, number>();
  for (const t of texts) {
    for (const s of t.text.replace(/\n(?![A-ZÀ-Ý•\-–\d])/g, ' ').split(/(?<=[.!?;])\s+|\n+/)) {
      const ws = s.match(/[\p{L}\p{N}'’-]+/gu) ?? [];
      if (ws.length < 3) continue;
      sentences++;
      words += ws.length;
      for (const w of ws) {
        syl += syllables(w);
        const lw = w.toLowerCase();
        if (lw.length >= 13 && !/^\d/.test(lw)) freq.set(lw, (freq.get(lw) ?? 0) + 1);
      }
      if (ws.length > 30) long.push({ page: t.page, words: ws.length, text: s.trim().slice(0, 160) });
      if (fr ? /\b(est|sont|été|était|sera|seront)\s+\w+(é|ée|és|ées|is|it|u|ue)\s+par\b/i.test(s) : /\b(is|are|was|were|been|be)\s+\w+ed\s+by\b/i.test(s)) passive++;
    }
  }
  const asl = words / Math.max(1, sentences);
  const asw = syl / Math.max(1, words);
  const score = Math.round(fr ? 207 - 1.015 * asl - 73.6 * asw : 206.835 - 1.015 * asl - 84.6 * asw);
  const level = score >= 80 ? 'très facile' : score >= 65 ? 'facile' : score >= 50 ? 'assez facile' : score >= 35 ? 'difficile' : 'très difficile (spécialistes)';
  return {
    lang: fr ? 'fr' : 'en',
    score: Math.max(0, Math.min(100, score)),
    level,
    words,
    sentences,
    avgSentence: Math.round(asl * 10) / 10,
    longSentences: long.sort((a, b) => b.words - a.words).slice(0, 12),
    hardWords: [...freq].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([word, count]) => ({ word, count })),
    passive,
  };
}

export function readabilityMarkdown(r: Readability): string {
  return [
    `**Lisibilité : ${r.score}/100 — ${r.level}** (${r.lang === 'fr' ? 'indice de Kandel-Moles' : 'indice de Flesch'})`,
    '',
    `${r.words} mots · ${r.sentences} phrases · ${r.avgSentence} mots par phrase en moyenne (idéal : 15 à 20) · ${r.passive} tournure(s) passive(s).`,
    '',
    r.longSentences.length ? `**Phrases trop longues (plus de 30 mots)**\n\n| Page | Mots | Début de la phrase |\n|---|---|---|\n${r.longSentences.map((l) => `| [p. ${l.page + 1}] | ${l.words} | ${l.text.replace(/\|/g, '/')}… |`).join('\n')}` : 'Aucune phrase de plus de 30 mots.',
    '',
    r.hardWords.length ? `**Mots longs ou techniques fréquents** : ${r.hardWords.map((w) => `${w.word} (${w.count})`).join(', ')}` : '',
  ].join('\n');
}
