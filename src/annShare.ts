/**
 * Partage chiffré des annotations : un petit fichier (.novanotes) que l'on peut envoyer par mail,
 * messagerie ou dossier partagé. Chiffrement AES-256-GCM, clé dérivée de la phrase de passe
 * (PBKDF2-SHA-256, 310 000 itérations, sel aléatoire). Sans la phrase, le fichier est illisible.
 */
import type { Annotation } from './types';

const MAGIC = 'NOVA-NOTES-1';
const ITER = 310_000;

async function key(pass: string, salt: Uint8Array, usage: KeyUsage[]) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, usage);
}
const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface NotesPayload {
  docId: string;
  docName: string;
  author: string;
  created: string;
  annotations: Annotation[];
}

export async function encryptNotes(p: NotesPayload, pass: string): Promise<string> {
  if (pass.length < 8) throw new Error('Phrase de passe trop courte (8 caractères au moins).');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await key(pass, salt, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(p))));
  // l'identifiant du document reste lisible pour proposer le bon fichier, rien d'autre
  return JSON.stringify({ format: MAGIC, doc: p.docId, kdf: { alg: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt) }, iv: b64(iv), data: b64(ct) });
}

export async function decryptNotes(file: string, pass: string): Promise<NotesPayload> {
  let o: { format?: string; kdf?: { iter?: number; salt?: string }; iv?: string; data?: string };
  try {
    o = JSON.parse(file);
  } catch {
    throw new Error("Ce fichier n'est pas un partage d'annotations Nova.");
  }
  if (o.format !== MAGIC || !o.kdf?.salt || !o.iv || !o.data) throw new Error("Ce fichier n'est pas un partage d'annotations Nova.");
  const k = await key(pass, unb64(o.kdf.salt), ['decrypt']);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) as BufferSource }, k, unb64(o.data) as BufferSource);
    return JSON.parse(new TextDecoder().decode(pt)) as NotesPayload;
  } catch {
    throw new Error('Phrase de passe incorrecte, ou fichier modifié.');
  }
}

/** Annotations reçues : nouveaux identifiants, doublons écartés. */
export function mergeNotes(mine: Annotation[], theirs: Annotation[]): Annotation[] {
  const sig = (a: Annotation) => JSON.stringify({ ...a, id: undefined });
  const have = new Set(mine.map(sig));
  return theirs
    .filter((a) => !have.has(sig(a)))
    .map((a) => ({ ...a, id: `${a.id}-${Math.random().toString(36).slice(2, 7)}` }));
}
