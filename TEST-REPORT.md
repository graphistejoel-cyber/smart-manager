# Rapport de tests — SMART MANAGER v0.13.2
Environnement : Node 22.24, PostgreSQL 16 local, Wrangler 4.176 (workerd local). Archive testée : extraction propre de `smart-manager-v0_13_0.zip`.

| Test | Commande | Résultat |
|---|---|---|
| Installation reproductible | `npm ci` | 172 paquets, OK |
| Tests sans base | `npm test` | 51 : 30 réussis, 21 ignorés (intégration), 0 échec |
| Tests avec PostgreSQL | `TEST_DATABASE_URL=... npm test` | 51/51 |
| Compilation Worker manager | `npm run build` | OK ; bindings HYPERDRIVE (0bf5202d…) et ASSETS reconnus ; 441 KiB gzip |
| Compilation pont boutique | `npm run build:bridge` | OK |
| Schéma sur base vierge type Supabase | `psql -f db/schema.sql` x2 | OK, idempotent, RLS 10/10, `anon`/`authenticated` : 0 privilège |
| Schéma sur base peuplée (7 tables, 29 lignes) | `psql -f db/schema.sql` | empreintes MD5 identiques |
| Schéma depuis v0.12.2 avec données (6 tables) | `npm run db:migrate` | empreintes MD5 identiques |
| Schéma avec table `orders` étrangère | `psql -f` et `db:migrate` | refus explicite, 0 table créée, données de l'autre application intactes |
| Schéma avec autre application (`produits`, lisible par anon) | `psql -f` | accès anon à `produits` conservé ; `users`/`orders`/séquence refusés |
| Pré-vérification lecture seule | `db/preflight-check.sql` (transaction READ ONLY) | exécutée sur 4 scénarios, exit 0 |
| Rôle applicatif | `db/optional-app-role.sql` | lecture/écriture métier, journal en ajout seul, pas de DROP, sans BYPASSRLS |
| Worker sous workerd, sans secrets | `wrangler dev` | `/api/health` = 503 (échec fermé), interface = 200 |
| Worker sous workerd, avec secrets | `node scripts/smoke.mjs` | 39/39, journal Worker sans erreur |

## Non testé (exige vos comptes ou des tiers)
Déploiement réel ; Workers Builds ; Hyperdrive distant et TLS vers Supabase ; CPU du login sur plan gratuit ; Cloudflare Access/WAF ; fournisseurs de paiement et SMS réels ; pont boutique sous workerd (testé en unitaire et compilation seulement) ; interface graphique dans un navigateur (non exécutée : seuls le HTML/JS servis et les en-têtes ont été vérifiés).

## Site public FLO LA BOSS SHOP
`flo-la-boss-site.zip` (18 fichiers) : aucune référence à SMART MANAGER, à l'API, à Hyperdrive ou à Supabase ; aucun identifiant ; fichiers non modifiés. Les deux projets restent indépendants.
