/**
 * Audio → texte. Par défaut sur l'appareil, avec Whisper (OpenAI, modèle ouvert) exécuté
 * dans le navigateur ; le modèle est téléchargé une fois puis gardé. En option, un service
 * en ligne compatible (Groq, OpenAI) si l'IA en ligne est configurée et autorisée.
 */
export interface Segment {
  start: number; // secondes
  end: number;
  text: string;
}
export interface Transcript {
  text: string;
  segments: Segment[];
  language?: string;
  engine: string;
}

export const WHISPER_MODELS = [
  { id: 'onnx-community/whisper-base', label: 'Rapide (Whisper base, ≈ 80 Mo)' },
  { id: 'onnx-community/whisper-small', label: 'Précis (Whisper small, ≈ 250 Mo)' },
  { id: 'onnx-community/whisper-large-v3-turbo', label: 'Très précis (Whisper large v3 turbo, ≈ 850 Mo, carte graphique conseillée)' },
] as const;

/** Décode n'importe quel fichier audio ou vidéo lisible par le navigateur en 16 kHz mono. */
export async function decodeAudio(file: Blob): Promise<Float32Array> {
  const buf = await file.arrayBuffer();
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  let audio: AudioBuffer;
  try {
    audio = await ctx.decodeAudioData(buf.slice(0));
  } catch {
    throw new Error('Format audio non lu par ce navigateur. Essayez MP3, WAV, M4A, OGG ou WebM.');
  } finally {
    ctx.close().catch(() => {});
  }
  const off = new OfflineAudioContext(1, Math.ceil(audio.duration * 16000), 16000);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return out.getChannelData(0);
}

let cached: { id: string; pipe: unknown } | null = null;

export async function transcribeLocal(file: Blob, o: { model: string; language?: string; onProgress?: (msg: string) => void }): Promise<Transcript> {
  o.onProgress?.('Lecture du fichier audio…');
  const pcm = await decodeAudio(file);
  const minutes = pcm.length / 16000 / 60;
  const t = await import('@huggingface/transformers');
  t.env.allowLocalModels = false;
  // même version que onnxruntime-web dans package.json
  const onnx = t.env.backends.onnx as { wasm?: { wasmPaths?: string } };
  if (onnx.wasm) onnx.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
  if (!cached || cached.id !== o.model) {
    const webgpu = 'gpu' in navigator && !!(await (navigator as unknown as { gpu: { requestAdapter: () => Promise<unknown> } }).gpu.requestAdapter().catch(() => null));
    const files = new Map<string, number>();
    const pipe = await t.pipeline('automatic-speech-recognition', o.model, {
      device: webgpu ? 'webgpu' : 'wasm',
      dtype: webgpu ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
      progress_callback: (p: { status: string; file?: string; progress?: number }) => {
        if (p.status === 'progress' && p.file) {
          files.set(p.file, p.progress ?? 0);
          const avg = [...files.values()].reduce((a, b) => a + b, 0) / files.size;
          o.onProgress?.(`Téléchargement du modèle (une seule fois) : ${Math.round(avg)} %`);
        }
      },
    } as never);
    cached = { id: o.model, pipe };
  }
  o.onProgress?.(`Transcription de ${minutes < 1 ? `${Math.round(minutes * 60)} s` : `${minutes.toFixed(1)} min`} d'audio…`);
  const run = cached.pipe as (a: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }>;
  const r = await run(pcm, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: true,
    task: 'transcribe',
    ...(o.language && o.language !== 'auto' ? { language: o.language } : {}),
  });
  const segments = (r.chunks ?? []).map((c) => ({ start: c.timestamp[0] ?? 0, end: c.timestamp[1] ?? c.timestamp[0] ?? 0, text: c.text.trim() })).filter((s) => s.text);
  return { text: r.text.trim(), segments, language: o.language, engine: o.model.split('/').pop() ?? 'whisper' };
}

/** Service en ligne compatible OpenAI (Groq : whisper-large-v3 ; OpenAI : whisper-1). */
export async function transcribeCloud(file: Blob, name: string, o: { url: string; key: string; model?: string; language?: string }): Promise<Transcript> {
  const { cloudAllowed } = await import('./policy');
  if (!cloudAllowed()) throw new Error("L'IA en ligne est désactivée par votre organisation.");
  const base = o.url.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const model = o.model ?? (/groq/.test(base) ? 'whisper-large-v3' : 'whisper-1');
  const fd = new FormData();
  fd.append('file', file, name);
  fd.append('model', model);
  fd.append('response_format', 'verbose_json');
  if (o.language && o.language !== 'auto') fd.append('language', o.language.slice(0, 2));
  const r = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${o.key}` }, body: fd });
  if (!r.ok) throw new Error(`Service de transcription : erreur ${r.status}.`);
  const j = (await r.json()) as { text: string; language?: string; segments?: { start: number; end: number; text: string }[] };
  return { text: j.text.trim(), segments: (j.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })), language: j.language, engine: model };
}

const ts = (s: number, sep = ',') => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.round((s % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
};

/** Sous-titres SRT */
export const toSrt = (t: Transcript) => t.segments.map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}\n`).join('\n');
/** Sous-titres WebVTT */
export const toVtt = (t: Transcript) => `WEBVTT\n\n${t.segments.map((s) => `${ts(s.start, '.')} --> ${ts(s.end, '.')}\n${s.text}\n`).join('\n')}`;

/** Texte en paragraphes (un paragraphe après une pause ou toutes les ~6 phrases), avec repères de temps. */
export function toParagraphs(t: Transcript, withTimes = true): { time: number; text: string }[] {
  if (!t.segments.length) return [{ time: 0, text: t.text }];
  const out: { time: number; text: string }[] = [];
  let cur: { time: number; text: string } | null = null;
  let sentences = 0;
  t.segments.forEach((s, i) => {
    const pause = i > 0 ? s.start - t.segments[i - 1].end : 0;
    if (!cur || pause > 1.5 || sentences >= 6) {
      if (cur) out.push(cur);
      cur = { time: s.start, text: '' };
      sentences = 0;
    }
    cur.text += (cur.text ? ' ' : '') + s.text;
    sentences += (s.text.match(/[.!?](\s|$)/g) ?? []).length;
  });
  if (cur) out.push(cur);
  return withTimes ? out : out.map((p) => ({ ...p, time: -1 }));
}

export const clock = (s: number) => (s >= 3600 ? ts(s, '.').slice(0, 8) : ts(s, '.').slice(3, 8));
