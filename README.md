# SMART MANAGER — v0.13.0 (correctif base de données + Cloudflare Workers)

Application indépendante de gestion de FLO LA BOSS. Cette version fournit une première interface web et une API REST connectée à PostgreSQL. Elle n'est pas encore prête pour une mise en production commerciale : aucun prestataire de paiement ni SMS n'est connecté, et le connecteur boutique doit être configuré et testé sur une copie de la boutique.

## Déploiement cible : Cloudflare

La version 0.12.2 reprend le correctif 0.12.1 et intègre le module PostgreSQL : les scripts administratifs Node.js utilisent un vrai `pg.Pool`, tandis que le Worker garde un client par requête via Hyperdrive. La configuration Hyperdrive `smart-manager-db` est maintenant renseignée dans `wrangler.toml`. La version 0.12.0 préparait le serveur Express existant à fonctionner sur Cloudflare Workers via `cloudflare:node/httpServerHandler`. Les routes métier restent dans Express : aucune réécriture fonctionnelle complète n'est nécessaire. PostgreSQL reste la base de données et sera relié au Worker par Hyperdrive. Hyperdrive est un proxy/pool de connexions vers une base PostgreSQL externe, pas une base de données hébergée par Cloudflare.

- Entrée Cloudflare : `worker.mjs`
- Configuration : `wrangler.toml`
- Assets de l'interface : `public/` servis par Cloudflare Assets
- API : routes `/api/*` exécutées par Express sur Workers
- Connexion PostgreSQL : un client par requête HTTP, avec pooling côté Hyperdrive
- Guide : `docs/DEPLOY-CLOUDFLARE.md`

La configuration Hyperdrive doit encore être créée dans le compte Cloudflare et son identifiant ajouté à `wrangler.toml`. Une base PostgreSQL managée externe est également nécessaire. Aucun déploiement ni connexion réelle à la base n'est déclaré dans cette archive.

## Prérequis
- Node.js 20+
- Docker + Docker Compose (ou PostgreSQL 14+)

## Démarrage local
1. Copier `.env.example` vers `.env` et remplacer tous les secrets.
2. Définir `DB_PASSWORD` pour Docker et adapter `DATABASE_URL` dans `.env` : `postgres://smart_manager:VOTRE_MOT_DE_PASSE@localhost:5432/smart_manager`.
3. Démarrer PostgreSQL : `docker compose up -d postgres`.
4. Installer les dépendances : `npm install`.
5. Créer le schéma : `npm run db:migrate` (uniquement sur une base neuve ou après sauvegarde et validation de la migration).
6. Ajouter au `.env` `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (12 caractères minimum), puis exécuter `npm run db:admin`.
7. Lancer : `npm start`, puis ouvrir `http://localhost:4000`.

Le compte directeur initial est créé à partir des variables d'environnement. Ne pas réutiliser ces identifiants en production.

## Rôles
- `DIRECTOR` : administration, utilisateurs, journal, commandes, caisse.
- `CASHIER` : commandes et paiements / validation caisse.
- `ORDERS` : commandes et préparation.
- `DELIVERY` : mise à jour livraison.

## API principale
- `GET /api/health` : état API + base.
- `POST /api/auth/login`, `GET /api/me` : connexion et profil.
- `POST /api/users`, `GET /api/users` : comptes (directeur seulement).
- `POST /api/shop/orders` : réception des commandes boutique, clé `X-Shop-Api-Key` et `Idempotency-Key` obligatoire.
- `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id` : commandes.
- `POST /api/orders/:id/payments` : enregistrer une tentative / référence de paiement non confirmée.
- `POST /api/payments/:id/accept` : validation caisse uniquement si l'état a été confirmé par un prestataire fiable.
- `PATCH /api/orders/:id/status` : préparation, livraison, annulation.
- `GET /api/activity` : journal (directeur seulement).
- `GET /api/dashboard` : indicateurs réels du mois.

## Connecteur FLO LA BOSS SHOP
La boutique ne doit pas être redessinée. Le futur connecteur doit envoyer au backend, au moment de la validation de commande, le client, les articles, quantités, prix unitaires, frais et méthode de paiement. Endpoint : `POST /api/shop/orders`, en-têtes `X-Shop-Api-Key` et `Idempotency-Key` obligatoires. Réutiliser la même clé lors d'une répétition réseau de la même commande. Le secret ne doit jamais être exposé dans le JavaScript du navigateur. En production, l'appel doit passer par un serveur / fonction backend sécurisé ou une passerelle dédiée. Ne jamais intégrer `SHOP_API_KEY` dans le HTML public.

## Paiements et SMS — état réel
Les statuts `PROVIDER_CONFIRMED` et `CASH_ACCEPTED` ne peuvent pas être déclarés par le formulaire d'enregistrement de paiement. Une future intégration webhook devra vérifier signature, montant, devise, bénéficiaire, référence, unicité et rattachement à la commande avant de passer le paiement à `PROVIDER_CONFIRMED`. Le bouton caisse refuse toute autre situation. Les notifications SMS utilisent l’adaptateur HTTP décrit dans la section v0.5. Sans configuration fournisseur, le statut `NOT_CONFIGURED` est explicite.

Ne jamais collecter ou stocker le PIN Mobile Money. Ne jamais valider un paiement à partir d'une capture d'écran. Les transferts sans API vérifiable doivent suivre un processus manuel de contrôle documenté.


## Nouveautés v0.8 — Infrastructure de paiement

- Registre explicite des moyens de paiement prévus : Visa, Mastercard, PayPal, Apple Pay, Moov Money, TMoney, Flooz, Airtel/Tigo, Wave et Western Union.
- Création d'une tentative `PENDING` et d'une référence marchande interne pour les commandes boutique dont le moyen de paiement correspond à un prestataire du registre.
- Route webhook recevant le corps JSON brut et vérifiant une signature HMAC-SHA256.
- Vérification du bénéficiaire attendu, de la référence marchande, de la transaction, du montant, de la devise et du rattachement à la commande.
- Déduplication des événements par prestataire et identifiant d'événement en base PostgreSQL.
- Traçabilité des événements validés dans le journal d'activité.
- La caisse conserve le contrôle final : un webhook ne peut jamais produire `CASH_ACCEPTED`.

### Limites réelles de la v0.8

Cette livraison fournit un contrat serveur générique signé, et non des intégrations officielles prêtes à encaisser. Aucun compte marchand ni secret prestataire n'est configuré. Les API officielles, formats de signature, unités de montant, mécanismes de remboursement et environnements de test doivent être vérifiés prestataire par prestataire avant activation. La tentative créée lors de la commande ne déclenche pas encore de page de paiement ni de débit réel. Voir `docs/PAYMENT-WEBHOOK-CONTRACT.md`.

Exécuter `npm run db:migrate` pour ajouter les références marchandes et la table de déduplication des événements.

## Sécurité avant production
- HTTPS obligatoire, secrets générés et stockés dans un gestionnaire de secrets.
- Configurer CORS avec les seuls domaines autorisés.
- Créer un rôle PostgreSQL applicatif à privilèges minimaux ; sauvegardes chiffrées et testées.
- Ajouter une politique de rétention, protection des données personnelles et journalisation immuable au niveau base / stockage externe.
- Ajouter MFA, réinitialisation sécurisée de mot de passe, verrouillage adaptatif et revue des permissions.
- Ajouter validation stricte des webhooks et tests d'intégration avec chaque prestataire.
- Faire une revue de sécurité et des tests bout en bout avant mise en production.

## Limites de cette version
Interface de base : connexion, vue d'ensemble, liste des commandes, suivi des paiements, journal d'activité et gestion des utilisateurs. Pas encore de connecteur de paiement réel, de webhooks de livraison SMS, de remboursements ni de déploiement production.


## Nouveautés v0.3

- Fiche détaillée d'une commande : client, coordonnées, adresse, articles, quantités, sous-total, livraison, total et paiements associés.
- Registre caisse/paiements consolidé via `GET /api/payments`.
- Indicateurs par état de paiement et action d'acceptation en caisse uniquement lorsque le statut est `PROVIDER_CONFIRMED`.
- Transitions de livraison contrôlées : préparation → en livraison → livrée. Les transitions sont inscrites au journal d'activité.
- Échappement des champs textuels affichés dans les fiches et tableaux pour limiter les injections HTML.

### Limites opérationnelles à ce stade

Cette version ne contient pas encore de connecteur de paiement actif ni de webhook de prestataire : aucun paiement ne peut donc atteindre `PROVIDER_CONFIRMED` par une source réelle tant qu'un adaptateur fournisseur signé n'a pas été développé et configuré. Les SMS restent dépendants de la configuration d’un fournisseur compatible. Le site FLO LA BOSS n'est pas modifié par cette archive.

## Nouveautés v0.5 — Notifications SMS

- Espace « SMS clients » dans l'interface : historique, destinataire, commande, état et erreurs.
- Création d'une notification après acceptation caisse, puis lors du passage en livraison et de la livraison.
- Anti-doublon par événement et commande (`event_key`).
- Renvoi manuel des messages en échec ou non configurés, avec traçabilité.
- Adaptateur HTTP configurable par variables d'environnement : `SMS_API_URL`, `SMS_API_TOKEN`, `SMS_PROVIDER_NAME`, `SMS_SENDER`.
- L'adaptateur envoie un POST JSON `{ "to", "message", "sender" }` avec Bearer token. Il considère la requête réussie si l'API répond avec un code HTTP 2xx ; `message_id` ou `id` est conservé si fourni.
- Sans URL/token, aucun faux envoi n'est simulé : le message reste marqué `NOT_CONFIGURED`.

### Configuration SMS requise

Les formats d'API varient selon les fournisseurs. Avant activation, vérifier auprès du fournisseur que son endpoint accepte ce contrat JSON ou développer un adaptateur dédié à son API. Le statut `SENT` signifie que l'API fournisseur a accepté la requête, pas nécessairement que le SMS a été livré au téléphone. Le suivi de livraison nécessite les webhooks / accusés de réception du fournisseur et reste à développer.

Exécuter `npm run db:migrate` pour appliquer le schéma, y compris l'ajout de la clé anti-doublon sur les installations v0.3 existantes.

### Tests effectués sur le livrable

Vérification syntaxique Node.js sur `src/server.js`, `src/sms.js` et `public/app.js`. Les tests de bout en bout nécessitent une base PostgreSQL et les identifiants d'un fournisseur SMS ; ils ne sont pas déclarés comme effectués.


## Module Livraisons — v0.5

- Attribution d'une commande en préparation à un compte actif ayant le rôle `DELIVERY`.
- Espace livreur limité aux livraisons attribuées à son propre compte.
- Transitions contrôlées : `ASSIGNED` → `PICKED_UP` → `DELIVERED`, avec états `FAILED` et `RETURNED`.
- Enregistrement du destinataire, téléphone, adresse, frais, montant à encaisser et note de remise.
- Historique d'attribution et de changement d'état dans `activity_logs`.
- SMS de livraison déclenché après confirmation de remise.

### Mise à jour depuis v0.4

1. Sauvegarder la base PostgreSQL.
2. Remplacer les fichiers de l'application par cette version.
3. Exécuter `npm install` puis `npm run db:migrate` : le schéma ajoute la table `deliveries` sans supprimer les tables existantes.
4. Créer les comptes livreurs depuis SMART MANAGER (rôle `DELIVERY`).
5. Tester les attributions et transitions sur une base de préproduction avant production.

L'encaissement à la livraison est uniquement tracé dans ce module ; il ne transforme pas automatiquement un paiement en paiement confirmé. Le rapprochement et l'acceptation en caisse restent soumis au contrôle prévu.


## Nouveautés v0.6 — Gestion de la relation client (CRM)

- Registre des clients avec recherche par nom, téléphone ou ville.
- Fiche client avec coordonnées, note interne et historique des commandes.
- Indicateurs calculés depuis les commandes enregistrées : nombre de commandes et total des commandes confirmées / en cours d'exécution.
- Modification des coordonnées et des notes internes, réservée aux rôles direction, caisse et commandes.
- Journalisation des modifications de fiche client.
- Migration SQL non destructive avec ajout des champs e-mail, note interne et date de mise à jour.

### API CRM
- `GET /api/customers?q=` : recherche et liste des clients.
- `GET /api/customers/:id` : fiche et historique des commandes.
- `PATCH /api/customers/:id` : mise à jour des coordonnées et note interne.

### Limites connues
Les clients sont créés et rapprochés automatiquement à partir du numéro de téléphone lors de la réception d'une commande. Les données de chiffre d'affaires sont des sommes de commandes ayant atteint les états de traitement confirmés ; elles ne remplacent pas un rapprochement comptable complet. Les fonctions CRM doivent être testées avec une instance PostgreSQL avant production.


## Version 0.7.0 — Administration des employés et sécurité des sessions

### Réalisé dans le code
- Modification des comptes employés : nom, e-mail, rôle et état actif/inactif.
- Réinitialisation administrative du mot de passe avec hachage bcrypt.
- Révocation des sessions existantes par incrémentation de `users.token_version` ; chaque requête authentifiée compare la version du jeton à celle de la base.
- Protection du dernier compte `DIRECTOR` actif, avec verrou transactionnel PostgreSQL pour sérialiser les opérations concurrentes de changement de rôle / désactivation.
- Journalisation des modifications administratives, sans écrire le mot de passe ni son empreinte dans le journal.
- Déclencheur SQL empêchant la modification et la suppression des lignes de `activity_logs`.
- Interface de gestion des utilisateurs enrichie : état réel du compte, formulaire de modification et réinitialisation de mot de passe.

### Migration
Exécuter `npm run db:migrate`. La migration est additive : elle ajoute `users.token_version`, un index et le déclencheur d'immutabilité du journal. Elle ne supprime aucune table ni donnée métier.

### Vérifications effectuées pour le livrable
- Contrôle d'intégrité de l'archive source et inspection des 19 fichiers.
- Vérification syntaxique Node.js (`node --check`) des 8 fichiers JavaScript applicatifs modifiés ou concernés.
- Tests automatisés de contrat source avec `node --test` (voir `test/`).
- La suite initiale ne contenait aucun test (0 test découvert).
- PostgreSQL et Docker ne sont pas disponibles dans l'environnement de vérification ; les migrations SQL, les transactions réelles et les parcours API avec base ne sont donc pas déclarés comme testés.
- L'installation des dépendances npm n'a pas abouti dans l'environnement ; aucun test d'intégration Express/PostgreSQL n'est revendiqué.

### Configuration / limites non résolues
- Aucun prestataire de paiement n'est connecté dans cette version.
- Aucun fournisseur SMS réel n'a été configuré ou testé.
- Le connecteur de la boutique doit être installé côté serveur / passerelle et testé sur préproduction ; la clé boutique ne doit jamais être exposée au navigateur.
- La protection du journal dans cette version est assurée par un déclencheur SQL ; une garantie contre un administrateur PostgreSQL privilégié nécessite une architecture externe d'audit / stockage append-only.
- Avant production : revue de sécurité, sauvegardes testées, HTTPS, secrets robustes, droits SQL minimaux, MFA et tests de charge / bout en bout.


## SMART MANAGER v0.9.0

- Transmission boutique protégée par clé API comparée en temps constant.
- En-tête `Idempotency-Key` obligatoire sur `POST /api/shop/orders`.
- Rejeu identique sans création de doublon; conflit si la même clé porte un contenu différent.
- Empreinte SHA-256 et réponse initiale conservées en PostgreSQL.
- Contrôles de dépassement arithmétique des montants de commande.

Après mise à jour, exécuter `npm run db:migrate`. Le backend FLO LA BOSS SHOP doit envoyer `X-Shop-Api-Key` et `Idempotency-Key`; réutiliser la même clé après un timeout réseau pour la même soumission.


## v0.10.0 — Passerelle Cloudflare pour FLO LA BOSS SHOP

Le dossier `cloudflare-worker/` contient l’ancienne passerelle autonome de transmission des commandes. Avec la cible v0.12.0, le Worker principal traite directement les routes `/api/*` ; cette passerelle séparée n’est utile que tant que le site boutique utilise encore son ancienne URL de relais. Elle vérifie l’origine autorisée, la clé d’idempotence et la taille de la requête, puis ajoute `X-Shop-Api-Key` côté serveur. Le secret doit être enregistré dans les secrets Cloudflare sous `SMART_MANAGER_SHOP_API_KEY`.

Voir `docs/DEPLOY-CLOUDFLARE.md` pour la nouvelle architecture et `cloudflare-worker/README.md` pour l’ancien relais. Le site public FLO LA BOSS SHOP et l’espace privé SMART MANAGER restent deux interfaces distinctes.

Le code boutique transmis avec ce livrable conserve le parcours WhatsApp : l’ouverture de WhatsApp reste immédiate, puis une copie de la commande est envoyée en arrière-plan à la Worker si `SMART_MANAGER_ORDER_API` est configurée. Cette variable est volontairement vide tant que l’URL Worker n’a pas été déployée. Aucun secret n’est placé dans la boutique. Les frais de livraison sont enregistrés à zéro avec une note « à confirmer », car le site actuel ne les calcule pas. L’envoi WhatsApp reste à la charge du client et n’est pas remplacé par la transmission automatique.


## Accès privé — v0.11.0

SMART MANAGER est un espace réservé au personnel autorisé. La connexion accepte une adresse e-mail **ou** un numéro de téléphone associé au compte, avec un mot de passe individuel. Un compte peut être créé avec l'un des deux identifiants ou les deux. Le numéro de téléphone est normalisé avant enregistrement. Chaque compte conserve un rôle et ses actions sont journalisées. Le téléphone n'est pas un code OTP : l'accès par téléphone utilise également le mot de passe du compte.

Après mise à jour, exécuter `npm run db:migrate`. Pour créer le premier directeur, définir `ADMIN_NAME`, au moins `ADMIN_EMAIL` ou `ADMIN_PHONE`, et `ADMIN_PASSWORD` (12 caractères minimum), puis exécuter `npm run db:admin`.


Voir `docs/PRIVATE-ACCESS.md` pour les règles d'accès privé et la procédure de création du compte directeur initial.


## Correctif v0.12.1 — accès PostgreSQL local et Workers

- En environnement Node.js local, `src/db.js` utilise maintenant `pg.Pool` : `npm run db:migrate` et `npm run db:admin` disposent de `pool.query()` et `pool.end()`.
- Dans Cloudflare Workers, aucun pool Node persistant n'est conservé : un `pg.Client` est créé par requête API et Hyperdrive gère le pool en amont.
- Les transactions existantes continuent d'utiliser `pool.connect()` dans les deux environnements.
- La suite automatisée compte 28 tests et passe dans l'environnement de vérification. Cela ne remplace pas un test de connexion réel à Supabase/Hyperdrive ni un déploiement Cloudflare.
