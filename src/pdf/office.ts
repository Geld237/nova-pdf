/**
 * Conversion hors ligne de documents bureautiques en PDF : Word (.docx), Excel (.xlsx),
 * PowerPoint (.pptx), OpenDocument texte (.odt), pages web (.html), Markdown et texte.
 * Tout se passe dans l'appareil : le fichier est décompressé, son XML lu, puis mis en page.
 * La mise en page est simplifiée (pas de reproduction au pixel près de Word) mais garde
 * titres, gras/italique, listes, tableaux et images.
 */
import { unzipSync, strFromU8 } from 'fflate';
import { PDFDocument, PDFFont, StandardFonts, rgb } from 'pdf-lib';
import { markdownBlocks, renderFlow, type Block, type Run } from './flow';

const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const kids = (el: Element | Document, name: string) => Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).localName === name);
const all = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const first = (el: Element | Document, name: string) => all(el, name)[0] as Element | undefined;
const attr = (el: Element | undefined, name: string) => {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === name) return a.value;
  return null;
};
const relId = (el: Element | undefined) => {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === 'id' && (a.namespaceURI ?? '').includes('relationships')) return a.value;
  return attr(el, 'id');
};
const imgType = (path: string, data: Uint8Array): 'png' | 'jpg' | null => {
  if (data[0] === 0x89 && data[1] === 0x50) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpg';
  return /\.png$/i.test(path) ? 'png' : /\.jpe?g$/i.test(path) ? 'jpg' : null;
};
const rels = (files: Record<string, Uint8Array>, relPath: string, baseDir: string) => {
  const map = new Map<string, string>();
  const f = files[relPath];
  if (!f) return map;
  for (const r of all(parse(strFromU8(f)), 'Relationship')) {
    const target = attr(r, 'Target') ?? '';
    const resolved = target.startsWith('/') ? target.slice(1) : normalize(baseDir + target);
    map.set(attr(r, 'Id') ?? '', resolved);
  }
  return map;
};
const normalize = (p: string) => {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
};

// ---------------------------------------------------------------- Word

export async function docxToBlocks(bytes: Uint8Array): Promise<{ blocks: Block[]; title?: string }> {
  const files = unzipSync(bytes);
  const doc = parse(strFromU8(files['word/document.xml']));
  const rel = rels(files, 'word/_rels/document.xml.rels', 'word/');
  // niveaux de titre déclarés dans les styles (« heading 1 », « Titre 1 », « Title »)
  const headingOf = new Map<string, number>();
  if (files['word/styles.xml']) {
    for (const s of all(parse(strFromU8(files['word/styles.xml'])), 'style')) {
      const id = attr(s, 'styleId') ?? '';
      const name = (attr(first(s, 'name'), 'val') ?? '').toLowerCase();
      const m = name.match(/^(?:heading|titre)\s*(\d)$/);
      if (m) headingOf.set(id, +m[1]);
      else if (name === 'title' || name === 'titre') headingOf.set(id, 1);
      const ol = attr(first(s, 'outlineLvl'), 'val');
      if (ol !== null && !headingOf.has(id) && +ol < 6) headingOf.set(id, +ol + 1);
    }
  }
  // listes déclarées par le style (« List Bullet », « Liste à puces », « List Number »…)
  const styleList = new Map<string, { numId: string; ordered?: boolean }>();
  if (files['word/styles.xml']) {
    for (const s of all(parse(strFromU8(files['word/styles.xml'])), 'style')) {
      const id = attr(s, 'styleId') ?? '';
      const name = (attr(first(s, 'name'), 'val') ?? '').toLowerCase();
      const numId = attr(first(s, 'numId'), 'val');
      if (numId) styleList.set(id, { numId });
      else if (/list (bullet|number)|liste (à puces|numéro)/.test(name)) styleList.set(id, { numId: `style:${id}`, ordered: /number|numéro/.test(name) });
    }
  }
  // listes numérotées ou à puces
  const bulletOf = new Map<string, boolean>();
  if (files['word/numbering.xml']) {
    const num = parse(strFromU8(files['word/numbering.xml']));
    const abs = new Map<string, boolean>();
    for (const a of all(num, 'abstractNum')) abs.set(attr(a, 'abstractNumId') ?? '', attr(first(a, 'numFmt'), 'val') === 'bullet');
    for (const n of all(num, 'num')) bulletOf.set(attr(n, 'numId') ?? '', abs.get(attr(first(n, 'abstractNumId'), 'val') ?? '') ?? true);
  }
  const counters = new Map<string, number>();
  const blocks: Block[] = [];
  let title: string | undefined;

  const runsOf = (p: Element, images: Block[]): Run[] => {
    const out: Run[] = [];
    const walk = (el: Element) => {
      for (const c of Array.from(el.childNodes) as Element[]) {
        if (c.nodeType !== 1) continue;
        if (c.localName === 'r') {
          const rPr = kids(c, 'rPr')[0];
          const on = (name: string) => {
            const e = rPr && kids(rPr, name)[0];
            return !!e && !['0', 'false'].includes(attr(e, 'val') ?? '');
          };
          const sz = attr(rPr && kids(rPr, 'sz')[0], 'val');
          const col = attr(rPr && kids(rPr, 'color')[0], 'val');
          const style = {
            bold: on('b'),
            italic: on('i'),
            size: sz ? +sz / 2 : undefined,
            color: col && /^[0-9a-f]{6}$/i.test(col) ? ([parseInt(col.slice(0, 2), 16) / 255, parseInt(col.slice(2, 4), 16) / 255, parseInt(col.slice(4, 6), 16) / 255] as [number, number, number]) : undefined,
          };
          for (const t of Array.from(c.childNodes) as Element[]) {
            if (t.nodeType !== 1) continue;
            if (t.localName === 't') out.push({ text: t.textContent ?? '', ...style });
            else if (t.localName === 'tab') out.push({ text: '    ', ...style });
            else if (t.localName === 'br' && attr(t, 'type') !== 'page') out.push({ text: '\n', ...style });
            else if (t.localName === 'drawing' || t.localName === 'pict') {
              const blip = first(t, 'blip') ?? first(t, 'imagedata');
              const id = attr(blip, 'embed') ?? attr(blip, 'id');
              const path = id ? rel.get(id) : undefined;
              const data = path ? files[path] : undefined;
              const ext = first(t, 'extent');
              const descr = attr(first(t, 'docPr'), 'descr') ?? attr(first(t, 'docPr'), 'title') ?? undefined;
              const type = data && path ? imgType(path, data) : null;
              if (data && type)
                images.push({ kind: 'img', data, type, alt: descr || undefined, width: ext ? +(attr(ext, 'cx') ?? 0) / 12700 : undefined, height: ext ? +(attr(ext, 'cy') ?? 0) / 12700 : undefined });
            }
          }
        } else if (c.localName === 'hyperlink' || c.localName === 'ins' || c.localName === 'smartTag' || c.localName === 'sdt' || c.localName === 'sdtContent' || c.localName === 'fldSimple') walk(c);
      }
    };
    walk(p);
    return out;
  };

  const paragraph = (p: Element) => {
    const pPr = kids(p, 'pPr')[0];
    const styleId = attr(pPr && kids(pPr, 'pStyle')[0], 'val') ?? '';
    const numPr = pPr && kids(pPr, 'numPr')[0];
    const jc = attr(pPr && kids(pPr, 'jc')[0], 'val');
    const images: Block[] = [];
    if (all(p, 'br').some((b) => attr(b, 'type') === 'page') || (pPr && kids(pPr, 'pageBreakBefore').length)) blocks.push({ kind: 'pagebreak' });
    const runs = runsOf(p, images);
    const text = runs.map((r) => r.text).join('').trim();
    const level = headingOf.get(styleId);
    if (text) {
      if (level) {
        blocks.push({ kind: 'h', level, runs: runs.map((r) => ({ ...r, size: undefined })) });
        if (!title) title = text;
      } else if (numPr || styleList.has(styleId)) {
        const sl = styleList.get(styleId);
        const numId = (numPr && attr(kids(numPr, 'numId')[0], 'val')) || sl?.numId || '';
        const depth = +((numPr && attr(kids(numPr, 'ilvl')[0], 'val')) ?? 0);
        const ordered = sl?.ordered ?? bulletOf.get(numId) === false;
        const key = `${numId}:${depth}`;
        const n = (counters.get(key) ?? 0) + 1;
        counters.set(key, n);
        blocks.push({ kind: 'li', runs, ordered, index: n, depth });
      } else blocks.push({ kind: 'p', runs, align: jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left' });
    }
    blocks.push(...images);
  };

  const table = (tbl: Element): Block => {
    const rows = kids(tbl, 'tr').map((tr, i) => ({
      header: i === 0 && !!first(tr, 'tblHeader'),
      cells: kids(tr, 'tc').map((tc) => {
        const runs: Run[] = [];
        kids(tc, 'p').forEach((p, j) => {
          if (j) runs.push({ text: '\n' });
          runs.push(...runsOf(p, []));
        });
        return runs;
      }),
    }));
    if (rows.length && !rows.some((r) => r.header) && rows[0].cells.every((c) => c.every((r) => r.bold || !r.text.trim()))) rows[0].header = true;
    return { kind: 'table', rows };
  };

  const body = first(doc, 'body');
  if (body)
    for (const el of Array.from(body.childNodes) as Element[]) {
      if (el.nodeType !== 1) continue;
      if (el.localName === 'p') paragraph(el);
      else if (el.localName === 'tbl') blocks.push(table(el));
      else if (el.localName === 'sdt') for (const p of all(el, 'p')) paragraph(p);
    }
  return { blocks, title };
}

// ---------------------------------------------------------------- OpenDocument texte

export function odtToBlocks(bytes: Uint8Array): { blocks: Block[]; title?: string } {
  const files = unzipSync(bytes);
  const doc = parse(strFromU8(files['content.xml']));
  const blocks: Block[] = [];
  let title: string | undefined;
  const text = (el: Element): Run[] => {
    const out: Run[] = [];
    const walk = (n: Node) => {
      for (const c of Array.from(n.childNodes)) {
        if (c.nodeType === 3) out.push({ text: c.textContent ?? '' });
        else if (c.nodeType === 1) {
          const e = c as Element;
          if (e.localName === 'tab') out.push({ text: '    ' });
          else if (e.localName === 'line-break') out.push({ text: '\n' });
          else if (e.localName === 's') out.push({ text: ' '.repeat(+(attr(e, 'c') ?? 1)) });
          else walk(e);
        }
      }
    };
    walk(el);
    return out;
  };
  const visit = (el: Element, listDepth = -1, ordered = false) => {
    for (const c of Array.from(el.childNodes) as Element[]) {
      if (c.nodeType !== 1) continue;
      if (c.localName === 'h') {
        const runs = text(c);
        const t = runs.map((r) => r.text).join('').trim();
        if (t) blocks.push({ kind: 'h', level: +(attr(c, 'outline-level') ?? 1), runs });
        if (!title && t) title = t;
      } else if (c.localName === 'p') {
        const runs = text(c);
        if (runs.map((r) => r.text).join('').trim()) blocks.push(listDepth >= 0 ? { kind: 'li', runs, depth: listDepth, ordered } : { kind: 'p', runs });
      } else if (c.localName === 'list') visit(c, listDepth + 1, /numbered|Numbering/i.test(attr(c, 'style-name') ?? ''));
      else if (c.localName === 'list-item' || c.localName === 'section') visit(c, listDepth, ordered);
      else if (c.localName === 'table')
        blocks.push({ kind: 'table', rows: all(c, 'table-row').map((tr, i) => ({ header: i === 0, cells: all(tr, 'table-cell').map((tc) => text(tc)) })) });
    }
  };
  const officeText = first(doc, 'text');
  if (officeText) visit(officeText);
  return { blocks, title };
}

// ---------------------------------------------------------------- Excel

const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export function xlsxToBlocks(bytes: Uint8Array): { blocks: Block[]; wide: boolean } {
  const files = unzipSync(bytes);
  const wb = parse(strFromU8(files['xl/workbook.xml']));
  const rel = rels(files, 'xl/_rels/workbook.xml.rels', 'xl/');
  const shared: string[] = files['xl/sharedStrings.xml'] ? all(parse(strFromU8(files['xl/sharedStrings.xml'])), 'si').map((si) => all(si, 't').map((t) => t.textContent ?? '').join('')) : [];
  const blocks: Block[] = [];
  let wide = false;
  all(wb, 'sheet').forEach((sh, si) => {
    const name = attr(sh, 'name') ?? `Feuille ${si + 1}`;
    const path = rel.get(relId(sh) ?? '');
    if (!path || !files[path]) return;
    const xml = parse(strFromU8(files[path]));
    const grid: string[][] = [];
    for (const row of all(xml, 'row')) {
      const r = +(attr(row, 'r') ?? grid.length + 1) - 1;
      for (const c of kids(row, 'c')) {
        const ref = attr(c, 'r') ?? '';
        const ci = ref ? colIndex(ref) : (grid[r]?.length ?? 0);
        const t = attr(c, 't');
        const v = kids(c, 'v')[0]?.textContent ?? '';
        let val = '';
        if (t === 's') val = shared[+v] ?? '';
        else if (t === 'inlineStr') val = all(c, 't').map((x) => x.textContent ?? '').join('');
        else if (t === 'b') val = v === '1' ? 'VRAI' : 'FAUX';
        else if (v !== '') val = /^-?\d+(\.\d+)?(E-?\d+)?$/i.test(v) ? Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 6 }) : v;
        (grid[r] ??= [])[ci] = val;
      }
    }
    const rows = grid.filter((r) => r && r.some((v) => v?.trim()));
    if (!rows.length) return;
    const cols = Math.max(...rows.map((r) => r.length));
    if (cols > 6) wide = true;
    if (si > 0) blocks.push({ kind: 'pagebreak' });
    blocks.push({ kind: 'h', level: 2, runs: [{ text: name }] });
    blocks.push({ kind: 'table', rows: rows.map((r, i) => ({ header: i === 0, cells: Array.from({ length: cols }, (_, k) => [{ text: r[k] ?? '' }]) })) });
  });
  return { blocks, wide };
}

// ---------------------------------------------------------------- PowerPoint

const EMU = 12700;

export async function pptxToPdf(bytes: Uint8Array, title: string): Promise<Uint8Array> {
  const files = unzipSync(bytes);
  const pres = parse(strFromU8(files['ppt/presentation.xml']));
  const sz = first(pres, 'sldSz');
  const W = +(attr(sz, 'cx') ?? 12192000) / EMU;
  const H = +(attr(sz, 'cy') ?? 6858000) / EMU;
  const rel = rels(files, 'ppt/_rels/presentation.xml.rels', 'ppt/');
  const slides = all(pres, 'sldId').map((s) => rel.get(relId(s) ?? '')).filter((p): p is string => !!p && !!files[p]);
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('Nova PDF');
  let regular: PDFFont, bold: PDFFont;
  try {
    const [{ default: fontkit }, { bundledBytes }] = await Promise.all([import('@pdf-lib/fontkit'), import('../bundledFonts')]);
    pdf.registerFontkit(fontkit);
    const [r, b] = await Promise.all([bundledBytes('f:open-sans', false, false), bundledBytes('f:open-sans', true, false)]);
    if (!r || !b) throw new Error();
    regular = await pdf.embedFont(r, { subset: true });
    bold = await pdf.embedFont(b, { subset: true });
  } catch {
    regular = await pdf.embedFont(StandardFonts.Helvetica);
    bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  }
  const charset = (() => {
    try {
      return new Set(regular.getCharacterSet());
    } catch {
      return null;
    }
  })();
  const clean = (s: string) => [...s].map((ch) => (charset ? (charset.has(ch.codePointAt(0)!) ? ch : '?') : ch.codePointAt(0)! > 255 ? '?' : ch)).join('');

  for (const sp of slides) {
    const xml = parse(strFromU8(files[sp]));
    const dir = sp.slice(0, sp.lastIndexOf('/') + 1);
    const srel = rels(files, `${dir}_rels/${sp.slice(dir.length)}.rels`, dir);
    // positions héritées : zones réservées (titre, sous-titre, corps) de la disposition puis du masque
    const inherited = new Map<string, { x: number; y: number; w: number; h: number }>();
    const collect = (path: string | undefined, depth: number) => {
      if (!path || !files[path] || depth > 2) return;
      const d = path.slice(0, path.lastIndexOf('/') + 1);
      const r2 = rels(files, `${d}_rels/${path.slice(d.length)}.rels`, d);
      const lx = parse(strFromU8(files[path]));
      for (const sh of all(lx, 'sp')) {
        const ph = first(sh, 'ph');
        const o2 = first(sh, 'off');
        const e2 = first(sh, 'ext');
        if (!ph || !o2 || !e2) continue;
        const box = { x: +(attr(o2, 'x') ?? 0) / EMU, y: +(attr(o2, 'y') ?? 0) / EMU, w: +(attr(e2, 'cx') ?? 0) / EMU, h: +(attr(e2, 'cy') ?? 0) / EMU };
        const type = attr(ph, 'type') ?? 'body';
        const idx = attr(ph, 'idx');
        if (idx && !inherited.has(`idx:${idx}`)) inherited.set(`idx:${idx}`, box);
        if (!inherited.has(`type:${type}`)) inherited.set(`type:${type}`, box);
      }
      collect([...r2.values()].find((t) => /slide(Layout|Master)s\//.test(t) && t !== path), depth + 1);
    };
    collect([...srel.values()].find((t) => /slideLayouts\//.test(t)), 0);
    const page = pdf.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 1, 1) });
    let flowY = H - 40; // pour les zones sans position (héritées du masque)
    const shapes = [...all(xml, 'sp'), ...all(xml, 'pic')].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    for (const s of shapes) {
      const phEl = first(s, 'ph');
      const phType = attr(phEl, 'type') ?? (phEl ? 'body' : '');
      const inh = phEl ? (inherited.get(`idx:${attr(phEl, 'idx')}`) ?? inherited.get(`type:${phType}`) ?? (phType === 'ctrTitle' ? inherited.get('type:title') : phType === 'subTitle' ? inherited.get('type:body') : undefined)) : undefined;
      const off0 = first(s, 'off');
      const ext0 = first(s, 'ext');
      const off = off0 ?? (inh ? ({ attributes: [] } as unknown as Element) : undefined);
      let x = off0 ? +(attr(off0, 'x') ?? 0) / EMU : (inh?.x ?? 40);
      let w = ext0 ? +(attr(ext0, 'cx') ?? 0) / EMU : (inh?.w ?? W - 80);
      let top = off0 ? +(attr(off0, 'y') ?? 0) / EMU : (inh?.y ?? H - flowY);
      const h = ext0 ? +(attr(ext0, 'cy') ?? 0) / EMU : (inh?.h ?? 0);
      if (s.localName === 'pic') {
        const id = attr(first(s, 'blip'), 'embed');
        const path = id ? srel.get(id) : undefined;
        const data = path ? files[path] : undefined;
        const type = data && path ? imgType(path, data) : null;
        if (data && type) {
          try {
            const img = type === 'png' ? await pdf.embedPng(data) : await pdf.embedJpg(data);
            const ww = w || img.width * 0.75;
            const hh = h || img.height * 0.75;
            page.drawImage(img, { x, y: H - top - hh, width: ww, height: hh });
          } catch {
            /* image illisible : ignorée */
          }
        }
        continue;
      }
      const isTitle = phType === 'title' || phType === 'ctrTitle';
      const centered = phType === 'ctrTitle' || phType === 'subTitle';
      const paras = all(s, 'p').filter((p) => p.namespaceURI?.includes('drawingml'));
      if (!paras.length) continue;
      if (!off) {
        x = 40;
        w = W - 80;
        top = isTitle ? 30 : Math.max(H - flowY, 110);
      }
      if (centered && h) top += Math.max(0, h / 2 - 30);
      let cy = H - top - 6;
      for (const p of paras) {
        const rs = all(p, 'r');
        const txt = clean(rs.map((r) => first(r, 't')?.textContent ?? '').join(''));
        if (!txt.trim()) {
          cy -= 8;
          continue;
        }
        const rPr = first(p, 'rPr') ?? first(p, 'defRPr');
        const size = attr(rPr, 'sz') ? +attr(rPr, 'sz')! / 100 : isTitle ? 30 : 18;
        const isBold = isTitle || attr(rPr, 'b') === '1';
        const font = isBold ? bold : regular;
        const bullet = !isTitle && !centered && !first(p, 'buNone') && (!!first(p, 'buChar') || !!first(p, 'buAutoNum') || !!attr(first(p, 'pPr'), 'lvl') || phType === 'body' || (!off && !phType));
        const lvl = +(attr(first(p, 'pPr'), 'lvl') ?? 0);
        const indent = bullet ? 18 + lvl * 20 : 0;
        const words = txt.split(/(?<= )/);
        let line = '';
        const lines: string[] = [];
        for (const wd of words) {
          if (font.widthOfTextAtSize(line + wd, size) > w - indent - 8 && line) {
            lines.push(line);
            line = wd.trimStart();
          } else line += wd;
        }
        lines.push(line);
        lines.forEach((l, i) => {
          cy -= size * 1.2;
          if (cy < 6) return;
          if (bullet && i === 0) page.drawText(clean('•'), { x: x + 4 + lvl * 20, y: cy, size, font: regular, color: rgb(0.2, 0.2, 0.25) });
          const lw = font.widthOfTextAtSize(l.trimEnd(), size);
          page.drawText(l.trimEnd(), { x: centered ? x + (w - lw) / 2 : x + indent + 4, y: cy, size, font, color: rgb(0.1, 0.1, 0.14) });
        });
        cy -= size * 0.35;
      }
      if (!off) flowY = cy - 10;
    }
  }
  if (!slides.length) pdf.addPage([W, H]);
  return pdf.save();
}

// ---------------------------------------------------------------- HTML

export function htmlToBlocks(html: string): { blocks: Block[]; title?: string } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,nav,footer,header,iframe,svg,form,button').forEach((e) => e.remove());
  const blocks: Block[] = [];
  const runsOf = (el: Node, style: Omit<Run, 'text'> = {}): Run[] => {
    const out: Run[] = [];
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) {
        const t = (c.textContent ?? '').replace(/\s+/g, ' ');
        if (t) out.push({ text: t, ...style });
      } else if (c.nodeType === 1) {
        const e = c as HTMLElement;
        const tag = e.tagName.toLowerCase();
        if (tag === 'br') out.push({ text: '\n', ...style });
        else if (tag === 'b' || tag === 'strong') out.push(...runsOf(e, { ...style, bold: true }));
        else if (tag === 'i' || tag === 'em') out.push(...runsOf(e, { ...style, italic: true }));
        else if (tag === 'code') out.push(...runsOf(e, { ...style, mono: true }));
        else if (!/^(ul|ol|table|h[1-6]|p|div|pre|blockquote|img|figure)$/.test(tag)) out.push(...runsOf(e, style));
      }
    }
    return out;
  };
  const trim = (r: Run[]) => {
    if (r.length) {
      r[0] = { ...r[0], text: r[0].text.replace(/^\s+/, '') };
      r[r.length - 1] = { ...r[r.length - 1], text: r[r.length - 1].text.replace(/\s+$/, '') };
    }
    return r.filter((x) => x.text);
  };
  const imgFrom = (img: HTMLImageElement): Block | null => {
    const src = img.getAttribute('src') ?? '';
    const m = src.match(/^data:image\/(png|jpe?g);base64,(.*)$/i);
    if (!m) return null;
    const bin = atob(m[2]);
    const data = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return { kind: 'img', data, type: /png/i.test(m[1]) ? 'png' : 'jpg', alt: img.alt || undefined };
  };
  const visit = (el: Element, depth = 0) => {
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) {
        const t = (c.textContent ?? '').trim();
        if (t) blocks.push({ kind: 'p', runs: [{ text: t }] });
        continue;
      }
      if (c.nodeType !== 1) continue;
      const e = c as HTMLElement;
      const tag = e.tagName.toLowerCase();
      const h = tag.match(/^h([1-6])$/);
      if (h) {
        const r = trim(runsOf(e));
        if (r.length) blocks.push({ kind: 'h', level: +h[1], runs: r });
      } else if (tag === 'p' || tag === 'blockquote' || tag === 'figcaption' || tag === 'dt' || tag === 'dd') {
        e.querySelectorAll('img').forEach((i) => {
          const b = imgFrom(i);
          if (b) blocks.push(b);
        });
        const r = trim(runsOf(e));
        if (r.length) blocks.push({ kind: 'p', runs: r, quote: tag === 'blockquote' });
      } else if (tag === 'ul' || tag === 'ol') {
        let n = 0;
        for (const li of Array.from(e.children).filter((x) => x.tagName === 'LI')) {
          const r = trim(runsOf(li));
          if (r.length) blocks.push({ kind: 'li', runs: r, ordered: tag === 'ol', index: ++n, depth });
          li.querySelectorAll(':scope > ul, :scope > ol').forEach((sub) => visit({ childNodes: [sub] } as unknown as Element, depth + 1));
        }
      } else if (tag === 'pre') blocks.push({ kind: 'pre', text: e.textContent ?? '' });
      else if (tag === 'hr') blocks.push({ kind: 'hr' });
      else if (tag === 'img') {
        const b = imgFrom(e as HTMLImageElement);
        if (b) blocks.push(b);
      } else if (tag === 'table') {
        const rows = Array.from(e.querySelectorAll('tr')).map((tr) => ({
          header: !!tr.querySelector('th') && !tr.querySelector('td'),
          cells: Array.from(tr.children).map((td) => trim(runsOf(td))),
        }));
        if (rows.length) blocks.push({ kind: 'table', rows });
      } else visit(e, depth);
    }
  };
  visit(doc.body);
  return { blocks, title: doc.title || undefined };
}

// ---------------------------------------------------------------- point d'entrée

export const OFFICE_ACCEPT = '.docx,.xlsx,.pptx,.odt,.html,.htm,.md,.markdown,.txt';

/** Convertit un fichier (Word, Excel, PowerPoint, OpenDocument, HTML, Markdown, texte) en PDF. */
export async function fileToPdf(name: string, bytes: Uint8Array): Promise<Uint8Array> {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const base = name.replace(/\.[^.]+$/, '');
  switch (ext) {
    case 'docx': {
      const { blocks, title } = await docxToBlocks(bytes);
      return renderFlow(blocks, { title: title ?? base, tagged: true });
    }
    case 'odt': {
      const { blocks, title } = odtToBlocks(bytes);
      return renderFlow(blocks, { title: title ?? base, tagged: true });
    }
    case 'xlsx': {
      const { blocks, wide } = xlsxToBlocks(bytes);
      return renderFlow(blocks, { title: base, landscape: wide, margin: 36, tagged: true });
    }
    case 'pptx':
      return pptxToPdf(bytes, base);
    case 'html':
    case 'htm': {
      const { blocks, title } = htmlToBlocks(new TextDecoder().decode(bytes));
      return renderFlow(blocks, { title: title ?? base, tagged: true });
    }
    case 'md':
    case 'markdown':
    case 'txt':
      return renderFlow(ext === 'txt' ? markdownBlocks(new TextDecoder().decode(bytes).replace(/^(#|\s*[-*+]\s|\s*\d+[.)]\s)/gm, ' $1')) : markdownBlocks(new TextDecoder().decode(bytes)), { title: base, tagged: true });
    default:
      throw new Error(`format non pris en charge (.${ext}) : Word, Excel, PowerPoint, OpenDocument, HTML, Markdown ou texte`);
  }
}

/** Télécharge une page web et la convertit en PDF (dans l'application de bureau, toutes les adresses ; dans le navigateur, seulement les sites qui l'autorisent). */
export async function urlToPdf(url: string): Promise<{ bytes: Uint8Array; name: string }> {
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  let html: string;
  const { isTauri } = await import('../platform');
  try {
    if (isTauri) {
      const { fetch: tf } = await import('@tauri-apps/plugin-http');
      html = await (await tf(url)).text();
    } else html = await (await fetch(url)).text();
  } catch {
    throw new Error("cette page n'a pas pu être téléchargée. Dans le navigateur, beaucoup de sites interdisent cette lecture : enregistrez la page (Ctrl+S, « page web, HTML ») puis convertissez le fichier .html, ou utilisez l'application de bureau.");
  }
  const { blocks, title } = htmlToBlocks(html);
  if (!blocks.length) throw new Error('aucun texte lisible sur cette page');
  const host = new URL(url).hostname;
  blocks.unshift({ kind: 'p', runs: [{ text: `Source : ${url} — ${new Date().toLocaleDateString('fr-FR')}`, italic: true, size: 8.5, color: [0.4, 0.42, 0.5] }] });
  return { bytes: await renderFlow(blocks, { title: title ?? host, tagged: true }), name: `${(title ?? host).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60).trim()}.pdf` };
}
