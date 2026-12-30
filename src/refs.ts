import type { PageText } from './types';
import type { PDFDocumentProxy } from './pdf/engine';

/** Extraction de la bibliographie d'un article et export BibTeX / RIS (Zotero, Mendeley, EndNote).
 *
 *  Deux étapes :
 *  1. découper la section en références : appels [n], numéros 1. 2. 3. qui se suivent, retrait négatif
 *     (la 1re ligne d'une référence dépasse à gauche), espace entre les références, ou à défaut une ligne
 *     qui commence par un nom d'auteur après une référence terminée par un point ;
 *  2. lire chaque référence : liste d'auteurs (APA, IEEE, Vancouver, Nature, style français), année,
 *     titre, revue, DOI. */
export interface RefEntry {
  n?: number; // numéro [n] si style numérique
  raw: string;
  authors: string[];
  year?: string;
  title?: string;
  journal?: string;
  doi?: string;
  url?: string;
  page: number;
}

/** Une ligne de texte, avec sa position quand on la connaît (x : marge gauche, y : hauteur, size : corps). */
interface Line {
  s: string;
  page: number;
  x?: number;
  y?: number;
  size?: number;
  col?: number;
}

const HEAD_WORDS =
  'references?(?: and notes)?|reference list|cited references|literature cited|works cited|bibliography|selected bibliography|bibliographie|r[ée]f[ée]rences(?: bibliographiques)?|liste des r[ée]f[ée]rences|sources(?: et r[ée]f[ée]rences)?|literatur(?:verzeichnis)?|referencias(?: bibliogr[áa]ficas)?|bibliograf[íi]a|riferimenti(?: bibliografici)?|bibliografia|referências(?: bibliográficas)?';
/** Titre de section : éventuellement numéroté (« 7. », « VII. », « A ») et suivi de « : ». */
const HEAD = new RegExp(`^\\s*(?:(?:\\d+(?:\\.\\d+)*|[IVXLC]+|[A-Z])\\.?\\s+)?(?:${HEAD_WORDS})\\s*:?\\s*$`, 'i');
/** Ce qui suit la bibliographie et ne doit pas y être mêlé. */
const STOP = /^\s*(?:(?:\d+|[A-Z])\.?\s+)?(?:appendix|appendices|annexes?|supplementary (?:material|information)|supporting information|acknowledge?ments?|remerciements|author contributions|figure captions|tables?)\b.{0,40}$/i;
const DOI = /\b(10\.\d{4,9}\/[^\s"<>,;]+[^\s"<>,;.)\]])/i;

export function extractDois(texts: PageText[]): string[] {
  const set = new Set<string>();
  for (const t of texts) for (const m of t.text.matchAll(new RegExp(DOI.source, 'gi'))) set.add(m[1]);
  return [...set];
}

// ------------------------------------------------------------------ lignes

/** Lignes d'après le texte brut (sans position) : sert au survol des appels [n], qui doit rester instantané. */
function linesFromText(texts: PageText[]): Line[] {
  const out: Line[] = [];
  for (const t of texts) for (const l of t.text.split('\n')) if (l.trim()) out.push({ s: l.trim(), page: t.page });
  return out;
}

/** Lignes reconstruites à partir des positions du texte : colonnes séparées, retraits et interlignes connus. */
async function linesFromPdf(pdf: PDFDocumentProxy, from: number): Promise<Line[]> {
  const out: Line[] = [];
  for (let p = from; p < pdf.numPages; p++) {
    const page = await pdf.getPage(p + 1);
    const W = page.getViewport({ scale: 1 }).width;
    const tc = await page.getTextContent();
    type It = { s: string; x: number; y: number; w: number; size: number };
    const items: It[] = [];
    for (const it of tc.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      const size = Math.hypot(it.transform[2], it.transform[3]) || 10;
      items.push({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size });
    }
    if (!items.length) continue;
    // deux colonnes ? beaucoup de texte entièrement à gauche du milieu ET entièrement à droite, presque rien à cheval
    const mid = W / 2;
    const left = items.filter((i) => i.x + i.w < mid + 4).length;
    const right = items.filter((i) => i.x > mid - 4).length;
    const across = items.filter((i) => i.x < mid - 20 && i.x + i.w > mid + 20).length;
    const twoCols = left > 8 && right > 8 && across < items.length * 0.08;
    const colOf = (i: It) => (twoCols && i.x > mid - 4 ? 1 : 0);
    for (const col of twoCols ? [0, 1] : [0]) {
      const mine = items.filter((i) => colOf(i) === col).sort((a, b) => b.y - a.y || a.x - b.x);
      let cur: It[] = [];
      const flush = () => {
        if (!cur.length) return;
        cur.sort((a, b) => a.x - b.x);
        let s = '';
        let end = -Infinity;
        for (const i of cur) {
          if (s && i.x - end > i.size * 0.12 && !s.endsWith(' ') && !i.s.startsWith(' ')) s += ' ';
          s += i.s;
          end = i.x + i.w;
        }
        const size = cur.reduce((m, i) => Math.max(m, i.size), 0);
        out.push({ s: s.replace(/\s+/g, ' ').trim(), page: p, x: cur[0].x, y: cur[0].y, size, col });
        cur = [];
      };
      for (const i of mine) {
        if (cur.length && Math.abs(cur[0].y - i.y) > Math.min(cur[0].size, i.size) * 0.5) flush();
        cur.push(i);
      }
      flush();
    }
  }
  return out;
}

/** Titres faibles : ils peuvent aussi annoncer une note de tableau ou de figure. */
const WEAK_HEAD = /^\s*(?:sources?|notes?)\s*:?\s*$/i;
/** Prose qui n'est pas une référence (remerciements, démonstrations, notes de tableau). */
const PROSE = /\b(?:we (?:thank|are grateful|acknowledge)|i (?:thank|am grateful)|gratefully acknowledged?|financial support|funding from|remaining errors|nous remercions|je remercie|proof of|let \$?[a-z]\b|lemma \d|proposition \d|theorem \d|shaded areas|authors'? (?:own )?calculations|standard errors in parentheses|\*\*\* p\s*<)/i;

/** Ressemblance d'une ligne (ou d'une entrée) avec une référence bibliographique, entre -2 et 3. */
function refLike(s: string): number {
  let v = 0;
  if (/\b(?:1[6-9]|20)\d{2}[a-z]?\b/.test(s)) v++;
  if (startsLikeAuthor(s) || /^\s*(?:\[\d{1,4}\]|\d{1,4}[.)]\s)/.test(s)) v++;
  if (/doi|https?:\/\/|\bpp?\.\s*\d|\b\d+\s*\(\d+\)|vol\.|journal|review|press|university|working paper|revue|éditions?/i.test(s)) v += 0.5;
  if (PROSE.test(s)) v -= 2;
  return v;
}

/** Début de la bibliographie : le titre de section suivi des lignes les plus « bibliographiques » ;
 *  à défaut, dernier bloc de lignes [1] [2] [3]. */
function findStart(lines: Line[]): number {
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!HEAD.test(lines[i].s)) continue;
    const next = lines.slice(i + 1, i + 26);
    if (!next.length) continue;
    const score = next.reduce((a, l) => a + Math.max(0, refLike(l.s)), 0) / next.length;
    const need = WEAK_HEAD.test(lines[i].s) ? 1.2 : 0.35;
    // à score proche, le titre le plus tardif l'emporte (une table des matières cite aussi « Références »)
    if (score >= need && score >= bestScore * 0.85) {
      best = i + 1;
      bestScore = Math.max(score, bestScore);
    }
  }
  if (best >= 0) return best;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\[1\]/.test(lines[i].s) && lines.slice(i, i + 40).filter((l) => /^\[\d+\]/.test(l.s)).length >= 3) return i;
  }
  return -1;
}

// ------------------------------------------------------------------ découpage

const NOBLE = "(?:(?:van|von|der|den|de|da|das|del|della|di|do|dos|du|la|le|ten|ter|af|al|bin|el|mc|st\\.?)\\s+)*";
const SURNAME = `${NOBLE}[A-ZÀ-ÖØ-Þ][\\p{L}'’\\-]*(?:[\\s-][A-ZÀ-ÖØ-Þ][\\p{L}'’\\-]+)?`;
const INITIALS = '(?:[A-ZÀ-ÖØ-Þ][a-z]?\\.(?:\\s?-?[A-ZÀ-ÖØ-Þ][a-z]?\\.)*)';
const FIRST = '[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]+(?:[\\s-][A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]+)?(?:\\s[A-ZÀ-ÖØ-Þ]\\.)?';
/** Formes d'un nom d'auteur, de la plus précise à la plus lâche. */
const AUTHOR_FORMS: RegExp[] = [
  new RegExp(`^(${SURNAME}),\\s*(${INITIALS})`, 'u'), // Smith, J. A.  (APA, Nature, Harvard)
  new RegExp(`^(${INITIALS})\\s*(${SURNAME})`, 'u'), // J. A. Smith   (IEEE, ACM)
  new RegExp(`^([A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ'’\\-]+(?:\\s[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ'’\\-]+)*),\\s*(${FIRST})`, 'u'), // DUPONT, Marie (normes françaises)
  new RegExp(`^(${SURNAME})\\s+([A-Z]{1,3})(?=[,.;]|\\s+(?:and|&|et)\\s)`, 'u'), // Smith JA     (Vancouver)
  new RegExp(`^(${SURNAME}),\\s*(${FIRST})`, 'u'), // Smith, John  (Chicago, MLA)
];
const SEP = /^(?:\s*,\s*(?:and\s+|&\s*|et\s+)?|\s*;\s*|\s+(?:and|&|et)\s+)/;

/** Liste d'auteurs en tête de référence : on garde la forme du premier auteur pour les suivants. */
function readAuthors(raw: string): { authors: string[]; rest: string } {
  let form = -1;
  let s = raw;
  const authors: string[] = [];
  for (let k = 0; k < 60; k++) {
    let m: RegExpMatchArray | null = null;
    if (form < 0) {
      for (let f = 0; f < AUTHOR_FORMS.length && !m; f++) if ((m = s.match(AUTHOR_FORMS[f]))) form = f;
    } else m = s.match(AUTHOR_FORMS[form]);
    if (!m) break;
    const [a, b] = [m[1].trim(), m[2].trim()];
    authors.push(form === 1 ? `${a} ${b}` : `${a}, ${b}`);
    s = s.slice(m[0].length);
    const etal = s.match(/^\s*,?\s*(?:et al\.?|and others|et coll\.?|\.\.\.)/i);
    if (etal) {
      s = s.slice(etal[0].length);
      break;
    }
    const sep = s.match(SEP);
    if (!sep) break;
    // un séparateur suivi d'autre chose qu'un nom : la liste est finie (« Smith, J., 2020 »)
    const after = s.slice(sep[0].length);
    if (!AUTHOR_FORMS.some((r, f) => (form < 0 || f === form) && r.test(after))) break;
    s = after;
  }
  return authors.length ? { authors, rest: s } : { authors: [], rest: raw };
}

/** Début plausible d'une référence (nom d'auteur), pour le découpage sans numéro ni retrait. */
const startsLikeAuthor = (s: string) => AUTHOR_FORMS.some((r) => r.test(s)) || /^[A-ZÀ-ÖØ-Þ][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+)?,\s/u.test(s);

const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/** Ajoute une ligne à une référence : recolle les césures et les DOI / adresses coupés en fin de ligne. */
function joinLine(prev: string, next: string): string {
  if (/[\p{L}]-$/u.test(prev) && /^[\p{Ll}]/u.test(next)) return prev.slice(0, -1) + next; // césure
  const lastTok = prev.split(/\s/).pop() ?? '';
  if (/(?:^|\/\/|doi\.org\/|^10\.\d{4,9}\/)\S*[/._\-–]$/i.test(lastTok) && (/https?:|doi|^10\./i.test(lastTok)) && !/^\s/.test(next)) return prev + next;
  return `${prev} ${next}`;
}

interface Chunk {
  raw: string;
  page: number;
  n?: number;
}

function segment(lines: Line[]): Chunk[] {
  dropped = [];
  // en-têtes et pieds de page : courtes lignes identiques (aux numéros près) sur plusieurs pages
  const pagesOf = new Map<string, Set<number>>();
  const keyOf = (s: string) => s.replace(/\d+/g, '#').toLowerCase();
  // seules comptent les deux premières et les deux dernières lignes de chaque page
  const edge = new Set<Line>();
  const byPage = new Map<number, Line[]>();
  for (const l of lines) byPage.set(l.page, [...(byPage.get(l.page) ?? []), l]);
  for (const pl of byPage.values()) {
    const sorted = pl[0]?.y != null ? [...pl].sort((a, b) => b.y! - a.y!) : pl;
    [...sorted.slice(0, 2), ...sorted.slice(-2)].forEach((l) => edge.add(l));
  }
  for (const l of edge) if (l.s.length < 90 && !/doi|https?:/i.test(l.s)) pagesOf.set(keyOf(l.s), (pagesOf.get(keyOf(l.s)) ?? new Set()).add(l.page));
  // retire numéros de page seuls et en-têtes, et s'arrête à l'annexe ou aux remerciements
  const ls: Line[] = [];
  // notes de bas de page : petit corps, en bas de page, commençant par un appel de note
  const bodySize = median(lines.map((l) => l.size ?? 0).filter(Boolean));
  const pageBottom = new Map<number, number>();
  for (const l of lines) if (l.y != null) pageBottom.set(l.page, Math.min(pageBottom.get(l.page) ?? Infinity, l.y));
  const isFootnote = (l: Line) => l.size != null && bodySize > 0 && l.size < bodySize * 0.92 && /^\s*(?:\d{1,2}|[*†‡§])\s?\p{Lu}/u.test(l.s) && !/\b(?:1[6-9]|20)\d{2}\b.*\b(?:pp?\.|\d+\s*\(\d+\))/.test(l.s);
  for (const l of lines) {
    if (isFootnote(l)) continue;
    if (STOP.test(l.s) && ls.length > 2) break;
    if (/^\s*\d{1,4}\s*$/.test(l.s) || /^\s*page \d+/i.test(l.s)) continue;
    if (edge.has(l) && (pagesOf.get(keyOf(l.s))?.size ?? 0) >= 2) continue;
    ls.push(l);
  }
  if (!ls.length) return [];

  const label = (s: string) => s.match(/^\s*\[(\d{1,4})\]\s*/) ?? s.match(/^\s*(\d{1,4})[.)]\s+(?=\S)/) ?? s.match(/^\s*(\d{1,4})\s+(?=[A-ZÀ-ÖØ-Þ])/);
  const isStart: boolean[] = new Array(ls.length).fill(false);

  // 1. appels [n]
  const brackets = ls.filter((l) => /^\s*\[\d{1,4}\]/.test(l.s)).length;
  // 2. numéros qui se suivent : 1. 2. 3. (évite de prendre « 12(3) » pour un numéro)
  let seq = 0;
  {
    let want = 1;
    for (const l of ls) {
      const m = label(l.s);
      if (m && +m[1] === want) {
        seq++;
        want++;
      }
    }
  }
  if (brackets >= 3) ls.forEach((l, i) => (isStart[i] = /^\s*\[\d{1,4}\]/.test(l.s)));
  else if (seq >= 3) {
    let want = 1;
    ls.forEach((l, i) => {
      const m = label(l.s);
      if (m && +m[1] === want) {
        isStart[i] = true;
        want++;
      }
    });
  } else if (ls.every((l) => l.x != null)) {
    // 3. retrait négatif : par colonne et par page, la marge de gauche commence les références
    const groups = new Map<string, number[]>();
    ls.forEach((l, i) => {
      const k = `${l.page}:${l.col}`;
      groups.set(k, [...(groups.get(k) ?? []), i]);
    });
    let hanging = 0;
    let total = 0;
    const margin = new Map<string, number>();
    for (const [k, idx] of groups) {
      const xs = idx.map((i) => ls[i].x!);
      const m = Math.min(...xs);
      margin.set(k, m);
      const sz = median(idx.map((i) => ls[i].size ?? 10));
      hanging += xs.filter((x) => x > m + sz * 0.8 && x < m + sz * 6).length;
      total += xs.length;
    }
    if (hanging >= total * 0.15 && hanging <= total * 0.85) {
      ls.forEach((l, i) => {
        const m = margin.get(`${l.page}:${l.col}`)!;
        isStart[i] = l.x! <= m + (l.size ?? 10) * 0.5;
      });
    } else {
      // 4. espace vertical plus grand entre deux références qu'entre deux lignes d'une même référence
      const gaps: number[] = [];
      for (let i = 1; i < ls.length; i++) {
        const a = ls[i - 1];
        const b = ls[i];
        if (a.page === b.page && a.col === b.col) gaps.push(a.y! - b.y!);
      }
      const g = median(gaps.filter((x) => x > 0));
      const big = gaps.filter((x) => x > g * 1.25).length;
      if (g > 0 && big >= 2 && big < gaps.length * 0.7) {
        ls.forEach((l, i) => {
          const a = ls[i - 1];
          isStart[i] = !a || a.page !== l.page || a.col !== l.col ? startsLikeAuthor(l.s) || isStart[i] : a.y! - l.y! > g * 1.25;
        });
        // changement de colonne ou de page : nouvelle référence seulement si la précédente semblait finie
        ls.forEach((l, i) => {
          const a = ls[i - 1];
          if (a && (a.page !== l.page || a.col !== l.col)) isStart[i] = /[.)]\s*$/.test(a.s) && startsLikeAuthor(l.s);
        });
      }
    }
  }
  // 5. à défaut : une ligne qui commence par un auteur, après une ligne terminée par un point
  if (!isStart.some(Boolean)) {
    // (« terminée » : point, parenthèse, ou adresse / DOI en fin de ligne, fréquent en APA)
    const ended = (s: string) => /[.)]\s*$/.test(s) || /(?:https?:\/\/|doi:|10\.\d{4,9}\/)\S+$/i.test(s);
    ls.forEach((l, i) => (isStart[i] = i === 0 || (ended(ls[i - 1].s) && startsLikeAuthor(l.s))));
  }
  isStart[0] = true;

  const out: Chunk[] = [];
  ls.forEach((l, i) => {
    if (isStart[i]) {
      const m = label(l.s);
      const numbered = brackets >= 3 || seq >= 3;
      out.push({ raw: m && numbered ? l.s.slice(m[0].length) : l.s, page: l.page, n: m && numbered ? +m[1] : undefined });
    } else out[out.length - 1].raw = joinLine(out[out.length - 1].raw, l.s);
  });
  // contrôle de chaque entrée : la prose (remerciements, annexes, notes) est écartée,
  // et la bibliographie s'arrête après trois entrées douteuses de suite
  const kept: Chunk[] = [];
  let bad = 0;
  for (const c of out.filter((c) => c.raw.length > 12)) {
    const v = refLike(c.raw);
    const ok = v >= 1.5 || (v >= 1 && c.raw.length < 600 && !PROSE.test(c.raw));
    if (ok) {
      kept.push(c);
      bad = 0;
    } else {
      dropped.push(c.raw.slice(0, 160));
      if (++bad >= 3 && kept.length >= 3) break;
    }
  }
  return kept.slice(0, 800);
}

/** Entrées écartées au dernier passage (pour le rapport de vérification). */
let dropped: string[] = [];

// ------------------------------------------------------------------ lecture d'une référence

function parseEntry(raw: string, page: number, n?: number): RefEntry {
  raw = raw.replace(/\s+/g, ' ').trim();
  const doi = (raw.match(/doi\.org\/(10\.\d{4,9}\/\S+)/i)?.[1] ?? raw.match(DOI)?.[1])?.replace(/[.,;)\]]+$/, '');
  const url = raw.match(/https?:\/\/\S+/)?.[0]?.replace(/[.,;)\]]+$/, '');
  // l'année ne doit pas être prise dans un DOI, une adresse ou des pages
  const clean = raw.replace(/https?:\/\/\S+/g, ' ').replace(new RegExp(DOI.source, 'gi'), ' ').replace(/\bdoi:\s*/gi, ' ');
  const { authors, rest } = readAuthors(clean);
  const yearIn = (s: string) => s.match(/\((?:[^()]*?\b)?((?:1[89]|20)\d{2})[a-z]?\)/) ?? s.match(/\b((?:1[89]|20)\d{2})[a-z]?\b/);
  let year: string | undefined;
  let body = rest.replace(/^[\s.,:;]+/, '');
  // année juste après les auteurs : « (2020). » ou « 2020. »
  const lead = body.match(/^\(?\s*((?:1[89]|20)\d{2})[a-z]?\s*\)?[.,:]?\s*/);
  if (lead) {
    year = lead[1];
    body = body.slice(lead[0].length);
  }
  // titre : entre guillemets (IEEE, MLA), sinon la première phrase
  let title: string | undefined;
  let after = '';
  const quoted = body.match(/^[^“"«‘]{0,6}[“"«‘]\s*([^”"»’]{6,}?)\s*[,.]?\s*[”"»’]\s*[,.]?\s*(.*)$/);
  if (quoted) {
    title = quoted[1];
    after = quoted[2];
  } else {
    const end = body.search(/[.?!](?=\s+(?:[A-ZÀ-ÖØ-Þ(\d«“"]|in\s))/);
    title = (end > 0 ? body.slice(0, end + (/[?!]/.test(body[end]) ? 1 : 0)) : body).trim();
    after = end > 0 ? body.slice(end + 1).trim() : '';
  }
  // revue : jusqu'au volume, à la virgule ou à l'année
  let journal: string | undefined = after
    .replace(/^(?:in:?\s+)/i, '')
    .split(/,|;|\(|\s(?=\d)|\.\s/)[0]
    ?.replace(/\s*(?:vol|no|pp|p)\.?$/i, '')
    .trim();
  if (!journal || journal.length < 3 || /^(?:vol|pp?|no)\b/i.test(journal)) journal = undefined;
  if (!year) year = yearIn(after)?.[1] ?? yearIn(clean)?.[1];
  if (!authors.length && !quoted) {
    // aucun nom reconnu : forme libre « Organisation. Titre. … »
    const parts = clean.split(/\.\s+/);
    return { n, raw, authors: parts.length > 2 ? [parts[0]] : [], year, title: parts.length > 2 ? parts[1] : parts[0], journal: parts.length > 2 ? parts[2]?.split(/,|\s(?=\d)/)[0] : undefined, doi, url, page };
  }
  return { n, raw, authors, year, title: title?.replace(/[\s.,:;]+$/, '') || undefined, journal, doi, url, page };
}

// ------------------------------------------------------------------ points d'entrée

/** Version rapide, d'après le texte seul (aperçu des appels [n] au survol). */
export function extractReferences(texts: PageText[]): RefEntry[] {
  const lines = linesFromText(texts);
  const start = findStart(lines);
  if (start < 0) return [];
  return segment(lines.slice(start)).map((c) => parseEntry(c.raw, c.page, c.n));
}

/** Version complète, d'après la mise en page : colonnes, retraits et espacements. */
export async function extractReferencesFromPdf(pdf: PDFDocumentProxy, texts?: PageText[] | null): Promise<RefEntry[]> {
  // on ne relit en détail que les pages à partir de celle qui contient le titre de la bibliographie
  let from = 0;
  if (texts) {
    const all = linesFromText(texts);
    const k = findStart(all);
    if (k > 0) from = all[k - 1].page;
  }
  const lines = await linesFromPdf(pdf, from);
  const start = findStart(lines);
  if (start < 0) return texts ? extractReferences(texts) : [];
  return segment(lines.slice(start)).map((c) => parseEntry(c.raw, c.page, c.n));
}

const esc = (s = '') => s.replace(/[{}]/g, '').replace(/\\/g, '').replace(/([&%$#_])/g, '\\$1').replace(/\s+/g, ' ').trim();

/** Clé BibTeX d'une entrée (la même que dans toBibTeX). */
export const refKey = (e: RefEntry, i: number) => keyOf(e, i);

/** Titre de bibliographie (« References », « Bibliographie »…) et section qui la suit (annexe, remerciements). */
export const isBibHeading = (s: string) => HEAD.test(s) && !WEAK_HEAD.test(s);
export const isAfterBib = (s: string) => STOP.test(s);

function keyOf(e: RefEntry, i: number) {
  const a0 = (e.authors[0] ?? 'ref').trim();
  // nom de famille : avant la virgule (« Brown, P. ») ou dernier mot (« P. Brown »)
  const fam = a0.includes(',') ? a0.split(',')[0] : a0.split(/\s+/).filter((w) => !/^[A-Z]\.?(-[A-Z]\.?)?$/.test(w)).pop() ?? a0;
  const last = fam.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase() || 'ref';
  return `${last}${e.year ?? ''}${String.fromCharCode(97 + (i % 26))}`;
}

export function toBibTeX(entries: RefEntry[]): string {
  return entries
    .map((e, i) => {
      const f = [
        e.authors.length && `  author = {${esc(e.authors.join(' and '))}}`,
        e.title && `  title = {${esc(e.title)}}`,
        e.journal && `  journal = {${esc(e.journal)}}`,
        e.year && `  year = {${e.year}}`,
        e.doi && `  doi = {${e.doi}}`,
        e.url && `  url = {${e.url}}`,
        `  note = {${esc(e.raw).slice(0, 400)}}`,
      ].filter(Boolean);
      return `@${e.journal ? 'article' : 'misc'}{${keyOf(e, i)},\n${f.join(',\n')}\n}`;
    })
    .join('\n\n');
}

export function toRIS(entries: RefEntry[]): string {
  return entries
    .map((e) =>
      [
        `TY  - ${e.journal ? 'JOUR' : 'GEN'}`,
        ...e.authors.map((a) => `AU  - ${a}`),
        e.title && `TI  - ${e.title}`,
        e.journal && `JO  - ${e.journal}`,
        e.year && `PY  - ${e.year}`,
        e.doi && `DO  - ${e.doi}`,
        e.url && `UR  - ${e.url}`,
        `N1  - ${e.raw.slice(0, 400)}`,
        'ER  - ',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

/** Facultatif, en ligne : récupère la notice BibTeX officielle d'un DOI (Crossref). */
export async function crossrefBibTeX(doi: string): Promise<string | null> {
  try {
    const r = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/x-bibtex`);
    return r.ok ? (await r.text()).trim() : null;
  } catch {
    return null;
  }
}

/** Table numéro → référence, pour l'aperçu au survol des appels [n]. */
export function refMap(entries: RefEntry[]): Map<number, string> {
  const m = new Map<number, string>();
  entries.forEach((e, i) => m.set(e.n ?? i + 1, e.raw));
  return m;
}

// ------------------------------------------------------------------ vérification

export interface RefCheck {
  count: number;
  numbered: boolean;
  /** numéros absents d'une liste numérotée (références perdues ou mal lues) */
  missingNumbers: number[];
  /** entrées incomplètes : ni auteur, ni année, ou titre introuvable */
  incomplete: { i: number; raw: string; why: string }[];
  /** passages écartés parce qu'ils ne sont pas des références (remerciements, annexes, notes) */
  dropped: string[];
  /** entrées jamais citées dans le texte (auteur-année ou [n]) */
  uncited: number[];
  /** appels [n] du texte sans entrée correspondante */
  orphanCalls: number[];
  /** doublons probables */
  duplicates: [number, number][];
}

/** Contrôle la bibliographie extraite avant de l'exporter. */
export function checkReferences(entries: RefEntry[], texts: PageText[] | null): RefCheck {
  const numbered = entries.length > 2 && entries.filter((e) => e.n != null).length >= entries.length * 0.8;
  const missingNumbers: number[] = [];
  if (numbered) {
    const have = new Set(entries.map((e) => e.n));
    const max = Math.max(...entries.map((e) => e.n ?? 0));
    for (let k = 1; k <= max; k++) if (!have.has(k)) missingNumbers.push(k);
  }
  const incomplete = entries
    .map((e, i) => ({ i, raw: e.raw, why: !e.authors.length && !/^[A-Z]{2,}/.test(e.raw) ? 'auteur non reconnu' : !e.year && !/n\.\s?d\.|s\.\s?d\.|forthcoming|à paraître|in press/i.test(e.raw) ? 'année absente' : !e.title ? 'titre non reconnu' : '' }))
    .filter((x) => x.why);
  // citations dans le corps du texte (avant la bibliographie)
  const uncited: number[] = [];
  const orphanCalls: number[] = [];
  if (texts?.length) {
    const firstRefPage = Math.min(...entries.map((e) => e.page));
    const body = texts
      .filter((t) => t.page <= firstRefPage)
      .map((t) => t.text)
      .join(' ')
      .replace(/\s+/g, ' ');
    const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const nb = norm(body);
    if (numbered) {
      const calls = new Set<number>();
      for (const m of body.matchAll(/\[(\d{1,4}(?:\s*[-–,]\s*\d{1,4})*)\]/g))
        for (const part of m[1].split(/\s*,\s*/)) {
          const [a, b] = part.split(/\s*[-–]\s*/).map(Number);
          for (let k = a; k <= (b || a) && k - a < 200; k++) calls.add(k);
        }
      const have = new Set(entries.map((e) => e.n));
      entries.forEach((e, i) => e.n != null && !calls.has(e.n) && uncited.push(i));
      for (const c of calls) if (!have.has(c) && c <= entries.length + 50) orphanCalls.push(c);
    } else
      entries.forEach((e, i) => {
        const fam = norm((e.authors[0] ?? '').split(/,/)[0].trim().split(/\s+/).pop() ?? '');
        if (!fam || !e.year) return;
        // « Smith (2020) », « (Smith, 2020) », « Smith et al., 2020 », « Smith and Lee 2020a »
        const re = new RegExp(`${fam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^()]{0,80}?\\(?${e.year}`, 'i');
        if (!re.test(nb)) uncited.push(i);
      });
  }
  const key = (e: RefEntry) => (e.doi ? `doi:${e.doi.toLowerCase()}` : `${(e.title ?? e.raw).normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 60)}|${e.year ?? ''}`);
  const seen = new Map<string, number>();
  const duplicates: [number, number][] = [];
  entries.forEach((e, i) => {
    const k = key(e);
    if (seen.has(k)) duplicates.push([seen.get(k)!, i]);
    else seen.set(k, i);
  });
  return { count: entries.length, numbered, missingNumbers, incomplete, dropped: [...dropped], uncited, orphanCalls: orphanCalls.sort((a, b) => a - b), duplicates };
}
