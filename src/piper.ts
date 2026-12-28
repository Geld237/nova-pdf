/**
 * Voix naturelles hors ligne (Piper, modèles VITS) : la synthèse tourne dans l'appareil,
 * en WebAssembly. La voix (≈ 60 Mo) est téléchargée une fois puis gardée dans le navigateur.
 */
export const PIPER_VOICES = [
  { id: 'fr_FR-siwis-medium', label: 'Siwis (femme, naturelle)' },
  { id: 'fr_FR-tom-medium', label: 'Tom (homme)' },
  { id: 'fr_FR-upmc-medium', label: 'UPMC (femme et homme)' },
  { id: 'fr_FR-siwis-low', label: 'Siwis légère (≈ 25 Mo)' },
] as const;
export type PiperVoice = (typeof PIPER_VOICES)[number]['id'];

const lib = () => import('@mintplex-labs/piper-tts-web');

export async function piperStored(): Promise<string[]> {
  try {
    return (await (await lib()).stored()) as string[];
  } catch {
    return [];
  }
}

export async function piperDownload(v: PiperVoice, onProgress?: (pct: number) => void) {
  const t = await lib();
  await t.download(v, (p: { loaded: number; total: number }) => onProgress?.(p.total ? Math.round((p.loaded / p.total) * 100) : 0));
}

export async function piperRemove(v: PiperVoice) {
  await (await lib()).remove(v);
}

/** Lecteur : prépare la phrase suivante pendant que la précédente est lue. */
export class PiperPlayer {
  private stopped = false;
  private audio: HTMLAudioElement | null = null;
  private paused = false;
  voice: PiperVoice;
  rate: number;
  constructor(voice: PiperVoice, rate = 1) {
    this.voice = voice;
    this.rate = rate;
  }
  async play(parts: { text: string; onStart?: () => void }[], onEnd?: () => void, onError?: (e: Error) => void) {
    const t = await lib();
    const synth = (s: string) => t.predict({ text: s, voiceId: this.voice });
    let next = parts.length ? synth(parts[0].text) : null;
    try {
      for (let i = 0; i < parts.length && !this.stopped; i++) {
        const blob = await next!;
        next = i + 1 < parts.length ? synth(parts[i + 1].text) : null;
        if (this.stopped) break;
        parts[i].onStart?.();
        await new Promise<void>((resolve) => {
          const url = URL.createObjectURL(blob);
          const a = new Audio(url);
          a.playbackRate = this.rate;
          this.audio = a;
          const done = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          a.onended = done;
          a.onerror = done;
          a.play().catch(done);
        });
      }
      if (!this.stopped) onEnd?.();
    } catch (e) {
      onError?.(e as Error);
    }
  }
  pause() {
    if (!this.audio) return;
    if (this.paused) this.audio.play();
    else this.audio.pause();
    this.paused = !this.paused;
  }
  stop() {
    this.stopped = true;
    this.audio?.pause();
  }
}
