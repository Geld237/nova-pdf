import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PDFDocumentProxy } from './engine';
import { pageItems, toLines } from './convertPlus';
import { chat, type AiSettings } from '../ai/llm';
import { makeTranslator, pool, type Translator } from '../ai/translate';

/* Traduction qui garde la mise en page : chaque bloc de texte (paragraphe, titre, cellule de tableau) est
   traduit puis réécrit à sa place exacte, sur un fond de la couleur d'origine ; images, dessins,
   couleurs et colonnes ne bougent pas. */

export interface TBlock {
  x: number;
  y: number; // haut du bloc (y vers le bas)
  w: number;
  h: number;
  size: number;
  bold: boolean;
  text: string;
  /** fin de la dernière ligne (une ligne courte termine le paragraphe) */
  lastEnd?: number;
}

export function blocksOf(lines: ReturnType<typeof toLines>): TBlock[] {
  const out: TBlock[] = [];
  let cur: TBlock | null = null;
  const close = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  for (const l of lines) {
    if (l.cells.length > 1) {
      close();
      for (const c of l.cells) out.push({ x: c.x, y: l.y, w: Math.max(8, c.x2 - c.x), h: l.size * 1.2, size: l.size, bold: c.bold, text: c.text });
      continue;
    }
    const c = l.cells[0];
    if (!c) continue;
    const c0: TBlock | null = cur;
    const gap = c0 ? l.y - (c0.y + c0.h) : Infinity;
    const heading = !!c0 && c0.text.length < 80 && c0.text === c0.text.toUpperCase() && /[A-ZÀ-Ý]{3}/.test(c0.text);
    const fullLine = !heading && (!c0 || (c0.lastEnd ?? c0.x + c0.w) >= c0.x + c0.w * 0.8 || !/[.!?:;»"]$/.test(c0.text));
    const same = c0 && fullLine && gap < l.size * 0.9 && Math.abs(c0.size - l.size) < Math.max(1, l.size * 0.2) && Math.abs(c.x - c0.x) < l.size * 3 && c0.bold === c.bold;
    if (same && c0) {
      c0.text += (c0.text.endsWith('-') ? '' : ' ') + c.text;
      if (c0.text.endsWith('-')) c0.text = c0.text.slice(0, -1);
      c0.w = Math.max(c0.x + c0.w, c.x2) - Math.min(c0.x, c.x);
      c0.x = Math.min(c0.x, c.x);
      c0.h = l.y + l.size * 1.2 - c0.y;
      c0.lastEnd = c.x2;
    } else {
      close();
      cur = { x: c.x, y: l.y, w: Math.max(8, c.x2 - c.x), h: l.size * 1.2, size: l.size, bold: c.bold, text: c.text, lastEnd: c.x2 };
    }
  }
  close();
  return out.filter((b) => b.text.trim());
}

/** Traduit les blocs d'une page en un seul appel (numérotés pour être remis à leur place). */
async function translateBlocks(blocks: TBlock[], lang: string, ai: AiSettings, tr: Translator, signal?: AbortSignal): Promise<string[]> {
  const res: string[] = blocks.map((b) => b.text);
  if (tr.engine === 'navigateur') {
    // traducteur intégré : bloc par bloc, plusieurs à la fois (quasi instantané)
    await pool(blocks.map((_, k) => k), 4, async (k) => {
      if (/[\p{L}]{2}/u.test(blocks[k].text)) res[k] = await tr.translate(blocks[k].text, signal);
    }, () => !!signal?.aborted);
    return res;
  }
  // IA : par paquets numérotés (plusieurs paquets en parallèle avec l'IA en ligne)
  const batches: number[][] = [];
  for (let i = 0; i < blocks.length; ) {
    let size = 0;
    const idx: number[] = [];
    while (i < blocks.length && (size < 3000 || !idx.length)) {
      idx.push(i);
      size += blocks[i].text.length;
      i++;
    }
    batches.push(idx);
  }
  await pool(batches, tr.parallel, async (idx) => {
    const src = idx.map((k, j) => `[${j + 1}] ${blocks[k].text}`).join('\n');
    const out = await chat(ai, [
      { role: 'system', content: `Tu es traducteur professionnel. Traduis chaque segment numéroté en ${lang}. Garde EXACTEMENT la numérotation [n], un segment par ligne, mêmes chiffres, noms propres et ponctuation. Un segment qui ne se traduit pas (nombre, code) est recopié tel quel. Réponds uniquement par les segments traduits.` },
      { role: 'user', content: src },
    ], () => {}, () => {}, signal, 'Traduction mise en page');
    for (const m of out.matchAll(/\[(\d+)\]\s*([\s\S]*?)(?=\n?\s*\[\d+\]|$)/g)) {
      const j = +m[1] - 1;
      if (j >= 0 && j < idx.length && m[2].trim()) res[idx[j]] = m[2].trim().replace(/\s*\n\s*/g, ' ');
    }
  }, () => !!signal?.aborted);
  return res;
}

/** Couleur de fond autour d'un bloc (médiane des pixels du bord), pour effacer proprement le texte d'origine. */
function bgColor(g: CanvasRenderingContext2D, b: TBlock, scale: number): [number, number, number] {
  const pts: [number, number, number][] = [];
  const x0 = Math.max(0, Math.floor((b.x - 2) * scale));
  const y0 = Math.max(0, Math.floor((b.y - 2) * scale));
  const x1 = Math.floor((b.x + b.w + 2) * scale);
  const y1 = Math.floor((b.y + b.h + 2) * scale);
  const sample = (x: number, y: number) => {
    const d = g.getImageData(Math.min(x, g.canvas.width - 1), Math.min(y, g.canvas.height - 1), 1, 1).data;
    pts.push([d[0], d[1], d[2]]);
  };
  for (let x = x0; x <= x1; x += Math.max(1, Math.floor((x1 - x0) / 10))) {
    sample(x, y0);
    sample(x, y1);
  }
  const med = (k: number) => pts.map((p) => p[k]).sort((a, c) => a - c)[Math.floor(pts.length / 2)] / 255;
  return [med(0), med(1), med(2)];
}

export async function translatePdfLayout(
  bytes: Uint8Array,
  doc: PDFDocumentProxy,
  lang: string,
  ai: AiSettings,
  onProgress?: (page: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const enc = (f: typeof font, t: string) => [...t.replace(/[’‘]/g, "'").replace(/[“”«»]/g, '"').replace(/[–—]/g, '-')].filter((ch) => { try { f.encodeText(ch); return true; } catch { return false; } }).join('');
  const pages = pdf.getPages();
  const first = await pageItems(doc, 0);
  const tr = await makeTranslator(first.items.map((it) => it.str).join(' '), lang, ai);
  for (let i = 0; i < doc.numPages; i++) {
    if (signal?.aborted) break;
    onProgress?.(i, doc.numPages);
    const { items } = await pageItems(doc, i);
    const blocks = blocksOf(toLines(items));
    if (!blocks.length) continue;
    const tl = await translateBlocks(blocks, lang, ai, tr, signal);
    // rendu pour échantillonner la couleur de fond
    const pg = await doc.getPage(i + 1);
    const vp = pg.getViewport({ scale: 1.5 });
    const c = document.createElement('canvas');
    c.width = vp.width;
    c.height = vp.height;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    await pg.render({ canvas: c, viewport: vp }).promise;
    const page = pages[i];
    const box = page.getCropBox();
    const H = box.height;
    blocks.forEach((b, k) => {
      const f = b.bold ? bold : font;
      const text = enc(f, tl[k]);
      if (!text.trim()) return;
      const [r, gg, bb] = bgColor(g, b, 1.5);
      page.drawRectangle({ x: box.x + b.x - 1, y: box.y + H - b.y - b.h - 1, width: b.w + 2, height: b.h + 2, color: rgb(r, gg, bb) });
      // taille réduite si la traduction est plus longue, sans descendre sous 60 %
      const width = Math.max(b.w, 30);
      const wrap = (size: number) => {
        const lines: string[] = [];
        let cur = '';
        for (const w of text.split(/\s+/)) {
          const t = cur ? `${cur} ${w}` : w;
          if (f.widthOfTextAtSize(t, size) > width && cur) {
            lines.push(cur);
            cur = w;
          } else cur = t;
        }
        if (cur) lines.push(cur);
        return lines;
      };
      let size = b.size;
      let lines = wrap(size);
      while (size > b.size * 0.6 && lines.length * size * 1.15 > b.h + size * 0.3) {
        size *= 0.93;
        lines = wrap(size);
      }
      const dark = r + gg + bb < 1.2; // fond sombre → texte clair
      lines.forEach((ln, j) => {
        page.drawText(ln, { x: box.x + b.x, y: box.y + H - b.y - size * (0.85 + j * 1.15), size, font: f, color: dark ? rgb(1, 1, 1) : rgb(0.08, 0.08, 0.1) });
      });
    });
  }
  return pdf.save();
}
