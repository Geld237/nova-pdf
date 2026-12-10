import { chat, type AiSettings } from './ai/llm';
import type { Annotation } from './types';

/* Écriture manuscrite (annotations à l'encre) → texte cherchable, ou formule → LaTeX.
   Modèle de vision local (Ollama) s'il est là, sinon OCR Tesseract (écriture soignée en capitales). */

/** Dessine les traits d'une ou plusieurs annotations à l'encre sur fond blanc. */
export function inkToCanvas(anns: Annotation[], scale = 3): { canvas: HTMLCanvasElement; box: { x: number; y: number; w: number; h: number } } {
  const pts = anns.flatMap((a) => a.points ?? []);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const pad = 8;
  const box = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
  const c = document.createElement('canvas');
  c.width = Math.max(32, Math.round(box.w * scale));
  c.height = Math.max(32, Math.round(box.h * scale));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#000';
  g.lineCap = g.lineJoin = 'round';
  for (const a of anns) {
    const p = a.points ?? [];
    if (!p.length) continue;
    g.lineWidth = Math.max(2, (a.strokeWidth || 2) * scale);
    g.beginPath();
    g.moveTo((p[0][0] - box.x) * scale, (p[0][1] - box.y) * scale);
    for (const q of p.slice(1)) g.lineTo((q[0] - box.x) * scale, (q[1] - box.y) * scale);
    g.stroke();
  }
  return { canvas: c, box };
}

/** Traits voisins écrits ensemble (un mot = plusieurs traits). */
export function nearbyInk(all: Annotation[], seed: Annotation): Annotation[] {
  const ink = all.filter((a) => a.kind === 'ink' && a.page === seed.page && a.points?.length);
  const bb = (a: Annotation) => {
    const xs = a.points!.map((p) => p[0]);
    const ys = a.points!.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  };
  const group = [seed];
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of ink) {
      if (group.includes(a)) continue;
      const b = bb(a);
      // écrit dans les 60 s et à moins de ~30 pt d'un trait du groupe
      if (group.some((g) => {
        const c = bb(g);
        return Math.abs(a.createdAt - g.createdAt) < 60000 && b.x0 < c.x1 + 30 && b.x1 > c.x0 - 30 && b.y0 < c.y1 + 20 && b.y1 > c.y0 - 20;
      })) {
        group.push(a);
        grew = true;
      }
    }
  }
  return group;
}

export async function recognizeHandwriting(canvas: HTMLCanvasElement, ai: AiSettings, mode: 'text' | 'latex', lang = 'fra+eng'): Promise<string> {
  const b64 = canvas.toDataURL('image/png').split(',')[1];
  const prompt = mode === 'latex'
    ? 'Transcris cette formule mathématique manuscrite en LaTeX. Réponds UNIQUEMENT par le code LaTeX, sans $ ni explication.'
    : 'Transcris exactement ce texte manuscrit. Réponds UNIQUEMENT par le texte, sans commentaire.';
  try {
    const out = await chat(ai, [{ role: 'user', content: prompt, images: [b64] }], () => {}, () => {}, undefined, 'Écriture manuscrite');
    const t = out.replace(/^```(?:latex)?\s*|\s*```$/g, '').replace(/^\$+|\$+$/g, '').trim();
    if (t) return t;
  } catch (e) {
    if (mode === 'latex') throw e; // pas d'OCR possible pour les formules
  }
  const { createWorker } = await import('tesseract.js');
  const w = await createWorker(lang, 1);
  try {
    const { data } = await w.recognize(canvas);
    return data.text.replace(/\s+/g, ' ').trim();
  } finally {
    await w.terminate();
  }
}
