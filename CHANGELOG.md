# Changelog

## [0.1.0] — prêt pour tag (à poser après merge J9 et passe iPhone)

Première version fonctionnelle auto-hébergée de **Flaps** (jalons J0 à J9) :

- **Socle & sécurité (J0–J1)** : serveur Node 24 / Hono, SQLite en WAL avec migrations SQL, authentification mono-utilisateur par passkeys (SimpleWebAuthn) et sessions révocables, PWA installable (manifest + Service Worker), design « Cockpit / Carte d'embarquement » avec composant mécanique `SplitFlap` et polices OFL auto-hébergées.
- **Vols & carte d'embarquement (J2, J6)** : liste à venir / passés, ajout manuel + suggestion de route `adsbdb` (cache SQLite + quota 400/j), index aéroports OurAirports/GeoNames, import IATA BCBP côté navigateur (caméra `BarcodeDetector` ou collage, sans envoi de PNR ni de nom).
- **Globe 3D, suivi & météo (J3–J4)** : globe MapLibre 6 + OpenFreeMap chargé à la demande, arcs géodésiques, marqueur d'avion, feuille basse, suivi ADS-B `adsb.lol` (quota 400/j, intervalle ≥ 120 s), retard estimé et proxy météo NOAA METAR.
- **Notifications Push (J5)** : Web Push VAPID chiffré `aes128gcm` (Declarative Web Push `web_push: 8030` + repli SW), idempotence at-most-once, révocation automatique 404/410.
- **Passeport & iCal (J7)** : statistiques sur les vols effectués, carte annuelle SVG partageable en PNG côté client, export RFC 5545 (`/api/passport.ics`).
- **Exploitation (J8)** : `deploy/deploy.sh`, `deploy/backup.sh`, conteneur non-root `read_only`, guide `docs/INSTALL.md`.
- **Finition (J9)** : interface complète **FR / ES** (sélecteur de langue, formats `Intl`, pluriels, tests de parité et de détection des chaînes en dur), passe accessibilité (contrastes AA testés, hiérarchie de titres, ordre `<dl>`, piège de focus clavier de la feuille basse, cibles ≥ 44 px, inputs ≥ 16 px, alternatives textuelles globe/cartes), `docs/CHECKLIST-IPHONE.md` et ADR 0009.
