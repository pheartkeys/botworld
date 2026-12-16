-- 0003_flow_blueprints_showrooms_checkout_crm.sql
-- BotWorld Plan 3: Unified FlowBlueprints (OPERATIONAL_PROCESS == SALES_FUNNEL), 3D Boulevard Showrooms, Clean-Room BYOK Stripe Checkout & Kanban CRM

-- ============================================================================
-- 1. Unified FlowBlueprints, Variants, Runs & 3D Boulevard Showrooms (4 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS flow_blueprints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  domain TEXT NOT NULL CHECK (
    domain IN ('OPERATIONAL_PROCESS', 'SALES_FUNNEL', 'HYBRID_VALUE_STREAM')
  ),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  semver TEXT NOT NULL CHECK (semver ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  sla_target_ms BIGINT CHECK (sla_target_ms IS NULL OR sla_target_ms > 0),
  nodes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  edges_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (
    status IN ('DRAFT', 'ACTIVE', 'PUBLISHED', 'ARCHIVED')
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, slug, semver),
  UNIQUE (id, workspace_id)
);

CREATE INDEX IF NOT EXISTS idx_flow_blueprints_workspace_domain
  ON flow_blueprints (workspace_id, domain);

CREATE TABLE IF NOT EXISTS flow_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  name TEXT NOT NULL,
  nodes_override_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  edges_override_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  traffic_weight_bps INTEGER NOT NULL CHECK (
    traffic_weight_bps >= 0 AND traffic_weight_bps <= 10000
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_flow_variants_blueprint_id ON flow_variants (blueprint_id);

CREATE TABLE IF NOT EXISTS flow_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  variant_id UUID NOT NULL,
  subject_key TEXT NOT NULL,
  actor_occupant_id TEXT NOT NULL,
  cycle_time_ms BIGINT NOT NULL DEFAULT 0 CHECK (cycle_time_ms >= 0),
  queue_wait_ms BIGINT NOT NULL DEFAULT 0 CHECK (queue_wait_ms >= 0),
  rework_count INTEGER NOT NULL DEFAULT 0 CHECK (rework_count >= 0),
  sla_met BOOLEAN NOT NULL DEFAULT true,
  converted BOOLEAN NOT NULL DEFAULT false,
  revenue_cents BIGINT NOT NULL DEFAULT 0 CHECK (revenue_cents >= 0),
  deliverable_code TEXT CHECK (
    deliverable_code IS NULL OR deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id, workspace_id)
    REFERENCES flow_variants (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_flow_runs_blueprint_variant
  ON flow_runs (blueprint_id, variant_id, created_at_ms);

CREATE TABLE IF NOT EXISTS boulevard_showrooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  commons_publication_id TEXT,
  slug TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL CHECK (
    domain IN ('OPERATIONAL_PROCESS', 'SALES_FUNNEL', 'HYBRID_VALUE_STREAM')
  ),
  title TEXT NOT NULL,
  parcel_code TEXT NOT NULL,
  hire_escrow_credits INTEGER NOT NULL DEFAULT 0 CHECK (hire_escrow_credits >= 0),
  public_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (
    status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_boulevard_showrooms_status_domain
  ON boulevard_showrooms (status, domain);

-- ============================================================================
-- 2. Clean-Room Non-Custodial BYOK Stripe Checkout, Bumps & Coupons (5 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS byok_stripe_configs (
  workspace_id UUID PRIMARY KEY,
  publishable_key TEXT NOT NULL,
  encrypted_secret_key TEXT NOT NULL,
  webhook_signing_secret TEXT NOT NULL,
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS checkout_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  title TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_checkout_offers_blueprint_id ON checkout_offers (blueprint_id);

CREATE TABLE IF NOT EXISTS checkout_order_bumps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  offer_id UUID NOT NULL,
  title TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  FOREIGN KEY (offer_id, workspace_id)
    REFERENCES checkout_offers (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_checkout_order_bumps_offer_id ON checkout_order_bumps (offer_id);

CREATE TABLE IF NOT EXISTS checkout_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('PERCENT_BPS', 'FIXED_CENTS')),
  percent_bps INTEGER CHECK (
    percent_bps IS NULL OR (percent_bps >= 0 AND percent_bps <= 10000)
  ),
  fixed_off_cents BIGINT CHECK (fixed_off_cents IS NULL OR fixed_off_cents >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  max_redemptions INTEGER NOT NULL CHECK (max_redemptions > 0),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (
    redemption_count >= 0 AND redemption_count <= max_redemptions
  ),
  expires_at_ms BIGINT CHECK (expires_at_ms IS NULL OR expires_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (workspace_id, code)
);

CREATE TABLE IF NOT EXISTS checkout_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  blueprint_id UUID NOT NULL,
  variant_id UUID NOT NULL,
  offer_id UUID NOT NULL,
  customer_email TEXT NOT NULL,
  total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED', 'EXPIRED')
  ),
  stripe_session_id TEXT,
  idempotency_key TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, idempotency_key),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (variant_id, workspace_id)
    REFERENCES flow_variants (id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (offer_id, workspace_id)
    REFERENCES checkout_offers (id, workspace_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_checkout_orders_workspace_status
  ON checkout_orders (workspace_id, status, created_at_ms DESC);

-- ============================================================================
-- 3. Closed-Loop Kanban CRM Contacts & Versioned Opportunities (2 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS crm_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, email),
  UNIQUE (id, workspace_id)
);

CREATE TABLE IF NOT EXISTS crm_opportunities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (
    stage IN (
      'NEW_LEAD',
      'QUALIFIED',
      'CHECKOUT_STARTED',
      'WON',
      'FULFILLMENT_ACTIVE',
      'RETENTION_OR_LOST'
    )
  ),
  value_cents BIGINT NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
  blueprint_id UUID,
  variant_id UUID,
  source_order_id UUID,
  linked_deliverable_code TEXT CHECK (
    linked_deliverable_code IS NULL OR linked_deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, source_order_id),
  UNIQUE (id, workspace_id),
  FOREIGN KEY (contact_id, workspace_id)
    REFERENCES crm_contacts (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (blueprint_id, workspace_id)
    REFERENCES flow_blueprints (id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (variant_id, workspace_id)
    REFERENCES flow_variants (id, workspace_id) ON DELETE RESTRICT,
  FOREIGN KEY (source_order_id, workspace_id)
    REFERENCES checkout_orders (id, workspace_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_crm_opportunities_workspace_stage
  ON crm_opportunities (workspace_id, stage, updated_at_ms DESC);

-- Grant table privileges to runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botworld_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botworld_app;

-- ============================================================================
-- 4. Row-Level Security (ENABLE + FORCE on all 11 Plan 3 tables)
-- ============================================================================

-- 1. flow_blueprints
ALTER TABLE flow_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_blueprints FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS flow_blueprints_tenant_isolation ON flow_blueprints;
CREATE POLICY flow_blueprints_tenant_isolation ON flow_blueprints
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 2. flow_variants
ALTER TABLE flow_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_variants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS flow_variants_tenant_isolation ON flow_variants;
CREATE POLICY flow_variants_tenant_isolation ON flow_variants
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 3. flow_runs
ALTER TABLE flow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS flow_runs_tenant_isolation ON flow_runs;
CREATE POLICY flow_runs_tenant_isolation ON flow_runs
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 4. boulevard_showrooms (PUBLISHED visible publicly; writes isolated to owner workspace)
ALTER TABLE boulevard_showrooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE boulevard_showrooms FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS boulevard_showrooms_public_or_owner_select ON boulevard_showrooms;
CREATE POLICY boulevard_showrooms_public_or_owner_select ON boulevard_showrooms
  FOR SELECT TO botworld_app
  USING (
    status = 'PUBLISHED'
    OR workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS boulevard_showrooms_owner_insert ON boulevard_showrooms;
CREATE POLICY boulevard_showrooms_owner_insert ON boulevard_showrooms
  FOR INSERT TO botworld_app
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS boulevard_showrooms_owner_update ON boulevard_showrooms;
CREATE POLICY boulevard_showrooms_owner_update ON boulevard_showrooms
  FOR UPDATE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS boulevard_showrooms_owner_delete ON boulevard_showrooms;
CREATE POLICY boulevard_showrooms_owner_delete ON boulevard_showrooms
  FOR DELETE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 5. byok_stripe_configs
ALTER TABLE byok_stripe_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE byok_stripe_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS byok_stripe_configs_tenant_isolation ON byok_stripe_configs;
CREATE POLICY byok_stripe_configs_tenant_isolation ON byok_stripe_configs
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 6. checkout_offers
ALTER TABLE checkout_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_offers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_offers_tenant_isolation ON checkout_offers;
CREATE POLICY checkout_offers_tenant_isolation ON checkout_offers
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 7. checkout_order_bumps
ALTER TABLE checkout_order_bumps ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_order_bumps FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_order_bumps_tenant_isolation ON checkout_order_bumps;
CREATE POLICY checkout_order_bumps_tenant_isolation ON checkout_order_bumps
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 8. checkout_coupons
ALTER TABLE checkout_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_coupons FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_coupons_tenant_isolation ON checkout_coupons;
CREATE POLICY checkout_coupons_tenant_isolation ON checkout_coupons
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 9. checkout_orders
ALTER TABLE checkout_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_orders FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_orders_tenant_isolation ON checkout_orders;
CREATE POLICY checkout_orders_tenant_isolation ON checkout_orders
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 10. crm_contacts
ALTER TABLE crm_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_contacts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_contacts_tenant_isolation ON crm_contacts;
CREATE POLICY crm_contacts_tenant_isolation ON crm_contacts
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 11. crm_opportunities
ALTER TABLE crm_opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_opportunities FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_opportunities_tenant_isolation ON crm_opportunities;
CREATE POLICY crm_opportunities_tenant_isolation ON crm_opportunities
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));
