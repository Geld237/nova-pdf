/** Outils de pages : niveaux de gris, livret, découpe des pages en deux. */
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import type { PDFDocumentProxy } from './engine';
import { canvasToBlob, renderPageToCanvas } from './engine';
import { sanitize } from './writer';

/**
 * Convertit le document en niveaux de gris. Chaque page est redessinée en gris à 150 dpi ;
 * une couche de texte invisible est conservée, pour que le document reste cherchable et copiable.
 */
export function toGrayscale(doc: PDFDocumentProxy, title: string, onProgress?: (i: number, n: number) => void): Promise<Uint8Array> {
  return rasterizeDoc(doc, title, { gray: true, onProgress });
}

/**
 * Redessine chaque page en image (150 dpi), avec une couche de texte invisible dans une police
 * intégrée : utile pour le gris, ou pour rendre conforme PDF/A un document aux polices non intégrées.
 */
export async function rasterizeDoc(doc: PDFDocumentProxy, title: string, o: { gray?: boolean; onProgress?: (i: number, n: number) => void } = {}): Promise<Uint8Array> {
  const onProgress = o.onProgress;
  const out = await PDFDocument.create();
  out.setTitle(title);
  out.setCreator('Nova PDF');
  let font;
  try {
    const [{ default: fontkit }, { bundledBytes }] = await Promise.all([import('@pdf-lib/fontkit'), import('../bundledFonts')]);
    out.registerFontkit(fontkit);
    const b = await bundledBytes('f:open-sans', false, false);
    if (!b) throw new Error();
    font = await out.embedFont(b, { subset: true });
  } catch {
    font = await out.embedFont(StandardFonts.Helvetica);
  }
  const scale = 150 / 72;
  for (let i = 0; i < doc.numPages; i++) {
    onProgress?.(i, doc.numPages);
    const p = await doc.getPage(i + 1);
    const vp1 = p.getViewport({ scale: 1 });
    const canvas = await renderPageToCanvas(doc, i, scale);
    if (o.gray) {
      const ctx = canvas.getContext('2d')!;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = img.data;
      for (let k = 0; k < d.length; k += 4) {
        const g = Math.round(0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2]);
        d[k] = d[k + 1] = d[k + 2] = g;
      }
      ctx.putImageData(img, 0, 0);
    }
    const jpg = await out.embedJpg(new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.82)).arrayBuffer()));
    const page = out.addPage([vp1.width, vp1.height]);
    page.drawImage(jpg, { x: 0, y: 0, width: vp1.width, height: vp1.height });
    // texte invisible, aux positions d'origine
    const tc = await p.getTextContent();
    for (const it of tc.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      const [a, b, , , e, f] = it.transform as number[];
      const size = Math.max(3, Math.hypot(a, b));
      const [x, y] = vp1.convertToViewportPoint(e, f) as [number, number];
      try {
        page.drawText(sanitize(font, it.str), { x, y: vp1.height - y, size, font, opacity: 0 });
      } catch {
        /* caractère non représentable : ignoré */
      }
    }
    canvas.width = canvas.height = 0;
  }
  onProgress?.(doc.numPages, doc.numPages);
  return out.save();
}

/**
 * Livret : pages imposées deux par deux sur des feuilles paysage, dans l'ordre qui permet,
 * une fois imprimées recto verso (bord court) et pliées au milieu, d'obtenir un cahier.
 */
export async function booklet(bytes: Uint8Array): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const n = src.getPageCount();
  const total = Math.ceil(n / 4) * 4;
  const out = await PDFDocument.create();
  out.setTitle(src.getTitle() ?? 'Livret');
  const first = src.getPage(0).getSize();
  const W = first.width * 2;
  const H = first.height;
  const embedded = await out.embedPages(src.getPages());
  const place = (page: ReturnType<typeof out.addPage>, idx: number, left: boolean) => {
    if (idx >= n) return; // page blanche de complément
    const e = embedded[idx];
    const k = Math.min(first.width / e.width, H / e.height);
    const w = e.width * k;
    const h = e.height * k;
    page.drawPage(e, { x: (left ? 0 : first.width) + (first.width - w) / 2, y: (H - h) / 2, width: w, height: h });
  };
  for (let s = 0; s < total / 2; s++) {
    const page = out.addPage([W, H]);
    // feuille s : recto (s pair) = [dernière, première], verso = [deuxième, avant-dernière]…
    const a = s % 2 === 0 ? total - 1 - s : s;
    const b = s % 2 === 0 ? s : total - 1 - s;
    place(page, a, true);
    place(page, b, false);
  }
  return out.save();
}

/** Coupe chaque page en deux (verticalement : gauche puis droite ; horizontalement : haut puis bas). */
export async function splitPagesInHalf(bytes: Uint8Array, direction: 'vertical' | 'horizontal' = 'vertical'): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  out.setTitle(src.getTitle() ?? 'Pages coupées');
  const pages = src.getPages();
  const copies = await out.copyPages(src, pages.flatMap((_, i) => [i, i]));
  pages.forEach((p, i) => {
    const { x, y, width: w, height: h } = p.getCropBox();
    const rot = p.getRotation().angle % 180 !== 0;
    const vertical = rot ? direction === 'horizontal' : direction === 'vertical';
    const [a, b] = [copies[2 * i], copies[2 * i + 1]];
    if (vertical) {
      a.setCropBox(x, y, w / 2, h);
      a.setMediaBox(x, y, w / 2, h);
      b.setCropBox(x + w / 2, y, w / 2, h);
      b.setMediaBox(x + w / 2, y, w / 2, h);
    } else {
      a.setCropBox(x, y + h / 2, w, h / 2);
      a.setMediaBox(x, y + h / 2, w, h / 2);
      b.setCropBox(x, y, w, h / 2);
      b.setMediaBox(x, y, w, h / 2);
    }
    if (p.getRotation().angle) {
      a.setRotation(degrees(p.getRotation().angle));
      b.setRotation(degrees(p.getRotation().angle));
    }
    out.addPage(a);
    out.addPage(b);
  });
  return out.save();
}
