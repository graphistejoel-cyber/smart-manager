# Précautions avant d'exécuter db/schema.sql sur une base Supabase existante

Résumé vérifié par tests sur PostgreSQL 16 (voir docs/TEST-REPORT.md) : `db/schema.sql` **ne contient ni DROP TABLE, ni TRUNCATE, ni DELETE**. Les données des tables SMART MANAGER sont conservées (lignes et empreintes MD5 identiques avant/après, y compris depuis un schéma v0.12.2). Mais il **modifie** des objets, et il peut s'arrêter en cours de route : d'où les étapes ci-dessous.

## Ce que le script fait réellement
| Action | Effet sur l'existant |
|---|---|
| `CREATE TABLE IF NOT EXISTS` (10 tables) | ignoré si la table existe déjà |
| `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` | ajoute colonnes/index manquants ; aucune valeur existante modifiée |
| `ALTER TABLE users ALTER COLUMN email DROP NOT NULL` + contrainte e-mail ou téléphone | assouplit une contrainte ; la contrainte ajoutée peut échouer si des lignes la violent |
| Index unique sur le téléphone normalisé des utilisateurs | échoue s'il existe déjà des doublons |
| `CREATE OR REPLACE FUNCTION prevent_activity_log_mutation` + `DROP TRIGGER IF EXISTS activity_logs_no_update` puis recréation | remplace NOTRE trigger ; l'éditeur Supabase peut afficher un avertissement « destructive » à cause du `DROP TRIGGER` |
| Trigger sur `activity_logs` | **à partir de là, UPDATE et DELETE sont interdits sur le journal** (conservé, mais non purgeable) |
| `ENABLE ROW LEVEL SECURITY` sur les 10 tables | sans effet pour le rôle `postgres` (propriétaire) ; bloque `anon`/`authenticated` |
| `REVOKE ALL` pour `anon`/`authenticated` | **uniquement** sur ces 10 tables et leurs séquences |

## Risques et protections
1. **Table homonyme d'une autre application** (`orders`, `users`, `customers`, `payments`…). Une garde au début du script compare les colonnes ; si la structure diffère, il s'arrête avec la liste des colonnes manquantes et **rien n'est modifié** (testé : aucune table créée). Dans ce cas : ne pas forcer ; installer SMART MANAGER dans un projet Supabase dédié (ou renommer l'ancienne table après accord de son propriétaire).
2. **Échec en cours d'exécution** (doublons de téléphone, contrainte violée, droits insuffisants) : le script est une seule transaction `BEGIN ... COMMIT` ; une erreur annule tout. À vérifier tout de même après exécution (étape 6).
3. **Autres applications utilisant la clé publique `anon`** : leurs tables ne sont pas touchées (testé). Une version antérieure de ce script (v0.13.0/0.13.1) retirait les droits `anon` sur **toutes** les tables du schéma public : n'utilisez pas ces versions sur une base partagée.
4. **Rôle de connexion Hyperdrive** : avec RLS actif et sans policy, un rôle ni propriétaire ni `BYPASSRLS` ne verrait aucune ligne. Utilisez le rôle `postgres` (propriétaire) ou le rôle de `db/optional-app-role.sql` (policies incluses). Ne pas activer `FORCE ROW LEVEL SECURITY`.
5. **Verrous** : `ALTER TABLE` prend brièvement un verrou exclusif sur nos tables. Exécuter hors des heures d'activité.
6. **Instance déjà utilisée par une version SMART MANAGER plus ancienne** : le script la met à niveau sans perte (testé depuis le schéma v0.12.2 avec données).

## Procédure, dans l'ordre
**A. Sauvegarde (obligatoire, ne pas supposer qu'elle existe).** Supabase > Database > Backups : notez la dernière sauvegarde, et selon votre offre la restauration à un instant donné peut être indisponible. Faites en plus une copie logique, depuis votre terminal (le mot de passe se saisit sur votre machine, jamais dans une conversation) :
```bash
export PGPASSWORD='<mot de passe Postgres, saisi localement>'
pg_dump "postgresql://postgres.<ref-projet>@<hôte-session-pooler>:5432/postgres" --schema=public --no-owner -Fc -f avant-smartmanager.dump
pg_restore --list avant-smartmanager.dump | head   # le fichier doit être lisible et non vide
```
Idéalement, restaurez-la dans un PostgreSQL local ou un projet Supabase de test et **répétez-y l'étape C** (répétition générale).

**B. Pré-vérification en lecture seule.** SQL Editor : coller `db/preflight-check.sql` et exécuter. Interprétation :
- ligne 3 `BLOQUANT` -> stop (risque 1) ;
- ligne 2 : tables SMART MANAGER déjà présentes et leur volume : normal si une version antérieure existe ;
- ligne 4 : vos autres tables, avec RLS et lisibilité `anon` : à noter, elles ne seront pas modifiées ;
- ligne 7 : la fonction sera remplacée : normal si une version antérieure existe.
Conservez une capture du résultat.

**C. Exécution.** Seulement si B est sans `BLOQUANT` et si A est vérifiée : coller tout `db/schema.sql` dans le SQL Editor (ou `npm run db:migrate` en local avec `DATABASE_URL` défini dans votre terminal). Message attendu : « Success » / « Schéma SMART MANAGER installé ». Toute erreur : rien n'est appliqué ; ne pas relancer avant d'avoir compris.

**D. Contrôles après exécution.**
```sql
select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' and relname in ('users','customers','orders','order_items','payments','activity_logs','sms_logs','deliveries','payment_webhook_events','shop_order_idempotency');  -- tout à true
select count(*) from users;  -- inchangé par rapport à B
```
Puis relancer `db/preflight-check.sql` : les lignes 3, 5 et 6 doivent être `OK`. Vos autres tables doivent apparaître comme avant (ligne 4).

**E. Retour arrière.** Le script n'ajoute que colonnes, index, trigger, RLS : en cas de problème applicatif, restaurez la copie de l'étape A (`pg_restore`) sur un environnement de test avant toute décision sur la production. Ne jamais supprimer les tables SMART MANAGER sans sauvegarde.

## Ce qui n'a pas été vérifié
Le comportement exact de votre projet Supabase (version, rôles personnalisés, extensions, triggers tiers sur vos tables, offre de sauvegarde, avertissements de l'éditeur SQL). Tests réalisés sur PostgreSQL 16 avec rôles `anon`/`authenticated` simulés, pas sur Supabase lui-même.
