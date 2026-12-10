# Feuille de route

Nova PDF couvre aujourd'hui l'essentiel de ce que font les lecteurs du marché. Voici ce qui vient ensuite, du plus proche au plus prospectif.

## v0.1 — disponible ✅
Lecture, recherche, annotations, formulaires, signature, organisation des pages, fusion/découpe, filigrane, numérotation, OCR local, caviardage réel, export, comparaison de versions, mode lecture, lecture à voix haute, carnet multi-documents, IA locale (résumé, Q&R citées, explication, traduction, fiches).

## v0.2 — disponible ✅
Panneau de notes, panneau Infos & paramètres avec mises à jour, chiffrement AES-256 et déverrouillage, tampons, mesure, correcteur blanc, création de champs de formulaire, compression forte, réparation, recadrage, pages par feuille, format de page, signets, pièces jointes, préférences d'affichage, aplatissement, export Word/HTML, extraction d'images, PDF vierge et texte → PDF, scan caméra, sauvegarde/restauration des données.

## v0.3 — disponible ✅
Logo chat, applications Windows (.exe/.msi), macOS (.dmg universel), Linux (AppImage/deb/rpm) avec association des fichiers .pdf, Android (.apk) et iOS (.ipa) avec « Ouvrir avec », publication automatique des installeurs, vérification des nouvelles versions dans l'app.

## v0.4 — disponible ✅
Bibliothèque (dossiers, étiquettes, recherche plein texte), IA multi-documents (comparaison de contrats, revue de littérature), fiches à répétition espacée et quiz, anonymisation automatique, profil de remplissage, traduction côte à côte, podcast, mode présentation avec laser, police dyslexie et règle de lecture, références BibTeX/RIS et aperçu au survol, scanner avec redressement, commandes vocales et dictée, raccourcis d'application, connexion pair-à-pair par QR (synchronisation, relecture en direct, demande de signature).

## v0.8 — disponible ✅
Bouton « Arrêter » fiable pour toutes les tâches d'IA (résumé, QCM, fiches, traduction, podcast, anonymisation) et arrêt global dans la barre d'état ; mise en forme du texte inséré (police, taille, gras, italique, souligné, alignement, couleur, fond) et modification d'un texte déjà posé ; carte des couleurs (palette, spectre, couleurs récentes, code hex, pipette) ; un clic gauche ou droit au milieu du document referme les panneaux de droite et de gauche.

## v0.9 — disponible ✅
Thèmes sépia et contraste élevé, couleur d'accent ; inspecteur pour modifier une annotation après coup (couleur, épaisseur, opacité, dupliquer) ; styles de texte enregistrés et polices personnelles (.ttf/.otf) intégrées au PDF ; tâches d'IA en arrière-plan avec file d'attente et notification de fin ; résumé progressif chapitre par chapitre ; comparaison visuelle de deux versions (mots ajoutés/supprimés, différences d'image) ; vue présentateur sur deux écrans (diapo suivante, notes, minuteur) ; recherche par le sens dans la bibliothèque ; tampons et signatures datés à la minute ; export en images (PNG/JPG/WebP, résolution, ZIP) et capture de zone.

## v1.0 — disponible ✅
Traitement par lots (plusieurs PDF × OCR, en-tête/pied, Bates, filigrane, recadrage, compression, aplatissement, métadonnées, PDF/A, protection, signature, conversion ; résultat en ZIP) ; reconnaissance automatique des champs d'un formulaire « papier » (lignes, cadres, cases à cocher), listes déroulantes et boutons radio, export/import des réponses en Excel/CSV, extraction des réponses de nombreux formulaires ; en-têtes et pieds de page à variables et numérotation Bates ; conversion PDF → Excel (tableaux détectés), PowerPoint et Word structuré (titres, gras, tableaux) ; IA : carte mentale exportable, corriger / reformuler une sélection, revue de contrat selon le point de vue, pages web et textes collés comme sources ; signature numérique par certificat (PAdES, .p12/.pfx, ou certificat personnel) ; export PDF/A-2b ; coller une image ou un texte (Ctrl+V) sur la page ou comme nouvelle page.

## v1.1 — disponible ✅
Assistant qui agit (« compresse, ajoute un pied de page Bates et signe » → plan validé puis exécuté) ; grille de clauses personnelle pour vérifier chaque contrat ; échéances d'un contrat vers l'agenda (.ics, rappels 7 j et 1 j avant) ; lecture à voix haute surlignée mot à mot, sur la page et en mode lecture ; définition d'un mot, d'un sigle ou d'une référence au double-clic, tirée du document ; factures, tickets et relevés bancaires vers Excel (un document ou un dossier entier) ; repérage des incohérences de chiffres entre les pages ; niveau de lecture réglable (simplifié, très simple, expert).

## v1.2 — disponible ✅
Signatures multiples : chaque nouvelle signature est ajoutée par enregistrement incrémental, les précédentes restent valides ; enregistrement audio synchronisé (cours, réunion) relié aux annotations ; traduction d'un PDF en gardant sa mise en page ; continuité entre appareils (reprendre à la même page, lecture suivie) ; questions sur une image et graphique → Excel avec un modèle de vision local ; détecteur de falsification (signatures vérifiées, révisions, chiffres dans une police isolée) ; empreinte d'authenticité par QR code ; examen oral (questions lues, réponse au micro, correction) ; planning de révision jusqu'à l'examen (.ics) ; remplissage d'un formulaire à la voix ; création d'un formulaire PDF en une phrase.

## Prochaines idées 💡
- [ ] Validation PDF/A intégrée (veraPDF) et intégration des polices standard manquantes
- [ ] Word / Excel / PowerPoint → PDF hors ligne
- [ ] Modification du texte avec ré-agencement automatique des paragraphes
- [ ] **Widgets natifs** d'écran d'accueil (Android AppWidget, iOS WidgetKit) : derniers documents, fiches du jour
- [ ] **Reconnaissance vocale 100 % locale** (Whisper en WebGPU)
- [ ] Relecture à plus de deux appareils, curseurs des autres relecteurs
- [ ] Détection des signatures manquantes
- [ ] Surlignage synchronisé avec la lecture à voix haute
- [ ] **Extensions** : API de plugins pour ajouter des outils

## v0.4 — compléter les fondamentaux
- [ ] Déplacer / redimensionner / modifier une annotation existante
- [ ] Annotations natives éditables (Highlight, Ink, Square…) en plus de l'aplatissement
- [ ] Import / export XFDF des commentaires
- [ ] Recherche avancée : expressions régulières, tous les onglets ouverts
- [ ] Édition du texte existant du PDF
- [ ] Mesure de surfaces et de périmètres
- [ ] Conversion Office → PDF locale (LibreOffice WebAssembly)
- [ ] Linéarisation (affichage web rapide), extraction des images non JPEG
- [ ] Actions en lot (appliquer une suite d'outils à plusieurs fichiers)
- [ ] Internationalisation (anglais, espagnol…)

## v0.5 — lecture augmentée
- [ ] **Recherche sémantique** avec embeddings locaux (transformers.js) en plus de BM25
- [ ] **Vision locale** : expliquer un graphique, un tableau ou une formule (modèle multimodal WebGPU)
- [ ] Reflow intelligent des PDF à colonnes, tableaux et formules (mobile)
- [ ] Références et notes de bas de page en aperçu au survol, même sans lien dans le PDF
- [ ] Extraction de tableaux vers CSV / Excel
- [ ] Répétition espacée des fiches de révision générées
- [ ] Graphe de connaissances reliant les annotations de tous les documents

## v0.6 — accessibilité et conformité
- [ ] Vérification et balisage PDF/UA assisté par IA (European Accessibility Act)
- [ ] Génération de textes alternatifs pour les images
- [ ] Export PDF/A pour l'archivage
- [ ] Signature électronique certifiée (PAdES), vérification des signatures, prépresse (PDF/X)
- [ ] Demande de signatures à des tiers sans serveur (lien P2P chiffré)

## v1.0 — partout
- [ ] Publication sur Microsoft Store, Mac App Store, Google Play et App Store
- [ ] Scan mobile avec détection des bords et correction de perspective
- [ ] **Collaboration temps réel pair-à-pair** chiffrée de bout en bout (CRDT / WebRTC), sans serveur
- [ ] Synchronisation optionnelle des annotations via un dossier choisi (Drive, Nextcloud…)
- [ ] Extensions (plugins) pour ajouter des outils
- [ ] Agent documentaire local : « remplis ce formulaire à partir de ce document », « compare ces 5 contrats »

Vous voulez aider sur un de ces points ? Ouvrez une *issue* pour en discuter.
