import forge from 'node-forge';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, type PDFObject, type PDFRef } from 'pdf-lib';

/* Signature numérique à certificat (PAdES B-B : SubFilter ETSI.CAdES.detached, CMS SHA-256 avec
   l'attribut signing-certificate-v2). Le certificat vient d'un fichier .p12/.pfx (ou d'un certificat
   personnel créé ici). Toute modification ultérieure du PDF invalide la signature : c'est voulu. Une nouvelle signature
   est ajoutée par enregistrement incrémental, ce qui garde les précédentes valides. */

const SIG_BYTES = 24000; // place réservée pour la signature CMS (octets)

export interface CertInfo {
  name: string;
  email?: string;
  org?: string;
  issuer: string;
  validFrom: Date;
  validTo: Date;
  selfSigned: boolean;
}

interface Loaded {
  key: forge.pki.PrivateKey;
  cert: forge.pki.Certificate;
  chain: forge.pki.Certificate[];
}

const toBin = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return s;
};
const fromBin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

export function loadP12(p12: Uint8Array, password: string): Loaded {
  let pk: forge.pkcs12.Pkcs12Pfx;
  try {
    pk = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(toBin(p12)), false, password);
  } catch {
    throw new Error('Certificat illisible ou mot de passe incorrect.');
  }
  const keyBag = pk.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0] ?? pk.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  const certs = (pk.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b) => b.cert!).filter(Boolean);
  if (!keyBag?.key || !certs.length) throw new Error('Le fichier ne contient pas de clé privée et de certificat.');
  const key = keyBag.key as forge.pki.rsa.PrivateKey;
  // le certificat du signataire est celui dont la clé publique correspond à la clé privée
  const cert = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n.equals(key.n)) ?? certs[0];
  return { key, cert, chain: certs.filter((c) => c !== cert) };
}

export function certInfo(p12: Uint8Array, password: string): CertInfo {
  const { cert } = loadP12(p12, password);
  const f = (attrs: forge.pki.CertificateField[], sn: string) => attrs.find((a) => a.shortName === sn)?.value as string | undefined;
  return {
    name: f(cert.subject.attributes, 'CN') ?? 'Inconnu',
    email: f(cert.subject.attributes, 'E') ?? (cert.subject.getField({ name: 'emailAddress' })?.value as string | undefined),
    org: f(cert.subject.attributes, 'O'),
    issuer: f(cert.issuer.attributes, 'CN') ?? f(cert.issuer.attributes, 'O') ?? '—',
    validFrom: cert.validity.notBefore,
    validTo: cert.validity.notAfter,
    selfSigned: cert.isIssuer(cert),
  };
}

/** Crée un certificat personnel auto-signé (RSA 2048, 3 ans) et le renvoie en .p12 protégé. */
export async function createSelfSigned(o: { name: string; email?: string; org?: string; password: string }): Promise<Uint8Array> {
  const keys = await new Promise<forge.pki.rsa.KeyPair>((res, rej) =>
    forge.pki.rsa.generateKeyPair({ bits: 2048, workers: -1 }, (err, kp) => (err ? rej(err) : res(kp))),
  );
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(9))}`;
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 3 * 365 * 86400_000);
  // UTF8String (accents) et IA5String (adresse e-mail), comme l'exige la norme X.509
  const U8 = forge.asn1.Type.UTF8;
  const attrs: forge.pki.CertificateField[] = [{ shortName: 'CN', value: o.name, valueTagClass: U8 } as unknown as forge.pki.CertificateField];
  if (o.org) attrs.push({ shortName: 'O', value: o.org, valueTagClass: U8 } as unknown as forge.pki.CertificateField);
  if (o.email) attrs.push({ name: 'emailAddress', value: o.email, valueTagClass: forge.asn1.Type.IA5STRING } as unknown as forge.pki.CertificateField);
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
    { name: 'extKeyUsage', emailProtection: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], o.password, { algorithm: '3des', friendlyName: o.name });
  return fromBin(forge.asn1.toDer(p12).getBytes());
}

export interface SignOpts {
  reason?: string;
  location?: string;
  contact?: string;
  /** signature visible : page et zone (pt, origine en haut à gauche) ; absent = signature invisible */
  visible?: { page: number; rect: { x: number; y: number; w: number; h: number } };
  /** horodatage qualifié RFC 3161 (PAdES B-T) : adresse du service d'horodatage */
  tsa?: string;
}

/** Services d'horodatage publics (RFC 3161). Les jetons des services qualifiés eIDAS ont valeur légale dans l'UE. */
export const TSA_SERVICES = [
  { url: 'https://freetsa.org/tsr', label: 'FreeTSA (gratuit)' },
  { url: 'http://timestamp.digicert.com', label: 'DigiCert (gratuit)' },
  { url: 'http://timestamp.sectigo.com/qualified', label: 'Sectigo — qualifié eIDAS' },
  { url: 'http://ts.quovadisglobal.com/eu', label: 'QuoVadis EU — qualifié eIDAS' },
];

/** Demande un jeton d'horodatage RFC 3161 pour l'empreinte SHA-256 donnée. */
export async function requestTimestamp(tsa: string, sha256: string): Promise<forge.asn1.Asn1> {
  const { asn1, pki } = forge;
  const U = asn1.Class.UNIVERSAL;
  const T = asn1.Type;
  const nonce = forge.random.getBytesSync(8);
  const req = asn1.create(U, T.SEQUENCE, true, [
    asn1.create(U, T.INTEGER, false, asn1.integerToDer(1).getBytes()),
    asn1.create(U, T.SEQUENCE, true, [
      asn1.create(U, T.SEQUENCE, true, [asn1.create(U, T.OID, false, asn1.oidToDer(pki.oids.sha256).getBytes()), asn1.create(U, T.NULL, false, '')]),
      asn1.create(U, T.OCTETSTRING, false, sha256),
    ]),
    asn1.create(U, T.INTEGER, false, `\x00${nonce}`),
    asn1.create(U, T.BOOLEAN, false, '\xff'),
  ]);
  const body = fromBin(asn1.toDer(req).getBytes());
  const { isTauri } = await import('../platform');
  let res: Response;
  try {
    const f = isTauri ? (await import('@tauri-apps/plugin-http')).fetch : fetch;
    res = await f(tsa, { method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body: body as BodyInit });
  } catch {
    throw new Error(isTauri ? "Service d'horodatage injoignable (connexion ?)." : "Service d'horodatage injoignable : dans le navigateur, la plupart des services refusent la requête ; utilisez l'application de bureau, ou signez sans horodatage.");
  }
  if (!res.ok) throw new Error(`Service d'horodatage : erreur ${res.status}.`);
  const resp = asn1.fromDer(toBin(new Uint8Array(await res.arrayBuffer())));
  const parts = resp.value as forge.asn1.Asn1[];
  const status = (((parts[0].value as forge.asn1.Asn1[])[0].value as string) || '\x00').charCodeAt(0);
  if (status > 1 || !parts[1]) throw new Error(`Horodatage refusé par le service (statut ${status}).`);
  return parts[1];
}

/** Signe le PDF (PAdES B-B). Le PDF renvoyé ne doit plus être modifié, sous peine d'invalider la signature. */
/** Le PDF porte-t-il déjà une signature numérique ? */
export const isSigned = (bytes: Uint8Array) => /\/ByteRange\s*\[\s*\d/.test(new TextDecoder('latin1').decode(bytes));

/* Enregistrement incrémental : les octets d'origine restent identiques et les objets nouveaux ou
   modifiés sont ajoutés à la fin, avec une nouvelle table de références (/Prev). Les signatures
   déjà présentes restent donc valides. */
function snapshot(pdf: PDFDocument) {
  const m = new Map<string, string>();
  for (const [ref, obj] of pdf.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict || obj instanceof PDFArray) m.set(ref.toString(), obj.toString());
  }
  return m;
}

function saveIncremental(orig: Uint8Array, pdf: PDFDocument, before: Map<string, string>, maxOrig: number): Uint8Array {
  const tail = new TextDecoder('latin1').decode(orig.subarray(Math.max(0, orig.length - 2048)));
  const sx = [...tail.matchAll(/startxref\s+(\d+)/g)].pop();
  if (!sx) throw new Error('Structure PDF illisible (startxref).');
  const prev = +sx[1];
  const head = new TextDecoder('latin1').decode(orig.subarray(prev, prev + 20));
  const classic = head.trimStart().startsWith('xref');
  const ctx = pdf.context;
  const changed: [PDFRef, PDFObject][] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    const k = ref.toString();
    if (ref.objectNumber > maxOrig || (before.has(k) && before.get(k) !== obj.toString())) changed.push([ref, obj]);
  }
  changed.sort((a, b) => a[0].objectNumber - b[0].objectNumber);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [orig];
  let pos = orig.length;
  const push = (u: Uint8Array) => {
    parts.push(u);
    pos += u.length;
  };
  if (orig[orig.length - 1] !== 0x0a) push(enc.encode('\n'));
  const offsets = new Map<number, number>();
  for (const [ref, obj] of changed) {
    offsets.set(ref.objectNumber, pos);
    push(enc.encode(`${ref.objectNumber} ${ref.generationNumber} obj\n`));
    const buf = new Uint8Array(obj.sizeInBytes());
    obj.copyBytesInto(buf, 0);
    push(buf);
    push(enc.encode('\nendobj\n'));
  }
  const size = Math.max(ctx.largestObjectNumber, maxOrig) + 1;
  const t = ctx.trailerInfo;
  const ids = t.ID ? ` /ID ${t.ID.toString()}` : '';
  const info = t.Info ? ` /Info ${t.Info.toString()}` : '';
  const root = t.Root!.toString();
  // sous-sections contiguës
  const nums = [...offsets.keys()].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const n of nums) {
    const g = groups[groups.length - 1];
    if (g && n === g[g.length - 1] + 1) g.push(n);
    else groups.push([n]);
  }
  const xrefPos = pos;
  if (classic) {
    let x = 'xref\n';
    for (const g of groups) {
      x += `${g[0]} ${g.length}\n`;
      for (const n of g) x += `${String(offsets.get(n)).padStart(10, '0')} 00000 n\r\n`;
    }
    x += `trailer\n<< /Size ${size} /Root ${root}${info}${ids} /Prev ${prev} >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    push(enc.encode(x));
  } else {
    // table de références en flux (le document d'origine en utilise une)
    const rows: number[] = [];
    const index: number[] = [];
    for (const g of groups) {
      index.push(g[0], g.length);
      for (const n of g) {
        const o = offsets.get(n)!;
        rows.push(1, (o >>> 24) & 255, (o >>> 16) & 255, (o >>> 8) & 255, o & 255, 0, 0);
      }
    }
    index.push(size, 1);
    rows.push(1, (xrefPos >>> 24) & 255, (xrefPos >>> 16) & 255, (xrefPos >>> 8) & 255, xrefPos & 255, 0, 0);
    const data = new Uint8Array(rows);
    push(enc.encode(`${size} 0 obj\n<< /Type /XRef /Size ${size + 1} /W [1 4 2] /Index [${index.join(' ')}] /Root ${root}${info}${ids} /Prev ${prev} /Length ${data.length} >>\nstream\n`));
    push(data);
    push(enc.encode(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`));
  }
  const out = new Uint8Array(pos);
  let o = 0;
  for (const u of parts) {
    out.set(u, o);
    o += u.length;
  }
  return out;
}

export async function signPdf(bytes: Uint8Array, p12: Uint8Array, password: string, o: SignOpts = {}): Promise<Uint8Array> {
  const { key, cert, chain } = loadP12(p12, password);
  const now = new Date();
  if (cert.validity.notAfter < now) throw new Error('Ce certificat a expiré.');
  const signer = (cert.subject.getField('CN')?.value as string) ?? 'Signataire';
  const incremental = isSigned(bytes);

  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const ctx = pdf.context;
  if (incremental) {
    // numéros déjà utilisés (y compris les tables de références en flux, que pdf-lib ignore)
    const txt = new TextDecoder('latin1').decode(bytes);
    const sizes = [...txt.matchAll(/\/Size\s+(\d+)/g)].map((m) => +m[1]);
    const objs = [...txt.matchAll(/(?:^|[\r\n\s])(\d+)\s+\d+\s+obj\b/g)].map((m) => +m[1]);
    ctx.largestObjectNumber = Math.max(ctx.largestObjectNumber, ...sizes.map((n) => n - 1), ...objs);
  }
  const maxOrig = ctx.largestObjectNumber;
  const before = incremental ? snapshot(pdf) : new Map<string, string>();
  const pages = pdf.getPages();
  const pageIdx = o.visible ? Math.min(o.visible.page, pages.length - 1) : 0;
  const page = pages[pageIdx];
  let rect = [0, 0, 0, 0];
  let ap: PDFRef | undefined;
  if (o.visible) {
    // apparence du cachet : flux propre au champ (la page n'est pas modifiée → signatures précédentes intactes)
    const { height } = page.getSize();
    const r = o.visible.rect;
    const x = r.x;
    const y = height - r.y - r.h;
    rect = [x, y, x + r.w, y + r.h];
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const fs = Math.max(6, Math.min(10, r.h / 5.2));
    const clean = (f: typeof font, s: string) => [...s].filter((ch) => { try { f.encodeText(ch); return true; } catch { return false; } }).join('');
    const lines = [
      [`Signé numériquement par ${signer}`, bold, 'F2'],
      [`Date : ${now.toLocaleString('fr-FR')}`, font, 'F1'],
      ...(o.reason ? [[`Motif : ${o.reason}`, font, 'F1']] : []),
      ...(o.location ? [[`Lieu : ${o.location}`, font, 'F1']] : []),
    ] as [string, typeof font, string][];
    let cs = `q 0.96 0.97 1 rg 0.24 0.32 0.84 RG 1 w 0.5 0.5 ${r.w - 1} ${r.h - 1} re B Q\n`;
    lines.forEach(([t, f, name], i) => {
      let txt = clean(f, t);
      while (txt.length > 4 && f.widthOfTextAtSize(txt, fs) > r.w - 12) txt = txt.slice(0, -2);
      cs += `BT /${name} ${fs.toFixed(2)} Tf 0.1 0.12 0.3 rg 6 ${(r.h - 6 - fs * (i + 1) * 1.25).toFixed(2)} Td ${f.encodeText(txt).toString()} Tj ET\n`;
    });
    await pdf.flush(); // écrit les polices
    const stream = ctx.stream(cs, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, r.w, r.h], Resources: { Font: { F1: font.ref, F2: bold.ref } } });
    ap = ctx.register(stream);
  }

  // dictionnaire de signature avec emplacements réservés
  const byteRange = PDFArray.withContext(ctx);
  byteRange.push(PDFNumber.of(0));
  byteRange.push(PDFName.of('**********'));
  byteRange.push(PDFName.of('**********'));
  byteRange.push(PDFName.of('**********'));
  const sigDict = ctx.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'ETSI.CAdES.detached',
    ByteRange: byteRange,
    Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
    M: PDFString.fromDate(now),
    Name: PDFString.of(signer),
    ...(o.reason ? { Reason: PDFString.of(o.reason) } : {}),
    ...(o.location ? { Location: PDFString.of(o.location) } : {}),
    ...(o.contact ? { ContactInfo: PDFString.of(o.contact) } : {}),
  });
  const sigRef = ctx.register(sigDict);
  // nom de champ libre
  const acroExisting = pdf.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const names = new Set<string>();
  const fl = acroExisting?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  for (let i = 0; i < (fl?.size() ?? 0); i++) {
    const t = fl!.lookupMaybe(i, PDFDict)?.lookup(PDFName.of('T'));
    if (t) names.add((t as PDFString).decodeText?.() ?? t.toString());
  }
  let n = 1;
  while (names.has(`Signature${n}`)) n++;
  const widget = ctx.obj({
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    Rect: rect,
    V: sigRef,
    T: PDFString.of(`Signature${n}`),
    F: 132, // imprimable + verrouillé
    P: page.ref,
    ...(ap ? { AP: { N: ap } } : {}),
  });
  const widgetRef = ctx.register(widget);
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (annots) annots.push(widgetRef);
  else page.node.set(PDFName.of('Annots'), ctx.obj([widgetRef]));
  const acro = acroExisting ?? (() => {
    const d = ctx.obj({ Fields: [] });
    pdf.catalog.set(PDFName.of('AcroForm'), d);
    return d;
  })();
  const fields = acro.lookupMaybe(PDFName.of('Fields'), PDFArray) ?? (() => {
    const a = ctx.obj([]);
    acro.set(PDFName.of('Fields'), a);
    return a;
  })();
  fields.push(widgetRef);
  acro.set(PDFName.of('SigFlags'), PDFNumber.of(3));

  // second identifiant de fichier renouvelé à chaque enregistrement (le premier reste celui d'origine)
  const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const oldId = ctx.trailerInfo.ID as PDFArray | undefined;
  const id0 = oldId?.get?.(0) ?? PDFHexString.of(rnd());
  ctx.trailerInfo.ID = ctx.obj([id0, PDFHexString.of(rnd())]);
  const raw = incremental ? saveIncremental(bytes, pdf, before, maxOrig) : await pdf.save({ useObjectStreams: false });
  // repérage des emplacements réservés (dans la partie ajoutée pour un enregistrement incrémental)
  const from = incremental ? bytes.length : 0;
  const txt = new TextDecoder('latin1').decode(raw);
  const m = /\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/g;
  m.lastIndex = from;
  const found = m.exec(txt);
  if (!found) throw new Error('Emplacement de signature introuvable.');
  const brPos = found.index;
  const brLen = found[0].length;
  const contentsTag = `<${'0'.repeat(SIG_BYTES * 2)}>`;
  let start = txt.indexOf(contentsTag, Math.max(from, brPos - 200000));
  if (start < 0) start = txt.indexOf(contentsTag, from);
  if (start < 0) throw new Error('Emplacement de signature introuvable.');
  const end = start + contentsTag.length;
  const ranges = [0, start, end, raw.length - end];
  const brText = `/ByteRange [${ranges.join(' ')}]`;
  if (brText.length > brLen) throw new Error('Document trop volumineux pour la signature.');
  const out = raw.slice();
  out.set(new TextEncoder().encode(brText.padEnd(brLen, ' ')), brPos);

  // signature CMS détachée sur les deux plages
  const signed = new Uint8Array(start + (out.length - end));
  signed.set(out.subarray(0, start), 0);
  signed.set(out.subarray(end), start);
  const der = await buildCms(toBin(signed), key as forge.pki.rsa.PrivateKey, cert, chain, o.tsa);
  const hex = forge.util.bytesToHex(der);
  if (hex.length > SIG_BYTES * 2) throw new Error('Signature trop grande (chaîne de certificats trop longue).');
  out.set(new TextEncoder().encode(hex.padEnd(SIG_BYTES * 2, '0')), start + 1);
  return out;
}

// ------------------------------------------------------------------ certificat mémorisé (facultatif)
import { del, get, set } from 'idb-keyval';
export const saveCert = (p12: Uint8Array, label: string) => set('nova:cert', { p12, label });
export const loadCert = () => get<{ p12: Uint8Array; label: string }>('nova:cert');
export const forgetCert = () => del('nova:cert');

/** CMS SignedData détaché (RFC 5652) pour PAdES : contentType, messageDigest, signing-certificate-v2 ; RSA + SHA-256. */
async function buildCms(data: string, key: forge.pki.rsa.PrivateKey, cert: forge.pki.Certificate, chain: forge.pki.Certificate[], tsa?: string): Promise<string> {
  const { asn1, pki } = forge;
  const U = asn1.Class.UNIVERSAL;
  const T = asn1.Type;
  const oid = (o: string) => asn1.create(U, T.OID, false, asn1.oidToDer(o).getBytes());
  const seq = (v: forge.asn1.Asn1[]) => asn1.create(U, T.SEQUENCE, true, v);
  const set = (v: forge.asn1.Asn1[]) => asn1.create(U, T.SET, true, v);
  const octets = (b: string) => asn1.create(U, T.OCTETSTRING, false, b);
  const int = (n: number) => asn1.create(U, T.INTEGER, false, asn1.integerToDer(n).getBytes());
  const sha256Alg = seq([oid(pki.oids.sha256), asn1.create(U, T.NULL, false, '')]);
  const certAsn1 = pki.certificateToAsn1(cert);
  const certDer = asn1.toDer(certAsn1).getBytes();
  const digest = forge.md.sha256.create().update(data).digest().getBytes();
  const certHash = forge.md.sha256.create().update(certDer).digest().getBytes();
  const attr = (type: string, value: forge.asn1.Asn1) => seq([oid(type), set([value])]);
  const attrs = [
    attr(pki.oids.contentType, oid(pki.oids.data)),
    attr(pki.oids.messageDigest, octets(digest)),
    // signing-certificate-v2 : SEQUENCE { SEQUENCE OF ESSCertIDv2 { certHash } } (SHA-256 par défaut)
    attr('1.2.840.113549.1.9.16.2.47', seq([seq([seq([octets(certHash)])])])),
  ];
  // SET OF en DER : éléments triés par leur encodage
  const sorted = attrs.map((a) => ({ a, d: asn1.toDer(a).getBytes() })).sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : 0)).map((x) => x.a);
  const signedAttrsDer = asn1.toDer(set(sorted)).getBytes();
  const md = forge.md.sha256.create();
  md.update(signedAttrsDer);
  const signature = key.sign(md);
  // dans SignerInfo, les attributs signés sont en [0] IMPLICIT
  const signedAttrsTagged = asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, sorted);
  // émetteur et numéro de série repris tels quels du certificat (même encodage, sinon le signataire n'est pas retrouvé)
  const tbs = (certAsn1.value as forge.asn1.Asn1[])[0].value as forge.asn1.Asn1[];
  const off = tbs[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
  const issuerAndSerial = seq([tbs[off + 2], tbs[off]]);
  const sigFields = [int(1), issuerAndSerial, sha256Alg, signedAttrsTagged, seq([oid(pki.oids.rsaEncryption), asn1.create(U, T.NULL, false, '')]), octets(signature)];
  if (tsa) {
    // PAdES B-T : jeton d'horodatage sur la valeur de signature, en attribut non signé [1]
    const token = await requestTimestamp(tsa, forge.md.sha256.create().update(signature).digest().getBytes());
    sigFields.push(asn1.create(asn1.Class.CONTEXT_SPECIFIC, 1, true, [attr('1.2.840.113549.1.9.16.2.14', token)]));
  }
  const signerInfo = seq(sigFields);
  const signedData = seq([
    int(1),
    set([sha256Alg]),
    seq([oid(pki.oids.data)]),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [certAsn1, ...chain.map((c) => pki.certificateToAsn1(c))]),
    set([signerInfo]),
  ]);
  const contentInfo = seq([oid(pki.oids.signedData), asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [signedData])]);
  return asn1.toDer(contentInfo).getBytes();
}
