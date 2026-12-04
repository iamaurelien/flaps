# ADR 0006: Suivi en vol par un fournisseur unique (adsb.lol), planificateur serveur, météo NOAA

- **Status:** Accepted (J4)
- **Context:** La position réelle d'un vol et la météo des aéroports doivent venir de sources gratuites sans clé, sans dépasser 400 requêtes/jour/source, et sans jamais mélanger deux fournisseurs.
- **Decision:**
  - `FLAPS_PROVIDER` choisit UN fournisseur ; `src/server/runtime.ts` est le seul endroit qui construit un adaptateur (test de scan des sources). Pas de repli automatique : si adsb.lol échoue, l'app affiche l'estimation d'après les horaires.
  - adsb.lol (`/v2/callsign/{callsign}`) est interrogé par indicatif ICAO. L'indicatif vient d'adsbdb (déjà autorisé en J2b, cache 7 j), clé de cache passée en `v2` pour y stocker le callsign.
  - Le `Tracker` (setTimeout 30 s, un seul appel à la fois) ne sonde que les vols non terminés dans leur fenêtre (départ − 60 min .. arrivée retardée + 120 min). Intervalles : 240 s en vol, 300 s au sol, doublés à chaque échec (plafond 30 min). Quota épuisé : attente du jour UTC suivant.
  - Dernière position dans `flight_live` (SQLite, une ligne par vol, supprimée à l'atterrissage). Elle n'est affichée « en direct » que si elle a moins de 10 min.
  - Retard : ETA = distance restante / vitesse sol en croisière (≥ 350 kt, ≥ 25 000 ft, ≥ 200 km restants), sinon retard au décollage. Précision attendue : environ 15 min (horaire porte à porte contre ETA au toucher).
  - Météo : METAR seul (`aviationweather.gov`, proxy serveur car pas de CORS), cache 10 min, quota `noaa` à part. Jamais appelé avec `fake`.
- **Consequences:** Pas de détection de déroutement par le suivi (un vol dérouté est clos à la fin de sa fenêtre). Atterrissage déduit d'un « ground » près de la destination, ou de 3 absences consécutives près de l'arrivée prévue, ou de la fin de fenêtre. TAF non récupéré.
