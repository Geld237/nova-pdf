/**
 * Version accessible d'un PDF : le contenu est relu (titres, paragraphes, listes, tableaux,
 * images dans l'ordre de lecture, colonnes séparées, en-têtes et pieds de page écartés),
 * puis réécrit dans un PDF balisé (PDF/UA) : structure logique, langue, titre, texte
 * alternatif des images. La mise en page est recomposée (A4, une colonne) : c'est le prix
 * d'un ordre de lecture fiable pour les lecteurs d'écran et les grands caractères.
 */
import { pdfjs, type PDFDocumentProxy } from './engine';
import { canvasToBlob, renderPageToCanvas } from './engine';
import { pageItems, toBlocks, toLines, tableGrid, type Line } from './convertPlus';
import { renderFlow, type Block, type Run } from './flow';

export interface FigureInfo {
  id: string;
  page: number;
  /** image recadrée (PNG) */
  data: Uint8Array;
  url: string;
  alt: string;
}

type Item = Awaited<ReturnType<typeof pageItems>>['items'][number];
type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Emplacements des images d'une page (coordonnées écran, échelle 1). */
export async function imageBoxes(doc: PDFDocumentProxy, i: number): Promise<{ x: number; y: number; w: number; h: number }[]> {
  const page = await doc.getPage(i + 1);
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const O = pdfjs.OPS as Record<string, number>;
  const stack: Mat[] = [];
  let ctm: Mat = [1, 0, 0, 1, 0, 0];
  const out: { x: number; y: number; w: number; h: number }[] = [];
  const paint = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject, O.paintImageXObjectRepeat, O.paintJpegXObject].filter((v) => v !== undefined));
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k];
    const args = ops.argsArray[k] as unknown[];
    if (fn === O.save) stack.push(ctm);
    else if (fn === O.restore) ctm = stack.pop() ?? ctm;
    else if (fn === O.transform) ctm = mul(ctm, args as unknown as Mat);
    else if (fn === O.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = args?.[0] as Mat | undefined;
      if (Array.isArray(m) && m.length === 6) ctm = mul(ctm, m);
    } else if (fn === O.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (paint.has(fn)) {
      const pts = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([x, y]) => vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]) as [number, number]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const box = { x: Math.max(0, Math.min(...xs)), y: Math.max(0, Math.min(...ys)), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      // ni minuscules (puces, filets), ni pleine page (scan, fond)
      if (box.w >= 36 && box.h >= 36 && box.w * box.h < vp.width * vp.height * 0.85) out.push(box);
    }
  }
  // images dessinées deux fois (masque + image) : dédoublonnage
  return out.filter((b, j) => !out.slice(0, j).some((o) => Math.abs(o.x - b.x) < 2 && Math.abs(o.y - b.y) < 2 && Math.abs(o.w - b.w) < 2));
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

interface Seg {
  top: number;
  col: number;
  kind: 'text' | 'fig';
  lines?: Line[];
  table?: string[][];
  fig?: FigureInfo;
}

/** Analyse le document : segments de texte et images, dans l'ordre de lecture. */
export async function analyzeForAccessibility(doc: PDFDocumentProxy, onProgress?: (i: number, n: number) => void) {
  const pages: { segs: Seg[]; height: number }[] = [];
  const figures: FigureInfo[] = [];
  const edgeTexts = new Map<string, number>();
  for (let i = 0; i < doc.numPages; i++) {
    onProgress?.(i, doc.numPages);
    const { items, width, height } = await pageItems(doc, i);
    // deux colonnes ?
    const mid = width / 2;
    const left = items.filter((t) => t.x + t.w < mid + 4).length;
    const right = items.filter((t) => t.x > mid - 4).length;
    const across = items.filter((t) => t.x < mid - 20 && t.x + t.w > mid + 20).length;
    const twoCols = left > 15 && right > 15 && across < items.length * 0.08;
    const cols: Item[][] = twoCols ? [items.filter((t) => t.x < mid - 4), items.filter((t) => t.x >= mid - 4)] : [items];
    // éléments pleine largeur dans une page à deux colonnes (titre en tête) : mis avec la colonne gauche
    const segs: Seg[] = [];
    cols.forEach((its, col) => {
      // puce ou numéro séparé du texte (listes) : rattaché à sa ligne pour ne pas passer pour un tableau
      const lines = toLines(its).map((l) =>
        l.cells.length >= 2 && /^([•●▪◦‣\-–—*]|\d{1,2}[.)]|[a-z][.)])$/.test(l.cells[0].text)
          ? { ...l, cells: [{ ...l.cells[1], x: l.cells[0].x, text: `${l.cells[0].text} ${l.cells[1].text}` }, ...l.cells.slice(2)] }
          : l,
      );
      for (const b of toBlocks(lines)) {
        if (b.kind === 'table' && b.lines.length >= 2 && (b.cols?.length ?? 0) >= 2) segs.push({ top: b.lines[0].y, col, kind: 'text', table: tableGrid(b) });
        else for (const l of b.lines) segs.push({ top: l.y, col, kind: 'text', lines: [l] });
      }
    });
    // images
    const boxes = await imageBoxes(doc, i);
    if (boxes.length) {
      const scale = 2;
      const canvas = await renderPageToCanvas(doc, i, scale);
      for (const bx of boxes) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bx.w * scale));
        c.height = Math.max(1, Math.round(bx.h * scale));
        c.getContext('2d')!.drawImage(canvas, bx.x * scale, bx.y * scale, bx.w * scale, bx.h * scale, 0, 0, c.width, c.height);
        const blob = await canvasToBlob(c, 'image/png');
        const data = new Uint8Array(await blob.arrayBuffer());
        const fig: FigureInfo = { id: `p${i + 1}-${figures.length + 1}`, page: i, data, url: URL.createObjectURL(blob), alt: '' };
        figures.push(fig);
        segs.push({ top: bx.y, col: twoCols && bx.x + bx.w / 2 > mid ? 1 : 0, kind: 'fig', fig });
      }
      canvas.width = canvas.height = 0;
    }
    segs.sort((a, b) => a.col - b.col || a.top - b.top);
    // en-têtes et pieds de page potentiels
    for (const s of segs)
      if (s.lines)
        for (const l of s.lines)
          if (l.y < height * 0.08 || l.y > height * 0.92) {
            const k = l.cells.map((c) => c.text).join(' ').replace(/\d+/g, '#').trim();
            edgeTexts.set(k, (edgeTexts.get(k) ?? 0) + 1);
          }
    pages.push({ segs, height });
  }
  onProgress?.(doc.numPages, doc.numPages);
  return { pages, figures, edgeTexts };
}

/** Construit les blocs (titres, paragraphes, listes, tableaux, figures) à partir de l'analyse. */
export function blocksFrom(a: Awaited<ReturnType<typeof analyzeForAccessibility>>, alts: Record<string, string>): Block[] {
  const repeated = (l: Line, h: number) => {
    const k = l.cells.map((c) => c.text).join(' ').replace(/\d+/g, '#').trim();
    if ((l.y < h * 0.1 || l.y > h * 0.88) && /^(page )?#( (\/|sur|of) #)?$/i.test(k)) return true;
    return (l.y < h * 0.08 || l.y > h * 0.92) && ((a.edgeTexts.get(k) ?? 0) >= Math.max(2, a.pages.length * 0.5) || /^#$|^page #|^# \/ #$/i.test(k));
  };
  // taille du texte courant (pondérée par la longueur)
  const sizes: number[] = [];
  for (const p of a.pages) for (const s of p.segs) for (const l of s.lines ?? []) for (const c of l.cells) for (let k = 0; k < Math.min(c.text.length, 200); k += 10) sizes.push(Math.round(l.size * 2) / 2);
  const body = median(sizes) || 10;
  const headingSizes = [...new Set(sizes.filter((s) => s >= body * 1.18))].sort((x, y) => y - x).slice(0, 3);
  const levelOf = (size: number) => {
    const i = headingSizes.findIndex((h) => size >= h - 0.25);
    return i < 0 ? 3 : i + 1;
  };

  const blocks: Block[] = [];
  let para: { runs: Run[]; lastY: number; size: number } | null = null;
  let marker = '';
  let headY = -1e9;
  const flush = () => {
    if (para && para.runs.length) blocks.push({ kind: 'p', runs: para.runs });
    para = null;
  };
  for (const p of a.pages) {
    for (const s of p.segs) {
      if (s.kind === 'fig' && s.fig) {
        flush();
        const alt = (alts[s.fig.id] ?? s.fig.alt).trim();
        blocks.push({ kind: 'img', data: s.fig.data, type: 'png', alt: alt || `Image de la page ${s.fig.page + 1}`, width: undefined });
        continue;
      }
      if (s.table) {
        flush();
        const rows = s.table.filter((r) => r.some((c) => c.trim()));
        if (rows.length) blocks.push({ kind: 'table', rows: rows.map((r, i) => ({ header: i === 0, cells: r.map((c) => [{ text: c }]) })) });
        continue;
      }
      for (const l of s.lines ?? []) {
        if (repeated(l, p.height)) continue;
        let text = l.cells.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        // puce seule sur sa ligne (taille différente) : rattachée à la ligne suivante
        if (/^([•●▪◦‣\-–—*]|\d{1,2}[.)])$/.test(text)) {
          marker = text;
          continue;
        }
        if (marker) {
          text = `${marker} ${text}`;
          marker = '';
        }
        const bold = l.cells.every((c) => c.bold);
        const li = text.match(/^([•●▪◦‣\-–—*]|\d{1,2}[.)]|[a-z][.)])\s+(.*)$/);
        const bullet = !!li && /[•●▪◦‣\-–—*]/.test(li[1]);
        const isHeading = !bullet && (l.size >= body * 1.18 || (bold && text.length < 90 && !/[.,;:]$/.test(text) && l.size >= body * 0.98)) && text.length < 160;
        if (isHeading) {
          flush();
          const prev = blocks[blocks.length - 1];
          // titre sur plusieurs lignes
          if (prev?.kind === 'h' && prev.level === (l.size >= body * 1.18 ? levelOf(l.size) : 3) && l.y - headY < l.size * 1.45) prev.runs.push({ text: ` ${text}` });
          else blocks.push({ kind: 'h', level: l.size >= body * 1.18 ? levelOf(l.size) : 3, runs: [{ text }] });
          headY = l.y;
          continue;
        }
        if (li) {
          flush();
          const ordered = /\d|[a-z][.)]/.test(li[1]);
          blocks.push({ kind: 'li', runs: [{ text: li[2] }], ordered, index: ordered ? parseInt(li[1]) || undefined : undefined });
          continue;
        }
        // ligne de suite d'un élément de liste (retrait) : rattachée
        const prev = blocks[blocks.length - 1];
        const cur: { runs: Run[]; lastY: number; size: number } | null = para;
        const gap = cur ? l.y - cur.lastY : 0;
        const newPara = !cur || gap > l.size * 1.9 || gap < 0 || Math.abs(cur.size - l.size) > body * 0.15;
        if (!cur && prev?.kind === 'li' && gap >= 0 && gap < l.size * 1.6) {
          prev.runs.push({ text: ` ${text}` });
          continue;
        }
        if (newPara) {
          flush();
          para = { runs: [{ text }], lastY: l.y, size: l.size };
          continue;
        } else if (cur) {
          // césure en fin de ligne
          const last = cur.runs[cur.runs.length - 1];
          if (/[a-zà-ÿ]-$/.test(last.text)) last.text = last.text.slice(0, -1) + text;
          else last.text += ` ${text}`;
          cur.lastY = l.y;
        }
      }
    }
  }
  flush();
  return blocks;
}

/** Version accessible complète, en une étape (textes alternatifs fournis ou génériques). */
export async function accessibleVersion(doc: PDFDocumentProxy, o: { title: string; lang?: string; alts?: Record<string, string>; analysis?: Awaited<ReturnType<typeof analyzeForAccessibility>> }) {
  const analysis = o.analysis ?? (await analyzeForAccessibility(doc));
  const blocks = blocksFrom(analysis, o.alts ?? {});
  // le titre du document en tête, s'il n'y a aucun titre de niveau 1
  if (!blocks.some((b) => b.kind === 'h' && b.level === 1)) blocks.unshift({ kind: 'h', level: 1, runs: [{ text: o.title }] });
  const bytes = await renderFlow(blocks, { title: o.title, lang: o.lang ?? 'fr-FR', tagged: true, baseSize: 11.5 });
  return { bytes, figures: analysis.figures };
}
