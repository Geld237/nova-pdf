/**
 * PDF → LaTeX : un projet prêt pour Overleaf ou TeXstudio (main.tex, references.bib, figures/).
 * Structure relue (titre, auteurs, résumé, sections numérotées, listes, tableaux, figures),
 * bibliographie extraite et vérifiée, appels de citation transformés en \cite, \citep et \citet.
 */
import { zipSync, strToU8 } from 'fflate';
import type { PDFDocumentProxy } from './engine';
import type { PageText } from '../types';
import { analyzeForAccessibility, blocksFrom } from './accessible';
import type { Block, Run } from './flow';
import { checkReferences, extractReferencesFromPdf, isAfterBib, isBibHeading, refKey, toBibTeX, type RefCheck, type RefEntry } from '../refs';

export const texEscape = (s: string) =>
  s
    .replace(/\\/g, '\u0000')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/\u0000/g, '\\textbackslash{}')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/…/g, '\\ldots{}')
    .replace(/\u00a0/g, '~')
    .replace(/[\u0000-\u0008\u000b-\u001f\uE000-\uF8FF]/g, '');

const text = (runs: Run[]) => runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim();

export interface LatexResult {
  zip: Uint8Array;
  tex: string;
  bib: string;
  refs: RefEntry[];
  check: RefCheck;
  figures: number;
  citations: number;
}

/** Remplace les appels de citation du texte par des commandes natbib. */
function citations(s: string, refs: RefEntry[], numbered: boolean): { s: string; n: number } {
  let n = 0;
  if (!refs.length) return { s, n };
  if (numbered) {
    const byNum = new Map(refs.map((e, i) => [e.n ?? i + 1, refKey(e, i)]));
    s = s.replace(/\[(\d{1,4}(?:\s*[-–,]\s*\d{1,4})*)\]/g, (m, inner: string) => {
      const keys: string[] = [];
      for (const part of inner.split(/\s*,\s*/)) {
        const [a, b] = part.split(/\s*[-–]\s*/).map(Number);
        for (let k = a; k <= (b || a) && k - a < 50; k++) if (byNum.has(k)) keys.push(byNum.get(k)!);
      }
      if (!keys.length) return m;
      n += keys.length;
      return `\\cite{${keys.join(',')}}`;
    });
    return { s, n };
  }
  // auteur-année : index (nom du premier auteur, année) → clé
  const norm = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`]/g, "'").toLowerCase();
  const index = new Map<string, string[]>();
  refs.forEach((e, i) => {
    const fam = (e.authors[0] ?? '').split(',')[0].trim().split(/\s+/).pop();
    if (!fam || !e.year) return;
    const k = `${norm(fam)}|${e.year}`;
    index.set(k, [...(index.get(k) ?? []), refKey(e, i)]);
  });
  const find = (name: string, year: string, letter = '') => {
    const keys = index.get(`${norm(name)}|${year}`);
    if (!keys) return null;
    // 2020a, 2020b : dans l'ordre de la bibliographie
    return keys[letter ? Math.min(keys.length - 1, letter.charCodeAt(0) - 97) : 0];
  };
  const NAME = "[A-ZÀ-ÖØ-Þ][\\p{L}'’-]+(?:\\s(?:van|von|de|der|du|da|la|le)\\s[A-Z][\\p{L}'’-]+)?";
  const ONE = `(${NAME})(?:\\s(?:et\\sal\\.?|and|&|et)\\s?(?:${NAME})?)?,?\\s((?:1[6-9]|20)\\d{2})([a-z]?)`;
  // (Smith, 2020; Lee and Kim 2019a)
  s = s.replace(new RegExp(`\\(((?:(?:see|e\\.g\\.,?|cf\\.|voir)\\s)?${ONE}(?:\\s?[;,]\\s?${ONE})*)\\)`, 'gu'), (m, inner: string) => {
    const keys: string[] = [];
    for (const one of inner.matchAll(new RegExp(ONE, 'gu'))) {
      const k = find(one[1], one[2], one[3]);
      if (k) keys.push(k);
    }
    if (!keys.length) return m;
    n += keys.length;
    const pre = inner.match(/^(see|e\.g\.,?|cf\.|voir)\s/)?.[1];
    return pre ? `\\citep[${pre}][]{${keys.join(',')}}` : `\\citep{${keys.join(',')}}`;
  });
  // Smith (2020), Smith et al. (2020)
  s = s.replace(new RegExp(`(${NAME})((?:\\s(?:et\\sal\\.?|and\\s${NAME}|&\\s${NAME}|et\\s${NAME}))?)\\s\\(((?:1[6-9]|20)\\d{2})([a-z]?)\\)`, 'gu'), (m, name: string, _rest: string, year: string, letter: string) => {
    const k = find(name, year, letter);
    if (!k) return m;
    n++;
    return `\\citet{${k}}`;
  });
  return { s, n };
}

export async function pdfToLatex(pdf: PDFDocumentProxy, title: string, texts: PageText[] | null, onProgress?: (msg: string) => void): Promise<LatexResult> {
  onProgress?.('Lecture de la structure…');
  const analysis = await analyzeForAccessibility(pdf, (i, n) => onProgress?.(`Lecture de la structure… page ${Math.min(i + 1, n)}/${n}`));
  const blocks = blocksFrom(analysis, {});
  onProgress?.('Bibliographie…');
  const refs = await extractReferencesFromPdf(pdf, texts);
  const check = checkReferences(refs, texts);
  const numbered = check.numbered;
  const bib = toBibTeX(refs);

  // la bibliographie elle-même est remplacée par \bibliography ; ce qui la suit (annexes) est gardé
  const firstRefWords = refs[0]?.raw.slice(0, 40).replace(/\s+/g, ' ').trim();
  let inBib = false;
  let bibPlaced = false;
  const body: Block[] = [];
  for (const b of blocks) {
    const t = b.kind === 'h' || b.kind === 'p' || b.kind === 'li' ? text(b.runs) : '';
    if ((b.kind === 'h' || b.kind === 'p') && isBibHeading(t) && refs.length) {
      inBib = true;
      if (!bibPlaced) body.push({ kind: 'pagebreak' }); // marqueur de la bibliographie
      bibPlaced = true;
      continue;
    }
    if (inBib) {
      if ((b.kind === 'h' || b.kind === 'p') && isAfterBib(t)) inBib = false;
      else continue;
    }
    body.push(b);
  }
  // pas de titre « Références » repéré mais des références trouvées : on coupe à la première entrée
  if (!bibPlaced && refs.length && firstRefWords) {
    const k = body.findIndex((b) => (b.kind === 'p' || b.kind === 'li') && text(b.runs).replace(/\s+/g, ' ').includes(firstRefWords.slice(0, 30)));
    if (k >= 0) {
      let e = k;
      while (e < body.length && !(body[e].kind === 'h' && isAfterBib(text((body[e] as { runs: Run[] }).runs)))) e++;
      body.splice(k, e - k, { kind: 'pagebreak' });
      bibPlaced = true;
    }
  }

  // langue
  const sample = blocks
    .slice(0, 60)
    .map((b) => (b.kind === 'p' ? text(b.runs) : ''))
    .join(' ')
    .toLowerCase();
  const fr = (sample.match(/\b(le|la|les|des|est|une|dans|pour|que|qui|sur|avec)\b/g) ?? []).length;
  const en = (sample.match(/\b(the|of|and|is|in|for|that|with|on|are)\b/g) ?? []).length;
  const french = fr > en;

  // titre, auteurs, résumé
  let docTitle = title;
  let authors: string[] = [];
  let i0 = 0;
  const h1 = body.findIndex((b) => b.kind === 'h');
  if (h1 >= 0 && h1 < 4) {
    docTitle = text((body[h1] as { runs: Run[] }).runs);
    i0 = h1 + 1;
    const a: string[] = [];
    while (i0 < body.length && body[i0].kind === 'p' && a.length < 6) {
      const t = text((body[i0] as { runs: Run[] }).runs);
      if (t.length > 160 || /[.!?]$/.test(t) || /^(abstract|résumé|summary)\b/i.test(t)) break;
      a.push(t);
      i0++;
    }
    authors = a;
  }

  const files: Record<string, Uint8Array> = {};
  let fig = 0;
  let cites = 0;
  const out: string[] = [];
  let list: 'itemize' | 'enumerate' | null = null;
  const closeList = () => {
    if (list) out.push(`\\end{${list}}`, '');
    list = null;
  };
  let inAbstract = false;
  const para = (raw: string) => {
    const esc = texEscape(raw);
    const c = citations(esc, refs, numbered);
    cites += c.n;
    return c.s;
  };
  for (let i = i0; i < body.length; i++) {
    const b = body[i];
    if (b.kind !== 'li') closeList();
    if (b.kind === 'pagebreak') {
      if (inAbstract) out.push('\\end{abstract}', '');
      inAbstract = false;
      out.push(numbered ? '\\bibliographystyle{unsrtnat}' : '\\bibliographystyle{plainnat}', '\\bibliography{references}', '');
      continue;
    }
    if (b.kind === 'h') {
      const t = text(b.runs);
      if (inAbstract) {
        out.push('\\end{abstract}', '');
        inAbstract = false;
      }
      if (/^(abstract|résumé|summary)\s*:?$/i.test(t)) {
        out.push('\\begin{abstract}');
        inAbstract = true;
        continue;
      }
      if (/^(appendix|appendices|annexes?)\b/i.test(t) && !out.includes('\\appendix')) out.push('\\appendix');
      const m = t.match(/^((?:\d+\.)*\d+|[IVX]+|[A-H])\.?\s+(.+)$/);
      const depth = m ? m[1].split('.').length : b.level <= 1 ? 1 : b.level;
      const cmd = depth <= 1 ? 'section' : depth === 2 ? 'subsection' : 'subsubsection';
      out.push(`\\${cmd}${m ? '' : '*'}{${para(m ? m[2] : t)}}`, '');
      continue;
    }
    if (b.kind === 'p') {
      const t = text(b.runs);
      if (!t) continue;
      const abs = t.match(/^(abstract|résumé|summary)\s*[:.—–-]\s*(.+)$/i);
      if (abs && !inAbstract && out.filter((l) => l.startsWith('\\section')).length === 0) {
        out.push('\\begin{abstract}', para(abs[2]), '\\end{abstract}', '');
        continue;
      }
      out.push(para(t), '');
      continue;
    }
    if (b.kind === 'li') {
      const want = b.ordered ? 'enumerate' : 'itemize';
      if (list !== want) {
        closeList();
        out.push(`\\begin{${want}}`);
        list = want;
      }
      out.push(`  \\item ${para(text(b.runs))}`);
      continue;
    }
    if (b.kind === 'table') {
      const rows = b.rows.map((r) => r.cells.map((c) => para(text(c))));
      const nc = Math.max(...rows.map((r) => r.length));
      out.push('\\begin{table}[htbp]', '  \\centering', `  \\begin{tabular}{${'l'.repeat(nc)}}`, '    \\toprule');
      rows.forEach((r, k) => {
        out.push(`    ${[...r, ...new Array(nc - r.length).fill('')].join(' & ')} \\\\`);
        if (k === 0 && b.rows[0].header) out.push('    \\midrule');
      });
      out.push('    \\bottomrule', '  \\end{tabular}', '\\end{table}', '');
      continue;
    }
    if (b.kind === 'img') {
      fig++;
      const name = `figures/figure-${fig}.png`;
      files[name] = b.data;
      // légende : le paragraphe suivant s'il commence par « Figure »/« Fig. »
      const next = body[i + 1];
      const capT = next?.kind === 'p' ? text(next.runs) : '';
      const cap = /^(figure|fig\.|graphique|graph)\s*\d*[.:—–-]?\s*/i.test(capT) ? capT.replace(/^(figure|fig\.|graphique|graph)\s*\d*[.:—–-]?\s*/i, '') : '';
      if (cap) i++;
      out.push('\\begin{figure}[htbp]', '  \\centering', `  \\includegraphics[width=0.8\\linewidth]{${name}}`, cap ? `  \\caption{${para(cap)}}` : `  % \\caption{}`, `  \\label{fig:${fig}}`, '\\end{figure}', '');
      continue;
    }
    if (b.kind === 'pre') out.push('\\begin{verbatim}', b.text, '\\end{verbatim}', '');
  }
  closeList();
  if (inAbstract) out.push('\\end{abstract}', '');
  if (!bibPlaced && refs.length) out.push(numbered ? '\\bibliographystyle{unsrtnat}' : '\\bibliographystyle{plainnat}', '\\bibliography{references}', '');

  const tex = [
    '% Converti depuis un PDF par Nova PDF. À relire : les formules et la mise en forme fine sont à vérifier.',
    '\\documentclass[11pt,a4paper]{article}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    `\\usepackage[${french ? 'french' : 'english'}]{babel}`,
    '\\usepackage{lmodern}',
    '\\usepackage[margin=2.5cm]{geometry}',
    '\\usepackage{graphicx}',
    '\\usepackage{booktabs}',
    '\\usepackage{amsmath,amssymb}',
    `\\usepackage[${numbered ? 'numbers,sort&compress' : 'authoryear,round'}]{natbib}`,
    '\\usepackage[hidelinks]{hyperref}',
    '',
    `\\title{${texEscape(docTitle)}}`,
    `\\author{${authors.map(texEscape).join(' \\\\ ') || ''}}`,
    '\\date{}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    ...out,
    '\\end{document}',
    '',
  ].join('\n');
  files['main.tex'] = strToU8(tex);
  files['references.bib'] = strToU8(bib);
  const report = [
    `Conversion PDF → LaTeX par Nova PDF`,
    ``,
    `Références : ${check.count}${check.numbered ? ' (numérotées)' : ' (auteur-année)'}`,
    check.missingNumbers.length ? `Numéros absents : ${check.missingNumbers.join(', ')}` : 'Numérotation : continue',
    `Entrées incomplètes : ${check.incomplete.length}${check.incomplete.length ? ' — ' + check.incomplete.map((x) => `n° ${x.i + 1} (${x.why})`).join(' ; ') : ''}`,
    `Passages écartés (pas des références) : ${check.dropped.length}`,
    ...check.dropped.map((d) => `  - ${d}`),
    `Références jamais citées dans le texte : ${check.uncited.length}`,
    `Appels transformés en \\cite : ${cites}`,
    `Figures : ${fig}`,
    ``,
    `Compiler : pdflatex main && bibtex main && pdflatex main && pdflatex main (ou latexmk -pdf main).`,
  ].join('\n');
  files['LISEZ-MOI.txt'] = strToU8(report);
  return { zip: zipSync(files), tex, bib, refs, check, figures: fig, citations: cites };
}
