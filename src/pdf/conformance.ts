/**
 * Pré-vérification PDF/A (archivage) et PDF/UA (accessibilité).
 * Contrôle les règles les plus souvent enfreintes, directement dans l'appareil.
 * Ce n'est pas une certification : pour une preuve formelle, un validateur de référence
 * comme veraPDF reste nécessaire. Mais un « non » ici est un vrai problème à corriger.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, PDFHexString, decodePDFRawStream } from 'pdf-lib';

export interface Check {
  id: string;
  label: string;
  ok: boolean | null; // null : non applicable
  detail?: string;
  fix?: string;
}

export interface ConformanceReport {
  pdfa: { declared: string | null; checks: Check[] };
  pdfua: { declared: boolean; checks: Check[] };
}

const str = (o: unknown) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o == null ? '' : String(o));

export async function checkConformance(bytes: Uint8Array): Promise<ConformanceReport> {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 1024));
  let pdf: PDFDocument;
  let encrypted = false;
  try {
    pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    encrypted = true;
  }
  encrypted ||= pdf.isEncrypted;
  const cat = pdf.catalog;
  const ctx = pdf.context;

  // ---- métadonnées XMP
  let xmp = '';
  const metaRef = cat.get(PDFName.of('Metadata'));
  const meta = metaRef ? ctx.lookup(metaRef) : undefined;
  if (meta instanceof PDFRawStream) xmp = new TextDecoder().decode(decodePDFRawStream(meta).decode());
  else if (meta instanceof PDFStream) xmp = new TextDecoder().decode((meta as unknown as { contents: Uint8Array }).contents ?? new Uint8Array());
  const part = xmp.match(/pdfaid:part[>="']+\s*(\d)/)?.[1] ?? null;
  const conf = xmp.match(/pdfaid:conformance[>="']+\s*([ABU])/i)?.[1] ?? '';
  const declaredA = part ? `PDF/A-${part}${conf.toLowerCase()}` : null;
  const declaredUA = /pdfuaid:part/.test(xmp);

  // ---- parcours des objets
  let unembedded = new Set<string>();
  let js = false;
  let transparency = false;
  let embeddedFiles = 0;
  let images = 0;
  let annotsNoPrint = 0;
  let links = 0;
  let linksNoContents = 0;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFDict ? obj : obj instanceof PDFStream ? (obj as PDFStream).dict : null;
    if (!dict) continue;
    const type = str(dict.get(PDFName.of('Type')));
    const subtype = str(dict.get(PDFName.of('Subtype')));
    if (type === '/Font' && !['/Type0', '/Type3'].includes(subtype)) {
      const fd = dict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      const has = fd && (fd.has(PDFName.of('FontFile')) || fd.has(PDFName.of('FontFile2')) || fd.has(PDFName.of('FontFile3')));
      if (!has) unembedded.add(str(dict.get(PDFName.of('BaseFont'))).replace(/^\//, ''));
    }
    if (type === '/Font' && subtype === '/Type0') {
      const desc = dict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.lookupMaybe(0, PDFDict);
      const fd = desc?.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      const has = fd && (fd.has(PDFName.of('FontFile')) || fd.has(PDFName.of('FontFile2')) || fd.has(PDFName.of('FontFile3')));
      if (!has) unembedded.add(str(dict.get(PDFName.of('BaseFont'))).replace(/^\//, ''));
    }
    if (str(dict.get(PDFName.of('S'))) === '/JavaScript' || dict.has(PDFName.of('JS'))) js = true;
    if (type === '/ExtGState') {
      const ca = Number(str(dict.get(PDFName.of('ca'))) || 1);
      const CA = Number(str(dict.get(PDFName.of('CA'))) || 1);
      const smask = str(dict.get(PDFName.of('SMask')));
      if (ca < 1 || CA < 1 || (smask && smask !== '/None')) transparency = true;
    }
    if (type === '/EmbeddedFile') embeddedFiles++;
    if (subtype === '/Image') images++;
    if (type === '/Annot' || dict.has(PDFName.of('Rect'))) {
      if (subtype && !['/Popup', '/Link'].includes(subtype) && dict.has(PDFName.of('Rect'))) {
        const f = Number(str(dict.get(PDFName.of('F'))) || 0);
        if (!(f & 4)) annotsNoPrint++;
      }
      if (subtype === '/Link') {
        links++;
        if (!dict.has(PDFName.of('Contents'))) linksNoContents++;
      }
    }
  }
  unembedded = new Set([...unembedded].filter(Boolean));
  const names = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (names?.has(PDFName.of('JavaScript')) || cat.has(PDFName.of('AA'))) js = true;
  const openAction = cat.lookup(PDFName.of('OpenAction'));
  if (openAction instanceof PDFDict && str(openAction.get(PDFName.of('S'))) === '/JavaScript') js = true;
  const intents = cat.lookupMaybe(PDFName.of('OutputIntents'), PDFArray);
  const hasIntent = !!intents && intents.size() > 0;
  const acro = cat.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const xfa = !!acro?.has(PDFName.of('XFA'));
  const info = ctx.lookup(ctx.trailerInfo.Info) as PDFDict | undefined;
  const infoTitle = info ? str(info.get(PDFName.of('Title'))) : '';
  const hasId = !!ctx.trailerInfo.ID;
  const version = head.match(/%PDF-(\d\.\d)/)?.[1] ?? '?';

  const pdfa: Check[] = [
    { id: 'xmp', label: 'Métadonnées XMP présentes', ok: !!xmp, fix: 'Utilisez « PDF/A (archivage) » pour les créer.' },
    { id: 'declared', label: 'Le fichier se déclare PDF/A', ok: !!part, detail: declaredA ?? 'aucune déclaration pdfaid', fix: 'Convertissez avec l’outil « PDF/A (archivage) ».' },
    { id: 'fonts', label: 'Toutes les polices sont intégrées', ok: unembedded.size === 0, detail: unembedded.size ? [...unembedded].slice(0, 6).join(', ') : undefined, fix: 'Choisissez « PDF/A en images » dans l’outil PDF/A, ou régénérez le PDF avec polices intégrées.' },
    { id: 'encrypt', label: 'Pas de chiffrement', ok: !encrypted, fix: 'Retirez le mot de passe avec « Déverrouiller ».' },
    { id: 'js', label: 'Pas de JavaScript ni d’action automatique', ok: !js, fix: 'La conversion PDF/A les supprime.' },
    { id: 'intent', label: 'Profil de couleur de sortie (OutputIntent)', ok: hasIntent, fix: 'La conversion PDF/A ajoute un profil sRGB.' },
    { id: 'xfa', label: 'Pas de formulaire dynamique XFA', ok: !xfa },
    { id: 'id', label: 'Identifiant de fichier présent', ok: hasId },
    { id: 'annots', label: 'Annotations imprimables', ok: annotsNoPrint === 0, detail: annotsNoPrint ? `${annotsNoPrint} annotation(s) non imprimable(s)` : undefined },
    {
      id: 'transparency',
      label: 'Transparence compatible',
      ok: part === '1' ? !transparency : true,
      detail: part === '1' && transparency ? 'PDF/A-1 interdit la transparence' : transparency ? 'transparence présente (autorisée en PDF/A-2 et 3)' : undefined,
    },
    {
      id: 'attachments',
      label: 'Pièces jointes compatibles',
      ok: embeddedFiles === 0 ? true : part === '3' ? !!cat.get(PDFName.of('AF')) : part === '2' ? null : false,
      detail: embeddedFiles ? `${embeddedFiles} pièce(s) jointe(s) ; ${part === '3' ? 'PDF/A-3 les autorise (déclarées par /AF)' : 'seul PDF/A-3 accepte n’importe quel fichier joint'}` : undefined,
    },
  ];

  // ---- PDF/UA
  const markInfo = cat.lookupMaybe(PDFName.of('MarkInfo'), PDFDict);
  const marked = str(markInfo?.get(PDFName.of('Marked'))) === 'true';
  const structRoot = cat.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  const lang = str(cat.get(PDFName.of('Lang')));
  const vp = cat.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict);
  const displayTitle = str(vp?.get(PDFName.of('DisplayDocTitle'))) === 'true';
  const title = infoTitle || (xmp.match(/<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]*)</)?.[1] ?? '');
  // figures sans texte alternatif, titres
  let figures = 0;
  let figuresNoAlt = 0;
  let headings = 0;
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (depth > 60) return;
    const d = node instanceof PDFRef ? ctx.lookup(node) : node;
    if (node instanceof PDFRef) {
      const k = node.toString();
      if (seen.has(k)) return;
      seen.add(k);
    }
    if (d instanceof PDFArray) {
      for (let i = 0; i < d.size(); i++) walk(d.get(i), depth + 1);
      return;
    }
    if (!(d instanceof PDFDict)) return;
    const s = str(d.get(PDFName.of('S')));
    if (s === '/Figure') {
      figures++;
      if (!d.has(PDFName.of('Alt')) && !d.has(PDFName.of('ActualText'))) figuresNoAlt++;
    }
    if (/^\/H\d?$/.test(s)) headings++;
    walk(d.get(PDFName.of('K')), depth + 1);
  };
  if (structRoot) walk(structRoot.get(PDFName.of('K')), 0);
  const pagesNoTabs = pdf.getPages().filter((p) => p.node.has(PDFName.of('Annots')) && str(p.node.get(PDFName.of('Tabs'))) !== '/S').length;

  const pdfua: Check[] = [
    { id: 'tagged', label: 'Document balisé (structure logique)', ok: marked && !!structRoot, fix: 'Créez une « version accessible » avec l’outil Accessibilité.' },
    { id: 'lang', label: 'Langue du document déclarée', ok: !!lang, detail: lang || undefined, fix: 'La version accessible déclare le français (fr-FR).' },
    { id: 'title', label: 'Titre du document renseigné', ok: !!title.trim(), detail: title || undefined, fix: 'Renseignez-le dans « Propriétés ».' },
    { id: 'displayTitle', label: 'Le titre (et non le nom de fichier) s’affiche', ok: displayTitle },
    { id: 'fonts', label: 'Polices intégrées', ok: unembedded.size === 0 },
    { id: 'alt', label: 'Chaque image a un texte alternatif', ok: !structRoot ? (images ? false : null) : figuresNoAlt === 0, detail: structRoot ? `${figures} figure(s), ${figuresNoAlt} sans texte alternatif` : images ? `${images} image(s), aucune structure` : undefined },
    { id: 'headings', label: 'Des titres structurent le document', ok: !structRoot ? false : headings > 0, detail: structRoot ? `${headings} titre(s) balisé(s)` : undefined },
    { id: 'tabs', label: 'Ordre de tabulation suivant la structure', ok: pagesNoTabs === 0 ? true : false, detail: pagesNoTabs ? `${pagesNoTabs} page(s) avec annotations sans /Tabs /S` : undefined },
    { id: 'links', label: 'Liens décrits', ok: links ? linksNoContents === 0 : null, detail: links ? `${links} lien(s), ${linksNoContents} sans description` : undefined },
    { id: 'declared', label: 'Le fichier se déclare PDF/UA', ok: declaredUA },
    { id: 'encrypt', label: 'Pas de chiffrement bloquant les aides techniques', ok: !encrypted },
  ];
  void version;
  return { pdfa: { declared: declaredA, checks: pdfa }, pdfua: { declared: declaredUA, checks: pdfua } };
}

export function reportMarkdown(r: ConformanceReport): string {
  const line = (c: Check) => `- ${c.ok === null ? '➖' : c.ok ? '✅' : '❌'} ${c.label}${c.detail ? ` — ${c.detail}` : ''}${c.ok === false && c.fix ? `\n  → ${c.fix}` : ''}`;
  return `# Pré-vérification de conformité\n\n## PDF/A (archivage) — ${r.pdfa.declared ?? 'non déclaré'}\n${r.pdfa.checks.map(line).join('\n')}\n\n## PDF/UA (accessibilité) — ${r.pdfua.declared ? 'déclaré' : 'non déclaré'}\n${r.pdfua.checks.map(line).join('\n')}\n\n_Pré-vérification Nova PDF : elle repère les défauts courants, mais ne remplace pas un validateur de référence (veraPDF)._\n`;
}
