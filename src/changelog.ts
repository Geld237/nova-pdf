/**
 * Nouveautés de chaque version, affichées une fois après la mise à jour
 * (et à tout moment dans Infos → Nouveautés).
 */
export const UPDATE_AUTHOR = 'Georges Eloundou';

export interface Release {
  version: string;
  date: string; // AAAA-MM-JJ
  items: string[];
}

export const CHANGELOG: Release[] = [
  {
    version: '1.8.2',
    date: '2026-12-30',
    items: [
      'Après chaque mise à jour, Nova PDF affiche ce qui a changé.',
      'Historique des nouveautés dans Infos → Nouveautés.',
    ],
  },
  {
    version: '1.8.1',
    date: '2026-12-30',
    items: ['Caméra et micro autorisés dans les applications Android, iPhone, iPad et Mac.'],
  },
  {
    version: '1.8.0',
    date: '2026-12-30',
    items: [
      'Présentation : caméra incrustée (rond, carré, étoile, hexagone, cœur), dans un coin ou n’importe où, arrière-plan flou ou remplacé.',
      'Présentation : enregistrement vidéo (diapositives, annotations, pointeur, caméra et micro) ou audio seul.',
      'Un seul outil « Convertir » : ce PDF vers un autre format, fichiers vers PDF, audio vers texte.',
      'PDF vers Word qui garde la mise en page : polices, couleurs, colonnes, tableaux, images, en-têtes et pieds de page.',
      'PDF vers LaTeX : projet prêt pour Overleaf, avec la bibliographie et les citations.',
      'Transcription d’un audio ou d’une vidéo sur l’appareil (Whisper), sous-titres SRT.',
      'Bibliographie plus fiable : remerciements, annexes et notes écartés, rapport de vérification.',
      'Qwen 4 proposé avec Ollama.',
    ],
  },
  {
    version: '1.7.0',
    date: '2026-12-28',
    items: [
      'Word, Excel, PowerPoint et pages web vers PDF hors ligne ; facture électronique Factur-X.',
      'Version accessible (PDF/UA), « Facile à lire », voix naturelles hors ligne.',
      'Bibliothèque de références (DOI, arXiv, BibTeX), articles rétractés signalés, lien avec LaTeX (SyncTeX).',
      'Signatures horodatées, règles pour les organisations, catalogue d’extensions.',
    ],
  },
];

const cmp = (a: string, b: string) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

const KEY = 'nova:seen-version';

/** Versions publiées depuis la dernière ouverture (vide au premier lancement ou si rien de neuf). */
export function unseenReleases(current: string): Release[] {
  let seen: string | null = null;
  try {
    seen = localStorage.getItem(KEY);
  } catch {
    return [];
  }
  if (!seen) {
    // déjà utilisé avant l'arrivée de ce message (versions ≤ 1.8.1) : on annonce les dernières nouveautés
    try {
      const used = Object.keys(localStorage).some((k) => k.startsWith('nova:') && k !== KEY);
      if (used) return CHANGELOG.filter((r) => cmp(r.version, '1.7.0') > 0 && cmp(r.version, current) <= 0);
    } catch {
      /* stockage indisponible */
    }
    // premier lancement : rien à annoncer
    try {
      localStorage.setItem(KEY, current);
    } catch {
      /* stockage indisponible */
    }
    return [];
  }
  if (cmp(current, seen) <= 0) return [];
  return CHANGELOG.filter((r) => cmp(r.version, seen!) > 0 && cmp(r.version, current) <= 0);
}

export function markSeen(current: string) {
  try {
    localStorage.setItem(KEY, current);
  } catch {
    /* stockage indisponible */
  }
}
