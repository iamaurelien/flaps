# ADR 0010 : Passeport en document de voyage

- **Statut** : accepté (branche `passport-document`).
- **Contexte** : la carte annuelle de J7 n'avait aucun fond de carte (ADR 0007 : « sans fond »), donc elle restait illisible ; l'écran était une pile de cartes sans identité.
- **Décision** :
  1. Continents Natural Earth 110 m (domaine public) livrés comme **un chemin SVG de 4,6 Ko gzip** (`src/shared/landPath.ts`, généré par `scripts/build-land.ts`, jamais téléchargé à l'exécution). Pas de PMTiles, pas de MapLibre dans le passeport.
  2. Écran chargé à la demande (`PassportRoute`) : le JS initial baisse ; le chunk reste précaché par le Service Worker.
  3. Palette propre au passeport (`--pp-*`, fixe dans les deux thèmes) : un objet physique, contrastes AA testés une seule fois.
  4. Décor (guilloche, rosette, micro-texte) généré par des fonctions pures partagées par le SVG et le Canvas de partage ; un `<pattern>` par famille, moins de 40 nœuds.
  5. Année du document : statistiques, drapeaux, MRZ et carte portent sur l'année affichée (plus de totaux toutes années).
  6. MRZ **décorative** : 2 × 44 caractères, sans chiffre de contrôle ni vrai numéro ; le numéro de document est un hachage FNV-1a de l'identifiant utilisateur.
- **Conséquences** : aucune dépendance ajoutée ; `landPath.ts` est exclu du formateur Biome (ligne unique) ; régénération manuelle documentée dans `docs/LAND.md`. Correction au passage : les flèches d'année étaient inversées (« précédente » allait vers l'année récente).
