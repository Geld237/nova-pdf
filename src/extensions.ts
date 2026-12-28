import { get, set } from 'idb-keyval';
import * as pdfLib from 'pdf-lib';

/* Extensions : de petits scripts qui ajoutent des outils à Nova PDF.
   Une extension est un fichier .js qui reçoit l'objet `nova` :

     nova.registerTool({
       id: 'majuscules',
       label: 'Titre en majuscules',
       description: 'Met le titre du document en majuscules',
       async run(doc) {
         const pdf = await nova.pdfLib.PDFDocument.load(await doc.getBytes());
         pdf.setTitle((pdf.getTitle() ?? doc.name).toUpperCase());
         await doc.replace(await pdf.save(), 'Titre modifié');
       },
     });

   `doc` : name, numPages, currentPage, texts, getBytes(), replace(bytes, label), notify(msg), download(bytes, name).
   Les extensions s'exécutent avec les mêmes droits que l'application : n'installez que celles en qui vous avez confiance. */

export interface ExtDoc {
  name: string;
  numPages: number;
  currentPage: number;
  texts: { page: number; text: string }[] | null;
  getBytes: () => Promise<Uint8Array>;
  replace: (bytes: Uint8Array, label: string) => Promise<void>;
  notify: (msg: string) => void;
  download: (data: Uint8Array | Blob | string, name: string, type?: string) => void;
}

export interface ExtTool {
  id: string;
  label: string;
  description?: string;
  extension: string;
  run: (doc: ExtDoc) => Promise<void> | void;
}

export interface StoredExtension {
  id: string;
  name: string;
  code: string;
  enabled: boolean;
  added: number;
}

const KEY = 'nova:extensions';
const tools = new Map<string, ExtTool>();
const errors = new Map<string, string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const onExtensions = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const extensionTools = () => [...tools.values()];
export const extensionError = (id: string) => errors.get(id);
export const listExtensions = async () => (await get<StoredExtension[]>(KEY)) ?? [];

function activate(ext: StoredExtension) {
  for (const [k, t] of tools) if (t.extension === ext.id) tools.delete(k);
  errors.delete(ext.id);
  if (!ext.enabled) return;
  const api = {
    version: 1,
    pdfLib,
    registerTool: (t: Omit<ExtTool, 'extension'>) => {
      if (!t?.id || !t.label || typeof t.run !== 'function') throw new Error('registerTool : id, label et run sont obligatoires.');
      tools.set(`${ext.id}:${t.id}`, { ...t, extension: ext.id });
    },
  };
  try {
    // eslint-disable-next-line no-new-func
    new Function('nova', `"use strict";\n${ext.code}`)(api);
  } catch (e) {
    errors.set(ext.id, (e as Error).message);
  }
}

export async function loadExtensions() {
  for (const e of await listExtensions()) activate(e);
  emit();
}

export async function addExtension(name: string, code: string) {
  const { getPolicy } = await import('./policy');
  if (getPolicy().extensions?.allow === false) throw new Error(`L'installation d'extensions est désactivée par ${getPolicy().organisation ?? 'votre organisation'}.`);
  const list = await listExtensions();
  const ext: StoredExtension = { id: `ext-${Date.now().toString(36)}`, name: name.replace(/\.js$/i, ''), code, enabled: true, added: Date.now() };
  await set(KEY, [...list, ext]);
  activate(ext);
  emit();
  return ext;
}

export async function toggleExtension(id: string, enabled: boolean) {
  const list = (await listExtensions()).map((e) => (e.id === id ? { ...e, enabled } : e));
  await set(KEY, list);
  const e = list.find((x) => x.id === id);
  if (e) activate(e);
  emit();
}

export async function removeExtension(id: string) {
  await set(KEY, (await listExtensions()).filter((e) => e.id !== id));
  for (const [k, t] of tools) if (t.extension === id) tools.delete(k);
  emit();
}

export const SAMPLE_EXTENSION = `// Exemple d'extension Nova PDF : ajoute un outil « Statistiques du document »
nova.registerTool({
  id: 'stats',
  label: 'Statistiques du document',
  description: 'Compte les mots et les caractères',
  async run(doc) {
    const text = (doc.texts ?? []).map((p) => p.text).join(' ');
    const words = (text.match(/\\S+/g) ?? []).length;
    doc.notify(\`\${doc.numPages} pages · \${words} mots · \${text.length} caractères\`);
  },
});
`;
