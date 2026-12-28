/**
 * Moteur de mise en page « au fil du texte » : transforme une suite de blocs (titres, paragraphes,
 * listes, tableaux, images) en PDF paginé. Utilisé pour convertir Word, Excel, PowerPoint, HTML,
 * Markdown en PDF, et pour produire une version accessible balisée (PDF/UA) d'un document.
 *
 * Avec `tagged: true`, chaque bloc est entouré de contenu marqué (BDC … EMC) et relié à un arbre de
 * structure (H1, P, L/LI, Table/TR/TH/TD, Figure avec texte alternatif) : les lecteurs d'écran
 * suivent alors l'ordre de lecture et annoncent titres, listes et images.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFPage,
  PDFRef,
  PDFString,
  PageSizes,
  StandardFonts,
  rgb,
} from 'pdf-lib';

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** corps en points (sinon celui du bloc) */
  size?: number;
  color?: [number, number, number];
  mono?: boolean;
}

export type Block =
  | { kind: 'h'; level: number; runs: Run[] }
  | { kind: 'p'; runs: Run[]; align?: 'left' | 'center' | 'right'; quote?: boolean }
  | { kind: 'li'; runs: Run[]; ordered?: boolean; index?: number; depth?: number }
  | { kind: 'pre'; text: string }
  | { kind: 'table'; rows: { cells: Run[][]; header?: boolean }[] }
  | { kind: 'img'; data: Uint8Array; type: 'png' | 'jpg'; alt?: string; width?: number; height?: number }
  | { kind: 'hr' }
  | { kind: 'pagebreak' };

export interface FlowOptions {
  title?: string;
  lang?: string;
  author?: string;
  /** produit un PDF balisé (structure + texte alternatif), base d'un PDF/UA */
  tagged?: boolean;
  pageSize?: [number, number];
  landscape?: boolean;
  margin?: number;
  /** police intégrée (identifiant des polices fournies, ex. « f:open-sans ») */
  fontId?: string;
  baseSize?: number;
}

const HEAD_SIZES = [0, 20, 16, 13.5, 12, 11, 11];

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
  mono: PDFFont;
}

async function loadFonts(pdf: PDFDocument, fontId: string): Promise<Fonts> {
  try {
    const [{ default: fontkit }, { bundledBytes }] = await Promise.all([import('@pdf-lib/fontkit'), import('../bundledFonts')]);
    pdf.registerFontkit(fontkit);
    const get = async (id: string, b: boolean, i: boolean) => {
      const bytes = await bundledBytes(id, b, i);
      if (!bytes) throw new Error('police absente');
      return pdf.embedFont(bytes, { subset: true });
    };
    const [regular, bold, italic, boldItalic, mono] = await Promise.all([
      get(fontId, false, false),
      get(fontId, true, false),
      get(fontId, false, true),
      get(fontId, true, true),
      get('f:roboto-mono', false, false),
    ]);
    return { regular, bold, italic, boldItalic, mono };
  } catch {
    // hors navigateur (tests) ou police indisponible : polices standard
    const [regular, bold, italic, boldItalic, mono] = await Promise.all([
      pdf.embedFont(StandardFonts.Helvetica),
      pdf.embedFont(StandardFonts.HelveticaBold),
      pdf.embedFont(StandardFonts.HelveticaOblique),
      pdf.embedFont(StandardFonts.HelveticaBoldOblique),
      pdf.embedFont(StandardFonts.Courier),
    ]);
    return { regular, bold, italic, boldItalic, mono };
  }
}

/** Remplace les caractères que la police ne sait pas dessiner. */
function cleaner(font: PDFFont) {
  let set: Set<number> | null = null;
  try {
    set = new Set(font.getCharacterSet());
  } catch {
    set = null;
  }
  const fallback: Record<string, string> = { '\u2192': '->', '\u2190': '<-', '\u2264': '<=', '\u2265': '>=', '\u2260': '!=', '\u00A0': ' ', '\u202F': ' ', '\t': '    ' };
  return (s: string) => {
    let out = '';
    for (const ch of s.replace(/\r/g, '')) {
      const cp = ch.codePointAt(0)!;
      if (set && !set.has(cp)) out += fallback[ch] ?? (cp < 32 ? ' ' : '?');
      else if (!set && cp > 255) out += fallback[ch] ?? '?';
      else out += ch;
    }
    return out;
  };
}

// ---------------------------------------------------------------- balisage

class Tagger {
  root: PDFRef;
  doc: PDFRef;
  parentTree = new Map<number, PDFRef[]>(); // index StructParents de la page → éléments par MCID
  pageKeys = new Map<PDFPage, number>();
  private pdf: PDFDocument;
  constructor(pdf: PDFDocument, enabled: boolean) {
    this.pdf = pdf;
    this.root = pdf.context.nextRef();
    this.doc = pdf.context.nextRef();
    this.enabled = enabled;
  }
  enabled: boolean;
  elems = new Map<PDFRef, PDFDict>();

  elem(type: string, parent: PDFRef, extra: Record<string, unknown> = {}): PDFRef {
    const ref = this.pdf.context.nextRef();
    const dict = this.pdf.context.obj({ Type: 'StructElem', S: type, P: parent, K: [] }) as PDFDict;
    for (const [k, v] of Object.entries(extra)) dict.set(PDFName.of(k), v as never);
    this.pdf.context.assign(ref, dict);
    this.elems.set(ref, dict);
    // rattache à son parent
    const parentDict = parent === this.doc ? this.docDict : this.elems.get(parent);
    (parentDict?.get(PDFName.of('K')) as PDFArray | undefined)?.push(ref);
    return ref;
  }
  docDict!: PDFDict;
  init() {
    this.docDict = this.pdf.context.obj({ Type: 'StructElem', S: 'Document', P: this.root, K: [] }) as PDFDict;
    this.pdf.context.assign(this.doc, this.docDict);
  }
  /** Ouvre un contenu marqué sur la page pour l'élément donné ; renvoie la fonction de fermeture. */
  mark(page: PDFPage, elem: PDFRef, tag: string): () => void {
    if (!this.enabled) return () => {};
    let key = this.pageKeys.get(page);
    if (key === undefined) {
      key = this.pageKeys.size;
      this.pageKeys.set(page, key);
      page.node.set(PDFName.of('StructParents'), PDFNumber.of(key));
      page.node.set(PDFName.of('Tabs'), PDFName.of('S'));
      this.parentTree.set(key, []);
    }
    const list = this.parentTree.get(key)!;
    const mcid = list.length;
    list.push(elem);
    const d = this.elems.get(elem)!;
    (d.get(PDFName.of('K')) as PDFArray).push(PDFNumber.of(mcid));
    if (!d.get(PDFName.of('Pg'))) d.set(PDFName.of('Pg'), page.ref);
    page.pushOperators(PDFOperator.of('BDC' as never, [PDFName.of(tag), this.pdf.context.obj({ MCID: mcid }) as never]));
    return () => page.pushOperators(PDFOperator.of('EMC' as never));
  }
  /** Contenu purement décoratif (filets, fonds) : ignoré par les lecteurs d'écran. */
  artifact(page: PDFPage): () => void {
    if (!this.enabled) return () => {};
    page.pushOperators(PDFOperator.of('BMC' as never, [PDFName.of('Artifact')]));
    return () => page.pushOperators(PDFOperator.of('EMC' as never));
  }
  finish(lang: string, title: string) {
    if (!this.enabled) return;
    const ctx = this.pdf.context;
    const nums: (number | PDFRef)[] = [];
    for (const [k, list] of this.parentTree) {
      const arr = ctx.obj(list);
      nums.push(k, ctx.register(arr));
    }
    const root = ctx.obj({ Type: 'StructTreeRoot', K: this.doc, ParentTree: ctx.obj({ Nums: nums }), ParentTreeNextKey: this.parentTree.size }) as PDFDict;
    ctx.assign(this.root, root);
    const cat = this.pdf.catalog;
    cat.set(PDFName.of('StructTreeRoot'), this.root);
    cat.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));
    cat.set(PDFName.of('Lang'), PDFString.of(lang));
    cat.set(PDFName.of('ViewerPreferences'), ctx.obj({ DisplayDocTitle: true }));
    const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escXml(title)}</rdf:li></rdf:Alt></dc:title>
<dc:language><rdf:Bag><rdf:li>${escXml(lang)}</rdf:li></rdf:Bag></dc:language>
<pdfuaid:part>1</pdfuaid:part>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
    const stream = ctx.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' });
    cat.set(PDFName.of('Metadata'), ctx.register(stream));
  }
}

const escXml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

// ---------------------------------------------------------------- mise en page

export async function renderFlow(blocks: Block[], o: FlowOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const title = o.title ?? 'Document';
  pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setLanguage(o.lang ?? 'fr-FR');
  if (o.author) pdf.setAuthor(o.author);
  pdf.setCreator('Nova PDF');
  pdf.setProducer('Nova PDF');
  const fonts = await loadFonts(pdf, o.fontId ?? 'f:open-sans');
  const clean = cleaner(fonts.regular);
  const tag = new Tagger(pdf, !!o.tagged);
  tag.init();

  let [W, H] = o.pageSize ?? PageSizes.A4;
  if (o.landscape) [W, H] = [Math.max(W, H), Math.min(W, H)];
  const M = o.margin ?? 56;
  const base = o.baseSize ?? 10.5;
  const maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;

  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
  };
  const ensure = (h: number) => {
    if (y - h < M) newPage();
  };
  const fontOf = (r: Run) => (r.mono ? fonts.mono : r.bold && r.italic ? fonts.boldItalic : r.bold ? fonts.bold : r.italic ? fonts.italic : fonts.regular);

  /** Coupe une suite de segments stylés en lignes d'au plus `width`. */
  type Seg = { text: string; font: PDFFont; size: number; color: [number, number, number] };
  const wrap = (runs: Run[], width: number, size: number, forceBold = false): Seg[][] => {
    const lines: Seg[][] = [[]];
    let lineW = 0;
    const push = (s: Seg) => {
      const cur = lines[lines.length - 1];
      const last = cur[cur.length - 1];
      if (last && last.font === s.font && last.size === s.size && last.color === s.color) last.text += s.text;
      else cur.push({ ...s });
    };
    for (const r of runs) {
      const font = fontOf(forceBold ? { ...r, bold: true } : r);
      const sz = r.size ?? size;
      const color = r.color ?? [0.12, 0.13, 0.19];
      const parts = clean(r.text).split(/(\n)/);
      for (const part of parts) {
        if (part === '\n') {
          lines.push([]);
          lineW = 0;
          continue;
        }
        for (const word of part.split(/(?<= )/)) {
          if (!word) continue;
          const w = font.widthOfTextAtSize(word, sz);
          if (lineW + w > width && lineW > 0) {
            lines.push([]);
            lineW = 0;
            const t = word.replace(/^ +/, '');
            if (!t) continue;
            push({ text: t, font, size: sz, color });
            lineW += font.widthOfTextAtSize(t, sz);
          } else if (w > width) {
            // mot plus long que la ligne (adresse, DOI…) : coupé caractère par caractère
            for (const ch of word) {
              const cw = font.widthOfTextAtSize(ch, sz);
              if (lineW + cw > width && lineW > 0) {
                lines.push([]);
                lineW = 0;
              }
              push({ text: ch, font, size: sz, color });
              lineW += cw;
            }
          } else {
            push({ text: word, font, size: sz, color });
            lineW += w;
          }
        }
      }
    }
    return lines.filter((l, i) => l.length || i < lines.length - 1);
  };
  const lineHeight = (l: Seg[], size: number) => Math.max(size, ...l.map((s) => s.size)) * 1.38;
  const lineWidth = (l: Seg[]) => l.reduce((w, s) => w + s.font.widthOfTextAtSize(s.text, s.size), 0);
  const drawLine = (l: Seg[], x: number, baseline: number) => {
    let cx = x;
    for (const s of l) {
      const t = s.text.replace(/ +$/, (m) => (s === l[l.length - 1] ? '' : m));
      if (t) page.drawText(t, { x: cx, y: baseline, size: s.size, font: s.font, color: rgb(...s.color) });
      cx += s.font.widthOfTextAtSize(s.text, s.size);
    }
  };

  /** Dessine un paragraphe ; les lignes peuvent se répartir sur plusieurs pages (balisage rouvert à chaque page). */
  const paragraph = (runs: Run[], o2: { x: number; width: number; size: number; bold?: boolean; align?: 'left' | 'center' | 'right'; elem?: PDFRef; tagName: string; before?: number; after?: number }) => {
    const lines = wrap(runs, o2.width, o2.size, o2.bold);
    y -= o2.before ?? 0;
    let close: (() => void) | null = null;
    let onPage: PDFPage | null = null;
    for (const l of lines) {
      const lh = lineHeight(l, o2.size);
      if (y - lh < M) {
        close?.();
        close = null;
        newPage();
      }
      if (o2.elem && onPage !== page) {
        close?.();
        close = tag.mark(page, o2.elem, o2.tagName);
        onPage = page;
      }
      const lw = lineWidth(l);
      const x = o2.align === 'center' ? o2.x + (o2.width - lw) / 2 : o2.align === 'right' ? o2.x + o2.width - lw : o2.x;
      drawLine(l, x, y - lh * 0.78);
      y -= lh;
    }
    close?.();
    y -= o2.after ?? 0;
  };

  let list: { ref: PDFRef; ordered: boolean } | null = null;
  for (const b of blocks) {
    if (b.kind !== 'li') list = null;
    switch (b.kind) {
      case 'pagebreak':
        newPage();
        break;
      case 'hr': {
        ensure(14);
        const c = tag.artifact(page);
        page.drawLine({ start: { x: M, y: y - 7 }, end: { x: W - M, y: y - 7 }, thickness: 0.6, color: rgb(0.75, 0.77, 0.82) });
        c();
        y -= 14;
        break;
      }
      case 'h': {
        const lv = Math.min(Math.max(b.level, 1), 6);
        const size = HEAD_SIZES[lv];
        ensure(size * 3.2); // pas de titre orphelin en bas de page
        const el = tag.elem(`H${lv}`, tag.doc);
        paragraph(b.runs, { x: M, width: maxW, size, bold: true, elem: el, tagName: `H${lv}`, before: lv <= 2 ? 10 : 6, after: 4 });
        break;
      }
      case 'p': {
        const el = tag.elem(b.quote ? 'BlockQuote' : 'P', tag.doc);
        const x = b.quote ? M + 18 : M;
        paragraph(b.runs, { x, width: maxW - (x - M), size: base, align: b.align, elem: el, tagName: 'P', after: base * 0.55 });
        break;
      }
      case 'pre': {
        const el = tag.elem('Code', tag.doc);
        paragraph([{ text: b.text, mono: true }], { x: M + 8, width: maxW - 16, size: base * 0.88, elem: el, tagName: 'Code', after: base * 0.55 });
        break;
      }
      case 'li': {
        if (!list || list.ordered !== !!b.ordered) list = { ref: tag.elem('L', tag.doc), ordered: !!b.ordered };
        const li = tag.elem('LI', list.ref);
        const depth = b.depth ?? 0;
        const x = M + 16 + depth * 16;
        const label = b.ordered ? `${b.index ?? 1}.` : depth % 2 ? '–' : '•';
        ensure(base * 1.4);
        const lbl = tag.elem('Lbl', li);
        const c = tag.mark(page, lbl, 'Lbl');
        page.drawText(clean(label), { x: x - 12, y: y - base * 1.38 * 0.78, size: base, font: fonts.regular, color: rgb(0.12, 0.13, 0.19) });
        c();
        const body = tag.elem('LBody', li);
        paragraph(b.runs, { x, width: maxW - (x - M), size: base, elem: body, tagName: 'LBody', after: base * 0.25 });
        break;
      }
      case 'img': {
        const img = b.type === 'png' ? await pdf.embedPng(b.data) : await pdf.embedJpg(b.data);
        let w = b.width ?? img.width * 0.75;
        let h = b.height ?? img.height * 0.75;
        const k = Math.min(1, maxW / w, (H - 2 * M) * 0.9 / h);
        w *= k;
        h *= k;
        ensure(h + 8);
        const el = tag.elem('Figure', tag.doc, b.alt ? { Alt: PDFHexString.fromText(b.alt) } : {});
        if (tag.enabled) tag.elems.get(el)?.set(PDFName.of('A'), pdf.context.obj({ O: 'Layout', BBox: [M, y - h, M + w, y] }));
        const c = tag.mark(page, el, 'Figure');
        page.drawImage(img, { x: M + (maxW - w) / 2, y: y - h, width: w, height: h });
        c();
        y -= h + 10;
        break;
      }
      case 'table': {
        const cols = Math.max(1, ...b.rows.map((r) => r.cells.length));
        const size = Math.max(6.5, Math.min(base, base * (8 / Math.max(cols, 8)) * 1.15));
        // largeurs : proportionnelles au contenu, bornées
        const want = new Array(cols).fill(0);
        for (const r of b.rows)
          r.cells.forEach((c, i) => {
            const txt = c.map((x) => x.text).join('');
            want[i] = Math.max(want[i], Math.min(fonts.regular.widthOfTextAtSize(clean(txt), size) + 10, maxW * 0.6));
          });
        const total = want.reduce((a, v) => a + Math.max(v, 30), 0);
        const widths = want.map((v) => (Math.max(v, 30) / total) * maxW);
        const tableEl = tag.elem('Table', tag.doc);
        y -= 4;
        for (const r of b.rows) {
          const wrapped = widths.map((cw, i) => wrap(r.cells[i] ?? [], cw - 8, size, r.header));
          const rh = Math.max(size * 1.6, ...wrapped.map((ls) => ls.reduce((h, l) => h + lineHeight(l, size), 0) + 6));
          ensure(rh);
          const tr = tag.elem('TR', tableEl);
          let x = M;
          const deco = tag.artifact(page);
          if (r.header) page.drawRectangle({ x: M, y: y - rh, width: maxW, height: rh, color: rgb(0.91, 0.93, 0.98) });
          for (const cw of widths) {
            page.drawRectangle({ x, y: y - rh, width: cw, height: rh, borderColor: rgb(0.78, 0.8, 0.86), borderWidth: 0.5 });
            x += cw;
          }
          deco();
          x = M;
          wrapped.forEach((ls, i) => {
            const cell = tag.elem(r.header ? 'TH' : 'TD', tr);
            const c = tag.mark(page, cell, r.header ? 'TH' : 'TD');
            let cy = y - 3;
            for (const l of ls) {
              const lh = lineHeight(l, size);
              drawLine(l, x + 4, cy - lh * 0.78);
              cy -= lh;
            }
            c();
            x += widths[i];
          });
          y -= rh;
        }
        y -= base * 0.7;
        break;
      }
    }
  }
  tag.finish(o.lang ?? 'fr-FR', title);
  return pdf.save();
}

/** Texte brut ou Markdown simple → blocs. */
export function markdownBlocks(md: string): Block[] {
  const out: Block[] = [];
  const inline = (s: string): Run[] => {
    const runs: Run[] = [];
    const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
    let last = 0;
    for (const m of s.matchAll(re)) {
      if (m.index! > last) runs.push({ text: s.slice(last, m.index) });
      const t = m[0];
      if (t.startsWith('**')) runs.push({ text: t.slice(2, -2), bold: true });
      else if (t.startsWith('`')) runs.push({ text: t.slice(1, -1), mono: true });
      else runs.push({ text: t.slice(1, -1), italic: true });
      last = m.index! + t.length;
    }
    if (last < s.length) runs.push({ text: s.slice(last) });
    return runs;
  };
  const lines = md.replace(/\r/g, '').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: 'p', runs: inline(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      out.push({ kind: 'pre', text: code.join('\n') });
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    const li = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (h) {
      flush();
      out.push({ kind: 'h', level: h[1].length, runs: inline(h[2]) });
    } else if (li) {
      flush();
      const ordered = /\d/.test(li[2]);
      out.push({ kind: 'li', runs: inline(li[3]), ordered, index: ordered ? parseInt(li[2]) : undefined, depth: Math.floor(li[1].length / 2) });
    } else if (/^\s*\|.*\|\s*$/.test(l)) {
      flush();
      const rows: { cells: Run[][]; header?: boolean }[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().slice(1, -1).split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push({ cells: cells.map((c) => inline(c)), header: rows.length === 0 && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '') });
        i++;
      }
      i--;
      out.push({ kind: 'table', rows });
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      flush();
      out.push({ kind: 'hr' });
    } else if (/^>\s?/.test(l)) {
      flush();
      out.push({ kind: 'p', runs: inline(l.replace(/^>\s?/, '')), quote: true });
    } else if (!l.trim()) flush();
    else para.push(l.trim());
  }
  flush();
  return out;
}
