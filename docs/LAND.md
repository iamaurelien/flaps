# Silhouette des continents (carte du passeport)

- **Source** : Natural Earth, jeu `ne_110m_land` (GeoJSON), https://www.naturalearthdata.com/ · fichier : `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson`.
- **Licence** : domaine public (« Natural Earth is in the public domain »). Aucune attribution requise ; le crédit figure quand même dans Réglages.
- **Livraison** : `src/shared/landPath.ts`, chemin SVG relatif de ~11 Ko (≈ 4,6 Ko gzip) dans une grille 720×360 (0,5° par unité). Aucune requête réseau à l'exécution ni au build.
- **Régénération** (manuelle, hors CI) : `node scripts/build-land.ts [fichier.geojson]`. Sans argument, le script télécharge le fichier ci-dessus. Il projette en equirectangulaire, simplifie (Douglas-Peucker, tolérance 0,5 unité), quantifie à l'entier, retire les anneaux de moins de 1,5 unité² et réécrit le module avec son en-tête de source.
- **Tests** : `src/shared/landPath.test.ts` (budget < 20 Ko gzip, grille, points de repère sur terre et en mer).
