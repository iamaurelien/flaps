# ADR 0005: Globe MapLibre GL JS 6 + OpenFreeMap (chargement paresseux)

- **Statut :** Accepté (J3a)
- **Contexte :** Afficher un globe 3D léger sur mobile sans clé API, sans surcoût Docker, sans `blob:` ni `unsafe-*` en CSP, et sans alourdir le JS initial (≤ 150 Ko gzip).
- **Décision :**
  - `maplibre-gl@6.20.0` (BSD-3-Clause) en `devDependency` (bundlé par Vite, absent de `node_modules` prod), chargé par `import()` dynamique uniquement sur `#/globe` après sonde WebGL ; worker ES same-origin (`?worker&url` + `setWorkerUrl`, `worker.format: 'es'`).
  - Schéma unique OpenFreeMap (OpenMapTiles), TileJSON chargé à la main depuis `https://tiles.openfreemap.org/planet` (URLs de tuiles validées sous `/planet/`), `maxZoom: 6`, sans glyphes ni sprites, `attributionControl: false` avec crédit i18n permanent.
  - CSP `connect-src` restreinte aux deux chemins `/planet` et `/planet/` ; tuiles cross-origin en `bypass` dans le Service Worker ; `cameraForBounds`, `maxBounds`, `fitBounds` et `setRTLTextPlugin` interdits par tests et CI.
- **Conséquences :** JS initial inchangé (~22 Ko gzip), chunk globe ~286 Ko gzip (≤ 450 Ko) + worker ~157 Ko gzip (≤ 175 Ko), zéro violation CSP, dégradation gracieuse hors ligne (sphère unie + bannière) et sans WebGL (repli journalisé).
