# Rapport d'audit SMART MANAGER v0.12.2 -> v0.13.0

## Méthode
Lecture complète du code, exécution réelle : PostgreSQL 16 local, `wrangler dev` (runtime workerd), tests Node.
Non vérifié : tout ce qui exige votre compte Cloudflare/Supabase/GitHub (déploiement, Hyperdrive distant, Workers Builds, TLS Supabase, plan CPU).

## Problèmes identifiés et corrigés
| # | Gravité | Problème | Correction |
|---|---|---|---|
| 1 | Bloquant | Worker ne démarre pas dans workerd : lecture de `env.HYPERDRIVE.connectionString` en portée globale | lecture dans le gestionnaire (`worker.mjs`) |
| 2 | Bloquant | `express-rate-limit` démarre un `setInterval` au chargement | limiteurs créés à la 1re requête |
| 3 | Bloquant | `iconv-lite 0.4.24` plante une fois bundlé | `overrides` -> 0.6.3 |
| 4 | Bloquant | Webhook paiement 500 : `inconsistent types deduced for parameter $2` | cast `$2::varchar` |
| 5 | Critique | RLS absent : `anon` lisait `users` (hash) | RLS + REVOKE dans `schema.sql` ; rôle optionnel moindre privilège |
| 6 | Élevé | UUID invalide => crash/blocage (rejets async non capturés) | enveloppe async + gestionnaire d'erreurs (400) |
| 7 | Élevé | DELIVERY lisait commandes, paiements, SMS, dashboard ; pouvait annuler des commandes | contrôle de rôles côté serveur + navigation par rôle |
| 8 | Élevé | Même origine + `CORS_ORIGINS` vide => 500 | CORS même origine toujours accepté |
| 9 | Élevé | XSS stocké (noms, journal) | échappement ; suppression des handlers inline ; CSP stricte (`public/_headers`) |
| 10 | Moyen | IP client = adresse interne (rate limit/audit) | `cf-connecting-ip` |
| 11 | Moyen | Panne base => « session invalide » (déconnexion générale) | erreurs base propagées |
| 12 | Moyen | Fuite de messages SQL vers la boutique publique ; numéro de commande via `Math.random` ; prix sans plafond | messages génériques ; `crypto.randomBytes` ; plafond 100 000 000 |
| 13 | Moyen | Énumération de comptes par temps de réponse | comparaison bcrypt factice |
| 14 | Moyen | Connexion PG ouverte même pour requêtes rejetées | connexion paresseuse |
| 15 | Déploiement | Nom du Worker != projet `flo-la-boss-manager` ; pas de lockfile ; Node 20/22 incohérents ; ZIP/dossier imbriqué ; vars non sensibles absentes | `wrangler.toml`, `.node-version`, `.gitignore`, lockfile, CI |
| 16 | Docs | Guide demandait `ADMIN_PASSWORD` dans Cloudflare | création du directeur par SQL + `hash-password` |
| 17 | Élevé (introduit en 0.13.0, corrigé en 0.13.2) | `REVOKE ... ON ALL TABLES IN SCHEMA public` retirait les droits anon à TOUTES les tables du projet (autres applications) ; script non transactionnel ; tables homonymes étrangères modifiées/partielles | REVOKE limité aux 10 tables ; garde de compatibilité ; BEGIN/COMMIT ; `db/preflight-check.sql` ; `migrate.js` avec ROLLBACK |

## Risques résiduels
- `zod` 3.x : avis GHSA-mrhx-c7xc-m3w5 (mémoire sur grandes collections). Mise à jour en v4 = changement incompatible, non faite ; corps JSON limité à 1 Mo et listes à 100.
- Limiteur de débit par instance (voir guide). Jeton en `localStorage`.
- Un client existant est écrasé (nom/adresse) par une commande boutique du même téléphone : comportement d'origine conservé.
- Annuler une commande déjà payée ne déclenche aucun flux de remboursement.
- `PATCH /api/orders/:id/status` par ORDERS peut marquer DELIVERED sans preuve de livraison.

## Tests
- `npm test` : 47 tests. Sans base : 30 réussis, 17 ignorés (intégration). Avec `TEST_DATABASE_URL` : 47/47.
- Smoke test sous workerd (`scripts/smoke.mjs`) : 39/39.
- Schéma appliqué 2 fois sans erreur ; RLS 10/10 ; rôle `anon` refusé ; rôle applicatif testé.
- Non testés : Hyperdrive distant, Supabase, Workers Builds, SMS réels, vrais fournisseurs de paiement.
