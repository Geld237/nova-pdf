/**
 * Moteurs d'IA 100 % locaux :
 *  - WebLLM : le modèle tourne dans le navigateur via WebGPU (rien ne sort de la machine) ;
 *  - Ollama : serveur local sur http://localhost:11434.
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** images en base64 (sans préfixe data:) pour un modèle de vision */
  images?: string[];
}

const VISION_RE = /llava|vision|-vl|vl:|moondream|gemma3|minicpm-v|bakllava|qwen2\.5vl|qwen2-vl|qwen4|granite3\.2-vision|llama4/i;

export type ProviderId = 'auto' | 'webllm' | 'cpu' | 'ollama' | 'cloud';

export interface AiSettings {
  provider: ProviderId;
  webllmModel: string;
  cpuModel: string;
  ollamaUrl: string;
  ollamaModel: string;
  /** IA en ligne (API compatible OpenAI) : choisie par l'utilisateur, avec sa propre clé */
  cloudPreset?: string;
  cloudUrl?: string;
  cloudKey?: string;
  cloudModel?: string;
}

export interface CloudPreset {
  id: string;
  label: string;
  url: string;
  model: string;
  keyUrl: string;
  note: string;
  vision: boolean;
}

/** Services en ligne avec offre gratuite (clé personnelle, gratuite). */
export const CLOUD_PRESETS: CloudPreset[] = [
  { id: 'gemini', label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', keyUrl: 'https://aistudio.google.com/apikey', note: 'Gratuit avec un compte Google, très bon en français, lit les images.', vision: true },
  { id: 'groq', label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys', note: 'Gratuit, extrêmement rapide (idéal pour traduire).', vision: false },
  { id: 'mistral', label: 'Mistral AI (France)', url: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', keyUrl: 'https://console.mistral.ai/api-keys', note: 'Offre gratuite « Experiment », hébergé en Europe.', vision: true },
  { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', keyUrl: 'https://openrouter.ai/keys', note: 'Accès à de nombreux modèles, dont des gratuits (« :free »).', vision: false },
  { id: 'custom', label: 'Autre (compatible OpenAI, LM Studio…)', url: 'http://localhost:1234/v1', model: '', keyUrl: '', note: 'Adresse de votre propre serveur.', vision: false },
];

/** Modèles Ollama conseillés (la mémoire indiquée est celle du modèle quantifié en 4 bits). */
export const OLLAMA_SUGGESTED = [
  { id: 'qwen3.5:4b', label: 'Qwen 3.5 4B — bon compromis, ≈ 3 Go de mémoire' },
  { id: 'qwen3.5:9b', label: 'Qwen 3.5 9B — très bon, ≈ 6 Go' },
  { id: 'qwen4:35b-a3b', label: 'Qwen 4 35B-A3B (déc. 2026) — le plus fort, lit aussi les images ; rapide car seuls 3 milliards de paramètres travaillent à chaque mot, mais il faut ≈ 21 à 25 Go de mémoire (RAM + carte graphique)' },
  { id: 'qwen2.5vl:3b', label: 'Qwen 2.5 VL 3B — images et graphiques, ≈ 3 Go' },
];

export const cloudReady = (s: AiSettings) => s.provider === 'cloud' && !!s.cloudUrl && (!!s.cloudKey || s.cloudPreset === 'custom');

async function cloudFetch(url: string, init: RequestInit) {
  const { isTauri } = await import('../platform');
  if (isTauri) {
    const { fetch: tf } = await import('@tauri-apps/plugin-http');
    return tf(url, init);
  }
  return fetch(url, init);
}

/** Modèles proposés par le service (liste /models). */
export async function listCloudModels(s: AiSettings): Promise<string[]> {
  const r = await cloudFetch(`${s.cloudUrl!.replace(/\/$/, '')}/models`, { headers: s.cloudKey ? { Authorization: `Bearer ${s.cloudKey}` } : {} });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Clé API refusée.' : `Service injoignable (HTTP ${r.status}).`);
  const j = (await r.json()) as { data?: { id: string }[] };
  return (j.data ?? []).map((m) => m.id.replace(/^models\//, '')).filter((id) => !/embed|tts|audio|whisper|image-generation|imagen|veo|moderation|guard|live/i.test(id)).sort();
}

async function cloudChat(s: AiSettings, messages: ChatMessage[], onToken: (t: string) => void, signal?: AbortSignal): Promise<string> {
  if (!s.cloudUrl) throw new Error('IA en ligne : choisissez un service dans ⚙.');
  if (!s.cloudKey && s.cloudPreset !== 'custom') throw new Error('IA en ligne : collez votre clé API dans ⚙ (gratuite, lien « Obtenir une clé »).');
  const body = {
    model: s.cloudModel || CLOUD_PRESETS.find((p) => p.id === s.cloudPreset)?.model,
    stream: true,
    temperature: 0.3,
    messages: messages.map((m) =>
      m.images?.length
        ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((b) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))] }
        : { role: m.role, content: m.content },
    ),
  };
  const r = await cloudFetch(`${s.cloudUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', ...(s.cloudKey ? { Authorization: `Bearer ${s.cloudKey}` } : {}), 'HTTP-Referer': 'https://github.com/Geld237/nova-pdf', 'X-Title': 'Nova PDF' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    if (r.status === 401 || r.status === 403) throw new Error('Clé API refusée : vérifiez-la dans ⚙.');
    if (r.status === 429) throw new Error('Limite gratuite du service atteinte pour le moment : réessayez dans une minute ou choisissez un autre service dans ⚙.');
    if (r.status === 404) throw new Error(`Modèle « ${body.model} » introuvable : choisissez-en un autre dans ⚙.`);
    throw new Error(`Service en ligne : erreur ${r.status} ${t.slice(0, 160)}`);
  }
  engineLabel = `en ligne (${body.model})`;
  let full = '';
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return full;
      try {
        const t = (JSON.parse(data) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content ?? '';
        if (t) {
          full += t;
          onToken(t);
        }
      } catch {
        /* ligne incomplète */
      }
    }
  }
  return full;
}

/** Modèles pour le processeur (llama.cpp en WebAssembly) : fonctionnent sur tous les ordinateurs. */
export const CPU_MODELS: { id: string; repo: string; file: string; label: string }[] = [
  { id: 'qwen3.5-0.8b', repo: 'unsloth/Qwen3.5-0.8B-GGUF', file: 'Qwen3.5-0.8B-Q4_K_M.gguf', label: 'Qwen 3.5 0,8B — récent, rapide (~0,5 Go)' },
  { id: 'qwen3.5-2b', repo: 'unsloth/Qwen3.5-2B-GGUF', file: 'Qwen3.5-2B-Q4_K_M.gguf', label: 'Qwen 3.5 2B — récent, meilleure qualité (~1,3 Go)' },
  { id: 'qwen2.5-0.5b', repo: 'Qwen/Qwen2.5-0.5B-Instruct-GGUF', file: 'qwen2.5-0.5b-instruct-q4_k_m.gguf', label: 'Qwen 2.5 0,5B — rapide (~0,4 Go)' },
  { id: 'qwen2.5-1.5b', repo: 'Qwen/Qwen2.5-1.5B-Instruct-GGUF', file: 'qwen2.5-1.5b-instruct-q4_k_m.gguf', label: 'Qwen 2.5 1,5B — meilleure qualité, plus lent (~1 Go)' },
  { id: 'llama3.2-1b', repo: 'bartowski/Llama-3.2-1B-Instruct-GGUF', file: 'Llama-3.2-1B-Instruct-Q4_K_M.gguf', label: 'Llama 3.2 1B (~0,8 Go)' },
];

export const WEBLLM_MODELS: { id: string; label: string }[] = [
  { id: 'Qwen3.5-0.8B-q4f16_1-MLC', label: 'Qwen 3.5 0,8B — récent, très léger (~0,6 Go)' },
  { id: 'Qwen3.5-2B-q4f16_1-MLC', label: 'Qwen 3.5 2B — récent, le meilleur équilibre (~1,5 Go)' },
  { id: 'Qwen3.5-4B-q4f16_1-MLC', label: 'Qwen 3.5 4B — récent, plus précis (~3 Go)' },
  { id: 'Qwen3.5-9B-q4f16_1-MLC', label: 'Qwen 3.5 9B — récent, le plus précis, gros PC (~6 Go)' },
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 0,5B — très léger, petits PC (~0,4 Go)' },
  { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 1,5B — léger, bon en français (~1 Go)' },
  { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 3B — meilleur équilibre (~2 Go)' },
  { id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', label: 'Llama 3.2 3B (~2 Go)' },
  { id: 'Phi-4-mini-instruct-q4f16_1-MLC', label: 'Phi-4 mini — raisonnement (~2,5 Go)' },
  { id: 'Qwen2.5-7B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 7B — le plus précis (~5 Go)' },
];

/** Modèle de vision exécuté par la carte graphique, quand ni Ollama ni une IA en ligne ne sont disponibles. */
export const WEBLLM_VISION_MODEL = 'Phi-3.5-vision-instruct-q4f16_1-MLC';

/**
 * Les modèles « qui réfléchissent » (Qwen 3, Qwen 3.5…) écrivent d'abord un raisonnement entre
 * <think> et </think>. On ne montre que la réponse.
 */
export function thinkFilter(onToken: (t: string) => void) {
  let buf = '';
  let state: 'start' | 'think' | 'answer' = 'start';
  return {
    push(t: string) {
      if (state === 'answer') {
        const cleaned = t.replace(/<\/?think>/g, '');
        if (cleaned) onToken(cleaned);
        return;
      }
      buf += t;
      if (state === 'start') {
        const trimmed = buf.trimStart();
        if (!trimmed) return;
        if ('<think>'.startsWith(trimmed.slice(0, 7)) && trimmed.length < 7) return; // pas encore assez pour décider
        if (trimmed.startsWith('<think>')) state = 'think';
        else if (/^<\/think>/.test(trimmed)) {
          state = 'answer';
          const rest = trimmed.replace(/^<\/think>\s*/, '');
          buf = '';
          if (rest) onToken(rest);
          return;
        } else {
          state = 'answer';
          const out = buf.replace(/<\/?think>/g, '');
          buf = '';
          if (out) onToken(out);
          return;
        }
      }
      if (state === 'think') {
        const end = buf.indexOf('</think>');
        if (end >= 0) {
          const rest = buf.slice(end + 8).replace(/^\s+/, '');
          state = 'answer';
          buf = '';
          if (rest) onToken(rest);
        }
      }
    },
    /** fin du flux : si le modèle n'a jamais fermé sa réflexion, on rend tout plutôt que rien */
    end(): string {
      if (state === 'think') {
        const out = buf.replace(/<\/?think>/g, '').trim();
        if (out) onToken(out);
        return out;
      }
      if (state === 'start' && buf) onToken(buf);
      return '';
    },
  };
}
export const stripThink = (s: string) => s.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '').replace(/<\/?think>/g, '').trim() || s.replace(/<\/?think>/g, '').trim();

export const DEFAULT_AI: AiSettings = {
  provider: 'auto',
  webllmModel: 'Qwen3.5-2B-q4f16_1-MLC',
  cpuModel: 'qwen3.5-0.8b',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.2',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engine: any = null;
let engineModel = '';
let loading: Promise<unknown> | null = null;

/** Mémorise qu'une carte graphique a planté (pilote réinitialisé) pour ne plus l'utiliser automatiquement. */
const GPU_KEY = 'nova:gpu-failed';
export const gpuMarkedBroken = () => {
  try {
    return localStorage.getItem(GPU_KEY) === '1';
  } catch {
    return false;
  }
};
const markGpu = (broken: boolean) => {
  try {
    if (broken) localStorage.setItem(GPU_KEY, '1');
    else localStorage.removeItem(GPU_KEY);
  } catch {
    /* rien */
  }
};
export const resetGpuFlag = () => markGpu(false);
const isGpuCrash = (e: unknown) =>
  /DEVICE_REMOVED|DEVICE_HUNG|device (was )?lost|requestDevice|GPUAdapter|D3D12|Vulkan|out of memory|OOM|DXGI|createComputePipeline|GPUBuffer|Object has already been disposed/i.test(
    String((e as Error)?.message ?? e),
  );

export function webGpuAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/** Vérifie que la carte graphique est utilisable et si elle gère les nombres 16 bits (shader-f16). */
async function gpuInfo(): Promise<{ ok: boolean; f16: boolean }> {
  if (!webGpuAvailable()) return { ok: false, f16: false };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const adapter = await (navigator as any).gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { ok: false, f16: false };
    return { ok: true, f16: adapter.features.has('shader-f16') };
  } catch {
    return { ok: false, f16: false };
  }
}

/** Sans shader-f16, on prend la variante 32 bits du même modèle (sinon le chargement échoue). */
async function resolveModel(model: string): Promise<string> {
  const g = await gpuInfo();
  if (!g.ok)
    throw new Error(
      "Votre carte graphique n'est pas accessible par WebGPU (navigateur ou pilote trop ancien). " +
        'Utilisez Chrome ou Edge à jour, ou choisissez le moteur « Ollama » dans ⚙.',
    );
  return g.f16 ? model : model.replace('q4f16_1', 'q4f32_1');
}

export async function ensureWebLLM(model: string, onProgress: (text: string, ratio: number) => void) {
  const target = await resolveModel(model);
  if (engine && engineModel === target) return engine;
  if (loading) await loading.catch(() => {});
  if (engine && engineModel === target) return engine;
  const webllm = await import('@mlc-ai/web-llm');
  const { isTauri } = await import('../platform');
  // Les applications de bureau n'ont pas toujours l'API Cache : on stocke le modèle dans IndexedDB.
  const appConfig = { ...webllm.prebuiltAppConfig, cacheBackend: isTauri || !('caches' in window) ? 'indexeddb' : 'cache' };
  const progress = (r: { text: string; progress: number }) => onProgress(frenchProgress(r.text), r.progress);
  loading = (async () => {
    if (engine) {
      try {
        await engine.reload(target);
      } catch {
        engine = null;
      }
    }
    // Petits morceaux de calcul : évite que Windows réinitialise une carte graphique modeste (délai TDR).
    const chatOpts = { context_window_size: 4096, prefill_chunk_size: 256 };
    if (!engine) engine = await webllm.CreateMLCEngine(target, { appConfig, initProgressCallback: progress } as never, chatOpts as never);
    else engine.setInitProgressCallback?.(progress);
    engineModel = target;
  })();
  try {
    await loading;
  } catch (e) {
    engine = null;
    engineModel = '';
    const msg = String((e as Error)?.message ?? e);
    if (isGpuCrash(e)) {
      markGpu(true);
      throw new GpuCrashError(msg);
    }
    if (/memory|OOM|device.*lost|allocation/i.test(msg))
      throw new Error('Mémoire graphique insuffisante pour ce modèle : choisissez un modèle plus petit (⚙ → Qwen 2.5 0,5B ou 1,5B).');
    if (/fetch|network|Failed to fetch|NetworkError/i.test(msg))
      throw new Error('Téléchargement du modèle impossible : vérifiez la connexion Internet (nécessaire une seule fois).');
    throw new Error(`Chargement du modèle impossible : ${msg}`);
  } finally {
    loading = null;
  }
  return engine;
}

export class GpuCrashError extends Error {
  constructor(detail: string) {
    super(`La carte graphique a été réinitialisée par le système (${detail.slice(0, 80)}…).`);
  }
}

/* ----- Moteur processeur (llama.cpp WebAssembly) ------------------------------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cpu: any = null;
let cpuModelId = '';
let cpuLoading: Promise<void> | null = null;

/** Charge un modèle GGUF pour le processeur : depuis Hugging Face, ou depuis un fichier choisi par l'utilisateur. */
export async function ensureCpu(modelId: string, onProgress: (text: string, ratio: number) => void, file?: Blob) {
  const key = file ? `file:${(file as File).name ?? 'modele'}:${file.size}` : modelId;
  if (cpu && cpuModelId === key) return cpu;
  if (cpuLoading) await cpuLoading.catch(() => {});
  if (cpu && cpuModelId === key) return cpu;
  const { Wllama } = await import('@wllama/wllama');
  const wasmUrl = (await import('@wllama/wllama/esm/wasm/wllama.wasm?url')).default;
  cpuLoading = (async () => {
    if (cpu) await cpu.exit?.().catch(() => {});
    cpu = new Wllama({ default: wasmUrl }, { allowOffline: true } as never);
    const threads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    const params = { n_ctx: 4096, n_batch: 128, n_gpu_layers: 0, n_threads: threads };
    const progressCallback = ({ loaded, total }: { loaded: number; total: number }) =>
      onProgress(`Téléchargement du modèle (une seule fois)… ${total ? Math.round((loaded / total) * 100) : 0} %`, total ? loaded / total : 0);
    if (file) {
      onProgress('Chargement du modèle depuis le fichier…', 0.5);
      await cpu.loadModel([file], params);
    } else {
      const m = CPU_MODELS.find((x) => x.id === modelId) ?? CPU_MODELS[0];
      await cpu.loadModelFromHF({ repo: m.repo, file: m.file }, { ...params, progressCallback });
    }
    cpuModelId = key;
    onProgress('Prêt', 1);
  })();
  try {
    await cpuLoading;
  } catch (e) {
    cpu = null;
    cpuModelId = '';
    const msg = String((e as Error)?.message ?? e);
    if (/fetch|network|Failed to fetch/i.test(msg)) throw new Error('Téléchargement du modèle impossible : vérifiez la connexion Internet (nécessaire une seule fois).');
    if (/out of memory|memory|OOM|allocation|Array buffer/i.test(msg))
      throw new Error('Mémoire vive insuffisante pour charger ce modèle. Fermez d’autres applications ou choisissez un modèle GGUF plus petit.');
    throw new Error(`Chargement du modèle (processeur) impossible : ${msg}`);
  } finally {
    cpuLoading = null;
  }
  return cpu;
}

/** Modèle choisi par l'utilisateur sur son disque (fichier .gguf), conservé pour la session. */
let customModel: Blob | undefined;
export const setCustomCpuModel = (f: Blob | undefined) => {
  customModel = f;
};
export const customCpuModelName = () => (customModel as File | undefined)?.name;

async function cpuChat(settings: AiSettings, messages: ChatMessage[], onToken: (t: string) => void, onProgress: (text: string, ratio: number) => void, signal?: AbortSignal) {
  const w = await ensureCpu(settings.cpuModel, onProgress, customModel);
  engineLabel = `processeur (${customModel ? (customModel as File).name : CPU_MODELS.find((m) => m.id === settings.cpuModel)?.label.split(' —')[0] ?? settings.cpuModel})`;
  onProgress('Lecture du texte par le processeur… (plus lent que la carte graphique)', 0.99);
  let full = '';
  let first = true;
  const stream = await w.createChatCompletion({ messages, stream: true, max_tokens: 900, temperature: 0.3, abortSignal: signal });
  for await (const chunk of stream) {
    if (first) {
      onProgress('', 1);
      first = false;
    }
    if (signal?.aborted) break;
    const t = chunk.choices?.[0]?.delta?.content ?? '';
    if (t) {
      full += t;
      onToken(t);
    }
  }
  return full;
}

function frenchProgress(t: string) {
  const m = t.match(/(\d+)%/);
  if (/Fetching|Loading model from cache/i.test(t)) return `Téléchargement du modèle (une seule fois)… ${m ? m[1] + ' %' : ''}`;
  if (/Loading GPU|shader/i.test(t)) return 'Chargement du modèle sur la carte graphique…';
  return t;
}

/**
 * Requêtes vers Ollama. Dans l'application de bureau, elles passent par la partie native
 * (pas de restriction CORS : sous Windows, l'origine « http://tauri.localhost » est refusée par Ollama).
 */
export async function ollamaFetch(url: string, init?: RequestInit): Promise<Response> {
  const { isTauri } = await import('../platform');
  if (isTauri) {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
    return tauriFetch(url, init);
  }
  return fetch(url, init);
}

async function ollamaReachable(url: string) {
  try {
    const r = await ollamaFetch(`${url.replace(/\/$/, '')}/api/tags`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

/** « ok », « blocked » (Ollama tourne mais refuse cette origine) ou « absent ». */
export async function ollamaStatus(url: string): Promise<'ok' | 'blocked' | 'absent'> {
  if (await ollamaReachable(url)) return 'ok';
  try {
    await fetch(`${url.replace(/\/$/, '')}/api/tags`, { mode: 'no-cors', signal: AbortSignal.timeout(1500) });
    return 'blocked';
  } catch {
    return 'absent';
  }
}

let engineLabel = '';
/** Moteur réellement utilisé pour la dernière réponse (affiché sous la zone de saisie). */
export const lastEngine = () => engineLabel;

/* ----- Tâches en cours : arrêt immédiat, y compris pendant le chargement -------- */

export class AbortedError extends Error {
  constructor() {
    super('Arrêté.');
    this.name = 'AbortedError';
  }
}
const running = new Map<number, { label: string; ctrl: AbortController; started: number; waiting: boolean }>();
/** file d'attente : une seule génération à la fois (indispensable sur une petite carte graphique) */
let lane: Promise<void> = Promise.resolve();
let busySince = 0;
const busyLabels = new Set<string>();
const listeners = new Set<() => void>();
let seq = 0;
const emitTasks = () => listeners.forEach((l) => l());
export const onAiTasks = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const aiTasks = () => [...running.values()];
/** Arrête toutes les tâches d'IA en cours. */
export function stopAllAi() {
  for (const t of running.values()) t.ctrl.abort();
  engine?.interruptGenerate?.();
}

/**
 * Lance une génération. Le signal (bouton « Arrêter ») interrompt immédiatement :
 * la promesse est rejetée avec AbortedError, même si le modèle est encore en chargement.
 */
export async function chat(
  settings: AiSettings,
  messages: ChatMessage[],
  onToken: (t: string) => void,
  onProgress: (text: string, ratio: number) => void,
  signal?: AbortSignal,
  label = 'Assistant IA',
): Promise<string> {
  const ctrl = new AbortController();
  const id = ++seq;
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  const entry = { label, ctrl, started: Date.now(), waiting: true };
  running.set(id, entry);
  if (!busySince) busySince = Date.now();
  busyLabels.add(label);
  emitTasks();
  const prev = lane;
  let release!: () => void;
  lane = new Promise<void>((r) => (release = r));
  let stopped = false;
  const onAbort = () => {
    stopped = true;
    engine?.interruptGenerate?.();
  };
  ctrl.signal.addEventListener('abort', onAbort, { once: true });
  const aborted = new Promise<never>((_, rej) => ctrl.signal.addEventListener('abort', () => rej(new AbortedError()), { once: true }));
  aborted.catch(() => {});
  let ok = false;
  try {
    await Promise.race([prev, aborted]);
  } catch (e) {
    running.delete(id);
    prev.then(release);
    emitTasks();
    throw e;
  }
  entry.waiting = false;
  entry.started = Date.now();
  emitTasks();
  const filter = thinkFilter((t) => !stopped && onToken(t));
  const inner = chatInner(settings, messages, (t) => filter.push(t), (t, r) => !stopped && onProgress(t, r), ctrl.signal);
  inner.catch(() => {});
  try {
    const out = await Promise.race([inner, aborted]);
    filter.end();
    ok = true;
    return stripThink(out);
  } finally {
    running.delete(id);
    release();
    if (!running.size) {
      // fin de la série (un résumé enchaîne plusieurs appels) : on attend un instant avant de conclure
      setTimeout(() => {
        if (running.size || !busySince) return;
        const dur = Date.now() - busySince;
        const labels = [...busyLabels];
        busySince = 0;
        busyLabels.clear();
        // tâche longue terminée : toast + notification système si la fenêtre est en arrière-plan
        if (ok && dur > 15000) window.dispatchEvent(new CustomEvent('nova:ai-done', { detail: { labels, seconds: Math.round(dur / 1000) } }));
      }, 1500);
    }
    emitTasks();
  }
}

/** Question sur une image avec le modèle de vision de la carte graphique (téléchargé une fois, ~2,5 Go). */
async function webllmVisionChat(messages: ChatMessage[], onToken: (t: string) => void, onProgress: (text: string, ratio: number) => void, signal?: AbortSignal) {
  const eng = await ensureWebLLM(WEBLLM_VISION_MODEL, onProgress);
  engineLabel = 'carte graphique (Phi-3.5 vision)';
  const msgs = messages.map((m) =>
    m.images?.length
      ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((b) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))] }
      : { role: m.role, content: m.content },
  );
  let full = '';
  const stream = (await eng.chat.completions.create({ messages: msgs, stream: true, temperature: 0.2 } as never)) as AsyncIterable<{ choices?: { delta?: { content?: string } }[] }>;
  for await (const part of stream) {
    if (signal?.aborted) {
      eng.interruptGenerate?.();
      break;
    }
    const t = part.choices?.[0]?.delta?.content ?? '';
    if (t) {
      full += t;
      onToken(t);
    }
  }
  return full;
}

async function chatInner(
  settings: AiSettings,
  messages: ChatMessage[],
  onToken: (t: string) => void,
  onProgress: (text: string, ratio: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const provider = settings.provider ?? 'auto';
  if (provider === 'cloud') {
    const { cloudAllowed, getPolicy } = await import('../policy');
    if (!cloudAllowed()) throw new Error(`L'IA en ligne est désactivée par ${getPolicy().organisation ?? 'votre organisation'}. Choisissez l'IA locale dans ⚙.`);
    return cloudChat(settings, messages, onToken, signal);
  }
  if (messages.some((m) => m.images?.length)) {
    // questions sur une image : Ollama s'il est là, sinon un modèle de vision sur la carte graphique
    if (await ollamaReachable(settings.ollamaUrl)) return ollamaChat(settings, messages, onToken, signal, true);
    if (!gpuMarkedBroken() && (await gpuInfo()).ok) return webllmVisionChat(messages, onToken, onProgress, signal);
    throw new Error("Les questions sur les images demandent une carte graphique compatible (WebGPU), Ollama avec un modèle de vision (ex. « ollama pull qwen2.5vl:3b »), ou l'IA en ligne (Gemini, gratuite) dans ⚙.");
  }
  if (provider === 'cpu') return cpuChat(settings, messages, onToken, onProgress, signal);
  if (provider === 'ollama') return ollamaChat(settings, messages, onToken, signal);
  if (provider === 'auto') {
    // 1) Ollama s'il est installé (le plus rapide et le plus fiable)
    if (await ollamaReachable(settings.ollamaUrl)) return ollamaChat(settings, messages, onToken, signal);
    // 2) carte graphique, si elle fonctionne ; 3) sinon processeur
    if (gpuMarkedBroken() || !(await gpuInfo()).ok) return cpuChat(settings, messages, onToken, onProgress, signal);
  }
  let full = '';
  const generate = async () => {
    const eng = await ensureWebLLM(settings.webllmModel, onProgress);
    engineLabel = `carte graphique (${engineModel.replace(/-Instruct.*$/, '')})`;
    const noThink = /qwen3|qwen4/i.test(engineModel) ? { extra_body: { enable_thinking: false } } : {};
    const stream = await eng.chat.completions.create({ messages, stream: true, temperature: 0.3, ...noThink } as never) as AsyncIterable<{ choices?: { delta?: { content?: string } }[] }>;
    for await (const part of stream) {
      if (signal?.aborted) {
        eng.interruptGenerate?.();
        break;
      }
      const t = part.choices?.[0]?.delta?.content ?? '';
      if (t) {
        full += t;
        onToken(t);
      }
    }
  };
  try {
    await generate();
  } catch (e) {
    if (full) throw e;
    if (/not loaded|ModelNotLoaded/i.test(String((e as Error)?.message ?? e)) && !isGpuCrash(e)) {
      engine = null;
      engineModel = '';
      try {
        await generate();
        return full;
      } catch (e2) {
        e = e2;
      }
    }
    if (isGpuCrash(e) || e instanceof GpuCrashError) {
      markGpu(true);
      engine = null;
      engineModel = '';
      if (provider === 'auto') {
        onProgress('Carte graphique indisponible : passage au processeur…', 0);
        return cpuChat(settings, messages, onToken, onProgress, signal);
      }
      throw new Error(
        'La carte graphique a été réinitialisée par Windows (pilote ou mémoire insuffisante). ' +
          'Choisissez le moteur « Automatique » ou « Processeur » dans ⚙, ou redémarrez l’application.',
      );
    }
    throw e;
  }
  return full;
}

async function ollamaChat(settings: AiSettings, messages: ChatMessage[], onToken: (t: string) => void, signal?: AbortSignal, vision = false): Promise<string> {
  let full = '';
  // Modèle absent : on prend le premier modèle installé dans Ollama.
  let model = settings.ollamaModel;
  try {
    // les modèles d'embeddings (recherche par le sens) ne savent pas discuter : on les écarte
    const installed = (await listOllamaModels(settings.ollamaUrl)).filter((m) => !/embed|bge|minilm|e5-|gte|arctic/i.test(m));
    if (vision) {
      const v = installed.find((m) => VISION_RE.test(m)) ?? (VISION_RE.test(model) ? model : undefined);
      if (!v) throw new Error('Aucun modèle de vision dans Ollama : lancez « ollama pull qwen2.5vl:3b » (ou « llava »), puis réessayez.');
      model = v;
    } else if (installed.length && !installed.some((m) => m === model || m.startsWith(model + ':'))) model = installed[0];
    if (!installed.length) throw new Error('Ollama ne contient aucun modèle : lancez « ollama pull qwen2.5:3b ».');
  } catch (e) {
    if (/^(Ollama ne contient|Aucun modèle de vision)/.test((e as Error).message)) throw e;
  }
  engineLabel = `Ollama (${model})`;
  const res = await ollamaFetch(`${settings.ollamaUrl.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // modèles « qui réfléchissent » (Qwen 3, Qwen 4…) : réponse directe, sans long raisonnement préalable
    body: JSON.stringify({ model, messages, stream: true, options: { temperature: 0.3 }, ...(/qwen3|qwen4|deepseek-r1|magistral|gpt-oss/i.test(model) ? { think: false } : {}) }),
    signal,
  }).catch(() => {
    throw new Error(
      `Ollama injoignable sur ${settings.ollamaUrl}. Lancez « ollama serve » avec OLLAMA_ORIGINS=* (voir README).`,
    );
  });
  if (!res.ok || !res.body) throw new Error(`Ollama a répondu ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const j = JSON.parse(line);
      const t = j.message?.content ?? '';
      if (t) {
        full += t;
        onToken(t);
      }
    }
  }
  return full;
}

export async function listOllamaModels(url: string): Promise<string[]> {
  const r = await ollamaFetch(`${url.replace(/\/$/, '')}/api/tags`);
  const j = await r.json();
  return (j.models ?? []).map((m: { name: string }) => m.name);
}

/** Diagnostic affiché dans les réglages de l'IA. */
export async function aiDiagnostics(ollamaUrl: string) {
  const g = await gpuInfo();
  const st = await ollamaStatus(ollamaUrl);
  let models: string[] = [];
  if (st === 'ok') models = await listOllamaModels(ollamaUrl).catch(() => []);
  return { webgpu: g.ok, f16: g.f16, ollama: st === 'ok', ollamaBlocked: st === 'blocked', ollamaModels: models };
}
