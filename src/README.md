# Passerelle Cloudflare — FLO LA BOSS SHOP / SMART MANAGER

Cette Worker reçoit uniquement les commandes de l'origine configurée et transmet la requête à `POST /api/shop/orders`. La clé `SHOP_API_KEY` reste dans les secrets Cloudflare et n'est jamais envoyée au navigateur.

## Déploiement

1. Installer Wrangler et se connecter au compte Cloudflare : `npx wrangler login`.
2. Depuis ce dossier, définir les variables Worker dans le tableau de bord Cloudflare (Settings > Variables and Secrets) :
   - `ALLOWED_ORIGIN` : origine exacte du site, sans chemin (ex. `https://boutique.example`).
   - `SMART_MANAGER_API_URL` : URL HTTPS publique du serveur SMART MANAGER, sans `/` final.
3. Définir le secret : `npx wrangler secret put SMART_MANAGER_SHOP_API_KEY` puis saisir la même valeur que `SHOP_API_KEY` du serveur SMART MANAGER.
4. Déployer : `npx wrangler deploy`.
5. Copier l'URL Worker et la renseigner dans `SMART_MANAGER_ORDER_API` dans le script principal de la boutique.

## Important

- La Worker ne remplace pas le serveur SMART MANAGER : l'API Node.js et PostgreSQL doivent être déployés et accessibles en HTTPS.
- Ne jamais mettre `SHOP_API_KEY` dans le code public, GitHub, le HTML ou les variables `VITE_*`.
- Restreindre `ALLOWED_ORIGIN` à l'origine réelle de la boutique. Si le domaine change, mettre à jour cette variable.
- Le CORS n'est pas une authentification : la clé secrète serveur et la validation côté SMART MANAGER restent indispensables.
- Configurer une règle Cloudflare Rate Limiting sur la route Worker en production.
- Les commandes de la boutique sont enregistrées avec frais de livraison à 0 et une note indiquant que ces frais restent à confirmer : le site ne calcule actuellement pas les frais de livraison.
- WhatsApp reste le canal de confirmation client. La création dans SMART MANAGER est une copie de suivi, pas une confirmation de paiement.
