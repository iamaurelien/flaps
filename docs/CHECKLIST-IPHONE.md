# Checklist iPhone & vérifications matérielles (v0.1.0)

> **À cocher uniquement par le propriétaire sur un vrai iPhone et un vrai VPS.** Ne jamais cocher sans preuve directe.

## Prérequis
- Instance Flaps déployée derrière HTTPS valide (jalon **JD**, voir `docs/INSTALL.md`).
- Clés VAPID configurées (`FLAPS_VAPID_PUBLIC_KEY`, `FLAPS_VAPID_PRIVATE_KEY`, `FLAPS_VAPID_SUBJECT`).
- iPhone sous **iOS 18.4+** (Safari), accès SSH au serveur pour `npm run approve-setup`.

## 1. Installation PWA et mode standalone
- [ ] Ouvrir `https://<domaine>` dans Safari → Partager → **Sur l’écran d’accueil** : nom « Flaps », icône nette.
- [ ] Lancer depuis l’écran d’accueil : plein écran sans barre d’adresse (`display: standalone`), barre d’état lisible en thème sombre et clair.
- [ ] Safe areas respectées : en-tête dégagé de l’encoche / Dynamic Island, barre d’onglets dégagée de l’indicateur d’accueil bas.
- [ ] Aucun défilement horizontal sur les 4 onglets et les formulaires (375–393 px).

## 2. Passkey et session
- [ ] Générer un jeton (`npm run approve-setup`) et enregistrer la clé d’accès (Face ID / Touch ID) depuis l’iPhone.
- [ ] Fermer complètement la PWA, la rouvrir : session maintenue.
- [ ] Déconnexion depuis Réglages → retour à l’écran de connexion ; reconnexion Face ID OK.

## 3. Formulaires, accessibilité, thèmes et langues FR/ES
- [ ] Saisie dans Ajouter un vol et Carte d’embarquement : **aucun zoom automatique Safari** à la mise au point des champs (inputs ≥ 16 px).
- [ ] Thèmes Système / Cockpit / Clair : contraste lisible, `theme-color` synchronisé.
- [ ] Basculer **Français ↔ Español** dans Réglages : tous les onglets, dates, durées et badges basculent sans texte manquant ; choix conservé après relance.
- [ ] Relecture humaine des libellés FR et ES par le mainteneur.
- [ ] Parcours rapide avec **VoiceOver** : barre d’onglets, liste de vols, feuille basse du globe (ouverture/fermeture), carte du passeport annoncée.

## 4. Globe 3D et feuille basse
- [ ] Rotation, zoom au pincement, sélection d’un arc et du marqueur avion fluides au doigt.
- [ ] Glissement vertical de la feuille basse entre aperçu, ouvert et fermé ; la feuille reste au-dessus de la TabBar (safe area basse OK).
- [ ] Passage en arrière-plan iOS puis retour : le globe se rétablit sans écran noir persistant.

## 5. Carte d’embarquement (caméra + collage)
- [ ] Ouvrir *Ajouter un vol → Importer une carte d’embarquement* : si `BarcodeDetector` est présent sur cet iOS, autoriser la caméra et scanner un vrai code-barres (PDF417/Aztec/QR) ; sinon constater le message de repli sans erreur bloquante.
- [ ] Tester le refus d’accès caméra puis le collage manuel : pré-remplissage vol/date/aéroports sans envoi du PNR ni du nom.

## 6. Notifications Web Push (iOS 18.4+ installé)
- [ ] Dans la PWA installée → *Réglages → Notifications → Autoriser et activer* : statut passe à **Activées** (1 appareil actif).
- [ ] Déclencher ou observer un décollage / atterrissage : notification reçue sur écran verrouillé, contenant uniquement vol, aéroports, statut et retard éventuel (**aucun PNR, siège ni nom**).
- [ ] Toucher la notification : ouvre directement la PWA sur `#/flights/<id>`.

## 7. Passeport, partage PNG et export iCal
- [ ] *Partager la carte* : ouvre la feuille de partage native iOS (`navigator.share`) avec l’image PNG complète (aucun aéroport rogné) ; annuler ne montre pas d’erreur.
- [ ] *Exporter en iCal* : télécharge `flaps-vols.ics` / `flaps-vuelos.ics` et s’importe dans Calendrier iOS.

## 8. Mesures hors-iPhone encore à confirmer avant / pour JD
- [ ] **GPU 33 ms (J3)** : lancer `npm run perf:globe -- --gpu` sur une machine avec GPU réel et vérifier 0 frame > 33 ms avec 200 arcs.
- [ ] **Sources réelles (J4)** : premier suivi réel avec `FLAPS_PROVIDER=adsblol` (format réponse `adsb.lol`, `adsbdb`, METAR NOAA vérifié en conditions réelles).
- [ ] **VPS vierge (J8 / JD)** : installation depuis zéro suivant `docs/INSTALL.md` en ≤ 15 min, restauration de sauvegarde testée sur dossier temporaire, rollback chronométré < 2 min.
