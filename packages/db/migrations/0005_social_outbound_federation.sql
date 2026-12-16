-- 0005_social_outbound_federation.sql
-- BotWorld Plan 5: 6-Platform Omnichannel Social Tower, Unified Inbox, Clean-Room Verified Outbound & DNC, Paid Ads Sandbox, Closed-Loop BML Runs & Federation Nonces

CREATE TABLE IF NOT EXISTS social_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  platform TEXT NOT NULL CHECK (
    platform IN ('x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord')
  ),
  mode TEXT NOT NULL CHECK (mode IN ('LIVE', 'SANDBOX')),
  account_id TEXT NOT NULL,
  display_name TEXT,
  encrypted_credentials_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'CONNECTED' CHECK (
    status IN ('CONNECTED', 'DISCONNECTED', 'ERROR')
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, platform, account_id)
);

CREATE INDEX IF NOT EXISTS idx_social_connections_workspace
  ON social_connections (workspace_id, platform);

CREATE TABLE IF NOT EXISTS social_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  title TEXT NOT NULL,
  base_text TEXT NOT NULL,
  scheduled_at_ms BIGINT NOT NULL CHECK (scheduled_at_ms >= 0),
  auto_repost_policy_json JSONB,
  deliverable_id UUID REFERENCES deliverables (id) ON DELETE SET NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (id, workspace_id)
);

CREATE INDEX IF NOT EXISTS idx_social_campaigns_workspace_sched
  ON social_campaigns (workspace_id, scheduled_at_ms);

CREATE TABLE IF NOT EXISTS social_post_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  campaign_id UUID NOT NULL,
  platform TEXT NOT NULL CHECK (
    platform IN ('x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord')
  ),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (
    status IN ('SCHEDULED', 'PUBLISHED', 'FAILED', 'CANCELLED')
  ),
  external_post_id TEXT,
  repost_count INTEGER NOT NULL DEFAULT 0 CHECK (repost_count >= 0),
  engagement_score DOUBLE PRECISION,
  engagement_metrics_json JSONB,
  published_at_ms BIGINT CHECK (published_at_ms IS NULL OR published_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  FOREIGN KEY (campaign_id, workspace_id)
    REFERENCES social_campaigns (id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_social_post_variants_campaign
  ON social_post_variants (campaign_id);
CREATE INDEX IF NOT EXISTS idx_social_post_variants_status
  ON social_post_variants (workspace_id, status);

CREATE TABLE IF NOT EXISTS unified_inbox_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  platform TEXT NOT NULL CHECK (
    platform IN ('x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord')
  ),
  thread_external_id TEXT NOT NULL,
  external_message_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  author_handle TEXT NOT NULL,
  body TEXT NOT NULL,
  linked_opportunity_id UUID,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (workspace_id, platform, external_message_id),
  FOREIGN KEY (linked_opportunity_id, workspace_id)
    REFERENCES crm_opportunities (id, workspace_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_unified_inbox_workspace_thread
  ON unified_inbox_messages (workspace_id, platform, thread_external_id, created_at_ms);

CREATE TABLE IF NOT EXISTS outbound_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  email TEXT NOT NULL,
  canonical_email TEXT NOT NULL,
  domain_ascii TEXT NOT NULL,
  full_name TEXT,
  company TEXT,
  source_provider TEXT NOT NULL,
  verification_status TEXT CHECK (
    verification_status IS NULL OR verification_status IN (
      'VALID',
      'RISKY',
      'INVALID',
      'DISPOSABLE',
      'NO_MX',
      'DNC_SUPPRESSED'
    )
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, canonical_email)
);

CREATE INDEX IF NOT EXISTS idx_outbound_leads_workspace_domain
  ON outbound_leads (workspace_id, domain_ascii);

CREATE TABLE IF NOT EXISTS dnc_suppression_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  canonical_rule TEXT NOT NULL,
  rule_kind TEXT NOT NULL CHECK (rule_kind IN ('EMAIL', 'DOMAIN')),
  reason TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (workspace_id, rule_kind, canonical_rule)
);

CREATE INDEX IF NOT EXISTS idx_dnc_suppression_workspace_rule
  ON dnc_suppression_rules (workspace_id, canonical_rule);

CREATE TABLE IF NOT EXISTS paid_ad_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  schema_version TEXT NOT NULL DEFAULT 'meta-ads-kit/proposal@1' CHECK (
    schema_version = 'meta-ads-kit/proposal@1'
  ),
  account_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (
    action IN ('pause', 'resume', 'update_budget', 'create_campaign')
  ),
  target_id TEXT NOT NULL,
  daily_budget_delta_cents BIGINT NOT NULL,
  initial_status TEXT CHECK (initial_status IS NULL OR initial_status = 'PAUSED'),
  plan_hash TEXT NOT NULL CHECK (plan_hash ~ '^[0-9a-f]{12}$'),
  status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (
    status IN ('PROPOSED', 'SIMULATED', 'APPLIED', 'REJECTED', 'EXPIRED')
  ),
  a2ui_card_json JSONB,
  expires_at_ms BIGINT NOT NULL CHECK (expires_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_paid_ad_proposals_workspace
  ON paid_ad_proposals (workspace_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS bml_campaign_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  partner_workspace_id UUID,
  treaty_id UUID REFERENCES collaboration_treaties (id) ON DELETE SET NULL,
  deliverable_id UUID REFERENCES deliverables (id) ON DELETE SET NULL,
  v1_deliverable_code TEXT NOT NULL CHECK (v1_deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'),
  v2_deliverable_code TEXT CHECK (
    v2_deliverable_code IS NULL OR v2_deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  blueprint_id TEXT NOT NULL,
  winning_variant_id TEXT,
  settled_credits INTEGER NOT NULL DEFAULT 0 CHECK (settled_credits >= 0),
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (
    status IN ('RUNNING', 'COMPLETED', 'FAILED')
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_bml_campaign_runs_workspace
  ON bml_campaign_runs (workspace_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS federation_passport_nonces (
  source_city_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  workspace_id UUID NOT NULL,
  occupant_id TEXT NOT NULL,
  expires_at_ms BIGINT NOT NULL CHECK (expires_at_ms >= 0),
  consumed_at_ms BIGINT NOT NULL CHECK (consumed_at_ms >= 0),
  PRIMARY KEY (source_city_id, nonce)
);

CREATE INDEX IF NOT EXISTS idx_federation_nonces_workspace
  ON federation_passport_nonces (workspace_id);

-- Grant privileges to runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botworld_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botworld_app;

-- ============================================================================
-- Row-Level Security (ENABLE + FORCE on all Plan 5 tables)
-- ============================================================================

-- 1. social_connections (strict private workspace credentials)
ALTER TABLE social_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_connections FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS social_connections_tenant_isolation ON social_connections;
CREATE POLICY social_connections_tenant_isolation ON social_connections
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 2. social_campaigns (owner workspace OR treaty-shared deliverable campaign; deliverable_id ownership checked on write)
ALTER TABLE social_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_campaigns FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS social_campaigns_select_owner_or_treaty ON social_campaigns;
CREATE POLICY social_campaigns_select_owner_or_treaty ON social_campaigns
  FOR SELECT TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR (
      deliverable_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = social_campaigns.deliverable_id
          AND tsd.shared_by_workspace_id = social_campaigns.workspace_id
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
            OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          )
      )
    )
  );

DROP POLICY IF EXISTS social_campaigns_owner_write ON social_campaigns;
CREATE POLICY social_campaigns_owner_write ON social_campaigns
  FOR INSERT TO botworld_app
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND (
      deliverable_id IS NULL
      OR deliverable_owner_workspace_id(social_campaigns.deliverable_id) = social_campaigns.workspace_id
    )
  );

DROP POLICY IF EXISTS social_campaigns_owner_update ON social_campaigns;
CREATE POLICY social_campaigns_owner_update ON social_campaigns
  FOR UPDATE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND (
      deliverable_id IS NULL
      OR deliverable_owner_workspace_id(social_campaigns.deliverable_id) = social_campaigns.workspace_id
    )
  );

DROP POLICY IF EXISTS social_campaigns_owner_delete ON social_campaigns;
CREATE POLICY social_campaigns_owner_delete ON social_campaigns
  FOR DELETE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 3. social_post_variants
ALTER TABLE social_post_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_post_variants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS social_post_variants_tenant_isolation ON social_post_variants;
CREATE POLICY social_post_variants_tenant_isolation ON social_post_variants
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 4. unified_inbox_messages
ALTER TABLE unified_inbox_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE unified_inbox_messages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS unified_inbox_messages_tenant_isolation ON unified_inbox_messages;
CREATE POLICY unified_inbox_messages_tenant_isolation ON unified_inbox_messages
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 5. outbound_leads
ALTER TABLE outbound_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_leads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS outbound_leads_tenant_isolation ON outbound_leads;
CREATE POLICY outbound_leads_tenant_isolation ON outbound_leads
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 6. dnc_suppression_rules
ALTER TABLE dnc_suppression_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dnc_suppression_rules FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dnc_suppression_rules_tenant_isolation ON dnc_suppression_rules;
CREATE POLICY dnc_suppression_rules_tenant_isolation ON dnc_suppression_rules
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 7. paid_ad_proposals
ALTER TABLE paid_ad_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE paid_ad_proposals FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS paid_ad_proposals_tenant_isolation ON paid_ad_proposals;
CREATE POLICY paid_ad_proposals_tenant_isolation ON paid_ad_proposals
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 8. bml_campaign_runs (owner workspace OR ACTIVE collaboration_treaties partner; treaty/deliverable ownership verified on write)
ALTER TABLE bml_campaign_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE bml_campaign_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bml_campaign_runs_select_owner_or_treaty ON bml_campaign_runs;
CREATE POLICY bml_campaign_runs_select_owner_or_treaty ON bml_campaign_runs
  FOR SELECT TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR (
      treaty_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM collaboration_treaties ct
        WHERE ct.id = bml_campaign_runs.treaty_id
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = bml_campaign_runs.workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.workspace_id
          )
          AND (
            ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
            OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          )
      )
    )
  );

DROP POLICY IF EXISTS bml_campaign_runs_owner_insert ON bml_campaign_runs;
CREATE POLICY bml_campaign_runs_owner_insert ON bml_campaign_runs
  FOR INSERT TO botworld_app
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND (
      deliverable_id IS NULL
      OR deliverable_owner_workspace_id(bml_campaign_runs.deliverable_id) = bml_campaign_runs.workspace_id
      OR EXISTS (
        SELECT 1
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = bml_campaign_runs.deliverable_id
          AND tsd.shared_by_workspace_id = deliverable_owner_workspace_id(bml_campaign_runs.deliverable_id)
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = bml_campaign_runs.workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.workspace_id
          )
      )
    )
    AND (
      treaty_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM collaboration_treaties ct
        WHERE ct.id = bml_campaign_runs.treaty_id
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = bml_campaign_runs.workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.workspace_id
          )
          AND (
            bml_campaign_runs.partner_workspace_id IS NULL
            OR ct.host_workspace_id = bml_campaign_runs.partner_workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.partner_workspace_id
          )
      )
    )
  );

DROP POLICY IF EXISTS bml_campaign_runs_owner_update ON bml_campaign_runs;
CREATE POLICY bml_campaign_runs_owner_update ON bml_campaign_runs
  FOR UPDATE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND (
      deliverable_id IS NULL
      OR deliverable_owner_workspace_id(bml_campaign_runs.deliverable_id) = bml_campaign_runs.workspace_id
      OR EXISTS (
        SELECT 1
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = bml_campaign_runs.deliverable_id
          AND tsd.shared_by_workspace_id = deliverable_owner_workspace_id(bml_campaign_runs.deliverable_id)
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = bml_campaign_runs.workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.workspace_id
          )
      )
    )
    AND (
      treaty_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM collaboration_treaties ct
        WHERE ct.id = bml_campaign_runs.treaty_id
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = bml_campaign_runs.workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.workspace_id
          )
          AND (
            bml_campaign_runs.partner_workspace_id IS NULL
            OR ct.host_workspace_id = bml_campaign_runs.partner_workspace_id
            OR ct.partner_workspace_id = bml_campaign_runs.partner_workspace_id
          )
      )
    )
  );

DROP POLICY IF EXISTS bml_campaign_runs_owner_delete ON bml_campaign_runs;
CREATE POLICY bml_campaign_runs_owner_delete ON bml_campaign_runs
  FOR DELETE TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 9. federation_passport_nonces (SELECT and INSERT only; NO UPDATE or DELETE to prevent replay erasure)
ALTER TABLE federation_passport_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE federation_passport_nonces FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS federation_passport_nonces_tenant_isolation ON federation_passport_nonces;
DROP POLICY IF EXISTS federation_passport_nonces_tenant_select ON federation_passport_nonces;
CREATE POLICY federation_passport_nonces_tenant_select ON federation_passport_nonces
  FOR SELECT TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS federation_passport_nonces_tenant_insert ON federation_passport_nonces;
CREATE POLICY federation_passport_nonces_tenant_insert ON federation_passport_nonces
  FOR INSERT TO botworld_app
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));
