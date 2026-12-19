export type ToolId =
  | 'select'
  | 'hand'
  | 'highlight'
  | 'underline'
  | 'strike'
  | 'ink'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'text'
  | 'note'
  | 'signature'
  | 'redact'
  | 'whiteout'
  | 'measure'
  | 'field'
  | 'stamp'
  | 'edittext'
  | 'image'
  | 'move'
  | 'eraser'
  | 'snapshot';

export type AnnKind =
  | 'highlight'
  | 'underline'
  | 'strike'
  | 'ink'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'text'
  | 'note'
  | 'image'
  | 'redact'
  | 'whiteout'
  | 'measure'
  | 'field'
  | 'textedit';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Une annotation. Toutes les coordonnées sont exprimées dans l'espace du
 * viewport pdf.js à l'échelle 1 (origine en haut à gauche de la page affichée).
 */
export interface Annotation {
  id: string;
  page: number; // index 0-based
  kind: AnnKind;
  color: string;
  opacity: number;
  strokeWidth: number;
  rects?: Rect[]; // highlight / underline / strike
  rect?: Rect; // rect / ellipse / text / note / image / redact
  points?: [number, number][]; // ink / arrow
  text?: string; // texte saisi ou texte surligné
  fontSize?: number;
  dataUrl?: string; // image (signature, tampon)
  fieldType?: 'text' | 'checkbox' | 'signature' | 'dropdown' | 'radio' | 'date' | 'multiline'; // champ de formulaire à créer
  options?: string[]; // liste déroulante / boutons radio : choix possibles
  group?: string; // boutons radio : nom du groupe
  fieldName?: string;
  bg?: string; // couleur de fond (texte modifié)
  fontFamily?: string; // 'sans' | 'serif' | 'mono' | 'custom:…'
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right';
  original?: string; // texte d'origine remplacé
  /** instant d'un enregistrement audio pendant lequel l'annotation a été posée */
  audio?: { rec: string; t: number };
  /** texte saisi avant le retour à la ligne automatique (pour le rouvrir tel quel) */
  raw?: string;
  createdAt: number;
}

export interface PageText {
  page: number;
  text: string;
}

export interface OutlineItem {
  title: string;
  page: number | null;
  items: OutlineItem[];
}

export interface SearchHit {
  page: number;
  snippet: string;
  index: number;
}
