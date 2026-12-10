import { PDFArray, PDFDocument, PDFHexString, PDFName, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import type { QuizQuestion } from '../study';

/* PDF interactif autonome : fiches et QCM lisibles dans n'importe quel lecteur PDF, sans script.
   La réponse est dans une note repliée (icône « ? ») à côté de chaque question ; les QCM ont de vrais
   boutons radio à cocher. */

function addNote(pdf: PDFDocument, page: PDFPage, x: number, y: number, title: string, text: string) {
  const ctx = pdf.context;
  const note = ctx.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [x, y, x + 18, y + 18],
    Contents: PDFHexString.fromText(text),
    T: PDFHexString.fromText(title),
    Name: 'Help',
    Open: false,
    C: [0.24, 0.32, 0.84],
    F: 4,
  });
  const ref = ctx.register(note);
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (annots) annots.push(ref);
  else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
}

export async function buildStudyPdf(title: string, cards: { front: string; back: string; page?: number }[], quiz: QuizQuestion[] = []): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const clean = (f: typeof font, t: string) => [...t.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')].filter((c) => { try { f.encodeText(c); return true; } catch { return false; } }).join('');
  const wrap = (f: typeof font, t: string, size: number, w: number) => {
    const out: string[] = [];
    let cur = '';
    for (const word of clean(f, t).split(/\s+/)) {
      const n = cur ? `${cur} ${word}` : word;
      if (f.widthOfTextAtSize(n, size) > w && cur) {
        out.push(cur);
        cur = word;
      } else cur = n;
    }
    if (cur) out.push(cur);
    return out;
  };
  const form = pdf.getForm();
  let page = pdf.addPage([595, 842]);
  let y = 790;
  const need = (h: number) => {
    if (y - h < 50) {
      page = pdf.addPage([595, 842]);
      y = 790;
    }
  };
  page.drawText(clean(bold, title), { x: 50, y, size: 20, font: bold, color: rgb(0.1, 0.1, 0.15) });
  y -= 18;
  page.drawText(clean(font, 'Cliquez sur l’icône ? pour voir la réponse. Les cases des QCM se cochent dans tout lecteur PDF.'), { x: 50, y, size: 9, font, color: rgb(0.45, 0.45, 0.5) });
  y -= 30;
  if (cards.length) {
    page.drawText('Fiches de révision', { x: 50, y, size: 14, font: bold, color: rgb(0.24, 0.32, 0.84) });
    y -= 24;
    cards.forEach((c, i) => {
      const lines = wrap(bold, `${i + 1}. ${c.front}`, 11, 450);
      need(lines.length * 15 + 16);
      lines.forEach((l, k) => page.drawText(l, { x: 50, y: y - k * 15, size: 11, font: bold }));
      addNote(pdf, page, 520, y - 6, `Réponse ${i + 1}`, `${c.back}${c.page != null ? `\n(page ${c.page + 1} du document)` : ''}`);
      y -= lines.length * 15 + 14;
    });
    y -= 10;
  }
  if (quiz.length) {
    need(40);
    page.drawText('QCM', { x: 50, y, size: 14, font: bold, color: rgb(0.24, 0.32, 0.84) });
    y -= 24;
    quiz.forEach((q, i) => {
      const lines = wrap(bold, `${i + 1}. ${q.question}`, 11, 450);
      need(lines.length * 15 + q.choices.length * 20 + 20);
      lines.forEach((l, k) => page.drawText(l, { x: 50, y: y - k * 15, size: 11, font: bold }));
      addNote(pdf, page, 520, y - 6, `Solution ${i + 1}`, `Bonne réponse : ${'ABCDEFG'[q.answer]}) ${q.choices[q.answer]}${q.explanation ? `\n${q.explanation}` : ''}`);
      y -= lines.length * 15 + 4;
      const group = form.createRadioGroup(`qcm-${i + 1}`);
      q.choices.forEach((ch, k) => {
        group.addOptionToPage(`${'ABCDEFG'[k]}`, page, { x: 60, y: y - 12, width: 11, height: 11, borderColor: rgb(0.5, 0.5, 0.6), borderWidth: 1 });
        page.drawText(clean(font, `${'ABCDEFG'[k]}) ${ch}`).slice(0, 95), { x: 78, y: y - 10, size: 10, font });
        y -= 19;
      });
      y -= 10;
    });
  }
  return pdf.save();
}
