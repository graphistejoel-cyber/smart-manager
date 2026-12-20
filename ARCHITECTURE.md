# Architecture cible

FLO LA BOSS SHOP (site client, design conservé) → passerelle serveur sécurisée → API SMART MANAGER → PostgreSQL.

Les services de paiement et SMS sont des adaptateurs serveur indépendants. Les callbacks fournisseurs arrivent sur des endpoints dédiés, sont authentifiés et dédupliqués, puis mettent à jour la commande. Le navigateur ne décide jamais qu'un paiement est réussi.

Les applications SHOP et MANAGER restent deux interfaces indépendantes. Le connecteur du SHOP est ajouté seulement après tests sur une copie et sans refonte du site existant.

## Séquence d'acceptation caisse
1. Paiement créé en `PENDING`.
2. Fournisseur authentifié et vérifié → `PROVIDER_CONFIRMED`.
3. Employé caisse authentifié accepte → `CASH_ACCEPTED`.
4. Écriture d'audit liée à l'employé et à l'heure.
5. Commande passe à `PREPARING`.
6. Le futur service SMS est déclenché après commit ; son échec ne change jamais l'état du paiement.


## v0.9 — transmission idempotente des commandes boutique

La route `POST /api/shop/orders` exige désormais un en-tête `Idempotency-Key` (16 à 128 caractères). Le serveur calcule une empreinte SHA-256 du contenu validé, sérialise les requêtes concurrentes portant la même clé via un verrou consultatif PostgreSQL et mémorise la réponse dans `shop_order_idempotency` dans la même transaction que la commande. Une répétition identique renvoie la réponse initiale avec `idempotent_replay: true`; la réutilisation de la clé avec un autre contenu renvoie HTTP 409. La comparaison de la clé API boutique est effectuée en temps constant. Les calculs de montants rejettent les dépassements de la précision entière sûre JavaScript.

Cette route est une API serveur-à-serveur : la clé secrète doit rester dans le backend de la boutique ou une fonction serveur. Le site statique ne doit jamais contenir cette clé.
