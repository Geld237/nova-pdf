import { PDFDocument, degrees } from 'pdf-lib';
import { chat, type AiSettings } from './ai/llm';
import { parseRanges } from './pdf/tools';

/* Assistant qui agit : une phrase (« compresse, ajoute un pied de page Bates et signe »)
   devient un plan d'étapes que l'utilisateur valide avant l'exécution.
   Analyse par règles d'abord (instantanée, hors ligne), IA locale en secours. */

export type AgentStep =
  | { op: 'ocr' }
  | { op: 'compress'; level: 'sans-perte' | 'forte' }
  | { op: 'watermark'; text: string }
  | { op: 'headerfooter'; where: 'header' | 'footer'; text: string }
  | { op: 'bates'; prefix: string }
  | { op: 'pagenum' }
  | { op: 'rotate'; pages: number[] | 'all'; angle: number }
  | { op: 'delete'; pages: number[] }
  | { op: 'extract'; pages: number[] }
  | { op: 'crop'; mm: number }
  | { op: 'flatten' }
  | { op: 'strip' }
  | { op: 'pdfa' }
  | { op: 'protect'; password: string }
  | { op: 'sign' }
  | { op: 'convert'; to: 'docx' | 'xlsx' | 'pptx' | 'png' | 'txt' }
  | { op: 'deadlines' }
  | { op: 'invoice' }
  | { op: 'translate'; lang: string }
  | { op: 'summary' }
  | { op: 'grayscale' }
  | { op: 'booklet' }
  | { op: 'halves' }
  | { op: 'accessible' };

export const OPS = ['ocr', 'compress', 'watermark', 'headerfooter', 'bates', 'pagenum', 'rotate', 'delete', 'extract', 'crop', 'flatten', 'strip', 'pdfa', 'protect', 'sign', 'convert', 'deadlines', 'invoice', 'translate', 'summary', 'grayscale', 'booklet', 'halves', 'accessible'] as const;

const n = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** « 2 à 4 », « 3, 5 », « la dernière », « 1-3 » → indices (base 0). */
function pagesIn(clause: string, numPages: number): number[] | null {
  const c = n(clause);
  if (/\b(toutes|tout le document|all)\b/.test(c)) return Array.from({ length: numPages }, (_, i) => i);
  const out: number[] = [];
  if (/derniere/.test(c)) out.push(numPages - 1);
  if (/premiere/.test(c)) out.push(0);
  const m = c.match(/pages?\s+((?:\d+\s*(?:-|a|à|et|,|\s)\s*)*\d+)/);
  if (m) {
    const spec = m[1].replace(/\s*(?:a|à)\s*/g, '-').replace(/\s*et\s*/g, ',').replace(/\s+/g, ',');
    out.push(...parseRanges(spec, numPages).flat());
  }
  return out.length ? [...new Set(out)].filter((p) => p >= 0 && p < numPages).sort((a, b) => a - b) : null;
}

const quoted = (s: string) => s.match(/[«"“']\s*([^»"”']+?)\s*[»"”']/)?.[1];

/** Analyse par règles. Renvoie les étapes reconnues dans l'ordre de la phrase. */
export function parsePlan(input: string, numPages: number): AgentStep[] {
  const clauses = input
    .replace(/noir\s+et\s+blanc/gi, 'noir_et_blanc')
    .split(/\s*(?:,|;|\.|\bpuis\b|\bensuite\b|\bet\b(?!\s+(?:\d|la|le)\b)|\bthen\b|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const steps: AgentStep[] = [];
  for (const cl of clauses) {
    const c = n(cl);
    const q = quoted(cl);
    if (/\bocr\b|cherchable|reconnaissance de texte|rendre.*recherch/.test(c)) steps.push({ op: 'ocr' });
    else if (/niveaux? de gris|noir.et.blanc|grayscale|sans couleur/.test(c)) steps.push({ op: 'grayscale' });
    else if (/livret|brochure|cahier|booklet/.test(c)) steps.push({ op: 'booklet' });
    else if (/coupe.*(en deux|moitie)|double page|en deux pages/.test(c)) steps.push({ op: 'halves' });
    else if (/accessib|lecteur d.ecran|pdf\s*\/?\s*ua|malvoyant/.test(c)) steps.push({ op: 'accessible' });
    else if (/compress|allege|reduire? la taille|plus leger/.test(c)) steps.push({ op: 'compress', level: /fort|maximum|beaucoup|max/.test(c) ? 'forte' : 'sans-perte' });
    else if (/filigrane|watermark/.test(c)) steps.push({ op: 'watermark', text: q ?? (/confidentiel/.test(c) ? 'CONFIDENTIEL' : /brouillon/.test(c) ? 'BROUILLON' : /copie/.test(c) ? 'COPIE' : 'CONFIDENTIEL') });
    else if (/bates/.test(c)) steps.push({ op: 'bates', prefix: q ?? cl.match(/pr[ée]fixe\s+([A-Z0-9_-]+)/i)?.[1] ?? 'NOVA' });
    else if (/en-?tete|entete|header/.test(c)) steps.push({ op: 'headerfooter', where: 'header', text: q ?? '{fichier}' });
    else if (/pied de page|footer/.test(c)) steps.push({ op: 'headerfooter', where: 'footer', text: q ?? 'Page {page} sur {total}' });
    else if (/numerot|numeros? de page|page numbers?/.test(c)) steps.push({ op: 'pagenum' });
    else if (/pivot|tourne|rotat/.test(c)) {
      const angle = /gauche|anti|left|-90/.test(c) ? 270 : /180|retourn|envers/.test(c) ? 180 : 90;
      steps.push({ op: 'rotate', pages: pagesIn(cl, numPages) ?? 'all', angle });
    } else if (/supprim|enleve|retire|efface|delete|remove/.test(c) && /page/.test(c)) {
      const p = pagesIn(cl, numPages);
      if (p) steps.push({ op: 'delete', pages: p });
    } else if (/extrai|garde seulement|ne garder que|extract/.test(c) && /page/.test(c)) {
      const p = pagesIn(cl, numPages);
      if (p) steps.push({ op: 'extract', pages: p });
    } else if (/recadr|rogn|crop|marges?/.test(c)) steps.push({ op: 'crop', mm: +(c.match(/(\d+)\s*mm/)?.[1] ?? 10) });
    else if (/aplat|flatten|fige/.test(c)) steps.push({ op: 'flatten' });
    else if (/metadonnee|metadata|anonymis.*fichier/.test(c)) steps.push({ op: 'strip' });
    else if (/pdf\s*\/?\s*a\b|archiv/.test(c)) steps.push({ op: 'pdfa' });
    else if (/mot de passe|proteg|chiffrer|chiffrement|verrouill|password|encrypt/.test(c)) steps.push({ op: 'protect', password: q ?? cl.match(/(?:mot de passe|password)\s+(?:est\s+)?:?\s*(\S+)/i)?.[1]?.replace(/[.,;]$/, '') ?? '' });
    else if (/signe|signature|sign\b/.test(c)) steps.push({ op: 'sign' });
    else if (/word|docx/.test(c)) steps.push({ op: 'convert', to: 'docx' });
    else if (/excel|xlsx|tableur/.test(c) && !/facture|releve/.test(c)) steps.push({ op: 'convert', to: 'xlsx' });
    else if (/powerpoint|pptx|diapo/.test(c)) steps.push({ op: 'convert', to: 'pptx' });
    else if (/\bpng\b|images?\b(?!.*insere)/.test(c) && /convert|export|en image/.test(c)) steps.push({ op: 'convert', to: 'png' });
    else if (/\btexte\b|txt/.test(c) && /convert|export|extrai/.test(c)) steps.push({ op: 'convert', to: 'txt' });
    else if (/echeance|agenda|calendrier|rappel|dates? (?:importantes|cles)/.test(c)) steps.push({ op: 'deadlines' });
    else if (/facture|releve|comptab|ticket|depense/.test(c)) steps.push({ op: 'invoice' });
    else if (/tradui|translat/.test(c)) steps.push({ op: 'translate', lang: /anglais|english/.test(c) ? 'anglais' : /espagnol/.test(c) ? 'espagnol' : /allemand/.test(c) ? 'allemand' : /italien/.test(c) ? 'italien' : /francais/.test(c) ? 'français' : 'anglais' });
    else if (/resum|synthese|summary/.test(c)) steps.push({ op: 'summary' });
  }
  return steps;
}

/** Plan demandé à l'IA locale quand les règles ne reconnaissent rien. */
export async function planWithAi(input: string, numPages: number, ai: AiSettings, signal?: AbortSignal): Promise<AgentStep[]> {
  const sys = `Tu transformes une demande en plan d'actions sur un PDF de ${numPages} pages. Réponds UNIQUEMENT par un tableau JSON d'objets. Actions possibles (champ "op") :
ocr ; grayscale ; booklet ; halves ; accessible ; compress {level:"sans-perte"|"forte"} ; watermark {text} ; headerfooter {where:"header"|"footer", text} (variables {page} {total} {date} {fichier}) ; bates {prefix} ; pagenum ; rotate {pages:[numéros base 1]|"all", angle:90|180|270} ; delete {pages:[...]} ; extract {pages:[...]} ; crop {mm} ; flatten ; strip ; pdfa ; protect {password} ; sign ; convert {to:"docx"|"xlsx"|"pptx"|"png"|"txt"} ; deadlines ; invoice ; translate {lang} ; summary.
Exemple : [{"op":"compress","level":"forte"},{"op":"sign"}]`;
  const out = await chat(ai, [{ role: 'system', content: sys }, { role: 'user', content: input }], () => {}, () => {}, signal, 'Plan d\'actions');
  const json = out.match(/\[[\s\S]*\]/)?.[0];
  if (!json) return [];
  try {
    const arr = JSON.parse(json) as AgentStep[];
    return arr
      .filter((s) => s && (OPS as readonly string[]).includes(s.op))
      .map((s) => {
        if ((s.op === 'delete' || s.op === 'extract' || s.op === 'rotate') && Array.isArray(s.pages)) return { ...s, pages: s.pages.map((p) => p - 1).filter((p) => p >= 0 && p < numPages) } as AgentStep;
        return s;
      });
  } catch {
    return [];
  }
}

const list = (p: number[]) => (p.length > 6 ? `${p.length} pages` : `p. ${p.map((x) => x + 1).join(', ')}`);

export function describe(s: AgentStep): string {
  switch (s.op) {
    case 'ocr': return 'OCR : rendre le texte cherchable';
    case 'compress': return s.level === 'forte' ? 'Compresser fortement (pages en images)' : 'Compresser sans perte';
    case 'watermark': return `Filigrane « ${s.text} »`;
    case 'headerfooter': return `${s.where === 'header' ? 'En-tête' : 'Pied de page'} « ${s.text} »`;
    case 'bates': return `Numérotation Bates (préfixe ${s.prefix})`;
    case 'pagenum': return 'Numéroter les pages';
    case 'rotate': return `Pivoter de ${s.angle}° ${s.pages === 'all' ? 'toutes les pages' : list(s.pages)}`;
    case 'delete': return `Supprimer ${list(s.pages)}`;
    case 'extract': return `Extraire ${list(s.pages)} dans un nouveau PDF`;
    case 'crop': return `Recadrer de ${s.mm} mm`;
    case 'flatten': return 'Aplatir formulaires et annotations';
    case 'strip': return 'Supprimer les métadonnées';
    case 'pdfa': return 'Convertir en PDF/A (archivage)';
    case 'protect': return `Protéger par mot de passe${s.password ? '' : ' (demandé à l\'exécution)'}`;
    case 'sign': return 'Signer avec mon certificat';
    case 'convert': return `Exporter en ${{ docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', png: 'images PNG', txt: 'texte' }[s.to]}`;
    case 'deadlines': return 'Repérer les échéances et créer les rappels d\'agenda';
    case 'invoice': return 'Extraire les données de facture / relevé vers Excel';
    case 'translate': return `Traduire en ${s.lang}`;
    case 'summary': return 'Résumer le document';
    case 'grayscale': return 'Convertir en niveaux de gris';
    case 'booklet': return 'Mettre en livret (impression recto verso, pliage)';
    case 'halves': return 'Couper chaque page en deux';
    case 'accessible': return 'Créer une version accessible (balisée, PDF/UA)';
  }
}

/** Étapes qui modifient le document lui-même (les autres produisent un fichier à part). */
export const modifies = (s: AgentStep) => !['extract', 'convert', 'deadlines', 'invoice', 'translate', 'summary', 'accessible'].includes(s.op);

export async function rotatePages(bytes: Uint8Array, pages: number[] | 'all', angle: number) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  pdf.getPages().forEach((p, i) => {
    if (pages === 'all' || pages.includes(i)) p.setRotation(degrees((p.getRotation().angle + angle) % 360));
  });
  return pdf.save();
}

export async function deletePages(bytes: Uint8Array, pages: number[]) {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (pages.length >= pdf.getPageCount()) throw new Error('Impossible de supprimer toutes les pages.');
  [...pages].sort((a, b) => b - a).forEach((p) => pdf.removePage(p));
  return pdf.save();
}
