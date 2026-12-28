/**
 * Bibliothèque de références (façon Zotero, en local) : import par DOI, arXiv, ISBN ou BibTeX,
 * fiches stockées dans le navigateur (IndexedDB), citations APA / IEEE / Vancouver,
 * export BibTeX et RIS, vérification des rétractations (OpenAlex) et résumés des articles.
 * Seuls les identifiants (DOI, numéro arXiv, ISBN) partent vers les services publics
 * Crossref, DataCite et OpenAlex ; rien du document lui-même.
 */
import { get, set } from 'idb-keyval';

export interface RefAuthor {
  given?: string;
  family: string;
}
export interface RefItem {
  id: string;
  type: 'article' | 'book' | 'chapter' | 'conference' | 'preprint' | 'thesis' | 'report' | 'web' | 'other';
  title: string;
  authors: RefAuthor[];
  year?: string;
  container?: string; // revue, livre, conférence
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  doi?: string;
  arxiv?: string;
  isbn?: string;
  url?: string;
  abstract?: string;
  tags: string[];
  note?: string;
  added: number;
  /** vérification OpenAlex */
  retracted?: boolean;
  citedBy?: number;
  oaUrl?: string;
  checked?: number;
}

const KEY = 'nova-reflib';
export async function loadRefs(): Promise<RefItem[]> {
  return ((await get(KEY)) as RefItem[] | undefined) ?? [];
}
export async function saveRefs(items: RefItem[]) {
  await set(KEY, items);
}

// ------------------------------------------------------------------ identifiants

export type Ident = { kind: 'doi'; v: string } | { kind: 'arxiv'; v: string } | { kind: 'isbn'; v: string };

/** Reconnaît un DOI, un numéro arXiv ou un ISBN (aussi dans une URL). */
export function parseIdent(raw: string): Ident | null {
  const s = raw.trim();
  const arx = s.match(/(?:arxiv(?:\.org\/(?:abs|pdf)\/|:)\s*|10\.48550\/arxiv\.)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i) ?? s.match(/^(\d{4}\.\d{4,5})(v\d+)?$/);
  if (arx) return { kind: 'arxiv', v: arx[1].replace(/v\d+$/, '') };
  const doi = s.match(/\b(10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)\]])/);
  if (doi) return { kind: 'doi', v: decodeURIComponent(doi[1]) };
  const isbn = s.replace(/[-\s]/g, '').match(/^(?:ISBN:?)?(97[89]\d{10}|\d{9}[\dX])$/i);
  if (isbn) return { kind: 'isbn', v: isbn[1].toUpperCase() };
  return null;
}

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Résumé JATS/HTML → texte */
const stripTags = (s?: string) => (s ? s.replace(/<jats:title>.*?<\/jats:title>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : undefined);

const CR_TYPES: Record<string, RefItem['type']> = {
  'journal-article': 'article',
  book: 'book',
  monograph: 'book',
  'edited-book': 'book',
  'book-chapter': 'chapter',
  'proceedings-article': 'conference',
  'posted-content': 'preprint',
  dissertation: 'thesis',
  report: 'report',
};

/** Fiche Crossref (JSON) → RefItem. Exportée pour les tests. */
export function fromCrossref(m: Record<string, unknown>): RefItem {
  const g = m as {
    title?: string[];
    author?: { given?: string; family?: string; name?: string }[];
    editor?: { given?: string; family?: string }[];
    issued?: { 'date-parts'?: number[][] };
    published?: { 'date-parts'?: number[][] };
    'container-title'?: string[];
    volume?: string;
    issue?: string;
    page?: string;
    publisher?: string;
    DOI?: string;
    URL?: string;
    ISBN?: string[];
    abstract?: string;
    type?: string;
  };
  const y = g.issued?.['date-parts']?.[0]?.[0] ?? g.published?.['date-parts']?.[0]?.[0];
  return {
    id: uid(),
    type: CR_TYPES[g.type ?? ''] ?? 'other',
    title: stripTags(g.title?.[0]) ?? '(sans titre)',
    authors: (g.author ?? []).map((a) => ({ given: a.given, family: a.family ?? a.name ?? '' })).filter((a) => a.family),
    year: y ? String(y) : undefined,
    container: g['container-title']?.[0],
    volume: g.volume,
    issue: g.issue,
    pages: g.page,
    publisher: g.publisher,
    doi: g.DOI?.toLowerCase(),
    isbn: g.ISBN?.[0],
    url: g.URL,
    abstract: stripTags(g.abstract),
    tags: [],
    added: Date.now(),
  };
}

/** Fiche DataCite (JSON:API) → RefItem (arXiv, Zenodo, jeux de données…). */
export function fromDataCite(d: Record<string, unknown>): RefItem {
  const a = (d as { attributes?: Record<string, unknown> }).attributes as {
    titles?: { title: string }[];
    creators?: { givenName?: string; familyName?: string; name?: string }[];
    publicationYear?: number;
    publisher?: string | { name?: string };
    doi?: string;
    url?: string;
    descriptions?: { description: string; descriptionType?: string }[];
    types?: { resourceTypeGeneral?: string };
  };
  const arxiv = a.doi?.match(/10\.48550\/arxiv\.(.+)$/i)?.[1];
  return {
    id: uid(),
    type: arxiv || a.types?.resourceTypeGeneral === 'Preprint' ? 'preprint' : a.types?.resourceTypeGeneral === 'Book' ? 'book' : 'other',
    title: a.titles?.[0]?.title ?? '(sans titre)',
    authors: (a.creators ?? []).map((c) => ({ given: c.givenName, family: c.familyName ?? c.name?.split(',')[0] ?? '' })).filter((c) => c.family),
    year: a.publicationYear ? String(a.publicationYear) : undefined,
    container: arxiv ? 'arXiv' : undefined,
    publisher: typeof a.publisher === 'string' ? a.publisher : a.publisher?.name,
    doi: a.doi?.toLowerCase(),
    arxiv,
    url: arxiv ? `https://arxiv.org/abs/${arxiv}` : a.url,
    abstract: a.descriptions?.find((x) => !x.descriptionType || x.descriptionType === 'Abstract')?.description?.replace(/\s+/g, ' ').trim(),
    tags: [],
    added: Date.now(),
  };
}

async function getJson(url: string): Promise<unknown> {
  let r: Response;
  try {
    r = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Pas de connexion au service bibliographique (hors ligne ?).');
  }
  if (r.status === 404) throw new Error('Identifiant introuvable.');
  if (!r.ok) throw new Error(`Service bibliographique indisponible (${r.status}).`);
  return r.json();
}

/** Récupère la fiche d'un DOI, d'un arXiv ou d'un ISBN. */
export async function fetchRef(id: Ident): Promise<RefItem> {
  if (id.kind === 'arxiv') {
    const j = (await getJson(`https://api.datacite.org/dois/10.48550/arxiv.${encodeURIComponent(id.v)}`)) as { data: Record<string, unknown> };
    return fromDataCite(j.data);
  }
  if (id.kind === 'isbn') {
    const j = (await getJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${id.v}&format=json&jscmd=data`)) as Record<string, { title?: string; authors?: { name: string }[]; publish_date?: string; publishers?: { name: string }[]; url?: string; number_of_pages?: number }>;
    const b = j[`ISBN:${id.v}`];
    if (!b) throw new Error('ISBN introuvable dans Open Library.');
    return {
      id: uid(),
      type: 'book',
      title: b.title ?? '(sans titre)',
      authors: (b.authors ?? []).map((a) => {
        const p = a.name.trim().split(/\s+/);
        return { family: p.pop() ?? a.name, given: p.join(' ') || undefined };
      }),
      year: b.publish_date?.match(/\d{4}/)?.[0],
      publisher: b.publishers?.[0]?.name,
      isbn: id.v,
      url: b.url,
      tags: [],
      added: Date.now(),
    };
  }
  try {
    const j = (await getJson(`https://api.crossref.org/works/${encodeURIComponent(id.v)}`)) as { message: Record<string, unknown> };
    return fromCrossref(j.message);
  } catch (e) {
    // DOI DataCite (Zenodo, arXiv, données…) : inconnu de Crossref
    try {
      const j = (await getJson(`https://api.datacite.org/dois/${encodeURIComponent(id.v)}`)) as { data: Record<string, unknown> };
      return fromDataCite(j.data);
    } catch {
      throw e;
    }
  }
}

/** Index inversé OpenAlex → texte */
export function invertedToText(inv?: Record<string, number[]> | null): string | undefined {
  if (!inv) return undefined;
  const words: string[] = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) words[p] = w;
  return words.filter(Boolean).join(' ') || undefined;
}

export interface OpenAlexInfo {
  retracted: boolean;
  citedBy: number;
  abstract?: string;
  oaUrl?: string;
  title?: string;
}
/** Rétractation, citations, résumé et version libre d'un article (OpenAlex). */
export async function openAlex(doi: string): Promise<OpenAlexInfo> {
  const j = (await getJson(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?mailto=nova-pdf@users.noreply.github.com`)) as {
    is_retracted?: boolean;
    cited_by_count?: number;
    abstract_inverted_index?: Record<string, number[]>;
    open_access?: { oa_url?: string };
    title?: string;
  };
  return { retracted: !!j.is_retracted, citedBy: j.cited_by_count ?? 0, abstract: invertedToText(j.abstract_inverted_index), oaUrl: j.open_access?.oa_url ?? undefined, title: j.title };
}

// ------------------------------------------------------------------ BibTeX

const unTex = (s: string) =>
  s
    .replace(/\\(?:textit|textbf|emph)\{([^}]*)\}/g, '$1')
    .replace(/\{\\'(\w)\}|\\'\{?(\w)\}?/g, (_, a, b) => (a ?? b) + '\u0301')
    .replace(/\{\\`(\w)\}|\\`\{?(\w)\}?/g, (_, a, b) => (a ?? b) + '\u0300')
    .replace(/\{\\\^(\w)\}|\\\^\{?(\w)\}?/g, (_, a, b) => (a ?? b) + '\u0302')
    .replace(/\{\\"(\w)\}|\\"\{?(\w)\}?/g, (_, a, b) => (a ?? b) + '\u0308')
    .replace(/\\c\{?c\}?/g, 'ç')
    .replace(/\\&/g, '&')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/--/g, '–')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();

const BIB_TYPES: Record<string, RefItem['type']> = { article: 'article', book: 'book', inbook: 'chapter', incollection: 'chapter', inproceedings: 'conference', conference: 'conference', phdthesis: 'thesis', mastersthesis: 'thesis', techreport: 'report', misc: 'other', online: 'web', unpublished: 'preprint' };

/** Lit un fichier BibTeX (export Zotero, Google Scholar, JabRef…). */
export function parseBibTeX(src: string): RefItem[] {
  const out: RefItem[] = [];
  const re = /@(\w+)\s*\{\s*([^,\s]*)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'string' || type === 'preamble') continue;
    // corps jusqu'à l'accolade fermante correspondante
    let depth = 1;
    let i = re.lastIndex;
    for (; i < src.length && depth; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    const body = src.slice(re.lastIndex, i - 1);
    re.lastIndex = i;
    const f: Record<string, string> = {};
    const fr = /(\w[\w-]*)\s*=\s*/g;
    let fm: RegExpExecArray | null;
    while ((fm = fr.exec(body))) {
      let j = fr.lastIndex;
      let v = '';
      if (body[j] === '{') {
        let d = 1;
        let k = j + 1;
        for (; k < body.length && d; k++) {
          if (body[k] === '{') d++;
          else if (body[k] === '}') d--;
        }
        v = body.slice(j + 1, k - 1);
        j = k;
      } else if (body[j] === '"') {
        const k = body.indexOf('"', j + 1);
        v = body.slice(j + 1, k);
        j = k + 1;
      } else {
        const k = body.slice(j).search(/[,\n]|$/);
        v = body.slice(j, j + k);
        j += k;
      }
      f[fm[1].toLowerCase()] = v;
      fr.lastIndex = j;
    }
    const authors = (f.author ?? '')
      .split(/\s+and\s+/i)
      .map((a) => unTex(a))
      .filter(Boolean)
      .map((a) => {
        if (a.includes(',')) {
          const [family, given] = a.split(',').map((x) => x.trim());
          return { family, given: given || undefined };
        }
        const p = a.split(/\s+/);
        return { family: p.pop() ?? a, given: p.join(' ') || undefined };
      });
    const doi = f.doi ? parseIdent(f.doi)?.v : undefined;
    out.push({
      id: uid(),
      type: BIB_TYPES[type] ?? 'other',
      title: unTex(f.title ?? '(sans titre)'),
      authors,
      year: (f.year ?? f.date ?? '').match(/\d{4}/)?.[0],
      container: f.journal || f.journaltitle || f.booktitle ? unTex(f.journal ?? f.journaltitle ?? f.booktitle) : undefined,
      volume: f.volume,
      issue: f.number ?? f.issue,
      pages: f.pages ? unTex(f.pages) : undefined,
      publisher: f.publisher ? unTex(f.publisher) : undefined,
      doi: doi?.toLowerCase(),
      arxiv: f.eprinttype === 'arxiv' || /arxiv/i.test(f.archiveprefix ?? '') ? f.eprint : undefined,
      isbn: f.isbn,
      url: f.url,
      abstract: f.abstract ? unTex(f.abstract) : undefined,
      tags: f.keywords ? f.keywords.split(/[,;]/).map((t) => t.trim()).filter(Boolean) : [],
      added: Date.now(),
    });
  }
  return out;
}

const bibEsc = (s: string) => s.replace(/([&%$#_])/g, '\\$1');
const ascii = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '');

export function citeKey(r: RefItem, used?: Set<string>): string {
  const base = `${ascii(r.authors[0]?.family ?? 'anon').toLowerCase()}${r.year ?? ''}${ascii(r.title.split(/\s+/).find((w) => w.length > 3) ?? '').toLowerCase()}`;
  let k = base;
  let n = 0;
  while (used?.has(k)) k = base + String.fromCharCode(97 + n++);
  used?.add(k);
  return k;
}

export function toBibTeX(items: RefItem[]): string {
  const T: Record<RefItem['type'], string> = { article: 'article', book: 'book', chapter: 'incollection', conference: 'inproceedings', preprint: 'misc', thesis: 'phdthesis', report: 'techreport', web: 'misc', other: 'misc' };
  const used = new Set<string>();
  return items
    .map((r) => {
      const f: [string, string | undefined][] = [
        ['author', r.authors.map((a) => (a.given ? `${a.family}, ${a.given}` : a.family)).join(' and ')],
        ['title', `{${r.title}}`],
        [r.type === 'article' ? 'journal' : r.type === 'chapter' || r.type === 'conference' ? 'booktitle' : 'howpublished', r.container],
        ['year', r.year],
        ['volume', r.volume],
        ['number', r.issue],
        ['pages', r.pages?.replace(/[–—]/g, '--')],
        ['publisher', r.publisher],
        ['doi', r.doi],
        ['eprint', r.arxiv],
        ['archiveprefix', r.arxiv ? 'arXiv' : undefined],
        ['isbn', r.isbn],
        ['url', r.url],
        ['keywords', r.tags.join(', ') || undefined],
      ];
      return `@${T[r.type]}{${citeKey(r, used)},\n${f
        .filter(([, v]) => v)
        .map(([k, v]) => `  ${k} = {${k === 'url' || k === 'doi' ? v : bibEsc(v!)}}`)
        .join(',\n')}\n}`;
    })
    .join('\n\n');
}

export function toRIS(items: RefItem[]): string {
  const T: Record<RefItem['type'], string> = { article: 'JOUR', book: 'BOOK', chapter: 'CHAP', conference: 'CPAPER', preprint: 'UNPB', thesis: 'THES', report: 'RPRT', web: 'ELEC', other: 'GEN' };
  return items
    .map((r) => {
      const l = [`TY  - ${T[r.type]}`, ...r.authors.map((a) => `AU  - ${a.family}${a.given ? `, ${a.given}` : ''}`), `TI  - ${r.title}`];
      if (r.container) l.push(`${r.type === 'article' ? 'JO' : 'T2'}  - ${r.container}`);
      if (r.year) l.push(`PY  - ${r.year}`);
      if (r.volume) l.push(`VL  - ${r.volume}`);
      if (r.issue) l.push(`IS  - ${r.issue}`);
      if (r.pages) {
        const [sp, ep] = r.pages.split(/[-–—]+/);
        l.push(`SP  - ${sp}`);
        if (ep) l.push(`EP  - ${ep}`);
      }
      if (r.publisher) l.push(`PB  - ${r.publisher}`);
      if (r.doi) l.push(`DO  - ${r.doi}`);
      if (r.isbn) l.push(`SN  - ${r.isbn}`);
      if (r.url) l.push(`UR  - ${r.url}`);
      if (r.abstract) l.push(`AB  - ${r.abstract}`);
      for (const t of r.tags) l.push(`KW  - ${t}`);
      l.push('ER  - ');
      return l.join('\r\n');
    })
    .join('\r\n\r\n');
}

// ------------------------------------------------------------------ citations

const initials = (g?: string) =>
  g
    ? g
        .split(/[\s-]+/)
        .filter(Boolean)
        .map((p) => `${p[0].toUpperCase()}.`)
        .join(' ')
    : '';

export type CiteStyle = 'apa' | 'ieee' | 'vancouver';

/** Référence complète, au format demandé (texte brut). */
export function formatRef(r: RefItem, style: CiteStyle, n?: number): string {
  const doi = r.doi ? `https://doi.org/${r.doi}` : r.url ?? '';
  if (style === 'apa') {
    const au = r.authors.map((a) => `${a.family}${a.given ? `, ${initials(a.given)}` : ''}`);
    const names = au.length <= 1 ? au.join('') : au.length <= 20 ? `${au.slice(0, -1).join(', ')}, & ${au[au.length - 1]}` : `${au.slice(0, 19).join(', ')}, … ${au[au.length - 1]}`;
    const src =
      r.type === 'book'
        ? `${r.publisher ? ` ${r.publisher}.` : ''}`
        : r.container
          ? ` ${r.container}${r.volume ? `, ${r.volume}` : ''}${r.issue ? `(${r.issue})` : ''}${r.pages ? `, ${r.pages.replace(/--?/g, '–')}` : ''}.`
          : '';
    return `${names || r.title} (${r.year ?? 's. d.'}). ${names ? `${r.title}.` : ''}${src}${doi ? ` ${doi}` : ''}`.replace(/\.\./g, '.').trim();
  }
  if (style === 'ieee') {
    const au = r.authors.map((a) => `${initials(a.given)} ${a.family}`.trim());
    const names = au.length > 6 ? `${au[0]} et al.` : au.length > 1 ? `${au.slice(0, -1).join(', ')}, and ${au[au.length - 1]}` : au.join('');
    return `[${n ?? 1}] ${names}, “${r.title},” ${r.container ? `${r.container}, ` : r.publisher ? `${r.publisher}, ` : ''}${r.volume ? `vol. ${r.volume}, ` : ''}${r.issue ? `no. ${r.issue}, ` : ''}${r.pages ? `pp. ${r.pages.replace(/--?/g, '–')}, ` : ''}${r.year ?? ''}${r.doi ? `, doi: ${r.doi}` : ''}.`;
  }
  const au = r.authors.map((a) => `${a.family} ${initials(a.given).replace(/[.\s]/g, '')}`.trim());
  const names = au.length > 6 ? `${au.slice(0, 6).join(', ')}, et al` : au.join(', ');
  return `${n ?? 1}. ${names}. ${r.title}. ${r.container ? `${r.container}. ` : ''}${r.year ?? ''}${r.volume ? `;${r.volume}` : ''}${r.issue ? `(${r.issue})` : ''}${r.pages ? `:${r.pages.replace(/--?/g, '-')}` : ''}.${r.doi ? ` doi:${r.doi}` : ''}`;
}

/** Appel de citation dans le texte. */
export function inText(r: RefItem, style: CiteStyle, n?: number): string {
  if (style !== 'apa') return style === 'ieee' ? `[${n ?? 1}]` : `(${n ?? 1})`;
  const f = r.authors.map((a) => a.family);
  const who = f.length === 0 ? r.title.split(/\s+/).slice(0, 3).join(' ') : f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} & ${f[1]}` : `${f[0]} et al.`;
  return `(${who}, ${r.year ?? 's. d.'})`;
}

/** Doublon ? (même DOI, même arXiv, ou même titre normalisé) */
export function sameRef(a: RefItem, b: RefItem): boolean {
  if (a.doi && b.doi) return a.doi === b.doi;
  if (a.arxiv && b.arxiv) return a.arxiv === b.arxiv;
  const n = (s: string) => ascii(s).toLowerCase();
  return n(a.title) === n(b.title) && (a.year ?? '') === (b.year ?? '');
}
