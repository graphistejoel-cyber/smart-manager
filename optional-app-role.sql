-- OPTIONNEL — rôle PostgreSQL applicatif à moindre privilège pour Hyperdrive.
-- À exécuter UNE FOIS par le propriétaire (rôle postgres) APRÈS db/schema.sql.
--
-- Pourquoi : le rôle « postgres » de Supabase est très privilégié. Un rôle dédié
-- limite les dégâts en cas de compromission du Worker. Le journal d'activité reste
-- en lecture/insertion seulement (le trigger interdit déjà UPDATE/DELETE).
--
-- NE PAS écrire de mot de passe dans ce fichier. Après exécution, définir le mot de
-- passe dans une session psql interactive :   \password smart_manager_app
-- puis l'utiliser dans la configuration Hyperdrive (jamais dans GitHub).

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smart_manager_app') THEN
    CREATE ROLE smart_manager_app LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO smart_manager_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, customers, orders, order_items, payments, sms_logs, deliveries,
  payment_webhook_events, shop_order_idempotency TO smart_manager_app;
GRANT SELECT, INSERT ON activity_logs TO smart_manager_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO smart_manager_app;

-- Un rôle sans BYPASSRLS a besoin d'une policy : elle ne vaut que pour ce rôle,
-- jamais pour anon / authenticated.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','customers','orders','order_items','payments','activity_logs',
    'sms_logs','deliveries','payment_webhook_events','shop_order_idempotency'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS smart_manager_app_all ON public.%I', t);
    EXECUTE format('CREATE POLICY smart_manager_app_all ON public.%I FOR ALL TO smart_manager_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
