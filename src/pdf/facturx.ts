/**
 * Facture électronique Factur-X (norme franco-allemande, identique à ZUGFeRD 2) :
 * un PDF/A-3 lisible par un humain, qui embarque la même facture en XML structuré
 * (Cross Industry Invoice, UN/CEFACT) lisible par les logiciels comptables.
 *
 * Profil produit : BASIC WL (en-tête et totaux, sans lignes détaillées), suffisant pour
 * l'échange de la plupart des factures. Les contrôles ci-dessous couvrent les règles
 * principales (champs obligatoires, cohérence des totaux, SIREN, TVA, IBAN) ; ils ne
 * remplacent pas la validation officielle d'une plateforme agréée.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { srgbIcc, unembeddedFonts } from './pdfa';

export interface FxParty {
  name: string;
  siret?: string;
  vat?: string;
  line?: string;
  postcode?: string;
  city?: string;
  country?: string;
}
export interface FxTax {
  rate: number;
  base: number;
  amount: number;
}
export interface FxData {
  number: string;
  /** AAAA-MM-JJ */
  issueDate: string;
  dueDate?: string;
  currency: string;
  seller: FxParty;
  buyer: FxParty;
  taxes: FxTax[];
  totalHT: number;
  totalTVA: number;
  totalTTC: number;
  /** déjà payé (acompte) */
  paid?: number;
  iban?: string;
  buyerReference?: string;
  note?: string;
}

export interface FxIssue {
  level: 'erreur' | 'avertissement';
  message: string;
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const amt = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const d102 = (iso: string) => iso.replace(/-/g, '');
const digits = (s?: string) => (s ?? '').replace(/\D/g, '');

/** Clé de Luhn (SIREN, SIRET). */
export function luhn(num: string) {
  let sum = 0;
  for (let i = 0; i < num.length; i++) {
    let d = +num[num.length - 1 - i];
    if (i % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return num.length > 0 && sum % 10 === 0;
}
/** Contrôle d'un IBAN (modulo 97). */
export function ibanOk(iban: string) {
  const s = iban.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let m = 0;
  for (const ch of r) m = (m * 10 + +ch) % 97;
  return m === 1;
}

/** Contrôles de cohérence avant création, ou sur une facture reçue. */
export function validate(d: FxData): FxIssue[] {
  const out: FxIssue[] = [];
  const err = (message: string) => out.push({ level: 'erreur', message });
  const warn = (message: string) => out.push({ level: 'avertissement', message });
  if (!d.number.trim()) err('Le numéro de facture est obligatoire.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.issueDate) || isNaN(Date.parse(d.issueDate))) err('La date de facture est invalide (format AAAA-MM-JJ).');
  if (d.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(d.dueDate) || isNaN(Date.parse(d.dueDate)))) err("La date d'échéance est invalide.");
  if (!/^[A-Z]{3}$/.test(d.currency)) err('La devise doit être un code ISO à 3 lettres (EUR…).');
  if (!d.seller.name.trim()) err('Le nom du vendeur est obligatoire.');
  if (!d.buyer.name.trim()) err("Le nom de l'acheteur est obligatoire.");
  if (!d.seller.country || !/^[A-Z]{2}$/.test(d.seller.country)) err('Le pays du vendeur est obligatoire (code à 2 lettres, ex. FR).');
  const siret = digits(d.seller.siret);
  if (siret && !(siret.length === 14 || siret.length === 9)) err('Le SIRET du vendeur doit compter 14 chiffres (ou 9 pour un SIREN).');
  else if (siret && !luhn(siret) && !siret.startsWith('356000000')) warn('La clé du SIRET/SIREN du vendeur semble fausse.');
  for (const [who, p] of [
    ['vendeur', d.seller],
    ['acheteur', d.buyer],
  ] as const)
    if (p.vat && !/^[A-Z]{2}[0-9A-Z]{2,13}$/.test(p.vat.replace(/\s/g, ''))) warn(`Le numéro de TVA de l'${who} a un format inhabituel.`);
  if (d.seller.country === 'FR' && !d.seller.vat && !siret) warn('Un vendeur français doit en principe indiquer son SIRET ou son numéro de TVA.');
  if (d.iban && !ibanOk(d.iban)) err("L'IBAN est invalide (clé de contrôle).");
  if (!d.taxes.length) err('Indiquez au moins un taux de TVA (0 % si exonéré).');
  const sumBase = d.taxes.reduce((s, t) => s + t.base, 0);
  const sumTax = d.taxes.reduce((s, t) => s + t.amount, 0);
  if (Math.abs(sumBase - d.totalHT) > 0.011) err(`La somme des bases de TVA (${amt(sumBase)}) diffère du total HT (${amt(d.totalHT)}).`);
  if (Math.abs(sumTax - d.totalTVA) > 0.011) err(`La somme des montants de TVA (${amt(sumTax)}) diffère du total de TVA (${amt(d.totalTVA)}).`);
  if (Math.abs(d.totalHT + d.totalTVA - d.totalTTC) > 0.011) err(`HT + TVA (${amt(d.totalHT + d.totalTVA)}) ≠ TTC (${amt(d.totalTTC)}).`);
  for (const t of d.taxes) if (Math.abs((t.base * t.rate) / 100 - t.amount) > 0.02) warn(`Pour le taux ${t.rate} %, ${amt(t.base)} × ${t.rate} % ≠ ${amt(t.amount)}.`);
  if (d.totalTTC < 0) warn('Total négatif : pour un avoir, le type de document devrait être 381.');
  return out;
}

/** XML Cross Industry Invoice, profil Factur-X BASIC WL. */
export function buildCII(d: FxData): string {
  const party = (tag: string, p: FxParty) => {
    const siren = digits(p.siret).slice(0, 9);
    return `<ram:${tag}>
<ram:Name>${esc(p.name)}</ram:Name>${siren.length === 9 ? `
<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${siren}</ram:ID></ram:SpecifiedLegalOrganization>` : ''}${p.country ? `
<ram:PostalTradeAddress>${p.postcode ? `<ram:PostcodeCode>${esc(p.postcode)}</ram:PostcodeCode>` : ''}${p.line ? `<ram:LineOne>${esc(p.line)}</ram:LineOne>` : ''}${p.city ? `<ram:CityName>${esc(p.city)}</ram:CityName>` : ''}<ram:CountryID>${esc(p.country)}</ram:CountryID></ram:PostalTradeAddress>` : ''}${p.vat ? `
<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(p.vat.replace(/\s/g, ''))}</ram:ID></ram:SpecifiedTaxRegistration>` : ''}
</ram:${tag}>`;
  };
  const cur = esc(d.currency);
  const due = d.totalTTC - (d.paid ?? 0);
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
<rsm:ExchangedDocumentContext>
<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:factur-x.eu:1p0:basicwl</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
</rsm:ExchangedDocumentContext>
<rsm:ExchangedDocument>
<ram:ID>${esc(d.number)}</ram:ID>
<ram:TypeCode>${d.totalTTC < 0 ? 381 : 380}</ram:TypeCode>
<ram:IssueDateTime><udt:DateTimeString format="102">${d102(d.issueDate)}</udt:DateTimeString></ram:IssueDateTime>${d.note ? `
<ram:IncludedNote><ram:Content>${esc(d.note)}</ram:Content></ram:IncludedNote>` : ''}
</rsm:ExchangedDocument>
<rsm:SupplyChainTradeTransaction>
<ram:ApplicableHeaderTradeAgreement>${d.buyerReference ? `
<ram:BuyerReference>${esc(d.buyerReference)}</ram:BuyerReference>` : ''}
${party('SellerTradeParty', d.seller)}
${party('BuyerTradeParty', d.buyer)}
</ram:ApplicableHeaderTradeAgreement>
<ram:ApplicableHeaderTradeDelivery/>
<ram:ApplicableHeaderTradeSettlement>
<ram:InvoiceCurrencyCode>${cur}</ram:InvoiceCurrencyCode>${d.iban ? `
<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${esc(d.iban.replace(/\s/g, '').toUpperCase())}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>` : ''}
${d.taxes
  .map(
    (t) => `<ram:ApplicableTradeTax><ram:CalculatedAmount>${amt(t.amount)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>${amt(t.base)}</ram:BasisAmount><ram:CategoryCode>${t.rate > 0 ? 'S' : 'E'}</ram:CategoryCode>${t.rate > 0 ? '' : '<ram:ExemptionReason>Exonération de TVA</ram:ExemptionReason>'}<ram:RateApplicablePercent>${t.rate}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`,
  )
  .join('\n')}${d.dueDate ? `
<ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">${d102(d.dueDate)}</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>` : ''}
<ram:SpecifiedTradeSettlementHeaderMonetarySummation>
<ram:LineTotalAmount>${amt(d.totalHT)}</ram:LineTotalAmount>
<ram:TaxBasisTotalAmount>${amt(d.totalHT)}</ram:TaxBasisTotalAmount>
<ram:TaxTotalAmount currencyID="${cur}">${amt(d.totalTVA)}</ram:TaxTotalAmount>
<ram:GrandTotalAmount>${amt(d.totalTTC)}</ram:GrandTotalAmount>${d.paid ? `
<ram:TotalPrepaidAmount>${amt(d.paid)}</ram:TotalPrepaidAmount>` : ''}
<ram:DuePayableAmount>${amt(due)}</ram:DuePayableAmount>
</ram:SpecifiedTradeSettlementHeaderMonetarySummation>
</ram:ApplicableHeaderTradeSettlement>
</rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;
}

/** Lit le XML d'une facture Factur-X / ZUGFeRD (pour la vérifier ou l'afficher). */
export function parseCII(xml: string): FxData {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('XML illisible');
  const q = (root: Element | Document, path: string[]): Element | undefined => {
    let cur: Element | Document | undefined = root;
    for (const name of path) {
      cur = cur ? Array.from((cur as Element).getElementsByTagNameNS('*', name))[0] : undefined;
      if (!cur) return undefined;
    }
    return cur as Element;
  };
  const t = (root: Element | Document | undefined, ...path: string[]) => (root ? (q(root, path)?.textContent ?? '').trim() : '');
  const date = (s: string) => (s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);
  const party = (tag: string): FxParty => {
    const p = q(doc, [tag]);
    return {
      name: t(p, 'Name'),
      siret: t(p, 'SpecifiedLegalOrganization', 'ID') || undefined,
      vat: t(p, 'SpecifiedTaxRegistration', 'ID') || undefined,
      line: t(p, 'PostalTradeAddress', 'LineOne') || undefined,
      postcode: t(p, 'PostalTradeAddress', 'PostcodeCode') || undefined,
      city: t(p, 'PostalTradeAddress', 'CityName') || undefined,
      country: t(p, 'PostalTradeAddress', 'CountryID') || undefined,
    };
  };
  const settle = q(doc, ['ApplicableHeaderTradeSettlement']);
  const sum = q(doc, ['SpecifiedTradeSettlementHeaderMonetarySummation']);
  const num = (s: string) => (s ? parseFloat(s) : 0);
  const taxes = settle
    ? Array.from(settle.getElementsByTagNameNS('*', 'ApplicableTradeTax'))
        .filter((e) => e.parentElement === settle)
        .map((e) => ({ rate: num(t(e, 'RateApplicablePercent')), base: num(t(e, 'BasisAmount')), amount: num(t(e, 'CalculatedAmount')) }))
    : [];
  return {
    number: t(doc, 'ExchangedDocument', 'ID'),
    issueDate: date(t(doc, 'ExchangedDocument', 'IssueDateTime', 'DateTimeString')),
    dueDate: date(t(settle, 'SpecifiedTradePaymentTerms', 'DueDateDateTime', 'DateTimeString')) || undefined,
    currency: t(settle, 'InvoiceCurrencyCode') || 'EUR',
    seller: party('SellerTradeParty'),
    buyer: party('BuyerTradeParty'),
    taxes,
    totalHT: num(t(sum, 'TaxBasisTotalAmount')),
    totalTVA: num(t(sum, 'TaxTotalAmount')),
    totalTTC: num(t(sum, 'GrandTotalAmount')),
    paid: num(t(sum, 'TotalPrepaidAmount')) || undefined,
    iban: t(settle, 'IBANID') || undefined,
  };
}

/** Profil déclaré dans le XML (MINIMUM, BASIC WL, BASIC, EN 16931, EXTENDED). */
export function profileOf(xml: string): string {
  const id = xml.match(/<ram:ID>([^<]*(?:factur-x|zugferd|xrechnung|cen\.eu)[^<]*)<\/ram:ID>/i)?.[1] ?? '';
  if (/minimum/i.test(id)) return 'MINIMUM';
  if (/basicwl/i.test(id)) return 'BASIC WL';
  if (/basic/i.test(id)) return 'BASIC';
  if (/extended/i.test(id)) return 'EXTENDED';
  if (/xrechnung/i.test(id)) return 'XRECHNUNG';
  if (/en16931|cen\.eu/i.test(id)) return 'EN 16931';
  return id || 'inconnu';
}

/** Cherche le XML Factur-X / ZUGFeRD / XRechnung joint au PDF. */
export async function readFacturX(bytes: Uint8Array): Promise<{ xml: string; name: string } | null> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const names = pdf.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  const found: { name: string; spec: PDFDict }[] = [];
  const walk = (node: PDFDict | undefined) => {
    if (!node) return;
    const arr = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (arr)
      for (let i = 0; i + 1 < arr.size(); i += 2) {
        const spec = arr.lookupMaybe(i + 1, PDFDict);
        const n = arr.lookup(i);
        const name = n instanceof PDFString || n instanceof PDFHexString ? n.decodeText() : String(n);
        if (spec) found.push({ name, spec });
      }
    const k = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (k) for (let i = 0; i < k.size(); i++) walk(k.lookupMaybe(i, PDFDict));
  };
  walk(names);
  const hit = found.find((f) => /^(factur-x|zugferd-invoice|xrechnung|order-x)\.xml$/i.test(f.name)) ?? found.find((f) => /\.xml$/i.test(f.name));
  if (!hit) return null;
  const ef = hit.spec.lookupMaybe(PDFName.of('EF'), PDFDict);
  const stream = ef?.lookup(PDFName.of('F'));
  if (!(stream instanceof PDFRawStream)) return null;
  const data = decodePDFRawStream(stream).decode();
  return { xml: new TextDecoder().decode(data), name: hit.name };
}

const xmpFx = (title: string, level: string, date: string) => `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title></rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>Nova PDF</xmp:CreatorTool><xmp:CreateDate>${date}</xmp:CreateDate><xmp:ModifyDate>${date}</xmp:ModifyDate><xmp:MetadataDate>${date}</xmp:MetadataDate></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>Nova PDF</pdf:Producer></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
<pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
<pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
<pdfaSchema:prefix>fx</pdfaSchema:prefix>
<pdfaSchema:property><rdf:Seq>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentFileName</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>Name of the embedded XML invoice file</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentType</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>INVOICE</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>Version</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>Version of the Factur-X XML schema</pdfaProperty:description></rdf:li>
<rdf:li rdf:parseType="Resource"><pdfaProperty:name>ConformanceLevel</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>Factur-X profile</pdfaProperty:description></rdf:li>
</rdf:Seq></pdfaSchema:property>
</rdf:li></rdf:Bag></pdfaExtension:schemas>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>${level}</fx:ConformanceLevel></rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

/**
 * Transforme le PDF d'une facture en facture Factur-X : PDF/A-3 + XML joint (« factur-x.xml »).
 * Renvoie aussi les polices non intégrées, qui empêchent la conformité PDF/A.
 */
export async function makeFacturX(bytes: Uint8Array, d: FxData): Promise<{ bytes: Uint8Array; missingFonts: string[]; xml: string }> {
  const missingFonts = await unembeddedFonts(bytes);
  const xml = buildCII(d);
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const ctx = pdf.context;
  const cat = pdf.catalog;
  const now = new Date();
  const title = `Facture ${d.number}`;
  pdf.setTitle(title);
  pdf.setProducer('Nova PDF');
  pdf.setCreator('Nova PDF');
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  // pas de JavaScript ni d'actions automatiques (PDF/A)
  cat.delete(PDFName.of('OpenAction'));
  cat.delete(PDFName.of('AA'));
  const acro = cat.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  acro?.delete(PDFName.of('XFA'));
  acro?.delete(PDFName.of('NeedAppearances'));
  // profil de couleur
  const icc = ctx.register(ctx.flateStream(srgbIcc(), { N: 3 }));
  cat.set(
    PDFName.of('OutputIntents'),
    ctx.obj([ctx.obj({ Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'), Info: PDFString.of('sRGB IEC61966-2.1'), DestOutputProfile: icc })]),
  );
  // fichier XML joint, relation « Data » (Factur-X)
  const pdfDate = `D:${now.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
  const data = new TextEncoder().encode(xml);
  const ef = ctx.register(ctx.flateStream(data, { Type: 'EmbeddedFile', Subtype: 'text/xml', Params: ctx.obj({ ModDate: PDFString.of(pdfDate), Size: data.length }) }));
  const spec = ctx.register(
    ctx.obj({
      Type: 'Filespec',
      F: PDFString.of('factur-x.xml'),
      UF: PDFHexString.fromText('factur-x.xml'),
      Desc: PDFString.of('Factur-X Invoice'),
      AFRelationship: 'Data',
      EF: ctx.obj({ F: ef, UF: ef }),
    }),
  );
  let names = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (!names) {
    names = ctx.obj({}) as PDFDict;
    cat.set(PDFName.of('Names'), names);
  }
  names.set(PDFName.of('EmbeddedFiles'), ctx.obj({ Names: [PDFString.of('factur-x.xml'), spec] }));
  cat.set(PDFName.of('AF'), ctx.obj([spec]));
  // métadonnées XMP : PDF/A-3B + schéma d'extension Factur-X
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  cat.set(PDFName.of('Metadata'), ctx.register(ctx.stream(new TextEncoder().encode(xmpFx(title, 'BASIC WL', iso)), { Type: 'Metadata', Subtype: 'XML' })));
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(id), PDFHexString.of(id)]);
  // annotations imprimables (PDF/A)
  for (const page of pdf.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookupMaybe(i, PDFDict);
      if (!a) continue;
      const f = Number(String(a.lookup(PDFName.of('F')) ?? 0)) || 0;
      a.set(PDFName.of('F'), ctx.obj((f | 4) & ~(1 | 2 | 32)));
    }
  }
  return { bytes: await pdf.save({ useObjectStreams: false }), missingFonts, xml };
}

/** Pré-remplit les données Factur-X à partir de ce que Nova a lu dans la facture. */
export function draftFromInvoice(inv: {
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
}): FxData {
  const iso = (s: string) => {
    const m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!m) return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  };
  const ht = inv.ht ?? (inv.ttc != null && inv.tva != null ? inv.ttc - inv.tva : 0);
  const tva = inv.tva ?? (inv.ttc != null && inv.ht != null ? inv.ttc - inv.ht : 0);
  const ttc = inv.ttc ?? ht + tva;
  const rateGuess = ht ? Math.round(((tva / ht) * 100) * 10) / 10 : 20;
  const known = [20, 10, 8.5, 5.5, 2.1, 0];
  const rate = known.reduce((best, r) => (Math.abs(r - rateGuess) < Math.abs(best - rateGuess) ? r : best), 20);
  return {
    number: inv.numero,
    issueDate: iso(inv.date),
    dueDate: iso(inv.echeance) || undefined,
    currency: /usd|\$/i.test(inv.devise) ? 'USD' : /fcfa|xaf/i.test(inv.devise) ? 'XAF' : 'EUR',
    seller: { name: inv.fournisseur, siret: inv.siret || undefined, vat: inv.tvaIntra || undefined, country: 'FR' },
    buyer: { name: '', country: 'FR' },
    taxes: [{ rate, base: ht, amount: tva }],
    totalHT: ht,
    totalTVA: tva,
    totalTTC: ttc,
    iban: inv.iban || undefined,
  };
}
