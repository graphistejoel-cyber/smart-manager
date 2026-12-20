# Variables et secrets (aucune valeur ici)

## Worker `flo-la-boss-manager`
| Nom | Type | Obligatoire | Où |
|---|---|---|---|
| `HYPERDRIVE` | binding (id `0bf5202d45fa46a79b484dea50d1ce7a`) | oui | `wrangler.toml` (id non secret) |
| `ASSETS` | binding assets | oui | `wrangler.toml` |
| `JWT_SECRET` | **secret** (>= 32 car.) | oui — sans lui l'API répond 503 | `wrangler secret put` |
| `SHOP_API_KEY` | **secret** | oui pour les commandes boutique | `wrangler secret put` |
| `PAYMENT_WEBHOOK_SECRET_<FOURNISSEUR>` | **secret** | par moyen de paiement utilisé | `wrangler secret put` |
| `PAYMENT_BENEFICIARY_<FOURNISSEUR>` | **secret** | idem | `wrangler secret put` |
| `SMS_API_URL`, `SMS_API_TOKEN` | **secret** | facultatif (SMS) | `wrangler secret put` |
| `SMS_PROVIDER_NAME` | texte | facultatif | tableau de bord |
| `JWT_EXPIRES_IN`, `SMS_SENDER`, `CORS_ORIGINS` | texte non sensible | non (défauts dans `[vars]`) | `wrangler.toml` |

`<FOURNISSEUR>` : VISA, MASTERCARD, PAYPAL, APPLE_PAY, MOOV_MONEY, T_MONEY, FLOOZ, AIRTEL_TIGO, WAVE, WESTERN_UNION.
Ne pas définir `DATABASE_URL`, `ADMIN_*` ni `PORT` dans Cloudflare : `DATABASE_URL` vient d'Hyperdrive, les autres ne servent qu'en local.

## Worker pont boutique `flo-la-boss-smart-manager-bridge` (facultatif)
`SMART_MANAGER_SHOP_API_KEY` (**secret**, même valeur que `SHOP_API_KEY`), `SMART_MANAGER_API_URL`, `ALLOWED_ORIGIN` (origine exacte de la boutique).
Le site public actuel (`flo-la-boss-site`) n'appelle pas SMART MANAGER : le pont n'est nécessaire que pour une intégration future.

## GitHub Actions (seulement si ce mode remplace Workers Builds)
Secrets : `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.

## Hors Cloudflare
Mot de passe PostgreSQL de Supabase : uniquement dans la configuration Hyperdrive (tableau de bord / `wrangler hyperdrive`). Jamais dans Git.
