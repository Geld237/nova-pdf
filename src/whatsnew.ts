/**
 * « Quoi de neuf » : affiché une fois après chaque mise à jour, avec la liste des nouveautés.
 * Ajouter une entrée en tête de CHANGELOG à chaque version publiée.
 */
import { APP_VERSION } from './update';

export interface ReleaseNote {
  version: string;
  date: string;
  items: string[];
}

export const AUTHOR = 'Georges Eloundou';

export const CHANGELOG: ReleaseNote[] = [
  {
    version: '1.8',
    date: '30 décembre 2026',
    items: [
      '🎥 Présentation avec caméra : votre visage incrusté sur les diapositives (rond, carré, étoile, hexagone, cœur…), où vous voulez, avec un fond flou, une couleur ou une image.',
      '⏺ Enregistrement de la présentation en vidéo (diapositives, dessins, pointeur, caméra et micro) ou en audio seul.',
      '🔁 Un seul bouton « Convertir » : ce PDF vers Word, LaTeX, Excel, PowerPoint, Markdown ou images ; vos fichiers et pages web vers PDF.',
      '📝 PDF vers Word qui garde la mise en page : polices, couleurs, colonnes, tableaux, images, en-têtes et pieds de page.',
      '📐 Nouveau : PDF vers LaTeX, un projet prêt pour Overleaf avec la bibliographie et les citations.',
      '📚 Bibliographie plus fiable : remerciements et annexes écartés, références vérifiées une à une, rapport de contrôle.',
      '🎙 Audio et vidéo vers texte, sur votre appareil, avec sous-titres SRT.',
      '🤖 Qwen 4 proposé avec Ollama.',
    ],
  },
  {
    version: '1.7',
    date: '28 décembre 2026',
    items: [
      'Word, Excel et PowerPoint vers PDF hors ligne, facture électronique Factur-X, niveaux de gris, livret.',
      'Version accessible des PDF, « Facile à lire », voix naturelles hors ligne.',
      'Bibliothèque de références (DOI, arXiv, BibTeX), lien PDF ↔ LaTeX, annotations partagées chiffrées.',
      'Signatures horodatées, déploiement en organisation, catalogue d’extensions.',
    ],
  },
];

const KEY = 'nova:last-seen-version';
const minor = (v: string) => v.split('.').slice(0, 2).join('.');

/** Notes à montrer : toutes les versions publiées depuis la dernière vue (null si rien de neuf ou première installation). */
export function pendingNotes(): ReleaseNote[] | null {
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (seen === APP_VERSION) return null;
  if (!seen) {
    // déjà utilisé avant l'arrivée de cette fenêtre (réglages présents) : mise à jour depuis la 1.7
    let used = false;
    try {
      used = Object.keys(localStorage).some((k) => k.startsWith('nova:') && k !== KEY);
    } catch {
      /* rien */
    }
    if (!used) {
      // première ouverture : on ne dérange pas, on retient la version
      markSeen();
      return null;
    }
    seen = '1.7.0';
  }
  const cmp = (a: string, b: string) => {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  };
  const notes = CHANGELOG.filter((n) => cmp(n.version, minor(seen!)) > 0 && cmp(n.version, minor(APP_VERSION)) <= 0);
  // simple correctif (1.8.0 → 1.8.1) : pas de fenêtre
  return notes.length ? notes : (markSeen(), null);
}

export function markSeen() {
  try {
    localStorage.setItem(KEY, APP_VERSION);
  } catch {
    /* stockage indisponible */
  }
}

/** Vœux de saison (du 15 décembre au 15 janvier). */
export function seasonGreeting(d = new Date()): string | null {
  const m = d.getMonth();
  const day = d.getDate();
  if ((m === 11 && day >= 15) || (m === 0 && day <= 15)) {
    const year = m === 11 ? d.getFullYear() + 1 : d.getFullYear();
    return m === 11 && day <= 26 ? `🎄 Joyeux Noël et bonnes fêtes de fin d'année ! Belle année ${year} à toutes et à tous.` : `🎄 Joyeux Noël, bonnes fêtes et très belle année ${year} à toutes et à tous !`;
  }
  return null;
}
