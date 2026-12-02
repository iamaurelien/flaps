# ADR 0003 — Service Worker maison et génération d'icônes sans module natif

- **Statut** : accepté (J1b)
- **Contexte** : Flaps doit être installable comme PWA (manifest, icônes PNG 192/512/maskable/180, Service Worker) sans dépendance native (`sharp`) ni plugin opaque (Workbox) et sans jamais mettre en cache `/api/*`.
- **Décision** :
  1. Un Service Worker minimal (`src/sw/sw.ts`) compilé par Vite (`scripts/build-sw.ts`) à partir de `.vite/manifest.json` (précache coque uniquement, bypass strict de `/api/*` et `/healthz`, mise à jour contrôlée par `SKIP_WAITING` via bandeau utilisateur).
  2. Vérification automatique post-build (`scripts/verify-sw.ts`) exécutée à chaque `npm run build` : complétude du précache, 0 route `/api`, repli hors-ligne `/`, taille JS initiale ≤ 150 Ko gzip.
  3. Génération ponctuelle des icônes PNG depuis `favicon.svg` via Playwright (`scripts/gen-icons.ts`, dev uniquement), PNG committées.
- **Conséquences** : zéro binaire natif, zéro dépendance runtime ajoutée, image Docker inchangée (≤ 300 Mo), comportement SW entièrement testable sans réseau.
