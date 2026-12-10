import forge from 'node-forge';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { PDFDocument } from 'pdf-lib';
import { openPdf, type PDFDocumentProxy } from './engine';

/* Authenticité d'un PDF :
   - détecteur de falsification (révisions ajoutées, signatures vérifiées, polices isolées, métadonnées) ;
   - empreinte QR : un QR code imprimé sur le document contient l'empreinte de son texte ; n'importe qui peut
     vérifier avec Nova qu'une copie numérique n'a pas été modifiée. */

export interface SigCheck {
  field: string;
  signer: string;
  issuer: string;
  selfSigned: boolean;
  signedAt?: Date;
  validTo?: Date;
  intact: boolean;
  /** la signature couvre tout le fichier (aucune modification ajoutée après) */
  coversAll: boolean;
  error?: string;
}

export interface ForensicReport {
  revisions: number;
  signatures: SigCheck[];
  producer: string;
  creator: string;
  created?: Date;
  modified?: Date;
  isolatedFonts: { page: number; text: string; font: string }[];
  verdict: 'ok' | 'attention' | 'alerte';
  findings: string[];
}

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};

function checkSignature(bytes: Uint8Array, br: number[], hex: string): Omit<SigCheck, 'field'> {
  const der = forge.util.hexToBytes(hex.replace(/(00)+$/, ''));
  const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, false)) as forge.pkcs7.PkcsSignedData & {
    rawCapture: { authenticatedAttributes?: forge.asn1.Asn1[]; signature?: string };
  };
  const cert = msg.certificates[0];
  const cn = (c: forge.pki.Certificate['subject']) => (c.getField('CN')?.value as string) ?? (c.getField('O')?.value as string) ?? '?';
  const base = {
    signer: cert ? cn(cert.subject) : '?',
    issuer: cert ? cn(cert.issuer) : '?',
    selfSigned: cert ? cert.subject.hash === cert.issuer.hash : false,
    validTo: cert?.validity.notAfter,
    coversAll: br[2] + br[3] === bytes.length,
  };
  // empreinte des octets couverts
  const md = forge.md.sha256.create();
  md.update(latin1(bytes.subarray(br[0], br[0] + br[1])));
  md.update(latin1(bytes.subarray(br[2], br[2] + br[3])));
  const digest = md.digest().getBytes();
  const attrs = msg.rawCapture.authenticatedAttributes ?? [];
  let msgDigest = '';
  let signedAt: Date | undefined;
  for (const a of attrs) {
    const oid = forge.asn1.derToOid((a.value as forge.asn1.Asn1[])[0].value as string);
    const val = ((a.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0];
    if (oid === forge.pki.oids.messageDigest) msgDigest = val.value as string;
    if (oid === forge.pki.oids.signingTime) signedAt = forge.asn1.utcTimeToDate(val.value as string);
  }
  // la signature porte sur les attributs signés, encodés en SET
  const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
  const amd = forge.md.sha256.create();
  amd.update(forge.asn1.toDer(set).getBytes());
  let sigOk = false;
  try {
    sigOk = (cert.publicKey as forge.pki.rsa.PublicKey).verify(amd.digest().getBytes(), msg.rawCapture.signature ?? '');
  } catch {
    sigOk = false;
  }
  return { ...base, signedAt, intact: sigOk && msgDigest === digest, error: msgDigest !== digest ? 'contenu modifié depuis la signature' : !sigOk ? 'signature cryptographique invalide' : undefined };
}

export async function analyzePdf(bytes: Uint8Array, doc: PDFDocumentProxy): Promise<ForensicReport> {
  const txt = latin1(bytes);
  const findings: string[] = [];
  const revisions = (txt.match(/%%EOF/g) ?? []).length;
  // signatures
  const signatures: SigCheck[] = [];
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  for (const m of txt.matchAll(re)) {
    const br = [+m[1], +m[2], +m[3], +m[4]];
    const hex = txt.slice(br[1] + 1, br[2] - 1);
    const around = txt.slice(Math.max(0, m.index! - 2000), m.index! + 2000);
    const field = around.match(/\/T\s*\(([^)]*)\)/)?.[1] ?? `Signature ${signatures.length + 1}`;
    try {
      signatures.push({ field, ...checkSignature(bytes, br, hex) });
    } catch (e) {
      signatures.push({ field, signer: '?', issuer: '?', selfSigned: false, intact: false, coversAll: false, error: `illisible (${(e as Error).message})` });
    }
  }
  // métadonnées
  let producer = '', creator = '', created: Date | undefined, modified: Date | undefined;
  try {
    const p = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    producer = p.getProducer() ?? '';
    creator = p.getCreator() ?? '';
    created = p.getCreationDate();
    modified = p.getModificationDate();
  } catch {
    /* métadonnées illisibles */
  }
  // polices isolées : quelques caractères (souvent des chiffres) dans une police absente du reste de la page
  const isolatedFonts: ForensicReport['isolatedFonts'] = [];
  for (let i = 0; i < Math.min(doc.numPages, 30); i++) {
    const tc = await (await doc.getPage(i + 1)).getTextContent();
    const items = tc.items.filter((it): it is typeof it & { str: string; fontName: string } => 'str' in it && !!(it as { str: string }).str.trim());
    const count = new Map<string, number>();
    for (const it of items) count.set(it.fontName, (count.get(it.fontName) ?? 0) + it.str.length);
    const total = [...count.values()].reduce((a, b) => a + b, 0);
    if (count.size < 2 || total < 80) continue;
    for (const it of items) {
      const share = (count.get(it.fontName) ?? 0) / total;
      if (share < 0.03 && /\d/.test(it.str) && it.str.trim().length <= 20) {
        const fam = (tc.styles as Record<string, { fontFamily: string }>)[it.fontName]?.fontFamily ?? it.fontName;
        isolatedFonts.push({ page: i, text: it.str.trim(), font: fam });
      }
    }
  }
  // conclusions
  let level = 0;
  const signedRevisions = signatures.length;
  if (signatures.some((s) => !s.intact)) {
    findings.push('Une signature ne correspond plus au contenu : le document a été modifié après signature.');
    level = 2;
  }
  const last = signatures.filter((s) => s.intact);
  if (last.length && !last.some((s) => s.coversAll)) {
    findings.push('Des modifications ont été ajoutées après la dernière signature (révision non signée).');
    level = Math.max(level, 1);
  }
  if (revisions - signedRevisions > 1) {
    findings.push(`${revisions} versions enregistrées dans le fichier : il a été modifié ${revisions - 1} fois après sa création.`);
    level = Math.max(level, 1);
  }
  if (isolatedFonts.length) {
    findings.push(`${isolatedFonts.length} montant(s) ou chiffre(s) dans une police différente du reste de la page (retouche possible).`);
    level = Math.max(level, 1);
  }
  if (created && modified && modified.getTime() - created.getTime() > 86400000 * 2) {
    findings.push(`Modifié le ${modified.toLocaleDateString('fr-FR')}, longtemps après sa création (${created.toLocaleDateString('fr-FR')}).`);
    level = Math.max(level, 1);
  }
  if (creator && producer && !producer.toLowerCase().includes(creator.toLowerCase().split(/\s/)[0]) && /illustrator|photoshop|gimp|inkscape|libreoffice|word|ilovepdf|smallpdf|sejda|pdfescape|foxit|nitro/i.test(producer))
    findings.push(`Créé avec « ${creator} », puis enregistré avec « ${producer} ».`);
  if (signatures.some((s) => s.intact && s.selfSigned)) findings.push('Signature auto-signée : elle prouve l’intégrité, pas l’identité officielle du signataire.');
  if (!findings.length) findings.push('Aucun signe de modification repéré.');
  return { revisions, signatures, producer, creator, created, modified, isolatedFonts: isolatedFonts.slice(0, 20), verdict: level === 2 ? 'alerte' : level === 1 ? 'attention' : 'ok', findings };
}

// ------------------------------------------------------------------ empreinte QR
const PREFIX = 'NOVA-EMPREINTE:1';

export async function textFingerprint(doc: PDFDocumentProxy): Promise<string> {
  let all = '';
  for (let i = 0; i < doc.numPages; i++) {
    const tc = await (await doc.getPage(i + 1)).getTextContent();
    all += tc.items.map((it) => ('str' in it ? (it as { str: string }).str : '')).join('') + '\f';
  }
  const canon = all.normalize('NFC').replace(/\s+/g, '');
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canon));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface Stamp {
  hash: string;
  pages: number;
  date: string;
  title: string;
}

export const parseStamp = (s: string): Stamp | null => {
  if (!s.startsWith(PREFIX)) return null;
  const kv = Object.fromEntries(s.slice(PREFIX.length + 1).split(';').map((p) => [p.slice(0, p.indexOf('=')), decodeURIComponent(p.slice(p.indexOf('=') + 1))]));
  return kv.h ? { hash: kv.h, pages: +kv.p, date: kv.d, title: kv.t ?? '' } : null;
};

/** Ajoute en bas de la dernière page un QR code contenant l'empreinte du texte. */
export async function addFingerprintQr(bytes: Uint8Array, title: string, where: 'last' | 'all' = 'last'): Promise<Uint8Array> {
  // empreinte du document tel qu'il sera enregistré (annotations comprises)
  const doc = await openPdf(bytes.slice(), () => null);
  const hash = (await textFingerprint(doc)).slice(0, 32);
  const d = new Date();
  const payload = `${PREFIX};h=${hash};p=${doc.numPages};d=${d.toISOString().slice(0, 10)};t=${encodeURIComponent(title.slice(0, 40))}`;
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, payload, { margin: 1, scale: 6, errorCorrectionLevel: 'M' });
  // QR + légende dans une seule image (la légende n'ajoute pas de texte au document)
  const c = document.createElement('canvas');
  c.width = qr.width + 520;
  c.height = qr.height;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(qr, 0, 0);
  g.fillStyle = '#1c1e26';
  g.font = '600 30px Inter, Helvetica, Arial, sans-serif';
  g.fillText('Empreinte d’authenticité', qr.width + 24, c.height / 2 - 30);
  g.font = '24px Inter, Helvetica, Arial, sans-serif';
  g.fillStyle = '#555';
  g.fillText(`${d.toLocaleDateString('fr-FR')} · ${doc.numPages} page(s)`, qr.width + 24, c.height / 2 + 6);
  g.fillText('Vérifiable avec Nova PDF', qr.width + 24, c.height / 2 + 40);
  const png = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const img = await pdf.embedPng(new Uint8Array(await png.arrayBuffer()));
  const h = 46;
  const w = (c.width / c.height) * h;
  const pages = pdf.getPages();
  for (const [i, p] of pages.entries()) {
    if (where === 'last' && i !== pages.length - 1) continue;
    p.drawImage(img, { x: 18, y: 14, width: w, height: h });
  }
  return pdf.save();
}

/** Cherche le QR d'empreinte dans les pages, puis compare avec le texte actuel. */
export async function verifyFingerprint(doc: PDFDocumentProxy): Promise<{ stamp: Stamp | null; ok: boolean | null; page?: number }> {
  for (let i = doc.numPages - 1; i >= 0; i--) {
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: 2.5 });
    const c = document.createElement('canvas');
    c.width = vp.width;
    c.height = vp.height;
    await page.render({ canvas: c, viewport: vp }).promise;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    // le QR est en bas : on lit d'abord le bas de la page (plus rapide et plus fiable)
    for (const [y0, hh] of [[c.height * 0.75, c.height * 0.25], [0, c.height]] as const) {
      const data = g.getImageData(0, y0, c.width, hh);
      const code = jsQR(data.data, data.width, data.height);
      const stamp = code ? parseStamp(code.data) : null;
      if (stamp) {
        const now = (await textFingerprint(doc)).slice(0, 32);
        return { stamp, ok: now === stamp.hash && stamp.pages === doc.numPages, page: i };
      }
    }
  }
  return { stamp: null, ok: null };
}
