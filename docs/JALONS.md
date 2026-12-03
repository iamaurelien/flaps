# Jalons et stack Flaps

## Stack figée
| Sujet | Choix | Pourquoi |
|---|---|---|
| UI | **Preact 11** (pas React), Vite 8, CSS natif | bundle léger sur iPhone ; pas de Tailwind/Framer/Lucide/Vaul |
| Serveur | Node 24, Hono, TypeScript strict, npm, un seul package | pas de monorepo ni pnpm ; zéro module natif |
| Base | `node:sqlite` direct, WAL, migrations SQL numérotées | pas de Drizzle bêta ni de module natif |
| Carte/globe | MapLibre 6 (globe) + **un seul schéma : OpenFreeMap / OpenMapTiles**, en ligne | PMTiles et offline retirés de V1 (schéma incompatible, taille réelle ~60 Mo) |
| Auth | passkeys SimpleWebAuthn, mono-utilisateur, enrôlement par CLI (`approve-setup`), sessions révocables, dès J0 | réponse à l'incohérence n°9 de la revue |
| PWA/push | Service Worker maison (vite), Web Push VAPID, payload Declarative Web Push iOS 18.4+ avec repli SW | |
| Données | un fournisseur actif à la fois (`FLAPS_PROVIDER`), sans clé : adsb.lol par défaut ; `fake` pour dev/tests | licence AeroAPI écartée de V1 (pas de mélange) |
| Météo | NOAA METAR/TAF via proxy serveur, cache 10 min | CORS bloqué côté navigateur |
| Tests | Vitest + Playwright (WebKit/Chromium 390x844) ; checklist iPhone limitée à push et mode standalone | |
| Docker | image multi-étapes `node:24-slim`, non-root, `read_only`, port 8791, volume `./data` | construite en CI, empreinte minimale |
| Polices/tokens | B612 Mono + IBM Plex Sans (OFL, auto-hébergées) ; accent décidé en J1 (pas le bleu Tailwind par défaut) | revue n°15 |
| Retiré de V1 | haptique, offline, Live Share, mode cabine, landing, MCP, EU261, correspondances, photo d'appareil, BYOK | décisions du propriétaire |


## Jalons
- **J-1 Init repo (PR #1, léger) — ✅ fait** : README, LICENSE PolyForm-Noncommercial-1.0.0, AGENTS.md, DESIGN.md squelette, .gitignore, `docs/JALONS.md`. Critères : fichiers présents ; AGENTS.md < 150 lignes (`wc -l`) ; aucune mention de l'ancien nom du projet.
- **J0 Socle (PR #2, moyen) — ✅ fait** : scaffold Node 24/Hono/Preact/Vite/Biome/Vitest, `/healthz`, passkeys + sessions, CI GitHub Actions, `check:licenses`, Dockerfile + compose, `FakeProvider` minimal (3 vols fixes), `.env.example`. Critères livrés : `npm run lint && npm run typecheck && npm test && npm run check:licenses && npm run build` verts en CI ; `GET /healthz` = 200 sans session, `GET /api/me` = 401 sans session (test serveur) ; enrôlement + connexion passkey passent en test serveur (authentificateur virtuel), session révoquée rejetée ; `check:licenses` échoue sur un paquet GPL de test et passe sur l'arbre réel ; image ≤ 300 Mo, conteneur non-root + `read_only` démarre et `curl localhost:8791/healthz` = 200 (CI) ; zéro déploiement en ligne.
- **J1 Coque PWA + design (J1a + J1b, moyen) — ✅ fait** : manifest, SW maison compilé par Vite (précache coque, zéro cache `/api`), icônes PNG 192/512/maskable/180, tokens, polices OFL auto-hébergées, composant split-flap, navigation (Vols, Globe, Passeport, Réglages). Critères : Lighthouse mobile a11y ≥ 95 et PWA installable (CI) ; JS initial ≤ 150 Ko gzip ; `prefers-reduced-motion` testé ; captures Playwright 375/390 px sans défilement horizontal ; checklist iPhone (standalone, safe areas) à cocher par le propriétaire avant JD.
- **JD Mise en ligne privée (léger)** : après J1 seulement, **et** sauvegarde + pare-feu validés, **et** feu vert explicite du propriétaire. Critères : `https://<domaine>/healthz` = 200, passkey enrôlé depuis l'iPhone, app installée sur l'écran d'accueil, rollback testé une fois, sauvegarde restaurée une fois sur un dossier temporaire.
- **J2 Vols (J2a + J2b, léger) — ✅ fait** : modèle vols/trajets, ajout (numéro + date + horaires prévus saisis), liste à venir/passées, couche 0 (OurAirports + GeoNames, fuseaux), recherche `adsbdb` côté serveur (cache SQLite + quota 400/j UTC), écrans Vols et Ajout. Critères livrés : ajout de AF1234 sur `fake` persisté (unit + e2e Playwright 390×844) ; jeu de 12 vols fixes et tri §9 vérifiés ; migrations rejouables ; couverture `src/shared` ≥ 90 % ; JS initial ≤ 150 Ko gzip sans données aéroports dans le bundle web ; captures 375/390 px dans `docs/screenshots/j2/`.
- **J3 Globe, delight n°1 (lourd, J3a et J3b fusionnés, J3c en revue)** : globe MapLibre, arcs géodésiques, vol actif, fiche en feuille basse. Critères : chunk MapLibre ≤ 450 Ko gzip chargé à la demande ; 200 arcs sans image > 33 ms en trace Playwright/Chromium throttlé ; aucun `cameraForBounds`/`maxBounds`/`fitBounds` (grep CI) ; 3 allers-retours visuels max ; relecture UI skills (`web-design-guidelines`) sans point bloquant.
- **J4 Fournisseur + suivi + météo (lourd)** : adaptateur adsb.lol, planificateur, garde de quota, NOAA, retard après décollage. Critères : simulation 24 h sur horloge factice : ≤ 400 requêtes/jour, intervalle en vol ≥ 120 s, un seul fournisseur actif (test) ; scénario `fake` programmé→parti→atterri avec retard +25 min affiché ; toute requête sortante hors `docs/PROVIDERS.md` fait échouer le test.
- **J5 Push (moyen)** : abonnement VAPID, notifications décollage/atterrissage, dédoublonnage. Critères : payload valide (`web_push: 8030`, `navigate`) ; pas de PNR dans le texte ; envoi idempotent (rejouer 2× = 1 notification) ; test réel iPhone installé, par le propriétaire.
- **J6 Carte d'embarquement (moyen)** : scan caméra + saisie du texte BCBP, parseur maison IATA BCBP (≈100 lignes), date déduite du jour de l'année. Critères : 10 chaînes BCBP d'exemple parsées exactement ; année déduite au plus proche de la date du jour ; repli collage manuel si caméra refusée ; test caméra sur iPhone par le propriétaire. Spike préalable : lib de décodage MIT en navigateur (`boarding-pass-kit` est une lib Node : à ne pas supposer).
- **J7 Passeport, delight n°2 + iCal (lourd)** : km, heures, pays, compagnies, carte annuelle ; export `.ics`. Critères : valeurs exactes sur le jeu de 12 vols créé en J2 (km ±0,5 %, heures, pays, compagnies) ; `.ics` valide (parseur en test) ; carte partageable ≤ 1 s à générer ; relecture UI skills.
- **J8 Exploitation (léger)** : `deploy/deploy.sh`, `backup.sh`, guide d'installation self-host (`docs/INSTALL.md`). Critères : une installation depuis zéro suivant le guide en ≤ 15 min sur un VPS vierge (ou VM) ; rollback < 2 min mesuré.
- **J9 Finition v0.1.0 (moyen)** : textes FR/ES, a11y, passe iPhone complète, ADR, tag. Critères : checklist iPhone entière cochée ; 0 TODO bloquant ; Lighthouse a11y ≥ 95.

Étalement conseillé : un jalon lourd par semaine maximum (ne pas enchaîner J3, J4 et J7).
