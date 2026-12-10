import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chat, type AiSettings } from './ai/llm';
import type { FieldInfo } from './pdf/forms';

const n = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[_\-.]+/g, ' ').trim();

/* Formulaires en langage naturel :
   - remplir les champs à partir d'une phrase dictée (« mon nom est Dupont, prénom Marie… ») ;
   - créer un formulaire PDF à partir d'une description (« fiche d'inscription avec nom, date de naissance… »). */

/** Remplissage par règles : « <libellé> (est|:)? <valeur> » jusqu'à la virgule ou au libellé suivant. */
export function matchSpoken(fields: FieldInfo[], said: string): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  const text = said.replace(/\s+/g, ' ').trim();
  const T = n(text);
  // positions de chaque libellé dans la phrase
  const hits = fields
    .map((f) => {
      const label = n(f.name).replace(/\d+$/, '').trim();
      if (label.length < 2) return null;
      const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mk = (x: string) => new RegExp(`\\b(?:mon |ma |mes |le |la |les |l'|son |sa )?${esc(x)}\\b`);
      // libellé complet, sinon son dernier mot significatif (« choix d'atelier » → « atelier »)
      const lastWord = label.split(/[\s']+/).filter((w) => w.length >= 4).pop();
      const m = mk(label).exec(T) ?? (lastWord && lastWord !== label ? mk(lastWord).exec(T) : null);
      return m ? { f, at: m.index, end: m.index + m[0].length } : null;
    })
    .filter((x): x is { f: FieldInfo; at: number; end: number } => !!x)
    .sort((a, b) => a.at - b.at);
  hits.forEach((h, i) => {
    const stop = hits[i + 1]?.at ?? T.length;
    // on reprend le texte d'origine (accents, majuscules) entre les deux libellés
    let v = text.slice(h.end, stop).replace(/^\s*(?:est|sont|c'est|:|=|egal a|égal à)\s*/i, '').replace(/[,;.]?\s*(?:et|puis)?\s*(?:mon|ma|mes|le|la|les)?\s*$/i, '').trim();
    v = v.replace(/^[,:;]\s*/, '');
    if (!/adresse|address|commentaire|message/i.test(h.f.name)) v = v.split(/[,;]/)[0];
    v = v.replace(/[,;.]+$/, '').trim();
    if (h.f.type === 'checkbox') out[h.f.name] = !/\b(non|pas|aucun|false)\b/i.test(v);
    else if (h.f.type === 'dropdown' || h.f.type === 'radio') {
      const opt = h.f.options?.find((o) => n(v).includes(n(o)));
      if (opt) out[h.f.name] = opt;
    } else if (v) out[h.f.name] = v;
  });
  return out;
}

export async function fillWithAi(fields: FieldInfo[], said: string, ai: AiSettings): Promise<Record<string, string | boolean>> {
  const desc = fields.map((f) => `- "${f.name}" (${f.type}${'options' in f && f.options.length ? ` : ${f.options.join(' | ')}` : ''})`).join('\n');
  const out = await chat(ai, [
    { role: 'system', content: 'Tu remplis un formulaire à partir de ce que dit la personne. Réponds UNIQUEMENT par un objet JSON {"nom du champ": "valeur"} ; cases à cocher : true/false ; n’invente rien, omets les champs non mentionnés.' },
    { role: 'user', content: `Champs :\n${desc}\n\nPhrase : « ${said} »` },
  ], () => {}, () => {}, undefined, 'Remplissage vocal');
  try {
    const obj = JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] ?? '{}') as Record<string, string | boolean>;
    return Object.fromEntries(Object.entries(obj).filter(([k]) => fields.some((f) => f.name === k)));
  } catch {
    return {};
  }
}

// ------------------------------------------------------------------ formulaire en une phrase
export interface SpecField {
  label: string;
  type: 'text' | 'date' | 'email' | 'phone' | 'number' | 'checkbox' | 'dropdown' | 'multiline';
  options?: string[];
}

export function parseFormSpec(sentence: string): { title: string; fields: SpecField[] } {
  const s = sentence.trim().replace(/\s+/g, ' ');
  const m = s.match(/^(.*?)\s+(?:avec|contenant|comprenant|qui demande|with)\s+(.+)$/i);
  let title = (m?.[1] ?? 'Formulaire').replace(/^(?:cr[ée]e?r?|fais|fait|g[ée]n[èe]re|un|une|le|la|moi)\s+/gi, '').replace(/^(?:un|une)\s+/i, '').trim();
  title = title.charAt(0).toUpperCase() + title.slice(1);
  const body = m?.[2] ?? s;
  // découpe en tenant compte des parenthèses (options)
  const parts: string[] = [];
  let depth = 0, cur = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    const rest = body.slice(i);
    if (depth === 0 && (ch === ',' || ch === ';' || /^\s+(?:et|puis|and)\s+/i.test(rest))) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      const mm = rest.match(/^\s+(?:et|puis|and)\s+/i);
      if (mm) i += mm[0].length - 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim().replace(/\.$/, ''));
  const fields: SpecField[] = parts.map((p) => {
    const opts = p.match(/\(([^)]+)\)/)?.[1];
    let label = p.replace(/\([^)]*\)/, '').replace(/^(?:un|une|le|la|les|l'|des|du)\s+/i, '').replace(/^(?:champ|case|zone)\s+(?:de\s+|pour\s+)?/i, '').trim();
    label = label.charAt(0).toUpperCase() + label.slice(1);
    const L = n(p);
    const type: SpecField['type'] =
      opts && /choix|liste|menu|parmi|option|atelier|niveau|taille/.test(L) ? 'dropdown'
      : opts ? 'dropdown'
      : /date|naissance|jour/.test(L) ? 'date'
      : /e-?mail|courriel|mail/.test(L) ? 'email'
      : /telephone|portable|tel\b|mobile/.test(L) ? 'phone'
      : /\bage\b|nombre|quantite|montant|prix/.test(L) ? 'number'
      : /accept|case a cocher|j'accepte|consent|oui\/non|newsletter|autoris/.test(L) ? 'checkbox'
      : /commentaire|message|remarque|observation|motivation|description/.test(L) ? 'multiline'
      : 'text';
    return { label, type, options: opts?.split(/\s*[,/|]\s*|\s+ou\s+/).map((o) => o.trim()).filter(Boolean) };
  });
  return { title: title || 'Formulaire', fields: fields.filter((f) => f.label) };
}

export async function specWithAi(sentence: string, ai: AiSettings): Promise<{ title: string; fields: SpecField[] }> {
  const out = await chat(ai, [
    { role: 'system', content: 'Tu conçois des formulaires. Réponds UNIQUEMENT en JSON : {"title": "...", "fields": [{"label": "...", "type": "text|date|email|phone|number|checkbox|dropdown|multiline", "options": ["..."]}]}' },
    { role: 'user', content: sentence },
  ], () => {}, () => {}, undefined, 'Création de formulaire');
  return JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] ?? '{"title":"Formulaire","fields":[]}');
}

/** PDF A4 avec de vrais champs à remplir. */
export async function generateFormPdf(spec: { title: string; fields: SpecField[] }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const clean = (f: typeof font, t: string) => [...t].filter((c) => { try { f.encodeText(c); return true; } catch { return false; } }).join('');
  const form = pdf.getForm();
  let page = pdf.addPage([595, 842]);
  const accent = rgb(0.24, 0.32, 0.84);
  page.drawText(clean(bold, spec.title), { x: 50, y: 780, size: 20, font: bold, color: rgb(0.1, 0.1, 0.15) });
  page.drawRectangle({ x: 50, y: 770, width: 495, height: 2, color: accent });
  let y = 735;
  const used = new Set<string>();
  const uniq = (l: string) => {
    let k = l || 'Champ';
    for (let i = 2; used.has(k); i++) k = `${l} ${i}`;
    used.add(k);
    return k;
  };
  for (const f of spec.fields) {
    const h = f.type === 'multiline' ? 80 : 22;
    if (y - h - 30 < 50) {
      page = pdf.addPage([595, 842]);
      y = 790;
    }
    const name = uniq(clean(font, f.label));
    if (f.type === 'checkbox') {
      const cb = form.createCheckBox(name);
      cb.addToPage(page, { x: 50, y: y - 14, width: 14, height: 14, borderColor: accent, borderWidth: 1 });
      page.drawText(clean(font, f.label), { x: 72, y: y - 11, size: 11, font });
      y -= 34;
      continue;
    }
    page.drawText(clean(font, f.label) + (f.type === 'date' ? ' (JJ/MM/AAAA)' : ''), { x: 50, y, size: 10, font: bold, color: rgb(0.25, 0.25, 0.3) });
    const box = { x: 50, y: y - 6 - h, width: 495, height: h, borderColor: rgb(0.7, 0.72, 0.8), borderWidth: 1, backgroundColor: rgb(0.98, 0.98, 1) };
    if (f.type === 'dropdown' && f.options?.length) {
      const dd = form.createDropdown(name);
      dd.addOptions(f.options.map((o) => clean(font, o)));
      dd.addToPage(page, { ...box, width: 260, font });
    } else {
      const tf = form.createTextField(name);
      if (f.type === 'multiline') tf.enableMultiline();
      if (f.type === 'date') tf.setMaxLength(10);
      tf.addToPage(page, { ...box, width: f.type === 'date' || f.type === 'number' || f.type === 'phone' ? 200 : 495, font });
    }
    y -= h + 34;
  }
  form.updateFieldAppearances(font);
  return pdf.save();
}
