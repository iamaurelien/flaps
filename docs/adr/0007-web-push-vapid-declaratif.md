# ADR 0007: Web Push VAPID maison (Declarative Web Push + repli SW)

- **Statut :** Accepté (J5)
- **Contexte :** Envoyer des notifications de décollage et d'atterrissage (iOS 18.4+ PWA installée, Chromium, Firefox) sans API payante, sans dépendance lourde, sans fuite de PNR et sans ouvrir de vecteur SSRF.
- **Décision :**
  - Implémentation VAPID ES256 (RFC 8292) et chiffrement `aes128gcm` (RFC 8291 / RFC 8188) en pur `node:crypto` (Node 24) : zéro dépendance runtime ajoutée ; génération CLI via `npm run generate-vapid`.
  - Payload Declarative Web Push (`{"web_push": 8030, "notification": {..., "navigate": "<url>"}}`, conforme W3C / WebKit Safari 18.4+) contenant uniquement numéro de vol, aéroports, statut et retard éventuel (jamais de PNR, siège ou nom — aligné avec `AGENTS.md`), avec repli `push` + `notificationclick` dans `src/sw/sw.ts` (vérification même origine sur `navigate`).
  - Liste blanche stricte d'endpoints push (`web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`) validée à l'inscription et appliquée par `safeFetch()` (`docs/PROVIDERS.md`).
  - Déclenchement asynchrone non bloquant dans `Tracker` (`src/server/tracking/tracker.ts`) aux transitions décollage et atterrissage (erreurs avalées et comptées pour ne jamais perturber le poller).
  - Idempotence **at-most-once** persistée en SQLite (`0005_push.sql`, `push_deliveries`, clé `(flight_id, transition, flight_date)`) : la livraison est réclamée avant envoi pour éviter tout doublon en cas de concurrence ou redémarrage, au prix d'une non-réémission si tous les envois échouent (`status: 'failed'` quand `sent = 0`) ; révocation immédiate des abonnements morts (HTTP 404/410) dans `push_subscriptions`.
- **Conséquences :** 0 dépendance ajoutée (`check:licenses` inchangé), transport injectable (0 réseau en test), aucune donnée personnelle dans les payloads ni les logs. Test sur iPhone réel installé à valider par le propriétaire.
