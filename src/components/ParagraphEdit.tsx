import { useState } from 'react';
import type { PDFDocumentProxy } from '../pdf/engine';
import { pageItems, toLines } from '../pdf/convertPlus';
import { blocksOf, type TBlock } from '../pdf/layoutTranslate';
import type { Annotation } from '../types';

/** Paragraphe du PDF sous un point (coordonnées de page à l'échelle 1). */
export async function paragraphAt(pdf: PDFDocumentProxy, page: number, x: number, y: number): Promise<{ block: TBlock; family: string } | null> {
  const { items } = await pageItems(pdf, page);
  const blocks = blocksOf(toLines(items));
  const hit = blocks.find((b) => x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4);
  if (!hit) return null;
  // famille de police d'origine (pour une réécriture qui ressemble au texte d'origine)
  const tc = await (await pdf.getPage(page + 1)).getTextContent();
  const styles = tc.styles as Record<string, { fontFamily?: string }>;
  const fam = Object.values(styles)[0]?.fontFamily ?? 'sans-serif';
  return { block: hit, family: /mono|courier/i.test(fam) ? 'mono' : /serif|times|georgia|roman/i.test(fam) && !/sans/i.test(fam) ? 'serif' : 'sans' };
}

const CSS_FAMILY: Record<string, string> = { sans: 'Helvetica, Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", monospace' };

/** Coupe le texte en lignes à la largeur du bloc (le paragraphe se réagence). */
export function wrapText(text: string, width: number, size: number, family: string, bold: boolean): string[] {
  const g = document.createElement('canvas').getContext('2d')!;
  g.font = `${bold ? 'bold ' : ''}${size}px ${CSS_FAMILY[family] ?? CSS_FAMILY.sans}`;
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? `${cur} ${w}` : w;
      if (g.measureText(t).width > width && cur) {
        out.push(cur);
        cur = w;
      } else cur = t;
    }
    out.push(cur);
  }
  return out;
}

/** Couleur du fond sous le bloc, lue sur la page affichée. */
export function sampleBg(page: number, b: TBlock, pageWidth: number): string {
  const c = document.querySelector(`.page[data-page="${page}"] canvas`) as HTMLCanvasElement | null;
  const g = c?.getContext('2d', { willReadFrequently: true });
  if (!c || !g) return '#ffffff';
  const s = c.width / pageWidth;
  const px: number[][] = [];
  for (const [x, y] of [[b.x - 2, b.y - 2], [b.x + b.w + 2, b.y - 2], [b.x - 2, b.y + b.h + 2], [b.x + b.w + 2, b.y + b.h + 2], [b.x + b.w / 2, b.y - 3]]) {
    try {
      px.push([...g.getImageData(Math.max(0, x * s), Math.max(0, y * s), 1, 1).data]);
    } catch {
      /* lecture impossible */
    }
  }
  if (!px.length) return '#ffffff';
  const med = (k: number) => px.map((p) => p[k]).sort((a, c2) => a - c2)[Math.floor(px.length / 2)];
  return `#${[med(0), med(1), med(2)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Fenêtre d'édition d'un paragraphe entier : le texte se réagence dans la largeur d'origine. */
export function ParagraphEditor({ page, block, family, pageWidth, onApply, onClose }: {
  page: number;
  block: TBlock;
  family: string;
  pageWidth: number;
  onApply: (a: Annotation) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(block.text);
  const [fit, setFit] = useState<'shrink' | 'grow'>('shrink');
  const apply = () => {
    let size = block.size;
    let lines = wrapText(text, block.w, size, family, block.bold);
    if (fit === 'shrink')
      while (size > block.size * 0.8 && lines.length * size * 1.2 > block.h + 1) {
        size *= 0.96;
        lines = wrapText(text, block.w, size, family, block.bold);
      }
    const h = Math.max(block.h, lines.length * size * 1.2);
    onApply({
      id: Math.random().toString(36).slice(2, 10),
      page,
      kind: 'textedit',
      color: '#1c1c1e',
      opacity: 1,
      strokeWidth: 1,
      rect: { x: block.x - 1, y: block.y - 1, w: block.w + 2, h: h + 2 },
      text: lines.join('\n'),
      original: block.text,
      fontSize: size,
      fontFamily: family,
      bold: block.bold,
      bg: sampleBg(page, block, pageWidth),
      createdAt: Date.now(),
    });
    onClose();
  };
  const longer = text.length > block.text.length * 1.08;
  return (
    <div className="modal-backdrop dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal dialog paragraph-editor" role="dialog" aria-label="Modifier le paragraphe">
        <h3>Modifier le paragraphe (page {page + 1})</h3>
        <textarea aria-label="Texte du paragraphe" rows={Math.min(14, Math.max(4, Math.ceil(text.length / 70)))} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        {longer && (
          <div className="row">
            <label className="check"><input type="radio" checked={fit === 'shrink'} onChange={() => setFit('shrink')} /> Réduire légèrement la taille pour garder la place</label>
            <label className="check"><input type="radio" checked={fit === 'grow'} onChange={() => setFit('grow')} /> Agrandir le bloc vers le bas</label>
          </div>
        )}
        <small className="muted">Le texte se réagence dans la largeur d'origine ; la modification reste modifiable (clic droit → Modifier) jusqu'à l'enregistrement.</small>
        <div className="row end">
          <button onClick={onClose}>Annuler</button>
          <button className="primary" onClick={apply}>Appliquer</button>
        </div>
      </div>
    </div>
  );
}
