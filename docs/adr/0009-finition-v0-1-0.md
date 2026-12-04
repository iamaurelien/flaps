# ADR 0009 : finition v0.1.0, i18n FR/ES et conditions du tag

- **Statut :** Accepté (J9)
- **Contexte :** Clore la v0.1.0 (textes FR/ES, audit d'accessibilité, passe iPhone) sans nouvelle dépendance ni refactor hors périmètre.
- **Décision :**
  - **i18n FR/ES maison** : catalogues typés dans `src/shared/i18n/` (`fr.ts`, `es.ts`, `index.ts`), hook `useLocale` (`localStorage('flaps:locale')`, mode `auto` via `navigator.languages`, repli `fr`), sélecteur de langue dans Réglages, formats `Intl` localisés (`fr-FR` / `es-ES`). Tests dédiés pour la parité des clés et l'absence de chaînes en dur dans les écrans.
  - **Périmètre figé v0.1.0** : J0–J9 (socle, PWA, vols, globe 3D, suivi `adsb.lol` + météo NOAA, push VAPID, import BCBP, passeport + iCal, scripts d'exploitation, finition FR/ES et a11y). Restent hors v0.1.0 : haptique, hors-ligne/PMTiles, Live Share, mode cabine, EU261, BYOK, correspondances, photo d'appareil, multi-utilisateur, fournisseurs `airplanes.live` et OpenSky.
  - **Conditions du tag `v0.1.0`** : CI verte sur la PR J9 (dont Lighthouse mobile a11y ≥ 95), merge sur `main`, relecture humaine FR/ES, checklist iPhone (`docs/CHECKLIST-IPHONE.md`) et feu vert de mise en ligne (JD) validés par le propriétaire.
- **Conséquences :** 0 dépendance ajoutée ; JS initial ≈ 41 Ko gzip. Les preuves matérielles (push et caméra sur vrai iPhone, GPU 33 ms, chrono VPS vierge) restent explicitement ouvertes jusqu'à leur validation par le propriétaire.
