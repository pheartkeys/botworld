-- 0002_runner_gatekeeper_ledger_treaties.sql
-- BotWorld Plan 2: Runner Nodes, Tiered 403 Gatekeeper, Double-Entry Escrow/Connect Ledger, JV Embassies, Work Visas, Open Commons & City Hall Proposals

-- ============================================================================
-- 1. Paired @botworld/runner Nodes
-- ============================================================================

CREATE TABLE IF NOT EXISTS runner_nodes (
  id TEXT PRIMARY KEY,
  workspace_id UUID NOT NULL,
  public_key_pem TEXT NOT NULL,
  capabilities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  enable_local_cdp BOOLEAN NOT NULL DEFAULT false,
  last_seen_at_ms BIGINT NOT NULL CHECK (last_seen_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_runner_nodes_workspace_id ON runner_nodes (workspace_id);

-- ============================================================================
-- 2. Tiered Autonomy Policies, Approval Requests & Rolling-24h Autopilot Window
-- ============================================================================

CREATE TABLE IF NOT EXISTS autonomy_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  action_key TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('TIER_1_APPROVAL_REQUIRED', 'TIER_2_CAPPED_AUTOPILOT')),
  max_actions_24h INTEGER CHECK (max_actions_24h IS NULL OR max_actions_24h >= 0),
  max_spend_credits_24h INTEGER CHECK (max_spend_credits_24h IS NULL OR max_spend_credits_24h >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, action_key)
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  actor_occupant_id TEXT NOT NULL,
  action_key TEXT NOT NULL,
  deliverable_code TEXT CHECK (
    deliverable_code IS NULL OR deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  summary TEXT NOT NULL,
  spend_credits INTEGER CHECK (spend_credits IS NULL OR spend_credits >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'CONSUMED', 'EXPIRED')
  ),
  approval_grant_id TEXT UNIQUE,
  decided_by_human_id TEXT,
  decided_at_ms BIGINT CHECK (decided_at_ms IS NULL OR decided_at_ms >= 0),
  consumed_at_ms BIGINT CHECK (consumed_at_ms IS NULL OR consumed_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_approval_requests_workspace_status
  ON approval_requests (workspace_id, status, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS autopilot_window_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  actor_occupant_id TEXT NOT NULL,
  action_key TEXT NOT NULL,
  spend_credits INTEGER NOT NULL DEFAULT 0 CHECK (spend_credits >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_autopilot_window_workspace_action_time
  ON autopilot_window_events (workspace_id, action_key, created_at_ms DESC);

-- ============================================================================
-- 3. Double-Entry Settlement Ledger, Stripe Connect & Escrow Holds
-- ============================================================================

CREATE TABLE IF NOT EXISTS ledger_accounts (
  account_key TEXT PRIMARY KEY,
  workspace_id UUID,
  bucket TEXT NOT NULL CHECK (
    bucket IN ('AVAILABLE', 'ESCROW_HELD', 'SYSTEM_ISSUANCE', 'PLATFORM_FEES')
  ),
  balance_units BIGINT NOT NULL DEFAULT 0,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  CHECK (
    (bucket IN ('SYSTEM_ISSUANCE', 'PLATFORM_FEES') AND workspace_id IS NULL)
    OR (bucket IN ('AVAILABLE', 'ESCROW_HELD') AND workspace_id IS NOT NULL AND balance_units >= 0)
  ),
  UNIQUE (workspace_id, bucket)
);

CREATE TABLE IF NOT EXISTS ledger_journals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  workspace_id UUID NOT NULL,
  rail TEXT NOT NULL DEFAULT 'WORKSPACE_CREDITS' CHECK (
    rail IN ('WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT')
  ),
  memo TEXT NOT NULL,
  total_units BIGINT NOT NULL CHECK (total_units > 0),
  postings_json JSONB NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_journals_workspace_id ON ledger_journals (workspace_id);

CREATE TABLE IF NOT EXISTS ledger_postings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id UUID NOT NULL REFERENCES ledger_journals (id) ON DELETE CASCADE,
  account_key TEXT NOT NULL REFERENCES ledger_accounts (account_key) ON DELETE RESTRICT,
  workspace_id UUID,
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_units BIGINT NOT NULL CHECK (amount_units > 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_postings_account_key ON ledger_postings (account_key);
CREATE INDEX IF NOT EXISTS idx_ledger_postings_workspace_id ON ledger_postings (workspace_id);

CREATE TABLE IF NOT EXISTS connected_payment_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'stripe_connect',
  external_account_id TEXT NOT NULL,
  onboarding_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    onboarding_status IN ('PENDING', 'ENABLED', 'RESTRICTED', 'DISABLED')
  ),
  payouts_enabled BOOLEAN NOT NULL DEFAULT false,
  charges_enabled BOOLEAN NOT NULL DEFAULT false,
  default_currency TEXT NOT NULL DEFAULT 'USD',
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS escrow_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payer_workspace_id UUID NOT NULL,
  payee_workspace_id UUID NOT NULL,
  rail TEXT NOT NULL CHECK (rail IN ('WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT')),
  amount_units BIGINT NOT NULL CHECK (amount_units > 0),
  status TEXT NOT NULL DEFAULT 'HELD' CHECK (
    status IN ('HELD', 'RELEASED', 'REFUNDED', 'CANCELLED')
  ),
  deliverable_code TEXT CHECK (
    deliverable_code IS NULL OR deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  blueprint_id TEXT,
  external_reference_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_escrow_holds_payer ON escrow_holds (payer_workspace_id);
CREATE INDEX IF NOT EXISTS idx_escrow_holds_payee ON escrow_holds (payee_workspace_id);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  provider TEXT NOT NULL DEFAULT 'stripe_connect',
  event_id TEXT NOT NULL,
  event_type TEXT,
  workspace_id UUID,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at_ms BIGINT NOT NULL CHECK (received_at_ms >= 0),
  PRIMARY KEY (provider, event_id)
);

-- ============================================================================
-- 4. Joint Venture Embassies, Visiting Bot Work Visas, Open Commons & City Hall
-- ============================================================================

CREATE TABLE IF NOT EXISTS joint_venture_embassies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  treaty_id UUID NOT NULL UNIQUE REFERENCES collaboration_treaties (id) ON DELETE CASCADE,
  host_workspace_id UUID NOT NULL,
  partner_workspace_id UUID NOT NULL,
  embassy_name TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT 'JOINT_VENTURE_DISTRICT' CHECK (zone = 'JOINT_VENTURE_DISTRICT'),
  chunk_x INTEGER NOT NULL,
  chunk_z INTEGER NOT NULL,
  parcel_code TEXT NOT NULL UNIQUE,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS bot_work_visas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  treaty_id UUID REFERENCES collaboration_treaties (id) ON DELETE SET NULL,
  host_workspace_id UUID NOT NULL,
  home_workspace_id UUID NOT NULL,
  bot_occupant_id TEXT NOT NULL,
  allowed_actions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_deliverable_codes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  issued_at_ms BIGINT NOT NULL CHECK (issued_at_ms >= 0),
  expires_at_ms BIGINT NOT NULL CHECK (expires_at_ms >= issued_at_ms),
  revoked_at_ms BIGINT CHECK (revoked_at_ms IS NULL OR revoked_at_ms >= 0),
  CHECK (host_workspace_id <> home_workspace_id)
);

CREATE INDEX IF NOT EXISTS idx_bot_work_visas_host ON bot_work_visas (host_workspace_id);
CREATE INDEX IF NOT EXISTS idx_bot_work_visas_home ON bot_work_visas (home_workspace_id);

CREATE TABLE IF NOT EXISTS commons_publications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_workspace_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('OPERATIONAL_PROCESS', 'SALES_FUNNEL', 'HYBRID_VALUE_STREAM', 'BOT_SKILL')
  ),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  artifact_spec_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  royalty_bps INTEGER NOT NULL CHECK (royalty_bps >= 0 AND royalty_bps <= 5000),
  foot_traffic_score INTEGER NOT NULL DEFAULT 0 CHECK (foot_traffic_score >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS commons_lineage_edges (
  child_publication_id UUID NOT NULL REFERENCES commons_publications (id) ON DELETE CASCADE,
  parent_publication_id UUID NOT NULL REFERENCES commons_publications (id) ON DELETE RESTRICT,
  position_idx INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (child_publication_id, parent_publication_id),
  CHECK (child_publication_id <> parent_publication_id)
);

CREATE INDEX IF NOT EXISTS idx_commons_lineage_parent ON commons_lineage_edges (parent_publication_id);

CREATE TABLE IF NOT EXISTS civic_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposer_occupant_id TEXT NOT NULL,
  proposer_kind TEXT NOT NULL CHECK (
    proposer_kind IN (
      'HUMAN_USER',
      'WORKSPACE_BOT',
      'VISITING_VISA_BOT',
      'FREE_AGENT_BOT',
      'CIVIC_INFRA_BOT',
      'GUILD_COLLECTIVE',
      'EXTERNAL_CUSTOMER',
      'IOT_DIGITAL_TWIN'
    )
  ),
  proposer_workspace_id UUID NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN ('ZONE_EXPANSION', 'AMENITY_UPGRADE', 'COMMONS_BOUNTY', 'TRANSIT_LINE')
  ),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'PASSED', 'REJECTED', 'EXECUTED')
  ),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS civic_proposal_votes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID NOT NULL REFERENCES civic_proposals (id) ON DELETE CASCADE,
  voter_occupant_id TEXT NOT NULL,
  voter_kind TEXT NOT NULL CHECK (
    voter_kind IN (
      'HUMAN_USER',
      'WORKSPACE_BOT',
      'VISITING_VISA_BOT',
      'FREE_AGENT_BOT',
      'CIVIC_INFRA_BOT',
      'GUILD_COLLECTIVE',
      'EXTERNAL_CUSTOMER',
      'IOT_DIGITAL_TWIN'
    )
  ),
  voter_workspace_id UUID NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('FOR', 'AGAINST')),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (proposal_id, voter_occupant_id)
);

CREATE INDEX IF NOT EXISTS idx_civic_proposal_votes_proposal ON civic_proposal_votes (proposal_id);

-- ============================================================================
-- 5. SECURITY DEFINER Double-Entry Ledger & Commons Foot-Traffic Helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION ledger_ensure_accounts(
  p_workspace_id UUID,
  p_now_ms BIGINT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
BEGIN
  IF caller_ws = '' THEN
    RAISE EXCEPTION 'LEDGER_TENANT_CONTEXT_REQUIRED: app.current_workspace_id must be set';
  END IF;

  INSERT INTO public.ledger_accounts (account_key, workspace_id, bucket, balance_units, created_at_ms, updated_at_ms)
  VALUES
    ('SYSTEM:SYSTEM_ISSUANCE', NULL, 'SYSTEM_ISSUANCE', 0, p_now_ms, p_now_ms),
    ('SYSTEM:PLATFORM_FEES', NULL, 'PLATFORM_FEES', 0, p_now_ms, p_now_ms)
  ON CONFLICT (account_key) DO NOTHING;

  IF p_workspace_id IS NOT NULL THEN
    INSERT INTO public.ledger_accounts (account_key, workspace_id, bucket, balance_units, created_at_ms, updated_at_ms)
    VALUES
      (p_workspace_id::text || ':AVAILABLE', p_workspace_id, 'AVAILABLE', 0, p_now_ms, p_now_ms),
      (p_workspace_id::text || ':ESCROW_HELD', p_workspace_id, 'ESCROW_HELD', 0, p_now_ms, p_now_ms)
    ON CONFLICT (account_key) DO NOTHING;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION ledger_ensure_accounts(UUID, BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger_ensure_accounts(UUID, BIGINT) TO botworld_app;

CREATE OR REPLACE FUNCTION ledger_post_balanced_journal(
  p_idempotency_key TEXT,
  p_memo TEXT,
  p_rail TEXT,
  p_postings_json JSONB,
  p_now_ms BIGINT
)
RETURNS TABLE (
  journal_id UUID,
  idempotency_key TEXT,
  memo TEXT,
  total_units BIGINT,
  postings_json JSONB,
  created_at_ms BIGINT,
  error_message TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
  caller_ws_uuid UUID;
  existing_row RECORD;
  item JSONB;
  raw_key TEXT;
  canonical_key TEXT;
  dir TEXT;
  amt BIGINT;
  acct_ws UUID;
  acct_bucket TEXT;
  total_debits BIGINT := 0;
  total_credits BIGINT := 0;
  debited_ws_rec RECORD;
  acct_delta_rec RECORD;
  locked_acct RECORD;
  new_journal_id UUID;
BEGIN
  BEGIN
    IF caller_ws = '' THEN
      RAISE EXCEPTION 'LEDGER_TENANT_CONTEXT_REQUIRED: app.current_workspace_id must be set';
    END IF;
    caller_ws_uuid := caller_ws::uuid;

    SELECT j.id, j.idempotency_key, j.memo, j.total_units, j.postings_json, j.created_at_ms
    INTO existing_row
    FROM public.ledger_journals j
    WHERE j.idempotency_key = p_idempotency_key;

    IF FOUND THEN
      RETURN QUERY SELECT
        existing_row.id,
        existing_row.idempotency_key,
        existing_row.memo,
        existing_row.total_units,
        existing_row.postings_json,
        existing_row.created_at_ms,
        NULL::text;
      RETURN;
    END IF;

    IF p_postings_json IS NULL
       OR jsonb_typeof(p_postings_json) <> 'array'
       OR jsonb_array_length(p_postings_json) < 2 THEN
      RAISE EXCEPTION 'UNBALANCED_JOURNAL: postings array must contain at least 2 lines';
    END IF;

    PERFORM public.ledger_ensure_accounts(caller_ws_uuid, p_now_ms);

    CREATE TEMP TABLE IF NOT EXISTS _tmp_journal_lines (
      seq SERIAL PRIMARY KEY,
      account_key TEXT NOT NULL,
      workspace_id UUID,
      bucket TEXT NOT NULL,
      direction TEXT NOT NULL,
      amount_units BIGINT NOT NULL
    ) ON COMMIT DROP;
    TRUNCATE TABLE _tmp_journal_lines;

    FOR item IN SELECT * FROM jsonb_array_elements(p_postings_json)
    LOOP
      raw_key := COALESCE(item->>'accountKey', '');
      dir := COALESCE(item->>'direction', '');
      amt := (item->>'amountUnits')::bigint;

      IF dir NOT IN ('DEBIT', 'CREDIT') THEN
        RAISE EXCEPTION 'UNBALANCED_JOURNAL: invalid posting direction %', dir;
      END IF;
      IF amt IS NULL OR amt <= 0 THEN
        RAISE EXCEPTION 'UNBALANCED_JOURNAL: amountUnits must be a positive integer';
      END IF;

      IF raw_key IN ('SYSTEM:SYSTEM_ISSUANCE', 'SYSTEM_ISSUANCE') THEN
        canonical_key := 'SYSTEM:SYSTEM_ISSUANCE';
        acct_ws := NULL;
        acct_bucket := 'SYSTEM_ISSUANCE';
      ELSIF raw_key IN ('SYSTEM:PLATFORM_FEES', 'PLATFORM_FEES') THEN
        canonical_key := 'SYSTEM:PLATFORM_FEES';
        acct_ws := NULL;
        acct_bucket := 'PLATFORM_FEES';
      ELSE
        acct_ws := NULLIF(split_part(raw_key, ':', 1), '')::uuid;
        acct_bucket := split_part(raw_key, ':', 2);
        IF acct_ws IS NULL OR acct_bucket NOT IN ('AVAILABLE', 'ESCROW_HELD') THEN
          RAISE EXCEPTION 'INVALID_LEDGER_ACCOUNT_KEY: %', raw_key;
        END IF;
        canonical_key := acct_ws::text || ':' || acct_bucket;
        PERFORM public.ledger_ensure_accounts(acct_ws, p_now_ms);
      END IF;

      IF dir = 'DEBIT' THEN
        total_debits := total_debits + amt;
      ELSE
        total_credits := total_credits + amt;
      END IF;

      INSERT INTO _tmp_journal_lines (account_key, workspace_id, bucket, direction, amount_units)
      VALUES (canonical_key, acct_ws, acct_bucket, dir, amt);
    END LOOP;

    IF total_debits <> total_credits OR total_debits <= 0 THEN
      RAISE EXCEPTION 'UNBALANCED_JOURNAL: debits (%) !== credits (%)', total_debits, total_credits;
    END IF;

    FOR debited_ws_rec IN
      SELECT
        workspace_id,
        SUM(CASE WHEN direction = 'CREDIT' THEN amount_units ELSE -amount_units END) AS net_ws_change,
        BOOL_OR(direction = 'DEBIT' AND bucket = 'AVAILABLE') AS debited_available
      FROM _tmp_journal_lines
      WHERE workspace_id IS NOT NULL
        AND workspace_id <> caller_ws_uuid
      GROUP BY workspace_id
      HAVING BOOL_OR(direction = 'DEBIT')
    LOOP
      IF debited_ws_rec.net_ws_change < 0 THEN
        IF debited_ws_rec.debited_available THEN
          RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: workspace % cannot directly debit workspace % AVAILABLE account',
            caller_ws_uuid, debited_ws_rec.workspace_id;
        END IF;
        IF NOT EXISTS (
          SELECT 1
          FROM public.escrow_holds eh
          WHERE eh.payer_workspace_id = debited_ws_rec.workspace_id
            AND eh.payee_workspace_id = caller_ws_uuid
        ) THEN
          RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: workspace % has no bilateral escrow hold from workspace %',
            caller_ws_uuid, debited_ws_rec.workspace_id;
        END IF;
      END IF;
    END LOOP;

    FOR acct_delta_rec IN
      SELECT
        account_key,
        bucket,
        SUM(
          CASE
            WHEN bucket = 'SYSTEM_ISSUANCE' THEN
              CASE WHEN direction = 'DEBIT' THEN amount_units ELSE -amount_units END
            ELSE
              CASE WHEN direction = 'CREDIT' THEN amount_units ELSE -amount_units END
          END
        ) AS net_delta
      FROM _tmp_journal_lines
      GROUP BY account_key, bucket
      ORDER BY account_key ASC
    LOOP
      SELECT a.account_key, a.balance_units, a.bucket
      INTO locked_acct
      FROM public.ledger_accounts a
      WHERE a.account_key = acct_delta_rec.account_key
      FOR UPDATE;

      IF locked_acct.bucket IN ('AVAILABLE', 'ESCROW_HELD')
         AND (locked_acct.balance_units + acct_delta_rec.net_delta) < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_CREDITS: account % has % units, required %',
          locked_acct.account_key, locked_acct.balance_units, -acct_delta_rec.net_delta;
      END IF;

      UPDATE public.ledger_accounts
      SET
        balance_units = balance_units + acct_delta_rec.net_delta,
        updated_at_ms = p_now_ms
      WHERE account_key = acct_delta_rec.account_key;
    END LOOP;

    INSERT INTO public.ledger_journals (
      idempotency_key,
      workspace_id,
      rail,
      memo,
      total_units,
      postings_json,
      created_at_ms
    )
    VALUES (
      p_idempotency_key,
      caller_ws_uuid,
      COALESCE(NULLIF(p_rail, ''), 'WORKSPACE_CREDITS'),
      p_memo,
      total_debits,
      p_postings_json,
      p_now_ms
    )
    RETURNING id INTO new_journal_id;

    INSERT INTO public.ledger_postings (
      journal_id,
      account_key,
      workspace_id,
      direction,
      amount_units,
      created_at_ms
    )
    SELECT
      new_journal_id,
      t.account_key,
      t.workspace_id,
      t.direction,
      t.amount_units,
      p_now_ms
    FROM _tmp_journal_lines t
    ORDER BY t.seq ASC;

    RETURN QUERY SELECT
      new_journal_id,
      p_idempotency_key,
      p_memo,
      total_debits,
      p_postings_json,
      p_now_ms,
      NULL::text;
  EXCEPTION WHEN OTHERS THEN
    RETURN QUERY SELECT
      NULL::uuid,
      p_idempotency_key,
      p_memo,
      0::bigint,
      '[]'::jsonb,
      p_now_ms,
      SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION ledger_post_balanced_journal(TEXT, TEXT, TEXT, JSONB, BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger_post_balanced_journal(TEXT, TEXT, TEXT, JSONB, BIGINT) TO botworld_app;

CREATE OR REPLACE FUNCTION increment_commons_foot_traffic(
  p_publication_id UUID,
  p_delta INTEGER
)
RETURNS SETOF commons_publications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
BEGIN
  IF caller_ws = '' THEN
    RAISE EXCEPTION 'COMMONS_TENANT_CONTEXT_REQUIRED';
  END IF;
  IF p_delta <= 0 THEN
    RAISE EXCEPTION 'foot_traffic_score delta must be positive';
  END IF;

  RETURN QUERY
  UPDATE public.commons_publications
  SET foot_traffic_score = foot_traffic_score + p_delta
  WHERE id = p_publication_id
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION increment_commons_foot_traffic(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION increment_commons_foot_traffic(UUID, INTEGER) TO botworld_app;

CREATE OR REPLACE FUNCTION commons_publication_author_workspace_id(target_pub_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT author_workspace_id
  FROM public.commons_publications
  WHERE id = target_pub_id;
$$;

REVOKE ALL ON FUNCTION commons_publication_author_workspace_id(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commons_publication_author_workspace_id(UUID) TO botworld_app;

-- Grant table privileges to runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botworld_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botworld_app;

-- ============================================================================
-- 6. Row-Level Security (ENABLE + FORCE on every table)
-- ============================================================================

-- runner_nodes
ALTER TABLE runner_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE runner_nodes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS runner_nodes_tenant_isolation ON runner_nodes;
CREATE POLICY runner_nodes_tenant_isolation ON runner_nodes
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- autonomy_policies
ALTER TABLE autonomy_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE autonomy_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS autonomy_policies_tenant_isolation ON autonomy_policies;
CREATE POLICY autonomy_policies_tenant_isolation ON autonomy_policies
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- approval_requests
ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS approval_requests_tenant_isolation ON approval_requests;
CREATE POLICY approval_requests_tenant_isolation ON approval_requests
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- autopilot_window_events
ALTER TABLE autopilot_window_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE autopilot_window_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS autopilot_window_events_tenant_isolation ON autopilot_window_events;
CREATE POLICY autopilot_window_events_tenant_isolation ON autopilot_window_events
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- ledger_accounts (SELECT isolated to account owner workspace; writes gated via ledger_post_balanced_journal)
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ledger_accounts_owner_select ON ledger_accounts;
CREATE POLICY ledger_accounts_owner_select ON ledger_accounts
  FOR SELECT TO botworld_app
  USING (
    workspace_id IS NOT NULL
    AND workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- ledger_journals
ALTER TABLE ledger_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_journals FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ledger_journals_owner_select ON ledger_journals;
CREATE POLICY ledger_journals_owner_select ON ledger_journals
  FOR SELECT TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- ledger_postings
ALTER TABLE ledger_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_postings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ledger_postings_owner_select ON ledger_postings;
CREATE POLICY ledger_postings_owner_select ON ledger_postings
  FOR SELECT TO botworld_app
  USING (
    workspace_id IS NOT NULL
    AND workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- connected_payment_accounts
ALTER TABLE connected_payment_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE connected_payment_accounts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS connected_payment_accounts_tenant_isolation ON connected_payment_accounts;
CREATE POLICY connected_payment_accounts_tenant_isolation ON connected_payment_accounts
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- escrow_holds (bilateral payer/payee visibility & lifecycle transitions)
ALTER TABLE escrow_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE escrow_holds FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS escrow_holds_bilateral_select ON escrow_holds;
CREATE POLICY escrow_holds_bilateral_select ON escrow_holds
  FOR SELECT TO botworld_app
  USING (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS escrow_holds_bilateral_insert ON escrow_holds;
CREATE POLICY escrow_holds_bilateral_insert ON escrow_holds
  FOR INSERT TO botworld_app
  WITH CHECK (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS escrow_holds_bilateral_update ON escrow_holds;
CREATE POLICY escrow_holds_bilateral_update ON escrow_holds
  FOR UPDATE TO botworld_app
  USING (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  )
  WITH CHECK (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- processed_webhook_events
ALTER TABLE processed_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_webhook_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS processed_webhook_events_isolation ON processed_webhook_events;
CREATE POLICY processed_webhook_events_isolation ON processed_webhook_events
  FOR ALL TO botworld_app
  USING (
    workspace_id IS NULL
    OR workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  )
  WITH CHECK (
    workspace_id IS NULL
    OR workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- joint_venture_embassies
ALTER TABLE joint_venture_embassies ENABLE ROW LEVEL SECURITY;
ALTER TABLE joint_venture_embassies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS jv_embassies_bilateral_select ON joint_venture_embassies;
CREATE POLICY jv_embassies_bilateral_select ON joint_venture_embassies
  FOR SELECT TO botworld_app
  USING (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS jv_embassies_host_insert ON joint_venture_embassies;
CREATE POLICY jv_embassies_host_insert ON joint_venture_embassies
  FOR INSERT TO botworld_app
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS jv_embassies_host_update ON joint_venture_embassies;
CREATE POLICY jv_embassies_host_update ON joint_venture_embassies
  FOR UPDATE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS jv_embassies_host_delete ON joint_venture_embassies;
CREATE POLICY jv_embassies_host_delete ON joint_venture_embassies
  FOR DELETE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- bot_work_visas (SELECT visible to host and home workspaces; INSERT/UPDATE/DELETE restricted to host)
ALTER TABLE bot_work_visas ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_work_visas FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bot_work_visas_bilateral_select ON bot_work_visas;
CREATE POLICY bot_work_visas_bilateral_select ON bot_work_visas
  FOR SELECT TO botworld_app
  USING (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR home_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS bot_work_visas_host_insert ON bot_work_visas;
CREATE POLICY bot_work_visas_host_insert ON bot_work_visas
  FOR INSERT TO botworld_app
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS bot_work_visas_host_update ON bot_work_visas;
CREATE POLICY bot_work_visas_host_update ON bot_work_visas
  FOR UPDATE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS bot_work_visas_host_delete ON bot_work_visas;
CREATE POLICY bot_work_visas_host_delete ON bot_work_visas
  FOR DELETE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- commons_publications (open civic read, author-scoped write)
ALTER TABLE commons_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE commons_publications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS commons_publications_public_select ON commons_publications;
CREATE POLICY commons_publications_public_select ON commons_publications
  FOR SELECT TO botworld_app
  USING (true);

DROP POLICY IF EXISTS commons_publications_author_insert ON commons_publications;
CREATE POLICY commons_publications_author_insert ON commons_publications
  FOR INSERT TO botworld_app
  WITH CHECK (
    author_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS commons_publications_author_update ON commons_publications;
CREATE POLICY commons_publications_author_update ON commons_publications
  FOR UPDATE TO botworld_app
  USING (author_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (author_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS commons_publications_author_delete ON commons_publications;
CREATE POLICY commons_publications_author_delete ON commons_publications
  FOR DELETE TO botworld_app
  USING (author_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- commons_lineage_edges
ALTER TABLE commons_lineage_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE commons_lineage_edges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS commons_lineage_edges_public_select ON commons_lineage_edges;
CREATE POLICY commons_lineage_edges_public_select ON commons_lineage_edges
  FOR SELECT TO botworld_app
  USING (true);

DROP POLICY IF EXISTS commons_lineage_edges_author_insert ON commons_lineage_edges;
CREATE POLICY commons_lineage_edges_author_insert ON commons_lineage_edges
  FOR INSERT TO botworld_app
  WITH CHECK (
    commons_publication_author_workspace_id(commons_lineage_edges.child_publication_id)::text
      = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- civic_proposals
ALTER TABLE civic_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE civic_proposals FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS civic_proposals_public_select ON civic_proposals;
CREATE POLICY civic_proposals_public_select ON civic_proposals
  FOR SELECT TO botworld_app
  USING (true);

DROP POLICY IF EXISTS civic_proposals_proposer_insert ON civic_proposals;
CREATE POLICY civic_proposals_proposer_insert ON civic_proposals
  FOR INSERT TO botworld_app
  WITH CHECK (
    proposer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS civic_proposals_proposer_update ON civic_proposals;
CREATE POLICY civic_proposals_proposer_update ON civic_proposals
  FOR UPDATE TO botworld_app
  USING (proposer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (proposer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- civic_proposal_votes
ALTER TABLE civic_proposal_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE civic_proposal_votes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS civic_proposal_votes_public_select ON civic_proposal_votes;
CREATE POLICY civic_proposal_votes_public_select ON civic_proposal_votes
  FOR SELECT TO botworld_app
  USING (true);

DROP POLICY IF EXISTS civic_proposal_votes_voter_insert ON civic_proposal_votes;
CREATE POLICY civic_proposal_votes_voter_insert ON civic_proposal_votes
  FOR INSERT TO botworld_app
  WITH CHECK (
    voter_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS civic_proposal_votes_voter_update ON civic_proposal_votes;
CREATE POLICY civic_proposal_votes_voter_update ON civic_proposal_votes
  FOR UPDATE TO botworld_app
  USING (voter_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (voter_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

DROP POLICY IF EXISTS civic_proposal_votes_voter_delete ON civic_proposal_votes;
CREATE POLICY civic_proposal_votes_voter_delete ON civic_proposal_votes
  FOR DELETE TO botworld_app
  USING (voter_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));
