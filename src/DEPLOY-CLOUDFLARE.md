# Déploiement Cloudflare Workers + Supabase + Hyperdrive

Deux Workers distincts : **flo-la-boss-manager** (ce dépôt, racine) et le **pont boutique**
(`cloudflare-worker/`, nom `flo-la-boss-smart-manager-bridge`). Aucun mot de passe ni clé n'est dans le dépôt.

## 1. Dépôt GitHub (structure)
Le fichier `package.json` et `wrangler.toml` doivent être **à la racine** du dépôt (pas dans un sous-dossier, pas de `.zip` commité).
```bash
unzip smart-manager.zip && cd smart-manager
git init -b main && git add . && git commit -m "SMART MANAGER v0.13.0"
git remote add origin https://github.com/<compte>/smart-manager.git
git push -u origin main
```
Vérifier sur GitHub que `package.json` est visible directement à la racine.

## 2. Base Supabase EXISTANTE — voir docs/PRECAUTIONS-BASE-EXISTANTE.md
Ne pas exécuter `db/schema.sql` avant d'avoir fait, dans l'ordre : (1) sauvegarde, (2) `db/preflight-check.sql`, (3) lecture du résultat. Détails et critères d'arrêt dans ce document.
Ensuite seulement : exécuter `db/schema.sql` (transactionnel : tout ou rien).
Création du directeur sans exposer le mot de passe : en local `npm run hash-password` (saisie masquée), puis dans l'éditeur SQL :
```sql
INSERT INTO users(full_name,email,password_hash,role) VALUES ('Nom','email@exemple.com','<hash bcrypt>','DIRECTOR');
```
(si un compte directeur existe déjà dans la table `users`, ne rien insérer).
Vérification finale : Supabase > Database > Tables : « RLS enabled » sur les 10 tables SMART MANAGER.
(Recommandé) `db/optional-app-role.sql`, puis `\password smart_manager_app` en psql, et utiliser ce rôle dans Hyperdrive.

## 3. Hyperdrive (config déjà créée : smart-manager-db, id 0bf5202d45fa46a79b484dea50d1ce7a)
- Désactiver le cache (données métier cohérentes, révocation immédiate des comptes) :
  `npx wrangler hyperdrive update 0bf5202d45fa46a79b484dea50d1ce7a --caching-disabled`
- Origine : utiliser la chaîne « Session pooler » ou directe de Supabase (la directe est IPv6 seulement). **À vérifier de votre côté** : la connexion TLS vers Supabase est établie par Hyperdrive.

## 4. Workers Builds (méthode recommandée) — configuration exacte
Les libellés ci-dessous sont ceux du tableau de bord au moment de la rédaction ; je ne les ai pas vérifiés sur votre compte : si un libellé diffère, la valeur reste celle-ci.

**SMART MANAGER** (Workers & Pages > Create > Import a repository)
| Champ | Valeur |
|---|---|
| Dépôt | `<votre-compte-GitHub>/smart-manager` |
| Nom du Worker | `flo-la-boss-manager` (identique à `name` dans `wrangler.toml`, sinon la compilation échoue) |
| Production branch | `main` |
| Root directory | `/` (laisser vide) |
| Build command | `npm ci` |
| Deploy command | `npx wrangler deploy` |
| Non-production branch deploy command | laisser la valeur par défaut |
| Variables de build | aucune (Node 22 vient de `.node-version`) |

**Pont boutique** (second projet, facultatif) — `cloudflare-worker/` n'a pas de package.json : ne PAS le prendre comme répertoire racine.
| Champ | Valeur |
|---|---|
| Dépôt / branche | `<compte>/smart-manager` / `main` |
| Nom du Worker | `flo-la-boss-smart-manager-bridge` |
| Root directory | `/` |
| Build command | `npm ci` |
| Deploy command | `npx wrangler deploy --config cloudflare-worker/wrangler.toml` |

Points d'attention :
- Ne modifiez pas dans le tableau de bord les variables texte déclarées dans `wrangler.toml` (`JWT_EXPIRES_IN`, `SMS_SENDER`, `CORS_ORIGINS`) : le déploiement les réécrit. Les **secrets** sont conservés d'un déploiement à l'autre.
- Le premier déploiement réussit sans secrets, mais l'API répond 503 tant que `JWT_SECRET` n'est pas défini (étape 5).
- Si le déploiement échoue avec une erreur de permission sur Hyperdrive, copiez le journal de build : je n'ai pas pu vérifier les droits du jeton que Workers Builds crée.
- Vérifiez dans le journal de build : Node 22, `npm ci` sans erreur, `Deployed flo-la-boss-manager`.

Alternative GitHub Actions : `.github/workflows/deploy.yml` (manuel). N'utiliser qu'un seul mécanisme.

## 5. Secrets (jamais dans Git) — après le premier déploiement
```bash
npx wrangler secret put JWT_SECRET          # >= 32 caractères aléatoires
npx wrangler secret put SHOP_API_KEY        # long secret aléatoire
# par moyen de paiement utilisé (ex. WAVE) :
npx wrangler secret put PAYMENT_WEBHOOK_SECRET_WAVE
npx wrangler secret put PAYMENT_BENEFICIARY_WAVE
# SMS (optionnel) : SMS_API_URL, SMS_API_TOKEN
```
Pont boutique : `npx wrangler secret put SMART_MANAGER_SHOP_API_KEY --config cloudflare-worker/wrangler.toml` (même valeur que SHOP_API_KEY) ; variables `ALLOWED_ORIGIN` (origine exacte de la boutique) et `SMART_MANAGER_API_URL`.
Générer un secret : `openssl rand -base64 48`.
**Ne pas** mettre `ADMIN_PASSWORD` dans Cloudflare : le compte directeur se crée par SQL (étape 2).
Sans `JWT_SECRET` valide, l'API répond 503 (échec fermé).

## 6. Prérequis plan Cloudflare
bcrypt (connexion) consomme du CPU : prévoir le plan **Workers Payant**. Le plan gratuit (10 ms CPU) risque d'échouer sur `/api/auth/login`. À confirmer sur votre compte.

## 7. Vérification
```bash
BASE_URL=https://flo-la-boss-manager.<compte>.workers.dev \
SMOKE_ADMIN_IDENTIFIER=<email> SMOKE_ADMIN_PASSWORD=<saisi dans le terminal> node scripts/smoke.mjs
```
(lecture seule par défaut). Test local sous le runtime Cloudflare : copier `.dev.vars.example` en `.dev.vars`, exporter `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgres://...` puis `npm run cf:dev`.

## 8. Recommandations d'exploitation
- Protéger `*.workers.dev` / le domaine par **Cloudflare Access** (couche d'accès avant le login).
- La limitation de débit est **en mémoire par instance** : elle freine mais ne garantit pas un plafond global. Ajouter une règle WAF « Rate limiting » Cloudflare sur `/api/auth/login`.
- Le jeton de session est dans `localStorage` (risque XSS atténué par la CSP stricte et l'échappement).
