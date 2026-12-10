import type { PageText } from './types';

/* Analyses locales et déterministes du texte (sans IA) :
   définitions, échéances, incohérences, factures et relevés bancaires.
   L'IA peut ensuite affiner, mais tout fonctionne hors ligne et instantanément. */

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ définitions
export interface Definition {
  term: string;
  text: string;
  page: number;
  kind: 'définition' | 'sigle' | 'référence' | 'occurrence';
}

/** Cherche dans le document la définition d'un mot, d'un sigle ou d'une référence [n]. */
export function findDefinition(raw: string, texts: PageText[]): Definition | null {
  const term = clean(raw).replace(/^[«"“'(\[]+|[»"”').,;:\]]+$/g, '');
  if (!term) return null;
  const T = esc(term);
  // référence bibliographique : [12] ou 12
  const num = term.match(/^\[?(\d{1,3})\]?$/);
  if (num) {
    const n = num[1];
    for (let k = texts.length - 1; k >= 0; k--) {
      const m = texts[k].text.match(new RegExp(`(?:^|\\n)\\s*\\[?${n}[\\].]\\s+([^\\n]{10,300}(?:\\n(?!\\s*\\[?\\d+[\\].]\\s)[^\\n]{0,200}){0,2})`));
      if (m) return { term: `[${n}]`, text: clean(m[1]), page: texts[k].page, kind: 'référence' };
    }
  }
  const patterns: [RegExp, Definition['kind']][] = [
    // « Le Prestataire » désigne …  /  X s'entend de …  /  on entend par X …
    [new RegExp(`[«"“]?\\s*(?:l[ea]s?\\s+|l')?${T}\\s*[»"”]?\\s*(?:\\)\\s*)?(?:d[ée]signe(?:nt)?|signifie(?:nt)?|s'entend(?:ent)?(?: de| comme)?|correspond(?:ent)? à|means|shall mean|refers to)\\s+([^.;]{5,280})`, 'i'), 'définition'],
    [new RegExp(`on entend par\\s+[«"“]?\\s*(?:l[ea]s?\\s+|l')?${T}\\s*[»"”]?\\s*,?\\s*([^.;]{5,280})`, 'i'), 'définition'],
    [new RegExp(`(?:^|\\n)\\s*[«"“]?${T}[»"”]?\\s*[:–—-]\\s+([^\\n]{5,280})`, 'i'), 'définition'],
    // ci-après dénommé « X »
    [new RegExp(`([^.;\\n]{5,160}?)[,(]\\s*ci-?après\\s+(?:d[ée]nomm[ée]e?s?|appel[ée]e?s?|d[ée]sign[ée]e?s?)?\\s*[«"“]\\s*(?:l[ea]s?\\s+|l')?${T}\\s*[»"”]`, 'i'), 'définition'],
  ];
  for (const [re, kind] of patterns)
    for (const t of texts) {
      const m = t.text.replace(/\n(?![A-ZÀ-Ý•\-–\d])/g, ' ').match(re);
      if (m) return { term, text: clean(m[1]).replace(/^(?:entre|between)\s+/i, ''), page: t.page, kind };
    }
  // sigle : « Organisation Mondiale de la Santé (OMS) » ou « OMS (Organisation …) »
  if (/^[A-ZÀ-Ý0-9&.-]{2,10}s?$/.test(term)) {
    const letters = term.replace(/[^A-Za-zÀ-Ý]/g, '');
    for (const t of texts) {
      const flat = t.text.replace(/\n/g, ' ');
      const after = flat.match(new RegExp(`\\b${T}\\s*\\(([^)]{4,120})\\)`));
      if (after && after[1].split(/\s+/).length >= 2) return { term, text: clean(after[1]), page: t.page, kind: 'sigle' };
      const before = flat.match(new RegExp(`((?:[\\wÀ-ÿ'’-]+\\s+){1,12}?)\\(\\s*${T}\\s*\\)`));
      if (before) {
        // on garde les mots dont les initiales collent au sigle
        const words = before[1].trim().split(/\s+/);
        for (let s = 0; s < words.length; s++) {
          const cand = words.slice(s);
          const initials = cand.filter((w) => /^[A-ZÀ-Ý]/.test(w) || w.length > 3).map((w) => w[0].toUpperCase()).join('');
          if (norm(initials) === norm(letters)) return { term, text: cand.join(' '), page: t.page, kind: 'sigle' };
        }
        return { term, text: clean(words.slice(-letters.length - 2).join(' ')), page: t.page, kind: 'sigle' };
      }
    }
  }
  // à défaut : la première phrase qui contient le terme
  const re = new RegExp(`[^.!?\\n]*\\b${T}\\b[^.!?\\n]*[.!?]?`, 'i');
  for (const t of texts) {
    const m = t.text.replace(/\n/g, ' ').match(re);
    if (m && m[0].length > term.length + 15) return { term, text: clean(m[0]).slice(0, 300), page: t.page, kind: 'occurrence' };
  }
  return null;
}

// ------------------------------------------------------------------ dates
const MONTHS: Record<string, number> = {
  janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const DATE_RE = /\b(\d{1,2})(?:er)?\s*(?:[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{2,4})|\s+(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre|january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4}))\b|\b(\d{4})-(\d{2})-(\d{2})\b/gi;

export function parseDates(s: string): { date: Date; index: number; raw: string }[] {
  const out: { date: Date; index: number; raw: string }[] = [];
  for (const m of s.matchAll(DATE_RE)) {
    let d: number, mo: number, y: number;
    if (m[6]) [y, mo, d] = [+m[6], +m[7], +m[8]];
    else if (m[2]) [d, mo, y] = [+m[1], +m[2], +m[3]];
    else [d, mo, y] = [+m[1], MONTHS[norm(m[4])], +m[5]];
    if (y < 100) y += 2000;
    if (!mo || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) continue;
    out.push({ date: new Date(y, mo - 1, d, 9), index: m.index!, raw: m[0] });
  }
  return out;
}

export interface Deadline {
  date: Date;
  title: string;
  page: number;
  context: string;
  /** échéance déduite d'une durée (« préavis de 3 mois ») plutôt qu'écrite */
  derived?: boolean;
}

const DEADLINE_WORDS = /(échéance|echeance|expire|expiration|résiliation|resiliation|préavis|preavis|renouvel|reconduction|date limite|au plus tard|avant le|jusqu'au|paiement|payable|règlement|reglement|livraison|remise|fin du contrat|prend fin|entre en vigueur|effet|à compter du|a compter du|commence|due date|deadline|terminat|renewal|notice)/i;

/** Échéances repérées dans le texte (dates proches d'un mot-clé d'échéance), triées. */
export function findDeadlines(texts: PageText[], now = new Date()): Deadline[] {
  const out: Deadline[] = [];
  for (const t of texts) {
    const flat = t.text.replace(/\n/g, ' ');
    const sentences = flat.match(/[^.!?;]+[.!?;]?/g) ?? [];
    for (const s of sentences) {
      const dates = parseDates(s);
      if (!dates.length) continue;
      const kw = s.match(DEADLINE_WORDS);
      if (!kw) continue;
      for (const d of dates) {
        const label = kw[1].toLowerCase();
        const title =
          /résil|resil|terminat/.test(label) ? 'Résiliation'
          : /préavis|preavis|notice/.test(label) ? 'Préavis'
          : /renouvel|reconduction|renewal/.test(label) ? 'Renouvellement'
          : /paie|payable|règlement|reglement|due/.test(label) ? 'Paiement'
          : /livraison|remise/.test(label) ? 'Livraison'
          : /vigueur|effet|compter|commence/.test(label) ? "Entrée en vigueur"
          : /expir|fin|prend fin/.test(label) ? 'Fin / expiration'
          : 'Échéance';
        out.push({ date: d.date, title, page: t.page, context: clean(s).slice(0, 220) });
      }
    }
    // préavis de N mois avant une date de fin connue
    const notice = flat.match(/pr[ée]avis\s+(?:de\s+)?(\d{1,2})\s+(mois|jours|semaines)/i);
    if (notice) {
      const end = out.filter((d) => /Fin|Renouvellement|Résiliation/.test(d.title)).sort((a, b) => a.date.getTime() - b.date.getTime())[0];
      if (end) {
        const n = +notice[1];
        const d = new Date(end.date);
        if (/mois/i.test(notice[2])) d.setMonth(d.getMonth() - n);
        else d.setDate(d.getDate() - n * (/semaine/i.test(notice[2]) ? 7 : 1));
        out.push({ date: d, title: `Dernier jour pour donner le préavis (${n} ${notice[2]})`, page: t.page, context: clean(notice[0]), derived: true });
      }
    }
  }
  const seen = new Set<string>();
  return out
    .filter((d) => {
      const k = `${d.date.toDateString()}|${d.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((d) => ({ ...d, title: d.date < now ? `${d.title} (passée)` : d.title }));
}

/** Fichier calendrier .ics (rappel 7 jours et 1 jour avant). */
export function toIcs(items: { date: Date; title: string; context?: string }[], docName: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const escI = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const fold = (l: string) => {
    const parts: string[] = [];
    for (let i = 0; i < l.length; i += 70) parts.push((i ? ' ' : '') + l.slice(i, i + 70));
    return parts.join('\r\n');
  };
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nova PDF//Echeances//FR', 'CALSCALE:GREGORIAN'];
  items.forEach((it, i) => {
    const next = new Date(it.date);
    next.setDate(next.getDate() + 1);
    lines.push(
      'BEGIN:VEVENT',
      `UID:nova-${day(it.date)}-${i}-${Math.random().toString(36).slice(2, 8)}@nova-pdf`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day(it.date)}`,
      `DTEND;VALUE=DATE:${day(next)}`,
      fold(`SUMMARY:${escI(`${it.title} — ${docName}`)}`),
      fold(`DESCRIPTION:${escI(it.context ?? '')}`),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P7D', fold(`DESCRIPTION:${escI(it.title)} dans 7 jours`), 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P1D', fold(`DESCRIPTION:${escI(it.title)} demain`), 'END:VALARM',
      'END:VEVENT',
    );
  });
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

// ------------------------------------------------------------------ incohérences
export interface Contradiction {
  subject: string;
  values: { value: string; page: number; context: string }[];
}

const STOP = new Set(['le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'en', 'au', 'aux', 'est', 'sont', 'a', 'à', 'pour', 'par', 'sur', 'son', 'sa', 'ses', 'ce', 'cette', 'total', 'soit', 'dont', 'avec', 'the', 'of', 'is']);

/** Valeurs différentes données pour un même sujet (« durée de 12 mois » / « durée de 24 mois »). */
export function findContradictions(texts: PageText[]): Contradiction[] {
  const facts = new Map<string, { value: string; page: number; context: string; subject: string }[]>();
  const re = /([A-Za-zÀ-ÿ'’-]{3,}(?:\s+(?:de|du|des|d'|d’)?\s*[A-Za-zÀ-ÿ'’-]{3,})?)\s+(?:de|d'|d’|:|est de|sera de|s'élève à|s’élève à|égale? à|fixée? à|fixés? à|of|is)\s*((?:\d{1,3}(?:[\s.\u202f]\d{3})+|\d+)(?:,\d+)?\s*(?:%|€|euros?|EUR|\$|USD|FCFA|XAF|mois|ans?|années?|jours?|semaines?|heures?|h|km|kg|m²|m2|pages?)(?![\wÀ-ÿ]))/gi;
  for (const t of texts) {
    const flat = t.text.replace(/\n/g, ' ');
    for (const m of flat.matchAll(re)) {
      const words = norm(m[1]).split(/[\s'’]+/).filter((w) => !STOP.has(w));
      if (!words.length) continue;
      const key = words.slice(-2).join(' ');
      const value = m[2].replace(/[\s\u202f]+/g, ' ').replace(/euros?|EUR/i, '€').trim();
      const ctx = clean(flat.slice(Math.max(0, m.index! - 60), m.index! + m[0].length + 40));
      const list = facts.get(key) ?? [];
      list.push({ value, page: t.page, context: ctx, subject: clean(m[1]) });
      facts.set(key, list);
    }
  }
  const unit = (v: string) => norm(v).replace(/[\d\s.,]/g, '').replace(/s$/, '');
  const out: Contradiction[] = [];
  for (const [, list] of facts) {
    const distinct = new Map<string, (typeof list)[number]>();
    for (const f of list) if (!distinct.has(f.value)) distinct.set(f.value, f);
    if (distinct.size < 2) continue;
    // même unité, valeurs différentes
    const byUnit = new Map<string, (typeof list)[number][]>();
    for (const f of distinct.values()) byUnit.set(unit(f.value), [...(byUnit.get(unit(f.value)) ?? []), f]);
    for (const [, fs] of byUnit) if (fs.length >= 2) out.push({ subject: fs[0].subject, values: fs.map(({ value, page, context }) => ({ value, page, context })) });
  }
  return out.slice(0, 30);
}

// ------------------------------------------------------------------ factures et relevés
export interface InvoiceData {
  type: 'facture' | 'relevé' | 'ticket' | 'inconnu';
  fournisseur: string;
  numero: string;
  date: string;
  echeance: string;
  ht: number | null;
  tva: number | null;
  ttc: number | null;
  devise: string;
  iban: string;
  siret: string;
  tvaIntra: string;
}

export const parseAmount = (s: string): number | null => {
  const t = s.replace(/[\s\u202f\u00a0]/g, '').replace(/[€$]|EUR|USD|FCFA|XAF/gi, '');
  // 1.234,56 / 1,234.56 / 1234,56
  let v: string;
  if (/,\d{1,2}$/.test(t)) v = t.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{1,2}$/.test(t)) v = t.replace(/,/g, '');
  else v = t.replace(/[.,]/g, '');
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};
const AMOUNT = String.raw`(-?\d{1,3}(?:[\s.,\u202f\u00a0]\d{3})*(?:[.,]\d{1,2})?|-?\d+(?:[.,]\d{1,2})?)\s*(?:€|EUR|\$|USD|FCFA|XAF)?`;

const amountAfter = (text: string, label: RegExp): number | null => {
  let best: number | null = null;
  for (const line of text.split('\n')) {
    if (!label.test(line)) continue;
    const nums = [...line.matchAll(new RegExp(AMOUNT, 'g'))].map((m) => parseAmount(m[1])).filter((n): n is number => n != null && !/%\s*$/.test(line.slice(0)) && n !== 0);
    // la dernière valeur de la ligne est en général le montant
    const v = nums.length ? nums[nums.length - 1] : null;
    if (v != null) best = v;
  }
  return best;
};

export function extractInvoice(text: string): InvoiceData {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const isStatement = /relev[ée] de compte|relev[ée] bancaire|account statement|solde (?:initial|pr[ée]c[ée]dent)/i.test(text);
  const isInvoice = /facture|invoice|avoir/i.test(text);
  const isTicket = /ticket|re[çc]u|caisse|merci de votre visite/i.test(text);
  const num = text.match(/(?:facture|invoice|avoir)\s*(?:n[°o]?|num[ée]ro|#|no\.?)\s*[:.]?\s*([A-Z0-9][\w/-]{2,})/i)?.[1] ?? text.match(/(?:n[°o]|#)\s*(?:de\s+)?facture\s*[:.]?\s*([A-Z0-9][\w/-]{2,})/i)?.[1] ?? '';
  const dates = parseDates(text);
  const dateLine = text.match(/(?:date(?: de (?:la )?facture| d'émission)?|du|invoice date)\s*[:.]?\s*([^\n]{6,30})/i)?.[1];
  const date = (dateLine && parseDates(dateLine)[0]?.date) || dates[0]?.date;
  const dueLine = text.match(/(?:[ée]ch[ée]ance|date limite|à payer avant|due date|payable (?:avant|le))\s*[:.]?\s*([^\n]{6,30})/i)?.[1];
  const due = dueLine && parseDates(dueLine)[0]?.date;
  const fmt = (d?: Date) => (d ? d.toLocaleDateString('fr-FR') : '');
  const ttc = amountAfter(text, /(total\s*(?:ttc|à payer|a payer|g[ée]n[ée]ral|due|amount)|net à payer|montant ttc|amount due|total\s*$)/i);
  const ht = amountAfter(text, /(total\s*ht|montant ht|sous-total|subtotal|total hors taxes)/i);
  let tva = amountAfter(text, /(total\s*tva|montant tva|tva\s*(?:\d+[.,]?\d*\s*%)?\s*[:.]?\s*\d|vat|taxes?\b)/i);
  if (tva == null && ht != null && ttc != null && ttc >= ht) tva = Math.round((ttc - ht) * 100) / 100;
  // fournisseur : première ligne « nom propre » hors mots-clés
  const fournisseur =
    lines.find((l) => /\b(SARL|SAS|SASU|SA|EURL|SNC|GmbH|Ltd|LLC|Inc|SCI|Ets|Établissements)\b/.test(l))?.slice(0, 60) ??
    lines.find((l) => l.length > 2 && l.length < 50 && !/facture|invoice|date|page|relev|ticket|total|client|tél|tel|@|www|\d{4,}/i.test(l)) ??
    '';
  return {
    type: isStatement ? 'relevé' : isInvoice ? 'facture' : isTicket ? 'ticket' : 'inconnu',
    fournisseur,
    numero: num,
    date: fmt(date),
    echeance: fmt(due || undefined),
    ht,
    tva,
    ttc: ttc ?? (ht != null && tva != null ? Math.round((ht + tva) * 100) / 100 : null),
    devise: /FCFA|XAF/i.test(text) ? 'XAF' : /\$|USD/.test(text) && !/€|EUR/.test(text) ? 'USD' : 'EUR',
    iban: text.match(/\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?)\b/)?.[1]?.replace(/\s/g, '') ?? '',
    siret: text.match(/\bSIRE[TN]\s*[:.]?\s*(\d[\d\s]{8,16}\d)/i)?.[1]?.replace(/\s/g, '') ?? '',
    tvaIntra: text.match(/\b(FR\s?[0-9A-Z]{2}\s?\d{3}\s?\d{3}\s?\d{3})\b/)?.[1]?.replace(/\s/g, '') ?? '',
  };
}

export interface StatementLine {
  date: string;
  libelle: string;
  debit: number | null;
  credit: number | null;
  page: number;
}

/** Lignes d'un relevé bancaire : date · libellé · montant(s). */
export function extractStatement(texts: PageText[]): StatementLine[] {
  const out: StatementLine[] = [];
  const lineRe = new RegExp(String.raw`^\s*(\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?)\s+(.+?)\s+${AMOUNT}(?:\s+${AMOUNT})?\s*$`);
  for (const t of texts)
    for (const line of t.text.split('\n')) {
      const m = line.match(lineRe);
      if (!m) continue;
      let lib = m[2];
      // une 2e date (date de valeur) en tête du libellé
      lib = lib.replace(/^\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\s+/, '');
      const a = parseAmount(m[3]);
      const b = m[4] ? parseAmount(m[4]) : null;
      if (a == null) continue;
      const credit = /virement re[çc]u|vir(?:t)? (?:sepa )?re[çc]u|remise|d[ée]p[oô]t|salaire|cr[ée]dit|avoir|remboursement/i.test(lib);
      if (b != null) out.push({ date: m[1], libelle: clean(lib), debit: a || null, credit: b || null, page: t.page });
      else out.push({ date: m[1], libelle: clean(lib), debit: credit || a < 0 ? null : a, credit: credit ? Math.abs(a) : a < 0 ? Math.abs(a) : null, page: t.page });
    }
  return out;
}
