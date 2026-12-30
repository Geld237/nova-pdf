/**
 * PDF → Word fidèle à la mise en page.
 * Chaque page devient une page Word de même format et mêmes marges ; le texte reste modifiable
 * et se réorganise comme dans Word : paragraphes recollés, police, taille, gras, italique, couleur,
 * exposants, alignement (gauche, centré, droite, justifié), retraits, espacements et interlignes,
 * colonnes (articles sur deux colonnes), tableaux, images et graphiques à leur place,
 * en-têtes et pieds de page (numéro de page en champ).
 */
import type { PDFDocumentProxy } from './engine';
import { canvasToBlob, pdfjs, renderPageToCanvas } from './engine';
import { imageBoxes } from './accessible';

// ------------------------------------------------------------------ extraction

interface Glyphs {
  str: string;
  x: number; // gauche
  x2: number;
  base: number; // ligne de base (y vers le bas)
  size: number;
  font: string; // famille Word
  bold: boolean;
  italic: boolean;
  color?: string; // RRGGBB, absent = automatique (noir)
}
interface TLine {
  base: number;
  top: number;
  size: number; // taille dominante
  x: number;
  x2: number;
  items: Glyphs[];
  /** fond coloré derrière la ligne (encadré, bandeau), RRGGBB */
  bg?: string;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FONT_MAP: [RegExp, string][] = [
  [/timesnewroman|times-?roman|^times|nimbusrom|tex-?gyre-?termes|liberationserif/i, 'Times New Roman'],
  [/^arial|helvetica|nimbussans|liberationsans|arimo/i, 'Arial'],
  [/couriernew|^courier|nimbusmono|liberationmono|cousine/i, 'Courier New'],
  [/calibri|carlito/i, 'Calibri'],
  [/cambria|caladea/i, 'Cambria'],
  [/aptos/i, 'Aptos'],
  [/georgia/i, 'Georgia'],
  [/garamond/i, 'Garamond'],
  [/verdana/i, 'Verdana'],
  [/tahoma/i, 'Tahoma'],
  [/trebuchet/i, 'Trebuchet MS'],
  [/segoe/i, 'Segoe UI'],
  [/bookantiqua|palatino|palladio|texgyrepagella/i, 'Book Antiqua'],
  [/centurygothic/i, 'Century Gothic'],
  [/consolas/i, 'Consolas'],
  [/opensans/i, 'Open Sans'],
  [/roboto/i, 'Roboto'],
  [/^lato/i, 'Lato'],
  [/sourcesans/i, 'Source Sans Pro'],
  [/dejavusans(?!mono)/i, 'DejaVu Sans'],
  [/dejavuserif/i, 'DejaVu Serif'],
  [/symbol/i, 'Symbol'],
  // Computer Modern et Latin Modern (LaTeX) : Cambria en est la plus proche des polices de Word
  [/^(cm|lm)(r|bx|ti|sl|ss|tt|mi|sy|ex|csc)|lmroman|lmsans|lmmono|cmu/i, 'Cambria'],
  [/stix|xits|minion|utopia|charter/i, 'Cambria'],
];

function wordFont(raw: string, generic: string): string {
  const n = raw.replace(/^[A-Z]{6}\+/, '').replace(/[,-](bold|italic|oblique|regular|roman|medium|semibold|light|black|heavy|book|it|bd|bi|mt|ps|psmt)+.*$/i, '').replace(/(MT|PSMT|PS)$/, '');
  const flat = n.replace(/[\s_-]/g, '');
  for (const [re, f] of FONT_MAP) if (re.test(flat)) return f;
  if (n && /^[A-Za-z][A-Za-z0-9 ]{2,}$/.test(n.replace(/[-_]/g, ' ')))
    return n
      .replace(/[-_]/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .trim();
  return /serif/i.test(generic) && !/sans/i.test(generic) ? 'Times New Roman' : /mono/i.test(generic) ? 'Courier New' : 'Arial';
}

async function readPage(pdf: PDFDocumentProxy, i: number, canvas: HTMLCanvasElement, scale: number) {
  const page = await pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  await page.getOperatorList();
  const names: Record<string, string> = {};
  for (const t of tc.items as { fontName?: string }[])
    if (t.fontName && !(t.fontName in names))
      try {
        names[t.fontName] = (page.commonObjs.get(t.fontName) as { name?: string } | undefined)?.name ?? '';
      } catch {
        names[t.fontName] = '';
      }
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const colorAt = (x: number, top: number, w: number, h: number): string | undefined => {
    const X = Math.max(0, Math.floor(x * scale));
    const Y = Math.max(0, Math.floor(top * scale));
    const W = Math.max(1, Math.min(canvas.width - X, Math.ceil(w * scale)));
    const H = Math.max(1, Math.min(canvas.height - Y, Math.ceil(h * scale)));
    if (W < 1 || H < 1) return undefined;
    const d = ctx.getImageData(X, Y, W, H).data;
    // pixels d'encre : les plus éloignés du fond
    let bg = [255, 255, 255];
    {
      const c = [d[0], d[1], d[2]];
      if (c[0] + c[1] + c[2] < 600) bg = c; // fond coloré (cellule, bandeau)
    }
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let k = 0; k < d.length; k += 4 * 2) {
      const dist = Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]);
      if (dist > 220) {
        r += d[k];
        g += d[k + 1];
        b += d[k + 2];
        n++;
      }
    }
    if (n < 3) return undefined;
    r = Math.round(r / n);
    g = Math.round(g / n);
    b = Math.round(b / n);
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sat < 40 && Math.max(r, g, b) < 110) return undefined; // noir ou gris très foncé : couleur automatique
    return [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const glyphs: Glyphs[] = [];
  for (const t of tc.items as { str: string; transform: number[]; width: number; height: number; fontName: string }[]) {
    if (!t.str) continue;
    const [x, base] = vp.convertToViewportPoint(t.transform[4], t.transform[5]);
    const size = Math.hypot(t.transform[2], t.transform[3]) || t.height || 10;
    if (Math.abs(t.transform[1]) > Math.abs(t.transform[0]) * 0.2) continue; // texte tourné (filigrane, marge)
    const style = (tc.styles as Record<string, { fontFamily?: string }>)[t.fontName]?.fontFamily ?? '';
    const real = names[t.fontName] ?? '';
    const flat = real.replace(/^[A-Z]{6}\+/, '');
    const bold = /bold|black|heavy|semibold|demi|cmbx|-bd\b|bd$/i.test(flat);
    const italic = /italic|oblique|-it\b|it$|cmti|cmsl|lmroman\d*-italic|slanted/i.test(flat) || t.transform[2] / (t.transform[3] || 1) > 0.15;
    let str = t.str;
    let font = wordFont(real, style);
    // puce d'une police de symboles (Symbol, Wingdings, OpenSymbol) ou caractère privé : puce standard
    if (str.trim().length === 1 && (/[\uE000-\uF8FF]/.test(str) || /symbol|wingding|dingbat/i.test(flat)) && !/[A-Za-z0-9]/.test(str)) {
      str = /[\uF0A7\uF06E\u25AA\u25A0]/.test(str) ? '▪' : /[\uF0D8\uF0E8\u27A2]/.test(str) ? '➢' : /[\uF0FC\u2713]/.test(str) ? '✓' : /[\uF06F\u25E6\u006F]/.test(str) ? '◦' : '•';
      font = 'Arial';
    }
    glyphs.push({
      str,
      x,
      x2: x + t.width,
      base,
      size,
      font,
      bold,
      italic,
      color: str.trim() ? colorAt(x, base - size * 0.78, t.width, size * 0.8) : undefined,
    });
  }
  return { glyphs, width: vp.width, height: vp.height };
}

/** Lignes : morceaux sur une même ligne de base (exposants et indices rattachés). */
/** split : abscisse de la gouttière (deux colonnes) ; sans elle, les lignes s'arrêtent aux grands blancs */
function makeLines(gs: Glyphs[], split?: number | null): TLine[] {
  const sorted = [...gs].filter((g) => g.str.trim() || g.str === ' ').sort((a, b) => a.base - b.base || a.x - b.x);
  const lines: TLine[] = [];
  for (const g of sorted) {
    if (!g.str.trim()) continue;
    // même ligne : lignes de base proches, ou petit corps (exposant, indice) à côté d'une ligne
    const l = lines.find((L) => (Math.abs(L.base - g.base) < Math.min(L.size, g.size) * 0.35 || (g.size < L.size * 0.85 && g.base > L.base - L.size * 0.6 && g.base < L.base + L.size * 0.35)) && (split === undefined ? g.x < L.x2 + L.size * 0.8 && g.x2 > L.x - L.size * 0.8 : split === null || (g.x + g.x2) / 2 < split === (L.x + L.x2) / 2 < split));
    if (l) {
      l.items.push(g);
      if (g.size > l.size && Math.abs(l.base - g.base) < g.size * 0.35) {
        l.size = g.size;
        l.base = g.base;
      }
      l.x = Math.min(l.x, g.x);
      l.x2 = Math.max(l.x2, g.x2);
    } else lines.push({ base: g.base, top: g.base - g.size, size: g.size, x: g.x, x2: g.x2, items: [g] });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    // taille dominante (en nombre de caractères)
    const count = new Map<number, number>();
    for (const g of l.items) count.set(Math.round(g.size * 2) / 2, (count.get(Math.round(g.size * 2) / 2) ?? 0) + g.str.length);
    l.size = [...count].sort((a, b) => b[1] - a[1])[0][0];
    l.top = l.base - l.size;
  }
  return lines.sort((a, b) => a.base - b.base || a.x - b.x);
}

/** Coupe une ligne en cellules aux grands écarts (tableaux) */
function cellsOf(l: TLine): Glyphs[][] {
  const out: Glyphs[][] = [];
  for (const g of l.items) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && g.x - prev.x2 < Math.max(g.size, prev.size) * 1.5) last.push(g);
    else out.push([g]);
  }
  return out;
}

// ------------------------------------------------------------------ figures vectorielles

/** Zones dessinées (graphiques, schémas) hors texte et hors images : repérées sur le rendu. */
function vectorFigures(canvas: HTMLCanvasElement, scale: number, lines: TLine[], images: Box[], width: number, height: number): Box[] {
  const cell = 4; // points
  const cw = Math.ceil(width / cell);
  const ch = Math.ceil(height / cell);
  const ink = new Uint8Array(cw * ch);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const step = Math.max(1, Math.round(scale));
  for (let Y = 0; Y < canvas.height; Y += step)
    for (let X = 0; X < canvas.width; X += step) {
      const k = (Y * canvas.width + X) * 4;
      if (d[k] + d[k + 1] + d[k + 2] < 690) ink[Math.floor(Y / scale / cell) * cw + Math.floor(X / scale / cell)] = 1;
    }
  // le texte et les images ne comptent pas
  const clear = (b: Box) => {
    for (let y = Math.floor(b.y / cell); y <= Math.min(ch - 1, Math.floor((b.y + b.h) / cell)); y++) for (let x = Math.floor(b.x / cell); x <= Math.min(cw - 1, Math.floor((b.x + b.w) / cell)); x++) if (x >= 0 && y >= 0) ink[y * cw + x] = 0;
  };
  for (const l of lines) for (const g of l.items) clear({ x: g.x - 1, y: g.base - g.size * 0.95, w: g.x2 - g.x + 2, h: g.size * 1.25 });
  for (const b of images) clear(b);
  // composantes connexes (avec tolérance de 2 cellules)
  const seen = new Uint8Array(cw * ch);
  const out: Box[] = [];
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || seen[s]) continue;
    let x1 = cw;
    let y1 = ch;
    let x2 = 0;
    let y2 = 0;
    let n = 0;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % cw;
      const py = (p - px) / cw;
      n++;
      x1 = Math.min(x1, px);
      x2 = Math.max(x2, px);
      y1 = Math.min(y1, py);
      y2 = Math.max(y2, py);
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const qx = px + dx;
          const qy = py + dy;
          if (qx < 0 || qy < 0 || qx >= cw || qy >= ch) continue;
          const q = qy * cw + qx;
          if (ink[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
    }
    const b = { x: x1 * cell, y: y1 * cell, w: (x2 - x1 + 1) * cell, h: (y2 - y1 + 1) * cell };
    // filets d'un tableau ou d'un cadre : l'encre est presque toute sur des lignes droites pleine largeur ou pleine hauteur
    {
      const bw = x2 - x1 + 1;
      const bh = y2 - y1 + 1;
      const fullRows = new Set<number>();
      const fullCols = new Set<number>();
      for (let y = y1; y <= y2; y++) {
        let c = 0;
        for (let x = x1; x <= x2; x++) c += ink[y * cw + x];
        if (c > bw * 0.6) fullRows.add(y);
      }
      for (let x = x1; x <= x2; x++) {
        let c = 0;
        for (let y = y1; y <= y2; y++) c += ink[y * cw + x];
        if (c > bh * 0.6) fullCols.add(x);
      }
      let onRules = 0;
      let total = 0;
      for (let y = y1; y <= y2; y++)
        for (let x = x1; x <= x2; x++)
          if (ink[y * cw + x]) {
            total++;
            if (fullRows.has(y) || fullCols.has(x) || fullRows.has(y - 1) || fullRows.has(y + 1) || fullCols.has(x - 1) || fullCols.has(x + 1)) onRules++;
          }
      if (fullRows.size + fullCols.size >= 2 && onRules > total * 0.75) continue;
    }
    // un graphique : assez grand dans les deux sens, et assez dense (pas un simple cadre ou filet)
    if (b.w >= 50 && b.h >= 40 && n >= 30 && n / ((x2 - x1 + 1) * (y2 - y1 + 1)) > 0.04) out.push(b);
  }
  // un cadre de tableau ou d'encadré contient beaucoup de texte long : ce n'est pas une figure
  return out.filter((b) => {
    const inside = lines.filter((l) => l.base > b.y && l.top < b.y + b.h && l.x >= b.x - 2 && l.x2 <= b.x + b.w + 2);
    const chars = inside.reduce((s, l) => s + l.items.reduce((t, g) => t + g.str.length, 0), 0);
    return inside.length === 0 || chars / inside.length < 22;
  });
}

// ------------------------------------------------------------------ mise en page

interface Para {
  kind: 'para';
  lines: TLine[];
}
interface Tbl {
  kind: 'table';
  lines: TLine[];
  cols: number[];
  ruled: boolean;
  /** bords des colonnes (n + 1 abscisses) */
  edges: number[];
}
interface Fig {
  kind: 'fig';
  box: Box;
  data?: Uint8Array;
}
type Flow = Para | Tbl | Fig;
interface Band {
  top: number;
  bottom: number;
  cols: { x1: number; x2: number; flow: Flow[] }[];
}

const BULLET = /^([•●▪◦‣■□➢►–—\-*]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|[ivxIVX]{1,4}[.)])$/;

/** Gouttière d'une page sur deux colonnes (null : une seule colonne). */
function findGutter(lines: TLine[], x1: number, x2: number): { a: number; b: number } | null {
  const mid = (x1 + x2) / 2;
  let gutter: { a: number; b: number } | null = null;
  // seules les lignes de texte courant comptent (pas les lignes de tableau à plusieurs cellules)
  const body = lines.filter((l) => l.x2 - l.x > 30 && cellsOf(l).length === 1);
  if (body.length > 12) {
    let best: { a: number; b: number; cross: number } | null = null;
    for (let c = mid - (x2 - x1) * 0.12; c <= mid + (x2 - x1) * 0.12; c += 2) {
      const cross = body.filter((l) => l.x < c - 2 && l.x2 > c + 2).length;
      if (!best || cross < best.cross) best = { a: c, b: c, cross };
    }
    const left = body.filter((l) => l.x2 <= best!.a + 2).length;
    const right = body.filter((l) => l.x >= best!.a - 2).length;
    const leftLines = body.filter((l) => l.x2 <= best!.a + 2);
    const nearGutter = leftLines.filter((l) => best!.a - l.x2 < (best!.a - x1) * 0.2).length;
    if (best && left > 6 && right > 6 && best.cross < body.length * 0.2 && nearGutter >= leftLines.length * 0.4) {
      const a = Math.max(...body.filter((l) => l.x2 <= best!.a + 2).map((l) => l.x2));
      const b = Math.min(...body.filter((l) => l.x >= best!.a - 2).map((l) => l.x));
      if (b - a > 6) gutter = { a, b };
    }
  }
  return gutter;
}

function pageBands(lines: TLine[], figs: Box[], x1: number, x2: number, gutter: { a: number; b: number } | null): Band[] {
  type Obj = { top: number; bottom: number; x: number; x2: number; line?: TLine; fig?: Box };
  const objs: Obj[] = [...lines.map((l) => ({ top: l.top, bottom: l.base + l.size * 0.25, x: l.x, x2: l.x2, line: l })), ...figs.map((f) => ({ top: f.y, bottom: f.y + f.h, x: f.x, x2: f.x + f.w, fig: f }))].sort((a, b) => a.top - b.top);
  const full = (o: Obj) => !gutter || (o.x < gutter.a - 4 && o.x2 > gutter.b + 4);
  const bands: Band[] = [];
  for (const o of objs) {
    const isFull = full(o);
    let b = bands[bands.length - 1];
    const kind = isFull ? 1 : 2;
    if (!b || b.cols.length !== kind) {
      b = { top: o.top, bottom: o.bottom, cols: kind === 1 ? [{ x1, x2, flow: [] }] : [{ x1, x2: gutter!.a, flow: [] }, { x1: gutter!.b, x2, flow: [] }] };
      bands.push(b);
    }
    b.bottom = Math.max(b.bottom, o.bottom);
    const col = kind === 1 ? b.cols[0] : o.x + (o.x2 - o.x) / 2 < (gutter!.a + gutter!.b) / 2 ? b.cols[0] : b.cols[1];
    if (o.fig) col.flow.push({ kind: 'fig', box: o.fig });
    else {
      const last = col.flow[col.flow.length - 1];
      if (last?.kind === 'para') last.lines.push(o.line!);
      else col.flow.push({ kind: 'para', lines: [o.line!] });
    }
  }
  // court passage pleine largeur entre deux bandes à deux colonnes (numéro, filet) : rattaché
  return bands;
}

/** Repère les tableaux dans le flux d'une colonne. */
function splitTables(flow: Flow[], ruleAt: (y: number, a: number, b: number) => boolean, vRules: (y1: number, y2: number, a: number, b: number) => number[]): Flow[] {
  const out: Flow[] = [];
  for (const f of flow) {
    if (f.kind !== 'para') {
      out.push(f);
      continue;
    }
    let run: TLine[] = [];
    let para: TLine[] = [];
    const flushPara = () => {
      if (para.length) out.push({ kind: 'para', lines: para });
      para = [];
    };
    const flushRun = () => {
      if (run.length >= 2) {
        flushPara();
        const xs = run.flatMap((l) => cellsOf(l).map((c) => c[0].x)).sort((a, b) => a - b);
        const cols: number[] = [];
        for (const x of xs) if (!cols.length || x - cols[cols.length - 1] > 12) cols.push(x);
        const x1 = Math.min(...run.map((l) => l.x));
        const x2 = Math.max(...run.map((l) => l.x2));
        // bords : filets verticaux s'il y en a, sinon milieu des blancs entre colonnes
        const cellList = run.flatMap((l) => cellsOf(l));
        const colOf = (x: number) => {
          let k = 0;
          for (let j = 0; j < cols.length; j++) if (x >= cols[j] - 6) k = j;
          return k;
        };
        const minX = cols.map(() => Infinity);
        const maxX = cols.map(() => -Infinity);
        for (const c of cellList) {
          const k = colOf(c[0].x);
          minX[k] = Math.min(minX[k], c[0].x);
          maxX[k] = Math.max(maxX[k], c[c.length - 1].x2);
        }
        const ruled = ruleAt(run[0].top - 3, x1, x2) || ruleAt(run[run.length - 1].base + 4, x1, x2);
        let edges = [x1 - 4, ...cols.slice(1).map((_, k) => (maxX[k] + minX[k + 1]) / 2), x2 + 4];
        if (ruled) {
          const v = vRules(run[0].top, run[run.length - 1].base, x1 - 20, x2 + 20);
          if (v.length >= 2) {
            // garder les filets qui séparent bien les colonnes
            const inner = v.filter((x) => x > v[0] + 4 && x < v[v.length - 1] - 4);
            if (inner.length === cols.length - 1) edges = [v[0], ...inner, v[v.length - 1]];
            else edges = [v[0], ...edges.slice(1, -1), v[v.length - 1]];
          }
        }
        out.push({ kind: 'table', lines: run, cols, ruled, edges });
      } else para.push(...run);
      run = [];
    };
    for (const l of f.lines) {
      const cells = cellsOf(l);
      const isRow = cells.length >= 2 && !(cells.length === 2 && BULLET.test(cells[0].map((g) => g.str).join('').trim()));
      if (isRow && (!run.length || l.top - run[run.length - 1].base < l.size * 2.6)) run.push(l);
      else {
        flushRun();
        if (isRow) run.push(l);
        else para.push(l);
      }
    }
    flushRun();
    flushPara();
  }
  return out;
}

// ------------------------------------------------------------------ export

export interface WordOptions {
  onProgress?: (i: number, n: number) => void;
}

export async function pdfToWord(pdf: PDFDocumentProxy, title: string, o: WordOptions = {}): Promise<Blob> {
  const d = await import('docx');
  const { Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, BorderStyle, AlignmentType, SectionType, LineRuleType, ColumnBreak, Header, Footer, PageNumber, PageOrientation, TableLayoutType, VerticalAlign, HeightRule, ShadingType } = d;
  type Child = InstanceType<typeof Paragraph> | InstanceType<typeof Table>;
  const tw = (pt: number) => Math.max(0, Math.round(pt * 20));
  const px = (pt: number) => Math.round((pt * 96) / 72);
  const scale = 2;

  // 1. lecture de toutes les pages
  const pages: { lines: TLine[]; width: number; height: number; images: { box: Box; data: Uint8Array }[]; figs: Box[]; ruleAt: (y: number, a: number, b: number) => boolean; vRules: (y1: number, y2: number, a: number, b: number) => number[]; gutter: { a: number; b: number } | null }[] = [];
  for (let i = 0; i < pdf.numPages; i++) {
    o.onProgress?.(i, pdf.numPages);
    const canvas = await renderPageToCanvas(pdf, i, scale);
    const { glyphs, width, height } = await readPage(pdf, i, canvas, scale);
    const first = makeLines(glyphs);
    const gx1 = Math.min(...first.map((l) => l.x), width * 0.4);
    const gx2 = Math.max(...first.map((l) => l.x2), width * 0.6);
    const gutter = findGutter(first, gx1, gx2);
    const lines = makeLines(glyphs, gutter ? (gutter.a + gutter.b) / 2 : null);
    {
      // couleur de fond juste avant et après chaque ligne
      const c2 = canvas.getContext('2d', { willReadFrequently: true })!;
      const px1 = (x: number, y: number) => {
        const X = Math.min(canvas.width - 1, Math.max(0, Math.round(x * scale)));
        const Y = Math.min(canvas.height - 1, Math.max(0, Math.round(y * scale)));
        const d = c2.getImageData(X, Y, 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      for (const l of lines) {
        const y = l.base - l.size * 0.35;
        const a = px1(l.x - 3, y);
        const b = px1(l.x2 + 3, y);
        const same = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 30;
        if (same && a[0] + a[1] + a[2] < 735) l.bg = a.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
      }
    }
    const boxes = await imageBoxes(pdf, i).catch(() => [] as Box[]);
    const figs = vectorFigures(canvas, scale, lines, boxes, width, height);
    const crop = async (b: Box) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(b.w * scale));
      c.height = Math.max(1, Math.round(b.h * scale));
      c.getContext('2d')!.drawImage(canvas, b.x * scale, b.y * scale, b.w * scale, b.h * scale, 0, 0, c.width, c.height);
      return new Uint8Array(await (await canvasToBlob(c, 'image/png')).arrayBuffer());
    };
    const all = [...boxes, ...figs].map((b) => ({ x: Math.max(0, b.x - 2), y: Math.max(0, b.y - 2), w: Math.min(width, b.w + 4), h: Math.min(height, b.h + 4) }));
    // une figure englobe ses étiquettes : le texte dedans fait partie de l'image
    const inFig = (l: TLine) => all.some((b) => l.x >= b.x - 1 && l.x2 <= b.x + b.w + 1 && l.top >= b.y - 1 && l.base <= b.y + b.h + 1);
    const images: { box: Box; data: Uint8Array }[] = [];
    for (const b of all) images.push({ box: b, data: await crop(b) });
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const ruleAt = (y: number, a: number, b: number) => {
      // filet horizontal sombre entre a et b, à ±3 pt de y
      for (let dy = -3; dy <= 3; dy++) {
        const Y = Math.round((y + dy) * scale);
        if (Y < 0 || Y >= canvas.height) continue;
        const row = ctx.getImageData(Math.round(a * scale), Y, Math.max(1, Math.round((b - a) * scale)), 1).data;
        let dark = 0;
        for (let k = 0; k < row.length; k += 4) if (row[k] + row[k + 1] + row[k + 2] < 450) dark++;
        if (dark > (row.length / 4) * 0.7) return true;
      }
      return false;
    };
    const vRules = (y1: number, y2: number, a: number, b: number) => {
      const out: number[] = [];
      const Y1 = Math.max(0, Math.round(y1 * scale));
      const H = Math.max(1, Math.min(canvas.height - Y1, Math.round((y2 - y1) * scale)));
      const A = Math.max(0, Math.round(a * scale));
      const W = Math.max(1, Math.min(canvas.width - A, Math.round((b - a) * scale)));
      const img = ctx.getImageData(A, Y1, W, H).data;
      for (let X = 0; X < W; X++) {
        let dark = 0;
        for (let Y = 0; Y < H; Y++) {
          const k = (Y * W + X) * 4;
          if (img[k] + img[k + 1] + img[k + 2] < 450) dark++;
        }
        if (dark > H * 0.85) {
          const x = (A + X) / scale;
          if (!out.length || x - out[out.length - 1] > 2) out.push(x);
        }
      }
      return out;
    };
    pages.push({ lines: lines.filter((l) => !inFig(l)), width, height, images, figs: all, ruleAt, vRules, gutter });
    // le canevas reste utilisé par ruleAt jusqu'à la fin ; il est libéré après la construction
  }

  // 2. en-têtes et pieds de page répétés
  const norm = (l: TLine) =>
    l.items
      .map((g) => g.str)
      .join(' ')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();
  const edgeCount = new Map<string, number>();
  for (const p of pages)
    for (const l of p.lines)
      if (l.top < p.height * 0.08 || l.base > p.height * 0.92) edgeCount.set(norm(l), (edgeCount.get(norm(l)) ?? 0) + 1);
  const isEdge = (l: TLine, p: (typeof pages)[number]) => {
    const k = norm(l);
    const pageNo = /^(page\s*)?#(\s*(\/|sur|of)\s*#)?$/i.test(k) || /^[-–]\s*#\s*[-–]$/.test(k);
    if (pageNo && (l.top < p.height * 0.1 || l.base > p.height * 0.86)) return true;
    if (!(l.top < p.height * 0.08 || l.base > p.height * 0.92)) return false;
    return (pages.length > 1 && (edgeCount.get(k) ?? 0) >= Math.max(2, pages.length * 0.5)) || /^(page\s*)?#(\s*(\/|sur|of)\s*#)?$/i.test(k) || /^[-–]\s*#\s*[-–]$/.test(k);
  };
  let headerLine: TLine | null = null;
  let footerLine: TLine | null = null;
  // numéro de page réel : il change d'une page à l'autre ; sinon le texte est recopié tel quel
  const edgeNumbers = new Map<string, Set<string>>();
  for (const p of pages)
    for (const l of p.lines)
      if (isEdge(l, p)) {
        const k = norm(l);
        if (!edgeNumbers.has(k)) edgeNumbers.set(k, new Set());
        edgeNumbers.get(k)!.add(l.items.map((g) => g.str).join(' ').replace(/[^\d]+/g, ' ').trim());
      }
  for (const p of pages)
    for (const l of p.lines)
      if (isEdge(l, p)) {
        if (l.top < p.height / 2) headerLine ??= l;
        else footerLine ??= l;
      }

  // 3. marges usuelles du document
  const med = (a: number[]) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.floor(s.length / 2)] : 0;
  };
  const allLines = pages.flatMap((p) => p.lines.filter((l) => !isEdge(l, p)));
  const bodySize = med(allLines.flatMap((l) => l.items.map((g) => Math.round(g.size * 2) / 2))) || 11;

  // runs d'une ligne
  const runsOf = (items: Glyphs[], lineBase: number, lineSize: number, opts: { tab?: boolean } = {}) => {
    const out: InstanceType<typeof TextRun>[] = [];
    let prev: Glyphs | null = null;
    let buf = '';
    let st: Glyphs | null = null;
    let va: 'sup' | 'sub' | undefined;
    const vaOf = (g: Glyphs) => (g.size < lineSize * 0.85 ? (g.base < lineBase - lineSize * 0.15 ? 'sup' : g.base > lineBase + lineSize * 0.1 ? 'sub' : undefined) : undefined);
    const push = () => {
      if (!buf || !st) return;
      out.push(
        new TextRun({
          text: buf,
          font: st.font,
          size: Math.max(2, Math.round((va ? st.size / 0.65 : st.size) * 2)),
          bold: st.bold || undefined,
          italics: st.italic || undefined,
          color: st.color,
          superScript: va === 'sup' || undefined,
          subScript: va === 'sub' || undefined,
        }),
      );
      buf = '';
    };
    for (const g of items) {
      const v = vaOf(g);
      const same = st && st.font === g.font && st.bold === g.bold && st.italic === g.italic && st.color === g.color && Math.abs(st.size - g.size) < 0.6 && va === v;
      let sep = '';
      if (prev) {
        const gap = g.x - prev.x2;
        if (opts.tab && gap > lineSize * 1.5) sep = '\t';
        else if (gap > Math.min(g.size, prev.size) * 0.18 && !prev.str.endsWith(' ') && !g.str.startsWith(' ')) sep = ' ';
      }
      if (!same) {
        buf += sep;
        push();
        st = g;
        va = v;
        buf = g.str;
      } else buf += sep + g.str;
      prev = g;
    }
    push();
    return out;
  };

  // paragraphes d'une suite de lignes (une colonne)
  const buildParas = (ls: TLine[], colX1: number, colX2: number, firstGap: number): Child[] => {
    const out: Child[] = [];
    const width = colX2 - colX1;
    // découpe en paragraphes
    const groups: TLine[][] = [];
    ls.forEach((l, k) => {
      const prev = ls[k - 1];
      const g = groups[groups.length - 1];
      if (!prev || !g) return groups.push([l]);
      const pitch = l.base - prev.base;
      const typical = g.length >= 2 ? g[g.length - 1].base - g[g.length - 2].base : prev.size * 1.25;
      const first = l.items[0].str.trim();
      const prevText = prev.items.map((x) => x.str).join('').trim();
      const sizeChange = Math.abs(l.size - prev.size) > 0.8 || l.items[0].bold !== prev.items[prev.items.length - 1].bold && (l.items.every((x) => x.bold) || prev.items.every((x) => x.bold));
      const bullet = BULLET.test(first) || /^([•●▪◦‣■□➢►–—]|\d{1,3}[.)])\s/.test(first);
      const continuation = l.x > g[0].x + l.size * 0.8 && Math.abs(l.x - prev.x) < 2;
      // ligne précédente courte et finie : fin de paragraphe, sauf suite en retrait d'une entrée à retrait suspendu
      const shortPrev = prev.x2 < colX2 - Math.max(width * 0.12, prev.size * 3) && /[.:!?»"”)]$/.test(prevText) && !(l.x > g[0].x + l.size * 0.8 && Math.abs(l.x - prev.x) < 2);
      const indented = l.x > g[0].x + l.size * 0.8 && g.length >= 2 && Math.abs(prev.x - g[g.length - 2]?.x) < 2 && prev.x < l.x - l.size * 0.8;
      const centeredPrev = Math.abs((prev.x + prev.x2) / 2 - (colX1 + colX2) / 2) < 4 && prev.x > colX1 + width * 0.1;
      // références à retrait suspendu : une nouvelle entrée revient à la marge
      const hangingGroup = g.length >= 2 && g[0].x < g[1].x - l.size * 0.8;
      const outdent = hangingGroup && l.x < prev.x - l.size * 0.8;
      if ((l.bg ?? '') !== (prev.bg ?? '') || pitch > typical * 1.45 + 1 || pitch < 0 || sizeChange || (bullet && !continuation) || shortPrev || indented || outdent || (centeredPrev && l.x < prev.x - 6)) groups.push([l]);
      else g.push(l);
    });
    let lastBottom = ls[0] ? ls[0].top - firstGap : 0;
    for (const g of groups) {
      const first = g[0];
      const last = g[g.length - 1];
      const size = med(g.map((l) => l.size));
      const lefts = g.map((l) => l.x);
      const rights = g.map((l) => l.x2);
      // alignement
      let alignment: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT;
      const centerOk = g.every((l) => Math.abs((l.x + l.x2) / 2 - (colX1 + colX2) / 2) < Math.max(3, size * 0.35)) && first.x > colX1 + size;
      const rightOk = g.every((l) => Math.abs(l.x2 - colX2) < size * 0.6) && first.x > colX1 + width * 0.25;
      const justOk = g.length >= 2 && g.slice(0, -1).every((l) => Math.abs(l.x2 - colX2) < size * 0.7) && g.slice(1, -1).every((l) => Math.abs(l.x - g[Math.min(1, g.length - 1)].x) < 2);
      if (centerOk) alignment = AlignmentType.CENTER;
      else if (rightOk && !justOk) alignment = AlignmentType.RIGHT;
      else if (justOk) alignment = AlignmentType.JUSTIFIED;
      // retraits
      const firstText = first.items[0].str.trim();
      const bulletCell = BULLET.test(firstText) && first.items.length > 1 ? first.items[1].x : 0;
      const bodyLeft = g.length >= 2 ? Math.min(...lefts.slice(1)) : first.x;
      let left = alignment === AlignmentType.CENTER || alignment === AlignmentType.RIGHT ? 0 : bodyLeft - colX1;
      let firstLine = alignment === AlignmentType.CENTER || alignment === AlignmentType.RIGHT ? 0 : first.x - colX1 - left;
      if (bulletCell) {
        left = bulletCell - colX1;
        firstLine = first.x - bulletCell; // négatif : retrait suspendu
      }
      const right = alignment === AlignmentType.CENTER || alignment === AlignmentType.LEFT || alignment === AlignmentType.RIGHT ? 0 : Math.max(0, colX2 - Math.max(...rights));
      const pitch = g.length >= 2 ? med(g.slice(1).map((l, k) => l.base - g[k].base)) : size * 1.2;
      const before = Math.max(0, first.top - lastBottom - (pitch - size));
      lastBottom = last.base + (pitch - size) * 0.25;
      // texte : lignes recollées (césures retirées)
      const runs: InstanceType<typeof TextRun>[] = [];
      const lineItems = g.map((l) => l.items.map((it) => ({ ...it })));
      const glued = g.map(() => false);
      for (let k = 1; k < g.length; k++) {
        const prevItems = lineItems[k - 1];
        const pl = prevItems[prevItems.length - 1];
        if (/\p{L}-$/u.test(pl.str) && /^\p{Ll}/u.test(lineItems[k][0].str)) {
          pl.str = pl.str.slice(0, -1);
          glued[k] = true;
        }
      }
      g.forEach((l, k) => {
        let items = lineItems[k];
        if (bulletCell && k === 0) {
          runs.push(...runsOf([items[0]], l.base, l.size));
          runs.push(new TextRun({ text: '\t' }));
          items = items.slice(1);
        }
        if (k > 0 && !glued[k]) runs.push(new TextRun({ text: ' ', size: Math.round(l.size * 2), font: items[0]?.font }));
        runs.push(...runsOf(items, l.base, l.size, { tab: alignment === AlignmentType.LEFT && items.length > 1 }));
      });
      out.push(
        new Paragraph({
          children: runs,
          alignment,
          indent: { left: tw(left), firstLine: firstLine > 0 ? tw(firstLine) : undefined, hanging: firstLine < 0 ? tw(-firstLine) : undefined, right: tw(right) },
          spacing: { before: tw(Math.min(before, 200)), after: 0, line: tw(Math.max(pitch, size * 1.05)), lineRule: LineRuleType.AT_LEAST },
          tabStops: bulletCell ? [{ type: 'left', position: tw(left) }] : undefined,
          shading: first.bg ? { type: ShadingType.CLEAR, color: 'auto', fill: first.bg } : undefined,
        }),
      );
    }
    return out;
  };

  // 4. construction des sections
  const sections: { properties: Record<string, unknown>; headers?: unknown; footers?: unknown; children: Child[] }[] = [];
  const hf = (l: TLine | null, footer: boolean) => {
    if (!l) return undefined;
    const p = pages[0];
    const txt = l.items.map((g) => g.str).join(' ').trim();
    const m = txt.match(/^(.*?)(\d+)(.*)$/);
    const isNum = ((edgeNumbers.get(norm(l))?.size ?? 0) > 1 || pages.length === 1) && (/^(page\s*)?\d+(\s*(\/|sur|of)\s*\d+)?$/i.test(txt) || /^[-–]\s*\d+\s*[-–]$/.test(txt) || /\d+\s*$/.test(txt));
    const center = Math.abs((l.x + l.x2) / 2 - p.width / 2) < 20;
    const alignment = center ? AlignmentType.CENTER : l.x > p.width / 2 ? AlignmentType.RIGHT : AlignmentType.LEFT;
    const g0 = l.items[0];
    const base = { font: g0.font, size: Math.round(g0.size * 2), color: g0.color };
    const children = isNum && m ? [new TextRun({ ...base, text: m[1] }), new TextRun({ ...base, children: [PageNumber.CURRENT] }), new TextRun({ ...base, text: m[3].replace(/\d+/, '') })] : [new TextRun({ ...base, text: txt })];
    const para = new Paragraph({ children, alignment });
    return { default: footer ? new Footer({ children: [para] }) : new Header({ children: [para] }) };
  };
  const headers = hf(headerLine, false);
  const footers = hf(footerLine, true);

  /** La page pi continue le texte de la précédente (paragraphe coupé) : pas de saut de page forcé. */
  const continuesFromPrev = (pi: number) => {
    const a = pages[pi - 1];
    const b = pages[pi];
    if (Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2 || a.gutter || b.gutter) return false;
    const la = a.lines.filter((l) => !isEdge(l, a));
    const lb = b.lines.filter((l) => !isEdge(l, b));
    if (!la.length || !lb.length) return false;
    const last = la.reduce((m, l) => (l.base > m.base || (Math.abs(l.base - m.base) < 2 && l.x > m.x) ? l : m));
    const first = lb.reduce((m, l) => (l.base < m.base || (Math.abs(l.base - m.base) < 2 && l.x < m.x) ? l : m));
    const lastText = last.items.map((g) => g.str).join('').trim();
    const firstText = first.items.map((g) => g.str).join('').trim();
    const rightEdge = Math.max(...la.map((l) => l.x2));
    const cut = last.x2 > rightEdge - last.size * 2.5 && !/[.:!?»”]$/.test(lastText);
    return cut || /^\p{Ll}/u.test(firstText) || /^[\p{L}]+-$/u.test(lastText.split(' ').pop() ?? '');
  };

  pages.forEach((p, pi) => {
    const lines = p.lines.filter((l) => !isEdge(l, p));
    const xs = lines.length ? lines : [];
    let mx1 = Math.min(p.width * 0.4, ...xs.map((l) => l.x), ...p.figs.map((f) => f.x));
    let mx2 = Math.max(p.width * 0.6, ...xs.map((l) => l.x2), ...p.figs.map((f) => f.x + f.w));
    if (!isFinite(mx1)) mx1 = 72;
    if (!isFinite(mx2)) mx2 = p.width - 72;
    mx1 = Math.max(14, Math.min(mx1, p.width * 0.3));
    mx2 = Math.min(p.width - 14, Math.max(mx2, p.width * 0.7));
    const top = Math.max(14, Math.min(...lines.map((l) => l.top), ...p.figs.map((f) => f.y), p.height * 0.3));
    const bottom = Math.max(14, p.height - Math.max(...lines.map((l) => l.base + l.size * 0.3), ...p.figs.map((f) => f.y + f.h), p.height * 0.7));
    const bands = pageBands(lines, p.figs, mx1, mx2, p.gutter);
    const landscape = p.width > p.height;
    const pageProps = {
      size: { width: tw(landscape ? p.height : p.width), height: tw(landscape ? p.width : p.height), orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
      margin: { top: tw(top), bottom: tw(Math.max(14, bottom - 2)), left: tw(mx1), right: tw(p.width - mx2), header: tw(Math.max(10, top * 0.45)), footer: tw(Math.max(10, bottom * 0.45)) },
    };
    if (!bands.length) bands.push({ top, bottom: top, cols: [{ x1: mx1, x2: mx2, flow: [] }] });
    let prevBottom = top;
    bands.forEach((b, bi) => {
      const children: Child[] = [];
      b.cols.forEach((c, ci) => {
        const flow = splitTables(c.flow, p.ruleAt, p.vRules);
        let cursor = bi === 0 ? top : prevBottom;
        if (ci > 0) {
          children.push(new Paragraph({ children: [new ColumnBreak()], spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT } }));
          cursor = b.top;
        }
        for (const f of flow) {
          if (f.kind === 'para') {
            children.push(...buildParas(f.lines, c.x1, c.x2, Math.max(0, f.lines[0].top - cursor)));
            const l = f.lines[f.lines.length - 1];
            cursor = l.base + l.size * 0.25;
          } else if (f.kind === 'fig') {
            const img = p.images.find((im) => im.box === f.box);
            if (!img) continue;
            const w = Math.min(f.box.w, c.x2 - c.x1);
            const h = (f.box.h * w) / f.box.w;
            const center = Math.abs(f.box.x + f.box.w / 2 - (c.x1 + c.x2) / 2) < 12;
            children.push(
              new Paragraph({
                children: [new ImageRun({ type: 'png', data: img.data, transformation: { width: px(w), height: px(h) } })],
                alignment: center ? AlignmentType.CENTER : f.box.x > (c.x1 + c.x2) / 2 ? AlignmentType.RIGHT : AlignmentType.LEFT,
                indent: center ? undefined : { left: tw(Math.max(0, f.box.x - c.x1)) },
                spacing: { before: tw(Math.max(0, Math.min(f.box.y - cursor, 120))), after: 0 },
              }),
            );
            cursor = f.box.y + f.box.h;
          } else {
            const t = f;
            const nc = t.cols.length;
            const x1 = t.edges[0];
            const bounds = t.edges.slice(1);
            const widths = t.cols.map((_, k) => Math.max(14, t.edges[k + 1] - t.edges[k]));
            const border = t.ruled ? { style: BorderStyle.SINGLE, size: 4, color: '808080' } : { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
            const colOf = (x: number) => {
              let k = 0;
              for (let j = 0; j < nc; j++) if (x >= t.cols[j] - 6) k = j;
              return k;
            };
            children.push(
              new Table({
                layout: TableLayoutType.FIXED,
                width: { size: tw(widths.reduce((a, b) => a + b, 0)), type: WidthType.DXA },
                columnWidths: widths.map(tw),
                indent: { size: tw(Math.max(0, x1 - c.x1)), type: WidthType.DXA },
                borders: { top: border, bottom: border, left: t.ruled ? border : { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, right: t.ruled ? border : { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideHorizontal: border, insideVertical: t.ruled ? border : { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } },
                rows: t.lines.map((l, ri) => {
                  const pitch = ri + 1 < t.lines.length ? t.lines[ri + 1].base - l.base : ri > 0 ? l.base - t.lines[ri - 1].base : l.size * 1.4;
                  const cells: Glyphs[][][] = Array.from({ length: nc }, () => []);
                  for (const cell of cellsOf(l)) cells[colOf(cell[0].x)].push(cell);
                  return new TableRow({
                    height: { value: tw(Math.max(l.size * 1.15, pitch - 0.5)), rule: HeightRule.ATLEAST },
                    children: cells.map((cs, k) => {
                      const items = cs.flat();
                      const cx = t.edges[k];
                      const align = items.length && items[items.length - 1].x2 > bounds[k] - 8 && items[0].x > cx + 8 ? AlignmentType.RIGHT : items.length && Math.abs((items[0].x + items[items.length - 1].x2) / 2 - (cx + bounds[k]) / 2) < 4 && items[0].x > cx + 6 ? AlignmentType.CENTER : AlignmentType.LEFT;
                      return new TableCell({
                        width: { size: tw(widths[k]), type: WidthType.DXA },
                        verticalAlign: VerticalAlign.CENTER,
                        margins: { top: 10, bottom: 10, left: tw(Math.min(5, Math.max(0, (items[0]?.x ?? cx + 5) - cx - 0.5))), right: tw(3) },
                        children: [new Paragraph({ alignment: align, spacing: { before: 0, after: 0 }, children: items.length ? runsOf(items, l.base, l.size) : [] })],
                      });
                    }),
                  });
                }),
              }),
            );
            cursor = t.lines[t.lines.length - 1].base + 4;
          }
        }
      });
      prevBottom = b.bottom;
      // gouttière : espace entre colonnes
      const cols = b.cols.length === 2 ? { count: 2, space: tw(Math.max(6, b.cols[1].x1 - b.cols[0].x2)), equalWidth: true } : { count: 1 };
      sections.push({
        properties: { type: bi === 0 ? (pi === 0 ? undefined : continuesFromPrev(pi) ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE) : SectionType.CONTINUOUS, page: pageProps, column: cols },
        headers,
        footers,
        children: children.length ? children : [new Paragraph({ children: [] })],
      });
    });
  });
  for (const p of pages) void p; // canevas libérés par le ramasse-miettes
  void bodySize;
  void pdfjs;
  return Packer.toBlob(
    new Document({
      creator: 'Nova PDF',
      title,
      styles: { default: { document: { run: { font: allLines[0]?.items[0]?.font ?? 'Calibri', size: Math.round(bodySize * 2) }, paragraph: { spacing: { after: 0 } } } } },
      sections: sections as never,
    }),
  );
}
