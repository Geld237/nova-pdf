/**
 * SyncTeX : lien entre le PDF compilé par LaTeX et ses sources (.tex).
 * - recherche inverse : un point de la page → fichier et ligne ;
 * - recherche directe : une ligne du source → page et position.
 * Lit le fichier .synctex.gz produit par « pdflatex -synctex=1 » (ou latexmk, Overleaf, TeXstudio).
 */
import { gunzipSync, strFromU8 } from 'fflate';

interface Rec {
  t: string; // type : x g k $ h v ( [
  input: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
}
export interface SyncTex {
  inputs: Map<number, string>;
  pages: Map<number, Rec[]>; // page (base 0) → enregistrements
}

const SP_PER_BP = 65781.76;

export function parseSyncTex(bytes: Uint8Array): SyncTex {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const text = strFromU8(raw);
  const inputs = new Map<number, string>();
  const pages = new Map<number, Rec[]>();
  let unit = 1;
  let mag = 1;
  let xo = 0;
  let yo = 0;
  let page = -1;
  let cur: Rec[] = [];
  const recRe = /^([[(hvxkg$])(\d+),(-?\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const c = line[0];
    if (c === '{') {
      page = parseInt(line.slice(1)) - 1;
      cur = [];
      continue;
    }
    if (c === '}') {
      if (page >= 0) pages.set(page, (pages.get(page) ?? []).concat(cur));
      page = -1;
      continue;
    }
    if (page < 0) {
      const m = line.match(/^(Input|Unit|Magnification|X Offset|Y Offset):(.*)$/);
      if (!m) continue;
      if (m[1] === 'Input') {
        const k = m[2].indexOf(':');
        inputs.set(parseInt(m[2].slice(0, k)), m[2].slice(k + 1));
      } else if (m[1] === 'Unit') unit = parseFloat(m[2]) || 1;
      else if (m[1] === 'Magnification') mag = (parseFloat(m[2]) || 1000) / 1000;
      else if (m[1] === 'X Offset') xo = parseFloat(m[2]) || 0;
      else if (m[1] === 'Y Offset') yo = parseFloat(m[2]) || 0;
      continue;
    }
    const m = line.match(recRe);
    if (!m) continue;
    const k = (unit * mag) / SP_PER_BP;
    cur.push({
      t: m[1],
      input: +m[2],
      line: +m[3],
      x: (+m[4] + xo) * k,
      y: (+m[5] + yo) * k,
      w: m[6] ? +m[6] * k : 0,
      h: m[7] ? +m[7] * k : 0,
      d: m[8] ? +m[8] * k : 0,
    });
  }
  return { inputs, pages };
}

export interface SourcePos {
  file: string;
  line: number;
}

/** Point (en points PDF, origine en haut à gauche) → source. */
export function inverseSearch(s: SyncTex, page: number, x: number, y: number): SourcePos | null {
  const recs = s.pages.get(page);
  if (!recs?.length) return null;
  // la plus petite boîte horizontale qui contient le point
  let box: Rec | null = null;
  for (const r of recs)
    if (r.t === '(' && x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - r.h - 2 && y <= r.y + r.d + 2) if (!box || r.w * (r.h + r.d) < box.w * (box.h + box.d)) box = r;
  const pts = recs.filter((r) => r.t !== '[' && r.t !== '(' && r.line > 0);
  let best: Rec | null = null;
  let bestD = Infinity;
  for (const r of pts) {
    let d: number;
    if (box) {
      if (Math.abs(r.y - box.y) > 0.5) continue;
      // le dernier élément qui commence avant le clic
      d = r.x <= x + 1 ? x - r.x : 1000 + r.x - x;
    } else d = Math.hypot(r.x - x, (r.y - y) * 2);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  let hit = best ?? box;
  if (!hit) return null;
  if (box && bestD >= 1000) {
    // clic avant le premier élément de la ligne : la ligne source la plus représentée
    const count = new Map<string, { n: number; r: Rec }>();
    for (const r of pts)
      if (Math.abs(r.y - box.y) <= 0.5) {
        const k = `${r.input}:${r.line}`;
        count.set(k, { n: (count.get(k)?.n ?? 0) + 1, r });
      }
    const top = [...count.values()].sort((a, b) => b.n - a.n)[0];
    if (top) hit = top.r;
  }
  return { file: s.inputs.get(hit.input) ?? '?', line: hit.line };
}

/** Ligne d'un fichier source → page (base 0) et position verticale (points depuis le haut). */
export function forwardSearch(s: SyncTex, file: string, line: number): { page: number; x: number; y: number } | null {
  const name = file.replace(/^.*[\\/]/, '');
  const ids = [...s.inputs].filter(([, p]) => p.replace(/^.*[\\/]/, '') === name).map(([i]) => i);
  if (!ids.length) return null;
  // ligne exacte, sinon la plus proche après
  for (let delta = 0; delta < 30; delta++)
    for (const [page, recs] of [...s.pages].sort((a, b) => a[0] - b[0])) {
      const r = recs.find((q) => ids.includes(q.input) && q.line === line + delta && q.t !== '[');
      if (r) return { page, x: r.x, y: r.y - (r.h || 10) };
    }
  return null;
}

/** Fichiers sources du document (hors classes et paquets du système). */
export function sourceFiles(s: SyncTex): string[] {
  return [...s.inputs.values()].filter((p) => /\.(tex|ltx|Rnw|bib)$/i.test(p) && !/texmf|texlive|miktex/i.test(p));
}

/** Lien qui ouvre le fichier à la bonne ligne dans un éditeur. */
export function editorLink(editor: 'vscode' | 'texstudio' | 'sublime', file: string, line: number): string {
  const path = file.replace(/\/\.\//g, '/').replace(/\\/g, '/');
  if (editor === 'sublime') return `subl://open?url=file://${encodeURI(path)}&line=${line}`;
  if (editor === 'texstudio') return `texstudio:${encodeURI(path)}#${line}`;
  return `vscode://file/${encodeURI(path.replace(/^\//, ''))}:${line}`;
}
