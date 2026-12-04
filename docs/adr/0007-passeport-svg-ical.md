# ADR 0007: Passeport en SVG statique + export iCal maison

- **Statut :** Accepté (J7)
- **Contexte :** Le jalon J7 demande une carte annuelle partageable en image (≤ 1 s, Canvas client, zéro dépendance) et un export `.ics`. Réutiliser le globe MapLibre pour une carte annuelle imposerait WebGL + tuiles pour un écran secondaire et compliquerait la capture d'image.
- **Décision :**
  - Carte annuelle = projection equirectangulaire pure dans `src/shared/passportMap.ts` (espace 360×180, arcs `greatCircle` existants), rendue en SVG dans l'écran et en Canvas 2D pour l'image de partage (`src/web/passport/yearMapImage.ts`). Aucune dépendance, aucun appel réseau nouveau.
  - Export iCal = `src/shared/ical.ts` (RFC 5545 : CRLF, pliage 75 octets, échappement `\ ; ,`, DTSTART/DTEND UTC), servi par `GET /api/passport.ics` (session requise), UID stables `<id vol>@flaps`.
- **Conséquences :** JS initial 33,89 Ko gzip, couverture `src/shared` 94,13 % (suite complète), zéro migration SQL, partage mesuré à 124 ms en e2e Chromium 390×844 (PNG 59 967 o, contenu vérifié dans la zone visible).
