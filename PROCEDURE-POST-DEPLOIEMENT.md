# Procédure après mise en ligne

1. `wrangler deployments list` (ou onglet Deployments) : dernière version active.
2. `curl -i https://<worker>/api/health` : attendu 200 `{"status":"ok"...}`. Un 503 « Configuration serveur incomplète » = `JWT_SECRET` manquant ; une erreur 500 = connexion Hyperdrive/Supabase à diagnostiquer (`wrangler tail`).
3. `node scripts/smoke.mjs` (voir guide) : lecture seule, avec `SMOKE_ADMIN_IDENTIFIER` / `SMOKE_ADMIN_PASSWORD` saisis dans votre terminal.
4. Connexion manuelle dans l'interface avec le compte directeur ; créer un compte par rôle de test et vérifier : DELIVERY ne voit que « Livraisons » ; CASHIER ne voit ni Utilisateurs ni Journal.
5. Supabase : Tables > « RLS enabled » partout ; Advisors > Security sans alerte « RLS disabled ».
6. Mesurer la durée CPU de `/api/auth/login` (Workers > Metrics). En cas d'erreur 1102, passer au plan Payant.
7. Écriture (seulement avec accord, idéalement sur un environnement de test) : `SMOKE_WRITE=1` crée une commande « Client Test Smoke ».
8. Activer Cloudflare Access et une règle WAF de limitation de débit sur `/api/auth/login`.
9. Retour arrière : Deployments > version précédente > Rollback.
