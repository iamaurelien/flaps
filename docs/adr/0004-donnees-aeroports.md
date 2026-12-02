# ADR 0004: Données aéroports figées (OurAirports + GeoNames), aucune requête réseau à l'ajout d'un vol

- **Status:** Accepted (J2a)
- **Context:** La saisie d'un vol hors ligne a besoin d'une couche 0 (IATA, coordonnées, fuseau IANA) pour valider les aéroports et calculer heures locales et distances ; budget 0 €, aucune clé ; la carte du J3 réutilisera ces coordonnées.
- **Decision:**
  - `src/server/data/airports.json` (≈ 4 000 aéroports, ≈ 390 Ko, serveur seul, jamais dans le bundle web) est généré **à la main** par `scripts/build-airports.ts` : OurAirports (domaine public) filtré (IATA 3 lettres, `large|medium|small_airport`, `scheduled_service=yes`), joint au build avec GeoNames `cities15000` (CC BY 4.0, crédit affiché dans l'app) pour prendre le fuseau de la ville la plus proche du même pays ; corrections manuelles versionnées dans `scripts/airports-overrides.json`. Jamais exécuté en CI ni au runtime.
  - Fuseau instantané stocké à l'ajout du vol (`origin_tz`, `destination_tz`), instants en UTC, calculs via `Intl` uniquement (`src/shared/time.ts`), indépendants du fuseau machine.
  - Toute requête sortante passe par `safeFetch()` + une liste blanche vide en J2a, vérifiée par test contre `docs/PROVIDERS.md` ; la suggestion d'itinéraire adsbdb (cache SQLite, quota 400/j) arrive en J2b derrière cette même garde. Aucun horaire prévu importé.
- **Consequences:** Aucune requête réseau pour ajouter un vol ; fuseau parfois hérité d'une ville voisine dans les pays multi-fuseaux (couvert par les overrides) ; rafraîchir les données = relancer le script et relire le diff.
