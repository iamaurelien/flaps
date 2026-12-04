# ADR 0008 : carte d'embarquement, parseur BCBP maison et `BarcodeDetector` natif

- **Statut :** Accepté (J6)
- **Contexte :** Pré-remplir l'ajout de vol depuis une carte d'embarquement (IATA BCBP, Resolution 792) sans dépendance, sans envoyer le nom ni le PNR au serveur. Le spike J6 n'a pas trouvé de lib de décodage navigateur MIT adaptée (`boarding-pass-kit` vise Node).
- **Décision :**
  - Parseur pur dans `src/shared/bcbp.ts` (≈ 120 lignes, zéro dépendance) : partie fixe de 60 caractères, première jambe seulement (nombre de jambes signalé), section variable non lue mais sa taille déclarée doit être présente. Erreurs typées, jamais d'exception ; ASCII imprimable exigé sur la partie fixe ; entrée bornée à 1 000 caractères.
  - Année déduite au plus proche du jour courant (le code-barres ne porte que le jour de l'année).
  - Scan par l'API native `BarcodeDetector` + `getUserMedia` quand les deux existent ; sinon, ou si la caméra est refusée, collage du texte brut. Aucun décodeur d'image embarqué. `Permissions-Policy: camera=(self)`.
  - Décodage dans le navigateur ; seuls vol, date et aéroports passent au formulaire d'ajout existant, en mémoire.
- **Conséquences :** 0 dépendance ajoutée. Sur Safari iOS sans `BarcodeDetector`, seul le collage est proposé. Désignateurs OACI à 3 lettres refusés (le formulaire n'accepte que l'IATA à 2 caractères). Scan réel sur iPhone à valider par le propriétaire.
