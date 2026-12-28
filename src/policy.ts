/**
 * Version organisation : un fichier policy.json, posé par le service informatique, fixe des règles
 * pour tous les postes (IA en ligne interdite, serveur Ollama partagé, outils masqués…).
 * Emplacements lus, dans l'ordre :
 *  - application web hébergée par l'organisation : ./policy.json à côté de index.html ;
 *  - Windows : C:\ProgramData\NovaPDF\policy.json ;
 *  - macOS : /Library/Application Support/NovaPDF/policy.json ;
 *  - Linux : /etc/nova-pdf/policy.json.
 * Voir docs/DEPLOIEMENT.md.
 */
import { isTauri } from './platform';

export interface Policy {
  /** nom affiché (« Géré par … ») */
  organisation?: string;
  ai?: {
    /** false : l'IA en ligne (Gemini, Groq, OpenRouter…) est interdite */
    allowCloud?: boolean;
    /** moteur imposé ou proposé par défaut */
    provider?: 'auto' | 'webllm' | 'cpu' | 'ollama';
    /** serveur Ollama partagé de l'organisation */
    ollamaUrl?: string;
    ollamaModel?: string;
    /** true : l'utilisateur ne peut pas changer ces réglages */
    lock?: boolean;
  };
  /** outils masqués (identifiants du catalogue : "pii", "translate", "share"…) */
  disabledTools?: string[];
  extensions?: {
    /** false : installation d'extensions interdite */
    allow?: boolean;
    /** catalogue d'extensions de l'organisation (URL d'un catalog.json) */
    catalog?: string;
  };
  /** false : pas de recherche de mise à jour (déploiement géré par l'organisation) */
  updates?: boolean;
  /** message affiché dans les réglages (charte, contact du support) */
  message?: string;
}

let policy: Policy = {};
let source = '';

export const getPolicy = () => policy;
export const policySource = () => source;
export const cloudAllowed = () => policy.ai?.allowCloud !== false;
export const toolAllowed = (id: string) => !policy.disabledTools?.includes(id.replace(/^!/, ''));

function sanitize(p: unknown): Policy {
  if (!p || typeof p !== 'object') return {};
  const o = p as Policy;
  const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  return {
    organisation: str(o.organisation, 80),
    ai: o.ai
      ? {
          allowCloud: typeof o.ai.allowCloud === 'boolean' ? o.ai.allowCloud : undefined,
          provider: ['auto', 'webllm', 'cpu', 'ollama'].includes(o.ai.provider as string) ? o.ai.provider : undefined,
          ollamaUrl: str(o.ai.ollamaUrl)?.match(/^https?:\/\//) ? str(o.ai.ollamaUrl) : undefined,
          ollamaModel: str(o.ai.ollamaModel, 80),
          lock: o.ai.lock === true,
        }
      : undefined,
    disabledTools: Array.isArray(o.disabledTools) ? o.disabledTools.filter((x) => typeof x === 'string').slice(0, 200) : undefined,
    extensions: o.extensions ? { allow: typeof o.extensions.allow === 'boolean' ? o.extensions.allow : undefined, catalog: str(o.extensions.catalog)?.match(/^https:\/\//) ? str(o.extensions.catalog) : undefined } : undefined,
    updates: typeof o.updates === 'boolean' ? o.updates : undefined,
    message: str(o.message, 500),
  };
}

/** À appeler au démarrage, avant le premier rendu. */
export async function loadPolicy(): Promise<Policy> {
  const tryParse = (t: string, from: string) => {
    try {
      policy = sanitize(JSON.parse(t));
      source = from;
      return true;
    } catch {
      console.warn(`policy.json illisible (${from})`);
      return false;
    }
  };
  if (isTauri) {
    const ua = navigator.userAgent;
    const paths = /Windows/.test(ua) ? ['C:\\ProgramData\\NovaPDF\\policy.json'] : /Mac OS/.test(ua) ? ['/Library/Application Support/NovaPDF/policy.json'] : ['/etc/nova-pdf/policy.json'];
    try {
      const { readFile } = await import('@tauri-apps/plugin-fs');
      for (const p of paths) {
        try {
          if (tryParse(new TextDecoder().decode(await readFile(p)), p)) return policy;
        } catch {
          /* absent */
        }
      }
    } catch {
      /* module indisponible */
    }
    return policy;
  }
  try {
    const r = await fetch('./policy.json', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) tryParse(await r.text(), 'policy.json');
  } catch {
    /* pas de politique */
  }
  return policy;
}

/** Réglages d'IA corrigés selon la politique. */
export function applyAiPolicy<T extends { provider: string; ollamaUrl: string; ollamaModel: string }>(s: T): T {
  const a = policy.ai;
  if (!a) return s;
  const out = { ...s };
  if (a.ollamaUrl && (a.lock || !s.ollamaUrl || s.ollamaUrl === 'http://localhost:11434')) out.ollamaUrl = a.ollamaUrl;
  if (a.ollamaModel && (a.lock || !s.ollamaModel)) out.ollamaModel = a.ollamaModel;
  if (a.provider && a.lock) out.provider = a.provider;
  if (a.allowCloud === false && out.provider === 'cloud') out.provider = a.provider ?? 'auto';
  return out;
}
