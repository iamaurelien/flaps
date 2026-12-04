# Changelog

## [Non publié] — Compteur total de vols sur l'écran Vols (branche `flights-count-total`)

- **Correctif** : le compteur split-flap en haut de l'écran Vols n'affichait que les vols à venir (2 au lieu de 5 sur un carnet de 3 passés + 2 à venir). Il affiche désormais le **total du carnet**, calculé par le helper `totalFlights()` (`src/shared/flights.ts`) sur la partition `upcoming` / `past` — les deux listes sont disjointes, un vol en cours n'est jamais compté deux fois.
- **Libellés** : « N vol(s) au carnet » (FR) et « N vuelo(s) en el cuaderno » (ES), au vocabulaire du carnet, pour ne pas être confondu avec le compteur du Passeport, qui ne compte que les vols atterris de l'année affichée. Les compteurs des onglets À venir / Passés sont inchangés.
- **Affichage** : largeur du split-flap adaptée de 2 à 4 chiffres (borne 9 999), comme sur le Passeport, au lieu d'un plafond silencieux à 99 alors que le libellé accessible annonçait le vrai nombre.
- **Tests** : test unitaire de `totalFlights` (dont 0 + 0 et un vol en cours) et test e2e de l'écran qui échoue si le compteur retourne aux vols à venir (12 vols au lieu de 7), état vide `00`, i18n FR/ES 0/1/2.

## [Non publié] — Passeport ouvert sur un seul écran (branche `passport-compact`)

- **Page intérieure compacte** : le passeport ouvert tient dans la hauteur de l'écran sans défilement à 430×740 (Safari, barres visibles), 430×932 (PWA) et 390×700 ; sous 700 px le défilement reste permis, sans rognage ni chevauchement avec la barre d'onglets. Hauteur de page passée de ~1 360 à 600–832 px (voir la PR pour le tableau avant/après).
- **Mise en page** : colonne flex (`display: flex; flex-direction: column; justify-content: space-between`) ; la carte annuelle est le seul bloc élastique (140 px minimum, 360 px maximum, sans dépasser la largeur utile) et, sur écran haut, le surplus est réparti en marges égales entre les blocs ; sous ~300 px de large (zoom 150 %) le titre passe à la ligne, les statistiques en 2×2 et les actions sur leur propre ligne, sans rognage horizontal ; tête avec sceau 32 px, compteur split-flap réduit et actions en icônes 44×44 (partager, exporter iCal, refermer) ; identité sur un bloc compact (nom jamais tronqué) ; une rangée de 4 chiffres (vols, km, heures, pays) ; sélecteur d'année intégré à la carte ; drapeaux et compagnies fusionnés en une bande défilante de 34 px ; pied de page supprimé ; MRZ décorative sur 2 lignes.
- **Retiré de l'écran** (toujours dans l'image de partage) : type de document, aéroports et compagnies dans les statistiques, titres de sections, noms des pays en clair, nom de la compagnie (reste dans le libellé accessible).
- **Textes** : quatre libellés courts pour les notes « hors totaux » (`notesLead`, `activeShort`, `cancelledShort`, `unlocalizedShort`, FR et ES, à relire) ; les phrases complètes restent lues par les lecteurs d'écran et affichées en infobulle.
- **Tests** : nouveau `test:e2e:passport-fit` (non-défilement, pas de chevauchement, carte 140–360 px, notes ≤ 16 px, cibles ≥ 44 px, FR/ES, thèmes clair/sombre, nom long, état vide, 390×600) ; e2e Passeport et a11y adaptés ; captures `docs/screenshots/passport/` refaites. Couverture, animation d'ouverture et rendu PNG de partage inchangés.

## [Non publié] — Refonte du Passeport (branche `passport-document`)

- **Document de voyage** : l'onglet Passeport s'ouvre sur une **couverture** (emblème globe + avion, titre, nom du propriétaire) qui pivote en 3D (~640 ms) pour révéler la **page d'identité** ; état mémorisé, bouton « Refermer », focus géré, fondu simple sous `prefers-reduced-motion`.
- **Page intérieure** : papier de sécurité généré par le code (guilloche turquoise/or/violet, rosette, micro-texte, trame de points, moins de 40 nœuds), bloc identité (type P, domicile, numéro décoratif déterministe, date d'émission = premier vol de l'année), statistiques en grande typographie (vols, distance, temps de vol, aéroports, pays, compagnies), bande de drapeaux, **MRZ décorative** (non scannable, aucun vrai numéro), export iCal et partage intégrés.
- **Carte annuelle lisible** : silhouette des continents Natural Earth 110 m (domaine public, 4,6 Ko gzip, `docs/LAND.md`), arcs en dégradé avec halo, étiquettes IATA sans chevauchement.
- **Image de partage** : poster portrait 1176 × 1320 (mêmes continents, arcs, guilloche, drapeaux, statistiques, nom et MRZ).
- **Correctifs** : flèches d'année inversées ; `resolveYear` ne renvoyait pas l'année la plus récente sur une liste non triée ; date d'émission et MRZ donnent le jour local du premier vol (et non le jour UTC) ; une année qui ne compte qu'un vol annulé ou en cours est consultable ; minuteur d'ouverture nettoyé ; image de partage sans `roundRect` (Safari < 16). Les statistiques sont celles de l'année affichée.
- Écran chargé à la demande : JS initial 41,31 → 39,30 Ko gzip. FR/ES complets, e2e Passeport étendu, ADR 0010.

## [Non publié] — Globe sphérique (branches `globe-sphere`, `globe-framing`)

- **Lecture sphérique** : vue d'ensemble plafonnée (`GLOBE_OVERVIEW_MAX_ZOOM = 2.8`, ajusté au viewport et à `cos(lat)`), biais polaire du centroïde 3D corrigé, halo d'atmosphère et ombrage de limbe en `multiply` qui laissent les continents lisibles, arcs géodésiques densifiés (segment cible 60 km) et rubans 3D élevés (340 km de croisière) dont le hit-test suit le ruban.
- **Cadrage** : la sphère occupe ~93 % du petit côté de l'écran (la largeur en portrait) au lieu d'être rognée ; vol unique, clusters et sélection d'un vol gardent leur cadrage. Coût pire cas du solveur ramené de 175–359 ms à 2,6–6,8 ms, avec une garde de test déterministe.
- **Tests** : e2e globe étendu (extrémités dans le cadre paddé, zoom sous le plafond), budget perf 33 ms conservé, 4 813 comparaisons bit-à-bit avant/après le bornage du pire cas, cadrage inchangé.

## [0.1.0] — prêt pour tag (à poser après merge J9 et passe iPhone)

Première version fonctionnelle auto-hébergée de **Flaps** (jalons J0 à J9) :

- **Socle & sécurité (J0–J1)** : serveur Node 24 / Hono, SQLite en WAL avec migrations SQL, authentification mono-utilisateur par passkeys (SimpleWebAuthn) et sessions révocables, PWA installable (manifest + Service Worker), design « Cockpit / Carte d'embarquement » avec composant mécanique `SplitFlap` et polices OFL auto-hébergées.
- **Vols & carte d'embarquement (J2, J6)** : liste à venir / passés, ajout manuel + suggestion de route `adsbdb` (cache SQLite + quota 400/j), index aéroports OurAirports/GeoNames, import IATA BCBP côté navigateur (caméra `BarcodeDetector` ou collage, sans envoi de PNR ni de nom).
- **Globe 3D, suivi & météo (J3–J4)** : globe MapLibre 6 + OpenFreeMap chargé à la demande, arcs géodésiques, marqueur d'avion, feuille basse, suivi ADS-B `adsb.lol` (quota 400/j, intervalle ≥ 120 s), retard estimé et proxy météo NOAA METAR.
- **Notifications Push (J5)** : Web Push VAPID chiffré `aes128gcm` (Declarative Web Push `web_push: 8030` + repli SW), idempotence at-most-once, révocation automatique 404/410.
- **Passeport & iCal (J7)** : statistiques sur les vols effectués, carte annuelle SVG partageable en PNG côté client, export RFC 5545 (`/api/passport.ics`).
- **Exploitation (J8)** : `deploy/deploy.sh`, `deploy/backup.sh`, conteneur non-root `read_only`, guide `docs/INSTALL.md`.
- **Finition (J9)** : interface complète **FR / ES** (sélecteur de langue, formats `Intl`, pluriels, tests de parité et de détection des chaînes en dur), passe accessibilité (contrastes AA testés, hiérarchie de titres, ordre `<dl>`, piège de focus clavier de la feuille basse, cibles ≥ 44 px, inputs ≥ 16 px, alternatives textuelles globe/cartes), `docs/CHECKLIST-IPHONE.md` et ADR 0009.
