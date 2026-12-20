-- SMART MANAGER — PRÉ-VÉRIFICATION EN LECTURE SEULE (aucune modification).
-- À exécuter dans Supabase > SQL Editor AVANT db/schema.sql. Une seule requête, un seul tableau de résultats.
-- Lire chaque ligne : statut BLOQUANT = ne pas lancer schema.sql ; ATTENTION = comprendre avant ; INFO = pour mémoire.
WITH ours(t) AS (
  VALUES ('users'),('customers'),('orders'),('order_items'),('payments'),
         ('activity_logs'),('sms_logs'),('deliveries'),('payment_webhook_events'),('shop_order_idempotency')
),
marker(t, c, typ) AS (
  VALUES ('users','id','uuid'),('users','full_name',''),('users','password_hash',''),('users','role',''),
    ('customers','id','uuid'),('customers','full_name',''),('customers','phone',''),
    ('orders','id','uuid'),('orders','order_number',''),('orders','customer_id','uuid'),('orders','total',''),
    ('order_items','id','uuid'),('order_items','order_id','uuid'),('order_items','line_total',''),
    ('payments','id','uuid'),('payments','order_id','uuid'),('payments','provider',''),('payments','amount',''),
    ('activity_logs','id','bigint'),('activity_logs','actor_label',''),('activity_logs','action',''),
    ('sms_logs','id','uuid'),('sms_logs','phone',''),('sms_logs','message',''),
    ('deliveries','id','uuid'),('deliveries','order_id','uuid'),('deliveries','courier_id','uuid'),
    ('payment_webhook_events','id','uuid'),('payment_webhook_events','provider',''),('payment_webhook_events','event_id',''),
    ('shop_order_idempotency','idempotency_key',''),('shop_order_idempotency','request_hash','')
)
SELECT 1 AS n, 'INFO' AS statut, 'Version PostgreSQL' AS controle, version() AS detail
UNION ALL
SELECT 2, CASE WHEN count(*) = 0 THEN 'INFO' ELSE 'ATTENTION' END, 'Tables SMART MANAGER déjà présentes (données conservées, jamais supprimées)',
  COALESCE(string_agg(s.relname || ' (~' || GREATEST(s.n_live_tup,0) || ' lignes)', ', ' ORDER BY s.relname), 'aucune : installation neuve')
FROM pg_stat_user_tables s JOIN ours o ON o.t = s.relname WHERE s.schemaname = 'public'
UNION ALL
SELECT 3, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'BLOQUANT' END, 'Tables homonymes de structure différente (autre application)',
  COALESCE(string_agg(DISTINCT m.t || '.' || m.c, ', '), 'aucune')
FROM marker m
WHERE to_regclass('public.' || m.t) IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM information_schema.columns ic
                  WHERE ic.table_schema = 'public' AND ic.table_name = m.t AND ic.column_name = m.c
                    AND (m.typ = '' OR ic.data_type = m.typ))
UNION ALL
SELECT 4, 'INFO', 'Autres tables du schéma public (non modifiées par schema.sql)',
  COALESCE(string_agg(c.relname || CASE WHEN c.relrowsecurity THEN ' [RLS actif]' ELSE ' [RLS INACTIF]' END
     || CASE WHEN has_table_privilege('anon', c.oid, 'SELECT') THEN ' [lisible par anon]' ELSE '' END, ', ' ORDER BY c.relname), 'aucune')
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND c.relname NOT IN (SELECT t FROM ours)
UNION ALL
SELECT 5, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'ATTENTION' END, 'Tables SMART MANAGER sans RLS (schema.sql l''activera)',
  COALESCE(string_agg(c.relname, ', '), 'aucune')
FROM pg_class c JOIN ours o ON o.t = c.relname
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity
UNION ALL
SELECT 6, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'ATTENTION' END, 'Droits actuels de anon/authenticated sur les tables SMART MANAGER (schema.sql les retirera)',
  COALESCE(string_agg(DISTINCT g.grantee || ' sur ' || g.table_name, ', '), 'aucun')
FROM information_schema.role_table_grants g JOIN ours o ON o.t = g.table_name
WHERE g.table_schema = 'public' AND g.grantee IN ('anon','authenticated')
UNION ALL
SELECT 7, CASE WHEN count(*) = 0 THEN 'OK' ELSE 'ATTENTION' END, 'Fonction prevent_activity_log_mutation déjà existante (sera remplacée par la version SMART MANAGER)',
  COALESCE(string_agg(p.oid::regprocedure::text, ', '), 'aucune')
FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'prevent_activity_log_mutation'
UNION ALL
SELECT 8, 'INFO', 'Rôles Supabase anon / authenticated présents',
  COALESCE(string_agg(rolname, ', '), 'absents (base non Supabase)') FROM pg_roles WHERE rolname IN ('anon','authenticated')
UNION ALL
SELECT 9, 'INFO', 'Rôle courant / super-droits',
  current_user || ' (superuser=' || (SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user) || ')'
ORDER BY n;
