import { PDFDocument, StandardFonts } from 'pdf-lib';
import { renderPageToCanvas, type PDFDocumentProxy } from './engine';
import { sanitize } from './writer';

export interface OcrWord {
  text: string;
  x: number; // coordonnées viewport échelle 1
  y: number;
  w: number;
  h: number;
}

export interface OcrPage {
  page: number;
  text: string;
  words: OcrWord[];
}

type Logger = (m: { status: string; progress: number }) => void;
type TessWorker = Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>;

/** Serveur de secours pour les données de langue si le serveur habituel est injoignable. */
const LANG_MIRROR = 'https://tessdata.projectnaptha.com/4.0.0';

/**
 * Crée un moteur d'OCR. Le moteur est livré avec l'application (dossier ocr/) ; seules les données
 * de langue sont téléchargées, une fois, puis gardées par le navigateur. Si rien ne se passe pendant
 * 45 s (serveur injoignable, hors connexion), on essaie le serveur de secours, puis on abandonne avec
 * un message clair au lieu de rester bloqué.
 */
export async function ocrWorker(lang: string, logger?: Logger): Promise<TessWorker> {
  const { createWorker } = await import('tesseract.js');
  const base = new URL('ocr/', document.baseURI).href;
  const attempt = (langPath?: string) =>
    new Promise<TessWorker>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('délai dépassé')), 45_000);
      };
      arm();
      createWorker(lang, 1, {
        workerPath: `${base}worker.min.js`,
        corePath: base,
        ...(langPath ? { langPath } : {}),
        logger: (m: { status: string; progress: number }) => {
          arm();
          logger?.(m);
        },
        errorHandler: (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))),
      })
        .then((w) => {
          clearTimeout(timer);
          resolve(w);
        })
        .catch((e) => {
          clearTimeout(timer);
          reject(e);
        });
    });
  try {
    return await attempt();
  } catch {
    try {
      return await attempt(LANG_MIRROR);
    } catch {
      throw new Error(
        'la reconnaissance de texte n’a pas pu démarrer : les données de la langue choisie n’ont pas pu être téléchargées. Vérifiez la connexion Internet (nécessaire une seule fois par langue), puis réessayez.',
      );
    }
  }
}

/** Libellés lisibles des étapes de tesseract.js. */
const STEP: Record<string, string> = {
  'loading tesseract core': 'Chargement du moteur…',
  'initializing tesseract': 'Démarrage du moteur…',
  'initialized tesseract': 'Moteur prêt',
  'loading language traineddata': 'Téléchargement des données de langue (une seule fois)…',
  'loading language traineddata (from cache)': 'Chargement des données de langue…',
  'initializing api': 'Préparation…',
  'initialized api': 'Prêt',
};

/**
 * OCR local (tesseract.js, WebAssembly). Les données de langue sont
 * téléchargées une seule fois puis mises en cache par le navigateur.
 */
export async function ocrPages(
  doc: PDFDocumentProxy,
  pages: number[],
  lang: string,
  onProgress: (msg: string, ratio: number) => void,
): Promise<OcrPage[]> {
  let current = 0;
  onProgress('Chargement du moteur…', 0);
  const worker = await ocrWorker(lang, (m) => {
    if (m.status === 'recognizing text')
      onProgress(`Page ${pages[current] + 1} / ${pages.length} : reconnaissance…`, (current + m.progress) / pages.length);
    else onProgress(`${STEP[m.status] ?? m.status}${m.progress > 0 && m.progress < 1 ? ` ${Math.round(m.progress * 100)} %` : ''}`, current / pages.length);
  });
  const scale = 2.5;
  const out: OcrPage[] = [];
  try {
    for (current = 0; current < pages.length; current++) {
      const canvas = await renderPageToCanvas(doc, pages[current], scale);
      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      const words: OcrWord[] = [];
      for (const b of data.blocks ?? [])
        for (const p of b.paragraphs)
          for (const l of p.lines)
            for (const w of l.words)
              if (w.text.trim())
                words.push({
                  text: w.text,
                  x: w.bbox.x0 / scale,
                  y: w.bbox.y0 / scale,
                  w: (w.bbox.x1 - w.bbox.x0) / scale,
                  h: (w.bbox.y1 - w.bbox.y0) / scale,
                });
      out.push({ page: pages[current], text: data.text, words });
    }
  } finally {
    await worker.terminate();
  }
  onProgress('Terminé', 1);
  return out;
}

/** Ajoute une couche de texte invisible : le scan devient cherchable et copiable. */
export async function makeSearchable(
  bytes: Uint8Array,
  doc: PDFDocumentProxy,
  results: OcrPage[],
): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const r of results) {
    const page = pdf.getPage(r.page);
    const vp = (await doc.getPage(r.page + 1)).getViewport({ scale: 1 });
    for (const w of r.words) {
      const [x, y] = vp.convertToPdfPoint(w.x, w.y + w.h) as [number, number];
      const text = sanitize(font, w.text);
      const size = Math.max(4, w.h * 0.9);
      page.drawText(text, { x, y, size, font, opacity: 0 });
    }
  }
  return pdf.save();
}
