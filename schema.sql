-- SMART MANAGER : le script entier s'exécute dans UNE transaction. S'il échoue, RIEN n'est modifié.
BEGIN;

-- Garde de compatibilité : si une table de ce nom existe déjà dans public MAIS ne ressemble pas
-- à une table SMART MANAGER (autre application, autre structure), le script s'arrête sans rien
-- modifier. CREATE TABLE IF NOT EXISTS ignorerait silencieusement la table étrangère puis les
-- ALTER TABLE / index suivants s'appliqueraient À ELLE.
DO $$
DECLARE
  spec text;
  parts text[];
  problems text := '';
BEGIN
  FOREACH spec IN ARRAY ARRAY[
    'users:id:uuid','users:full_name:','users:password_hash:','users:role:',
    'customers:id:uuid','customers:full_name:','customers:phone:',
    'orders:id:uuid','orders:order_number:','orders:customer_id:uuid','orders:total:',
    'order_items:id:uuid','order_items:order_id:uuid','order_items:line_total:',
    'payments:id:uuid','payments:order_id:uuid','payments:provider:','payments:amount:',
    'activity_logs:id:bigint','activity_logs:actor_label:','activity_logs:action:',
    'sms_logs:id:uuid','sms_logs:phone:','sms_logs:message:',
    'deliveries:id:uuid','deliveries:order_id:uuid','deliveries:courier_id:uuid',
    'payment_webhook_events:id:uuid','payment_webhook_events:provider:','payment_webhook_events:event_id:',
    'shop_order_idempotency:idempotency_key:','shop_order_idempotency:request_hash:'
  ] LOOP
    parts := string_to_array(spec, ':');
    IF to_regclass('public.' || parts[1]) IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = parts[1] AND column_name = parts[2]
          AND (parts[3] = '' OR data_type = parts[3])
      ) THEN
        problems := problems || format(E'\n - public.%s : colonne %s%s absente ou de type différent',
          parts[1], parts[2], CASE WHEN parts[3] = '' THEN '' ELSE ' (' || parts[3] || ')' END);
      END IF;
    END IF;
  END LOOP;
  IF problems <> '' THEN
    RAISE EXCEPTION E'SMART MANAGER : des tables existantes portent le même nom mais une structure différente. Aucune modification effectuée.%\nRenommez-les ou installez SMART MANAGER dans un projet Supabase dédié.', problems;
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), full_name VARCHAR(140) NOT NULL,
 email VARCHAR(190) UNIQUE, phone VARCHAR(24), password_hash TEXT NOT NULL,
 role VARCHAR(30) NOT NULL CHECK (role IN ('DIRECTOR','CASHIER','ORDERS','DELIVERY')),
 active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS customers (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), full_name VARCHAR(160) NOT NULL,
 phone VARCHAR(40) NOT NULL, city VARCHAR(100), address TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(phone)
);
CREATE TABLE IF NOT EXISTS orders (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_number VARCHAR(32) NOT NULL UNIQUE,
 customer_id UUID REFERENCES customers(id), source VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
 status VARCHAR(40) NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','PAYMENT_PENDING','PAYMENT_REVIEW','PAID','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
 currency CHAR(3) NOT NULL DEFAULT 'XOF', subtotal BIGINT NOT NULL DEFAULT 0 CHECK(subtotal>=0), delivery_fee BIGINT NOT NULL DEFAULT 0 CHECK(delivery_fee>=0), total BIGINT NOT NULL CHECK(total>=0),
 payment_method VARCHAR(50), delivery_notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS order_items (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 product_ref VARCHAR(100), product_name VARCHAR(180) NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0), unit_price BIGINT NOT NULL CHECK(unit_price>=0), line_total BIGINT NOT NULL CHECK(line_total>=0)
);
CREATE TABLE IF NOT EXISTS payments (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id), provider VARCHAR(60) NOT NULL,
 method VARCHAR(50) NOT NULL, provider_reference VARCHAR(180), amount BIGINT NOT NULL CHECK(amount>=0), currency CHAR(3) NOT NULL DEFAULT 'XOF',
 status VARCHAR(40) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','VERIFYING','PROVIDER_CONFIRMED','CASH_ACCEPTED','FAILED','REFUNDED','MANUAL_REVIEW')),
 provider_payload JSONB, verified_at TIMESTAMPTZ, accepted_by UUID REFERENCES users(id), accepted_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(provider, provider_reference)
);
CREATE TABLE IF NOT EXISTS activity_logs (
 id BIGSERIAL PRIMARY KEY, actor_id UUID REFERENCES users(id), actor_label VARCHAR(160) NOT NULL,
 action VARCHAR(100) NOT NULL, entity_type VARCHAR(60) NOT NULL, entity_id VARCHAR(100), details JSONB NOT NULL DEFAULT '{}'::jsonb,
 ip_address INET, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sms_logs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID REFERENCES orders(id), phone VARCHAR(40) NOT NULL,
 message TEXT NOT NULL, provider VARCHAR(60), provider_message_id VARCHAR(180), status VARCHAR(30) NOT NULL DEFAULT 'QUEUED',
 error TEXT, event_key VARCHAR(180) UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sms_created ON sms_logs(created_at DESC);
ALTER TABLE sms_logs ADD COLUMN IF NOT EXISTS event_key VARCHAR(180) UNIQUE;


-- SMART MANAGER v0.5 : suivi opérationnel des livraisons
CREATE TABLE IF NOT EXISTS deliveries (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
 courier_id UUID NOT NULL REFERENCES users(id),
 status VARCHAR(24) NOT NULL DEFAULT 'ASSIGNED' CHECK(status IN ('ASSIGNED','PICKED_UP','DELIVERED','FAILED','RETURNED')),
 delivery_fee BIGINT NOT NULL DEFAULT 0 CHECK(delivery_fee>=0),
 cash_to_collect BIGINT NOT NULL DEFAULT 0 CHECK(cash_to_collect>=0),
 collected_amount BIGINT NOT NULL DEFAULT 0 CHECK(collected_amount>=0),
 recipient_name VARCHAR(160), recipient_phone VARCHAR(40),
 delivery_address TEXT, delivery_note TEXT, proof_note TEXT,
 assigned_by UUID REFERENCES users(id), assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 picked_up_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(collected_amount <= cash_to_collect OR cash_to_collect=0)
);
CREATE INDEX IF NOT EXISTS idx_deliveries_courier_status ON deliveries(courier_id,status);
CREATE INDEX IF NOT EXISTS idx_deliveries_status ON deliveries(status,assigned_at DESC);


-- SMART MANAGER v0.6 : CRM clients et historique consolidé
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email VARCHAR(190);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_note TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers USING gin (to_tsvector('simple', full_name));
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);


-- SMART MANAGER v0.7 : révocation des sessions et journal d'audit append-only
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_users_active_role ON users(role, active);

CREATE OR REPLACE FUNCTION prevent_activity_log_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Le journal d’activité est en lecture seule';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS activity_logs_no_update ON activity_logs;
CREATE TRIGGER activity_logs_no_update
BEFORE UPDATE OR DELETE ON activity_logs
FOR EACH ROW EXECUTE FUNCTION prevent_activity_log_mutation();

-- SMART MANAGER v0.8 : références marchandes et déduplication des webhooks de paiement
ALTER TABLE payments ADD COLUMN IF NOT EXISTS merchant_reference VARCHAR(180);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_merchant_reference
 ON payments(merchant_reference) WHERE merchant_reference IS NOT NULL;
CREATE TABLE IF NOT EXISTS payment_webhook_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 provider VARCHAR(60) NOT NULL,
 event_id VARCHAR(180) NOT NULL,
 event_type VARCHAR(80) NOT NULL,
 payment_id UUID REFERENCES payments(id),
 payload JSONB NOT NULL DEFAULT '{}'::jsonb,
 received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 processed_at TIMESTAMPTZ,
 UNIQUE(provider,event_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_received
 ON payment_webhook_events(received_at DESC);


-- SMART MANAGER v0.9 : idempotence des commandes transmises par la boutique
CREATE TABLE IF NOT EXISTS shop_order_idempotency (
 idempotency_key VARCHAR(128) PRIMARY KEY,
 request_hash CHAR(64) NOT NULL,
 response JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shop_order_idempotency_created
 ON shop_order_idempotency(created_at DESC);


-- SMART MANAGER v0.11 : identifiants privés par e-mail ou téléphone
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(24);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_normalized
 ON users ((regexp_replace(phone, '[^0-9+]', '', 'g'))) WHERE phone IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='users_email_or_phone_required') THEN
    ALTER TABLE users ADD CONSTRAINT users_email_or_phone_required CHECK (email IS NOT NULL OR phone IS NOT NULL);
  END IF;
END $$;


-- SMART MANAGER v0.13 : sécurité Supabase (RLS) — idempotent
-- Supabase expose par défaut le schéma public via l'API REST (PostgREST) avec la
-- clé « anon », qui est PUBLIQUE. Sans RLS, toute personne possédant cette clé
-- pourrait lire ou modifier users.password_hash, clients, commandes et paiements.
-- Ces tables ne doivent être accessibles QUE par le backend (rôle PostgreSQL
-- serveur via Hyperdrive). Aucune policy n'est créée pour anon / authenticated :
-- RLS actif + aucune policy = accès refusé à ces rôles.
DO $$
DECLARE
  tables text[] := ARRAY['users','customers','orders','order_items','payments',
    'activity_logs','sms_logs','deliveries','payment_webhook_events','shop_order_idempotency'];
  t text;
  r text;
  seq text;
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;

  -- Les rôles anon / authenticated n'existent que sur Supabase. Les droits ne sont retirés QUE
  -- sur les tables SMART MANAGER ci-dessus et leurs séquences : les autres tables du projet
  -- (autres applications) ne sont pas touchées. Aucun ALTER DEFAULT PRIVILEGES (effet global).
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY tables LOOP
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
      END LOOP;
      FOR seq IN
        SELECT DISTINCT sq.oid::regclass::text
        FROM pg_class sq
        JOIN pg_depend d ON d.objid = sq.oid AND d.deptype IN ('a','i')
        JOIN pg_class tb ON tb.oid = d.refobjid
        WHERE sq.relkind = 'S' AND tb.relnamespace = 'public'::regnamespace AND tb.relname = ANY (tables)
      LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I', seq, r);
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- Fonction de trigger : chemin de recherche fixé (bonne pratique de sécurité PostgreSQL).
ALTER FUNCTION prevent_activity_log_mutation() SET search_path = pg_catalog;

COMMIT;
