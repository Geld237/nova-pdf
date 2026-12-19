/* Polices libres intégrées à Nova PDF (Google Fonts, licence OFL) : affichées à l'écran et
   intégrées au PDF (sous-ensemble des caractères utilisés), sans connexion. Seul l'alphabet latin
   (français, langues européennes) est fourni. */

const FILES = import.meta.glob('/node_modules/@fontsource/{roboto,open-sans,lato,montserrat,poppins,raleway,nunito,inter,oswald,merriweather,lora,playfair-display,eb-garamond,pt-serif,roboto-mono,source-code-pro,caveat,dancing-script,great-vibes,opendyslexic}/files/*-latin-{400,700}-{normal,italic}.woff', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface BundledFont {
  id: string;
  label: string;
  pkg: string;
  group: 'Sans empattement' | 'Avec empattement' | 'Chasse fixe' | 'Manuscrite' | 'Lisibilité';
  fallback: string;
}

export const BUNDLED_FONTS: BundledFont[] = [
  { id: 'f:inter', label: 'Inter', pkg: 'inter', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:roboto', label: 'Roboto', pkg: 'roboto', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:open-sans', label: 'Open Sans', pkg: 'open-sans', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:lato', label: 'Lato', pkg: 'lato', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:montserrat', label: 'Montserrat', pkg: 'montserrat', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:poppins', label: 'Poppins', pkg: 'poppins', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:raleway', label: 'Raleway', pkg: 'raleway', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:nunito', label: 'Nunito', pkg: 'nunito', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:oswald', label: 'Oswald (condensée)', pkg: 'oswald', group: 'Sans empattement', fallback: 'sans-serif' },
  { id: 'f:merriweather', label: 'Merriweather', pkg: 'merriweather', group: 'Avec empattement', fallback: 'serif' },
  { id: 'f:lora', label: 'Lora', pkg: 'lora', group: 'Avec empattement', fallback: 'serif' },
  { id: 'f:playfair-display', label: 'Playfair Display', pkg: 'playfair-display', group: 'Avec empattement', fallback: 'serif' },
  { id: 'f:eb-garamond', label: 'Garamond', pkg: 'eb-garamond', group: 'Avec empattement', fallback: 'serif' },
  { id: 'f:pt-serif', label: 'PT Serif', pkg: 'pt-serif', group: 'Avec empattement', fallback: 'serif' },
  { id: 'f:roboto-mono', label: 'Roboto Mono', pkg: 'roboto-mono', group: 'Chasse fixe', fallback: 'monospace' },
  { id: 'f:source-code-pro', label: 'Source Code Pro', pkg: 'source-code-pro', group: 'Chasse fixe', fallback: 'monospace' },
  { id: 'f:caveat', label: 'Caveat', pkg: 'caveat', group: 'Manuscrite', fallback: 'cursive' },
  { id: 'f:dancing-script', label: 'Dancing Script', pkg: 'dancing-script', group: 'Manuscrite', fallback: 'cursive' },
  { id: 'f:great-vibes', label: 'Great Vibes', pkg: 'great-vibes', group: 'Manuscrite', fallback: 'cursive' },
  { id: 'f:opendyslexic', label: 'OpenDyslexic', pkg: 'opendyslexic', group: 'Lisibilité', fallback: 'sans-serif' },
];

const byId = new Map(BUNDLED_FONTS.map((f) => [f.id, f]));
export const isBundled = (id?: string) => !!id && byId.has(id);
const familyName = (f: BundledFont) => `Nova ${f.label.replace(/\s*\(.*\)$/, '')}`;

/** Fichier de la variante demandée (repli sur la variante disponible la plus proche). */
export function bundledUrl(id: string, bold = false, italic = false): string | undefined {
  const f = byId.get(id);
  if (!f) return undefined;
  const pick = (w: number, s: string) => FILES[`/node_modules/@fontsource/${f.pkg}/files/${f.pkg}-latin-${w}-${s}.woff`];
  return pick(bold ? 700 : 400, italic ? 'italic' : 'normal') ?? pick(bold ? 700 : 400, 'normal') ?? pick(400, italic ? 'italic' : 'normal') ?? pick(400, 'normal');
}

const loaded = new Map<string, Promise<void>>();
/** Charge la police à l'écran (4 variantes), une seule fois. */
export function ensureFont(id: string): Promise<void> {
  const f = byId.get(id);
  if (!f) return Promise.resolve();
  if (!loaded.has(id)) {
    const fam = familyName(f);
    const p = Promise.all(
      ([[false, false], [true, false], [false, true], [true, true]] as const).map(async ([b, i]) => {
        const url = bundledUrl(id, b, i);
        if (!url) return;
        const face = new FontFace(fam, `url(${url}) format('woff')`, { weight: b ? '700' : '400', style: i ? 'italic' : 'normal' });
        document.fonts.add(await face.load());
      }),
    ).then(() => undefined).catch(() => undefined);
    loaded.set(id, p);
  }
  return loaded.get(id)!;
}

export function bundledCss(id: string): string {
  const f = byId.get(id)!;
  void ensureFont(id);
  return `"${familyName(f)}", ${f.fallback}`;
}

/** Octets de la police pour l'intégrer au PDF. */
export async function bundledBytes(id: string, bold: boolean, italic: boolean): Promise<Uint8Array | null> {
  const url = bundledUrl(id, bold, italic);
  if (!url) return null;
  const r = await fetch(url);
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
}
