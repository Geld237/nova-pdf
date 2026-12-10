import { get, set, del } from 'idb-keyval';

/* Enregistrement audio synchronisé (cours, réunion) : chaque annotation posée pendant l'enregistrement
   garde l'instant où elle a été faite ; la toucher plus tard rejoue l'audio à ce moment. Tout reste sur l'appareil. */

export interface Recording {
  id: string;
  fp: string;
  name: string;
  started: number;
  duration: number;
  mime: string;
}

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());
export const onRecording = (l: Listener) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

let rec: { id: string; fp: string; name: string; started: number; mr: MediaRecorder; chunks: Blob[]; stream: MediaStream } | null = null;

export const recordingState = () => (rec ? { id: rec.id, fp: rec.fp, elapsed: Date.now() - rec.started } : null);

/** Instant courant de l'enregistrement, à attacher à une nouvelle annotation. */
export const audioStamp = (fp: string) => (rec && rec.fp === fp ? { rec: rec.id, t: Date.now() - rec.started } : undefined);

export async function startRecording(fp: string, docName: string) {
  if (rec) return;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("L'enregistrement audio n'est pas disponible ici.");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const id = `rec-${Date.now().toString(36)}`;
  rec = { id, fp, name: `${docName} — ${new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`, started: Date.now(), mr, chunks: [], stream };
  mr.ondataavailable = (e) => e.data.size && rec?.chunks.push(e.data);
  mr.start(1000);
  emit();
}

export async function stopRecording(): Promise<Recording | null> {
  const r = rec;
  if (!r) return null;
  await new Promise<void>((res) => {
    r.mr.onstop = () => res();
    r.mr.stop();
  });
  r.stream.getTracks().forEach((t) => t.stop());
  rec = null;
  const blob = new Blob(r.chunks, { type: r.mr.mimeType || 'audio/webm' });
  const meta: Recording = { id: r.id, fp: r.fp, name: r.name, started: r.started, duration: Date.now() - r.started, mime: blob.type };
  await set(`nova:audio:${r.id}`, blob);
  const list = (await get<Recording[]>(`nova:audios:${r.fp}`)) ?? [];
  await set(`nova:audios:${r.fp}`, [...list, meta]);
  emit();
  return meta;
}

export const listRecordings = async (fp: string) => (await get<Recording[]>(`nova:audios:${fp}`)) ?? [];
export const recordingBlob = (id: string) => get<Blob>(`nova:audio:${id}`);
export async function deleteRecording(fp: string, id: string) {
  await del(`nova:audio:${id}`);
  await set(`nova:audios:${fp}`, (await listRecordings(fp)).filter((r) => r.id !== id));
  emit();
}

// ------------------------------------------------------------------ lecture
let player: HTMLAudioElement | null = null;
let playerUrl = '';
let playing: string | null = null;
export const nowPlaying = () => (player && !player.paused ? { id: playing, t: player.currentTime } : null);

/** Rejoue l'enregistrement à partir d'un instant (2 s avant, pour le contexte). */
export async function playAt(id: string, ms: number) {
  const blob = await recordingBlob(id);
  if (!blob) throw new Error('Enregistrement introuvable sur cet appareil.');
  if (playing !== id || !player) {
    player?.pause();
    if (playerUrl) URL.revokeObjectURL(playerUrl);
    playerUrl = URL.createObjectURL(blob);
    player = new Audio(playerUrl);
    player.onplay = player.onpause = player.onended = () => emit();
    playing = id;
    await new Promise<void>((r) => {
      if (player!.readyState >= 1) return r();
      player!.onloadedmetadata = () => r();
      setTimeout(r, 1500);
    });
  }
  player.currentTime = Math.max(0, ms / 1000 - 2);
  await player.play();
  emit();
}

export function pausePlayback() {
  player?.pause();
  emit();
}

export const fmtMs = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
