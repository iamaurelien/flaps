# AGENTS.md — Flaps

Flaps : PWA mobile-first de suivi de vols, perso, auto-hébergée (un conteneur Docker, SQLite). Look « tableau split-flap ». Licence PolyForm Noncommercial 1.0.0 (toujours dire « source-available », jamais « open source »).
Inspiré de Flighty, aucun code ni asset copié. Budget d'exploitation : 0 $/mois.

## Règles absolues
- Aucun secret, clé ou PNR réel dans le code, les tests, les logs, les captures, les PR. Config via `.env` (modèle : `.env.example`).
- Aucune donnée perso (IP, hôte, e-mail, chemin serveur, identifiant) dans le dépôt : `npm run check:privacy` et le job CI `secrets` (gitleaks) bloquent tout merge.
- Pas d'achat, pas de domaine, pas de service payant. Pas de dépendance à une API payante.
- Tout changement = branche + PR. Jamais de push sur `main`. Une PR = un jalon (voir `docs/JALONS.md`).
- Sobriété : lire le minimum, pas de refactor hors périmètre du jalon, pas de boucle d'itération visuelle ouverte (max 3 allers-retours par écran).

## Stack figée (ne pas rediscuter, ADR requis pour changer)
- Node 24, TypeScript strict, npm (un seul package, pas de monorepo). Dossiers : `src/server`, `src/web`, `src/sw`, `src/shared`, `src/mock`.
- Serveur : Hono + `@hono/node-server`. Base : `node:sqlite` direct (WAL), migrations SQL numérotées dans `src/server/db/migrations`. Pas d'ORM.
- Front : Preact 11 + Vite + CSS natif (variables CSS). Pas de React, Tailwind, Framer Motion, Lucide.
- Carte et globe : MapLibre GL JS 6, projection globe, UN seul schéma de tuiles : OpenFreeMap (OpenMapTiles), en ligne. Pas de PMTiles ni de mode hors-ligne en V1.
- Auth : passkeys (SimpleWebAuthn), mono-utilisateur, session cookie révocable. Tout `/api/*` hors `/healthz` et flux d'enrôlement exige une session.
- Push : Web Push VAPID, payload Declarative Web Push (`web_push: 8030`, `navigate` obligatoire) avec repli Service Worker.
- Tests : Vitest (unitaires + serveur), Playwright (WebKit + Chromium, viewport 390x844) pour les parcours.
- Outil : Biome (lint + format).

## Commandes (tout doit passer avant de finir)
- `npm run dev` / `npm run dev:mock` (fournisseur factice)
- `npm run lint` · `npm run typecheck` · `npm test` · `npm run test:e2e` · `npm run check:privacy` · `npm run check:licenses` · `npm run build`
- Docker : `docker compose build && docker compose up -d`, puis `curl -f localhost:8791/healthz`.

## Critères d'acceptation (mesurables)
- CI verte (lint, typecheck, test, check:privacy, check:licenses, secrets, build, build Docker) avant merge. Pas de test supprimé ou désactivé pour passer.
- Chaque PR liste ses critères du jalon, cochés avec la commande ou la mesure qui le prouve.
- Couverture : `src/shared` (maths géodésiques, BCBP, iCal, stats) ≥ 90 % lignes. Tout bug corrigé = un test de non-régression.
- Image Docker ≤ 300 Mo, démarrage ≤ 5 s, RAM au repos ≤ 150 Mo.
- JS initial ≤ 150 Ko gzip hors chunk MapLibre (chargé à la demande). Lighthouse mobile : a11y ≥ 95, PWA installable.
- Aucune requête sortante non listée dans `docs/PROVIDERS.md` ; test qui échoue sinon.

## Données de vol
- Interface unique `FlightProvider` dans `src/server/providers/`. UN seul fournisseur actif à la fois (`FLAPS_PROVIDER` = `fake` | `adsblol` | `airplaneslive` | `opensky`). Jamais de mélange ni de repli automatique entre fournisseurs.
- Sources autorisées sans clé : adsb.lol, airplanes.live, OpenSky (anonyme), NOAA aviationweather.gov (via proxy serveur, User-Agent identifiable), adsbdb (recherche ponctuelle, pas de moisson), OurAirports (domaine public).
- Pas d'horaires prévus sans clé : saisis à l'ajout du vol ; retard calculé après décollage. Clés BYOK (FlightAware, AeroDataBox) : hors V1, aucune dépendance à ces API.
- Garde de quota : jamais plus de 400 requêtes/jour par source ; intervalle de suivi en vol ≥ 120 s ; compteur persistant testé.
- `FakeProvider` (`src/mock/`) : déterministe, horloge injectable (`FLAPS_NOW`), jeu de vols fixes : 3 en J0, étendu à 12 en J2 (AF1234 CDG→JFK, retard +25 min, annulé, détourné, etc.). Tous les tests et le dev tournent dessus, sans réseau.
- Crédits visibles dans l'app : adsb.lol (ODbL), OpenStreetMap/OpenFreeMap, NOAA, OurAirports.

## Licences des dépendances
- Autorisées : MIT, Apache-2.0, BSD-2/3, ISC, 0BSD, CC0, Unlicense, BlueOak, domaine public, SIL OFL 1.1 (polices), CC-BY-4.0 et ODC-By (données, avec crédit), ODbL (données externes consommées en ligne, crédit affiché, aucune base redistribuée).
- Exception : LGPL uniquement pour `@img/sharp-libvips-*` en devDependency (génération d'icônes au build, jamais embarqué dans l'image) ; MPL-2.0 uniquement pour `lightningcss` / `lightningcss-*` en devDependency (dépendance transitive de Vite 8, build uniquement, jamais embarqué).
- Interdites : GPL, AGPL, SSPL, BUSL, licence inconnue. Ne jamais copier de code de trackers GPL (AirTrail, JetLog…).
- `npm run check:licenses` lit l'arbre complet et échoue sur tout hors liste. Lancer avant toute PR qui touche `package*.json`.

## UI (obligatoire pour tout écran)
- Lire `DESIGN.md` avant toute UI. Skills de design à invoquer quand l'agent en dispose : `design-taste-frontend`, `emil-design-eng`, `anti-ui-slop`, `impeccable` (sans moteur ni scripts téléchargés), `web-design-guidelines` en revue finale.
- Direction : calme, exact, tactile. Cockpit nocturne + tableau mécanique. Polices : B612 Mono (codes IATA, heures, portes), IBM Plex Sans ou Public Sans (texte), auto-hébergées, OFL.
- Interdits : dégradés violet-bleu, bleu et vert Tailwind par défaut, ombres colorées, glassmorphism, titres serif crème/terracotta, cartes toutes identiques, émojis comme icônes, texte creux (« seamless », « powerful »).
- Deux moments « delight » à soigner au maximum : le GLOBE et le PASSEPORT. Le reste reste neutre.
- Mobile d'abord (390 px) : `viewport-fit=cover`, safe areas, cibles ≥ 44 px, `prefers-reduced-motion` respecté, animation uniquement `transform`/`opacity`, 60 fps visé sur iPhone.
- Pas de haptique en V1. Textes FR et ES relus par le mainteneur ; pas de texte en dur hors `src/shared/i18n`.
- Le globe : ne pas utiliser `cameraForBounds` ni `maxBounds` en projection globe ; calculer centre/zoom à la main.

## Sécurité et données perso
- PNR, sièges, noms = données sensibles : jamais dans les logs ni les notifications push (les notifications push ne contiennent que numéro de vol, aéroports, statut et retard éventuel ; les logs ne contiennent ni PNR ni itinéraire). Cookies `HttpOnly`, `Secure`, `SameSite=Lax`. Rate-limit sur l'auth. CSP stricte, pas de script inline.
- Conteneur : utilisateur non-root, `read_only`, `cap_drop: ALL`, `no-new-privileges`, volume unique `./data:/app/data`.
- Écoute en `0.0.0.0` interdite hors conteneur sans `ALLOW_PUBLIC_BIND=1`. Derrière un reverse proxy : `TRUSTED_PROXIES` précis.

## Déploiement (résumé ; détail dans `docs/INSTALL.md`)
- Docker Compose, un service `flaps`, port 8791. Jamais de systemd. Derrière le reverse proxy HTTPS existant de l'hôte (Caddy, nginx…) ; ne jamais lancer un second reverse proxy sur les mêmes ports ni toucher aux services voisins.
- Jamais de mise en ligne avant : sauvegarde testée + HTTPS valide + feu vert explicite du propriétaire.
- Mise à jour et retour arrière : `git pull`, `docker compose build`, `up -d`, healthcheck ; script `deploy/deploy.sh` prévu en J8.

## Process de dev (Codync)
- Le travail se fait par tâches Codync (une tâche = un jalon ou un correctif), avec Kiro CLI et Google Antigravity comme agents de secours. Chaque tâche travaille dans un dossier du dépôt, de préférence un worktree git dédié (`git worktree add ../flaps-<branche> -b <branche>`), jamais directement sur `main`.
- Déroulé : branche → commits → vérifications (`npm run lint`, `npm run typecheck`, `npm test`, `npm run check:privacy`, `npm run check:licenses`, `npm run build`) → PR GitHub → revue par un relecteur distinct de l'auteur (autre tâche ou agent) → corrections → merge par le propriétaire une fois la CI verte.
- Un worktree se supprime après merge (`git worktree remove <dossier>`). Aucune tâche ne pousse sur `main` ni ne force-push.

## Revue et PR
- Auteur ≠ relecteur : toute PR est relue par un relecteur distinct de l'auteur.
- Titre : `J<n>: <objet>`. Corps : critères cochés, risques. Une PR ≤ 800 lignes utiles hors tests, lockfile et fixtures (docs comprises).
- Un ADR court (≤ 15 lignes) dans `docs/adr/` pour chaque décision d'architecture ou de dépendance majeure.
