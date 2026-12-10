import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { get, set } from 'idb-keyval';
import type { PDFDocumentProxy } from './engine';

/* Copies tracées : chaque destinataire reçoit une copie marquée de façon invisible (texte invisible,
   métadonnée, motif de points presque blancs dans la marge). Si une copie fuite, Nova retrouve à qui
   elle avait été donnée. Le registre des copies reste sur cet appareil. */

export interface TracedCopy {
  code: string;
  recipient: string;
  doc: string;
  date: number;
}

const REG = 'nova:traced';
export const tracedRegistry = async () => (await get<TracedCopy[]>(REG)) ?? [];

const bitsOf = (code: string) => {
  let h = 2166136261;
  for (const c of code) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return Array.from({ length: 24 }, (_, i) => (h >>> i) & 1);
};

export async function makeTracedCopy(bytes: Uint8Array, recipient: string, docName: string): Promise<{ code: string; bytes: Uint8Array }> {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bits = bitsOf(code);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    // texte invisible (extractible par Nova), en trois endroits
    for (const [x, y] of [[6, 4], [width / 2, height - 4], [width - 80, height / 2]])
      page.drawText(`NOVA-TRACE:${code}`, { x, y, size: 2, font, color: rgb(1, 1, 1), opacity: 0 });
    // motif de points très pâles en bas de page : code lisible sur une capture d'écran non recadrée
    bits.forEach((b, i) => b && page.drawCircle({ x: 24 + i * 5, y: 3.2, size: 0.7, color: rgb(0.88, 0.88, 0.88) }));
    page.drawCircle({ x: 18, y: 3.2, size: 0.7, color: rgb(0.88, 0.88, 0.88) }); // repère
  }
  (pdf as unknown as { getInfoDict: () => { set: (k: PDFName, v: PDFString) => void } }).getInfoDict().set(PDFName.of('NovaTrace'), PDFString.of(code));
  const out = await pdf.save();
  await set(REG, [...(await tracedRegistry()), { code, recipient, doc: docName, date: Date.now() }]);
  return { code, bytes: out };
}

/** Retrouve le destinataire d'une copie (texte invisible, métadonnée, puis motif de points). */
export async function findLeak(bytes: Uint8Array, doc: PDFDocumentProxy): Promise<{ copy?: TracedCopy; code?: string; method?: string }> {
  const reg = await tracedRegistry();
  const txt = new TextDecoder('latin1').decode(bytes);
  const meta = txt.match(/\/NovaTrace\s*\(([A-Z0-9]{5})\)/)?.[1];
  if (meta) return { code: meta, copy: reg.find((r) => r.code === meta), method: 'métadonnée' };
  for (let i = 0; i < Math.min(doc.numPages, 5); i++) {
    const tc = await (await doc.getPage(i + 1)).getTextContent();
    const s = tc.items.map((it) => ('str' in it ? (it as { str: string }).str : '')).join(' ');
    const m = s.match(/NOVA-TRACE:([A-Z0-9]{5})/);
    if (m) return { code: m[1], copy: reg.find((r) => r.code === m[1]), method: 'marque invisible' };
  }
  // motif de points (copie réenregistrée ou imprimée en PDF par un autre logiciel)
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 4 });
  const c = document.createElement('canvas');
  c.width = vp.width;
  c.height = vp.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  await page.render({ canvas: c, viewport: vp }).promise;
  const read = (x: number) => {
    const d = g.getImageData(Math.round(x * 4) - 1, Math.round(c.height - 3.2 * 4) - 1, 3, 3).data;
    let min = 255;
    for (let k = 0; k < d.length; k += 4) min = Math.min(min, d[k]);
    return min < 245 ? 1 : 0;
  };
  if (read(18)) {
    const bits = Array.from({ length: 24 }, (_, i) => read(24 + i * 5));
    const copy = reg.find((r) => bitsOf(r.code).every((b, i) => b === bits[i]));
    if (copy) return { code: copy.code, copy, method: 'motif de points' };
  }
  return {};
}
