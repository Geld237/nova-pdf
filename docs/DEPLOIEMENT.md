# Déployer Nova PDF dans une organisation

Nova PDF fonctionne sans compte ni serveur. Une organisation (entreprise, administration, école) peut fixer quelques règles communes à tous les postes avec un fichier **`policy.json`**.

## Où placer `policy.json`

| Installation | Emplacement |
|---|---|
| Version web hébergée par l'organisation | `policy.json` à côté de `index.html` |
| Windows (application de bureau) | `C:\ProgramData\NovaPDF\policy.json` |
| macOS | `/Library/Application Support/NovaPDF/policy.json` |
| Linux | `/etc/nova-pdf/policy.json` |

Le fichier est lu au démarrage. Un fichier absent ou illisible est ignoré : Nova PDF garde alors son comportement normal. Quand une politique est active, « Infos et paramètres » affiche « Géré par … ».

## Contenu

Exemple complet : [`policy.example.json`](policy.example.json).

| Clé | Effet |
|---|---|
| `organisation` | Nom affiché dans les paramètres. |
| `ai.allowCloud` | `false` : l'IA en ligne (Gemini, Groq, OpenRouter…) est retirée et refusée. Seule l'IA locale reste. |
| `ai.ollamaUrl`, `ai.ollamaModel` | Serveur [Ollama](https://ollama.com) partagé de l'organisation (une machine avec une carte graphique sert tous les postes ; les documents ne sortent pas du réseau interne). |
| `ai.provider` | Moteur par défaut : `auto`, `webllm`, `cpu` ou `ollama`. |
| `ai.lock` | `true` : ces réglages ne peuvent pas être changés par l'utilisateur. |
| `disabledTools` | Outils masqués, par identifiant (par exemple `share`, `translate`, `pii`, `facturx`, `reflib`). |
| `extensions.allow` | `false` : installation d'extensions interdite. |
| `extensions.catalog` | Adresse (https) d'un catalogue d'extensions interne, au même format que `public/extensions/catalog.json`. |
| `updates` | `false` : l'application de bureau ne cherche plus de mise à jour (déploiement par le service informatique). |
| `message` | Texte affiché dans les paramètres (contact du support, charte…). |

## Serveur Ollama partagé

Sur le serveur :

```sh
OLLAMA_HOST=0.0.0.0 OLLAMA_ORIGINS="*" ollama serve
ollama pull qwen3.5:9b
```

Placez-le derrière un proxy HTTPS (Caddy, nginx) accessible seulement depuis le réseau interne, puis indiquez son adresse dans `ai.ollamaUrl`.

## Installation silencieuse

- **Windows** : `Nova.PDF_x.y.z_x64-setup.exe /S` (NSIS) ou `msiexec /i Nova.PDF_x.y.z_x64_fr-FR.msi /qn`.
- **macOS** : copier `Nova PDF.app` dans `/Applications`.
- **Linux** : paquet `.deb` ou `.rpm`, ou l'AppImage.

## Extensions de l'organisation

Un catalogue est un fichier JSON :

```json
{ "name": "Extensions de l'organisation",
  "extensions": [ { "id": "mon-outil", "name": "Mon outil", "description": "…", "version": "1.0", "file": "mon-outil.js" } ] }
```

Les fichiers `.js` sont placés à côté du catalogue. Le format d'une extension est décrit dans `src/extensions.ts` ; des exemples sont dans `public/extensions/`.
