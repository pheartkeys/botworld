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
  idempotency_key TEXT NOT NULL,
  workspace_id UUID NOT NULL,
  rail TEXT NOT NULL DEFAULT 'WORKSPACE_CREDITS' CHECK (
    rail IN ('WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT')
  ),
  memo TEXT NOT NULL,
  total_units BIGINT NOT NULL CHECK (total_units > 0),
  postings_json JSONB NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (workspace_id, idempotency_key)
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
  settled_journal_id UUID REFERENCES ledger_journals (id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (payer_workspace_id, idempotency_key)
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
  UNIQUE (proposal_id, voter_workspace_id, voter_occupant_id)
);

CREATE INDEX IF NOT EXISTS idx_civic_proposal_votes_proposal ON civic_proposal_votes (proposal_id);

-- ============================================================================
-- 5. Immutability & Terminal State-Machine Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION enforce_escrow_hold_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.payer_workspace_id <> OLD.payer_workspace_id
     OR NEW.payee_workspace_id <> OLD.payee_workspace_id
     OR NEW.amount_units <> OLD.amount_units
     OR NEW.rail <> OLD.rail
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.created_at_ms <> OLD.created_at_ms
     OR (OLD.settled_journal_id IS NOT NULL AND NEW.settled_journal_id IS DISTINCT FROM OLD.settled_journal_id) THEN
    RAISE EXCEPTION 'escrow_holds core settlement fields are immutable';
  END IF;

  IF OLD.status <> 'HELD' THEN
    RAISE EXCEPTION 'Escrow hold % in terminal status % cannot be modified', OLD.id, OLD.status;
  END IF;

  IF NEW.status <> OLD.status AND NEW.status NOT IN ('RELEASED', 'REFUNDED') THEN
    RAISE EXCEPTION 'Escrow hold % status can only transition HELD -> RELEASED or HELD -> REFUNDED (got %)',
      OLD.id, NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_escrow_hold_transition ON escrow_holds;
CREATE TRIGGER trg_enforce_escrow_hold_transition
  BEFORE UPDATE ON escrow_holds
  FOR EACH ROW
  EXECUTE FUNCTION enforce_escrow_hold_transition();

CREATE OR REPLACE FUNCTION enforce_bot_work_visa_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.treaty_id IS DISTINCT FROM OLD.treaty_id
     OR NEW.host_workspace_id <> OLD.host_workspace_id
     OR NEW.home_workspace_id <> OLD.home_workspace_id
     OR NEW.bot_occupant_id <> OLD.bot_occupant_id
     OR NEW.issued_at_ms <> OLD.issued_at_ms THEN
    RAISE EXCEPTION 'bot_work_visas identity and issuance fields are immutable';
  END IF;

  IF OLD.status = 'REVOKED' THEN
    RAISE EXCEPTION 'Revoked bot_work_visa % is terminal and cannot be modified or reactivated', OLD.id;
  END IF;

  IF OLD.status = 'EXPIRED' AND NEW.status = 'ACTIVE' THEN
    RAISE EXCEPTION 'Expired bot_work_visa % cannot be reactivated', OLD.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_bot_work_visa_immutability ON bot_work_visas;
CREATE TRIGGER trg_enforce_bot_work_visa_immutability
  BEFORE UPDATE ON bot_work_visas
  FOR EACH ROW
  EXECUTE FUNCTION enforce_bot_work_visa_immutability();

CREATE OR REPLACE FUNCTION enforce_commons_publication_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.author_workspace_id <> OLD.author_workspace_id
     OR NEW.royalty_bps <> OLD.royalty_bps
     OR NEW.slug <> OLD.slug
     OR NEW.kind <> OLD.kind
     OR NEW.created_at_ms <> OLD.created_at_ms THEN
    RAISE EXCEPTION 'commons_publications author_workspace_id, royalty_bps, slug, kind, and created_at_ms are immutable';
  END IF;

  IF current_user = 'botworld_app' AND NEW.foot_traffic_score <> OLD.foot_traffic_score THEN
    RAISE EXCEPTION 'Direct foot_traffic_score mutation is forbidden; use increment_commons_foot_traffic';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_commons_publication_immutability ON commons_publications;
CREATE TRIGGER trg_enforce_commons_publication_immutability
  BEFORE UPDATE ON commons_publications
  FOR EACH ROW
  EXECUTE FUNCTION enforce_commons_publication_immutability();

CREATE OR REPLACE FUNCTION enforce_civic_proposal_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  human_for INTEGER := 0;
  human_against INTEGER := 0;
  bot_for DOUBLE PRECISION := 0;
  bot_against DOUBLE PRECISION := 0;
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.proposer_occupant_id <> OLD.proposer_occupant_id
     OR NEW.proposer_kind <> OLD.proposer_kind
     OR NEW.proposer_workspace_id <> OLD.proposer_workspace_id
     OR NEW.category <> OLD.category
     OR NEW.created_at_ms <> OLD.created_at_ms THEN
    RAISE EXCEPTION 'civic_proposals proposer identity, category, and created_at_ms are immutable';
  END IF;

  IF NEW.status <> OLD.status AND NEW.status IN ('PASSED', 'EXECUTED') THEN
    SELECT
      COUNT(*) FILTER (WHERE voter_kind = 'HUMAN_USER' AND choice = 'FOR'),
      COUNT(*) FILTER (WHERE voter_kind = 'HUMAN_USER' AND choice = 'AGAINST')
    INTO human_for, human_against
    FROM public.civic_proposal_votes
    WHERE proposal_id = OLD.id;

    SELECT
      COALESCE(SUM(ws_for::double precision / (ws_for + ws_against)::double precision), 0),
      COALESCE(SUM(ws_against::double precision / (ws_for + ws_against)::double precision), 0)
    INTO bot_for, bot_against
    FROM (
      SELECT
        voter_workspace_id,
        COUNT(*) FILTER (WHERE choice = 'FOR') AS ws_for,
        COUNT(*) FILTER (WHERE choice = 'AGAINST') AS ws_against
      FROM public.civic_proposal_votes
      WHERE proposal_id = OLD.id
        AND voter_kind <> 'HUMAN_USER'
      GROUP BY voter_workspace_id
      HAVING (COUNT(*) FILTER (WHERE choice = 'FOR') + COUNT(*) FILTER (WHERE choice = 'AGAINST')) > 0
    ) ws_agg;

    IF human_for < 2
       OR (human_for + bot_for) < 3
       OR (human_for + bot_for) <= (human_against + bot_against) THEN
      RAISE EXCEPTION 'CIVIC_QUORUM_REQUIRED: proposer cannot unilaterally transition proposal % to % without quorum',
        OLD.id, NEW.status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_civic_proposal_transition ON civic_proposals;
CREATE TRIGGER trg_enforce_civic_proposal_transition
  BEFORE UPDATE ON civic_proposals
  FOR EACH ROW
  EXECUTE FUNCTION enforce_civic_proposal_transition();

-- ============================================================================
-- 6. SECURITY DEFINER Double-Entry Ledger, Webhooks & Commons Helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION ledger_ensure_accounts(
  p_workspace_id UUID,
  p_now_ms BIGINT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

DROP FUNCTION IF EXISTS ledger_post_balanced_journal(TEXT, TEXT, TEXT, JSONB, BIGINT);

CREATE OR REPLACE FUNCTION ledger_post_balanced_journal(
  p_idempotency_key TEXT,
  p_memo TEXT,
  p_rail TEXT,
  p_postings_json JSONB,
  p_now_ms BIGINT,
  p_escrow_hold_id UUID DEFAULT NULL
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
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
  caller_ws_uuid UUID;
  existing_row RECORD;
  item JSONB;
  v_seq INTEGER := 0;
  v_normalized_lines JSONB := '[]'::jsonb;
  raw_key TEXT;
  canonical_key TEXT;
  dir TEXT;
  amt BIGINT;
  acct_ws UUID;
  acct_bucket TEXT;
  total_debits BIGINT := 0;
  total_credits BIGINT := 0;
  debited_system_issuance BOOLEAN := false;
  non_caller_credit_exists BOOLEAN := false;
  caller_escrow_debit_units BIGINT := 0;
  explicit_hold_claimed BOOLEAN := false;
  escrow_debit_rec RECORD;
  matched_hold_id UUID;
  v_claimed_holds JSONB := '[]'::jsonb;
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
    WHERE j.workspace_id = caller_ws_uuid
      AND j.idempotency_key = p_idempotency_key;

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

    FOR item IN SELECT * FROM jsonb_array_elements(p_postings_json)
    LOOP
      v_seq := v_seq + 1;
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
        IF dir = 'DEBIT' THEN
          debited_system_issuance := true;
        END IF;
      ELSIF raw_key IN ('SYSTEM:PLATFORM_FEES', 'PLATFORM_FEES') THEN
        canonical_key := 'SYSTEM:PLATFORM_FEES';
        acct_ws := NULL;
        acct_bucket := 'PLATFORM_FEES';
        IF dir = 'DEBIT' THEN
          RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: SYSTEM:PLATFORM_FEES cannot be debited';
        END IF;
      ELSE
        acct_ws := NULLIF(split_part(raw_key, ':', 1), '')::uuid;
        acct_bucket := split_part(raw_key, ':', 2);
        IF acct_ws IS NULL OR acct_bucket NOT IN ('AVAILABLE', 'ESCROW_HELD') THEN
          RAISE EXCEPTION 'INVALID_LEDGER_ACCOUNT_KEY: %', raw_key;
        END IF;
        canonical_key := acct_ws::text || ':' || acct_bucket;

        -- Hard block ANY cross-tenant AVAILABLE debit (prevents theft AND cross-tenant AVAILABLE -> ESCROW_HELD freeze)
        IF dir = 'DEBIT' AND acct_bucket = 'AVAILABLE' AND acct_ws <> caller_ws_uuid THEN
          RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: workspace % cannot debit workspace % AVAILABLE account',
            caller_ws_uuid, acct_ws;
        END IF;

        IF dir = 'DEBIT' AND acct_bucket = 'ESCROW_HELD' AND acct_ws = caller_ws_uuid THEN
          caller_escrow_debit_units := caller_escrow_debit_units + amt;
        END IF;

        PERFORM public.ledger_ensure_accounts(acct_ws, p_now_ms);
      END IF;

      IF dir = 'CREDIT' AND canonical_key <> (caller_ws_uuid::text || ':AVAILABLE') THEN
        non_caller_credit_exists := true;
      END IF;

      IF dir = 'DEBIT' THEN
        total_debits := total_debits + amt;
      ELSE
        total_credits := total_credits + amt;
      END IF;

      v_normalized_lines := v_normalized_lines || jsonb_build_array(
        jsonb_build_object(
          'seq', v_seq,
          'account_key', canonical_key,
          'workspace_id', acct_ws,
          'bucket', acct_bucket,
          'direction', dir,
          'amount_units', amt
        )
      );
    END LOOP;

    IF total_debits <> total_credits OR total_debits <= 0 THEN
      RAISE EXCEPTION 'UNBALANCED_JOURNAL: debits (%) !== credits (%)', total_debits, total_credits;
    END IF;

    -- Minting from SYSTEM:SYSTEM_ISSUANCE is restricted solely to crediting caller_ws_uuid:AVAILABLE
    IF debited_system_issuance AND non_caller_credit_exists THEN
      RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: SYSTEM:SYSTEM_ISSUANCE can only credit caller workspace % AVAILABLE account',
        caller_ws_uuid;
    END IF;

    -- Cross-workspace ESCROW_HELD debit authorization:
    -- Allow DEBIT other_ws:ESCROW_HELD ONLY when an active, unclaimed HELD escrow_holds row exists
    -- with payer_workspace_id = other_ws, payee_workspace_id = caller_ws_uuid, and debited_units <= eh.amount_units.
    FOR escrow_debit_rec IN
      SELECT
        x.workspace_id,
        SUM(x.amount_units)::bigint AS debited_escrow_units
      FROM jsonb_to_recordset(v_normalized_lines) AS x(
        seq INTEGER,
        account_key TEXT,
        workspace_id UUID,
        bucket TEXT,
        direction TEXT,
        amount_units BIGINT
      )
      WHERE x.workspace_id IS NOT NULL
        AND x.workspace_id <> caller_ws_uuid
        AND x.direction = 'DEBIT'
        AND x.bucket = 'ESCROW_HELD'
      GROUP BY x.workspace_id
    LOOP
      SELECT eh.id
      INTO matched_hold_id
      FROM public.escrow_holds eh
      WHERE eh.status = 'HELD'
        AND eh.settled_journal_id IS NULL
        AND eh.payer_workspace_id = escrow_debit_rec.workspace_id
        AND (eh.payee_workspace_id = caller_ws_uuid OR eh.payer_workspace_id = caller_ws_uuid)
        AND escrow_debit_rec.debited_escrow_units <= eh.amount_units
        AND (p_escrow_hold_id IS NULL OR eh.id = p_escrow_hold_id)
      ORDER BY (eh.amount_units - escrow_debit_rec.debited_escrow_units) ASC, eh.created_at_ms ASC
      LIMIT 1
      FOR UPDATE;

      IF matched_hold_id IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: workspace % lacks active unclaimed HELD escrow hold covering % units from payer %',
          caller_ws_uuid, escrow_debit_rec.debited_escrow_units, escrow_debit_rec.workspace_id;
      END IF;

      IF p_escrow_hold_id IS NOT NULL AND matched_hold_id = p_escrow_hold_id THEN
        explicit_hold_claimed := true;
      END IF;

      v_claimed_holds := v_claimed_holds || jsonb_build_array(jsonb_build_object('hold_id', matched_hold_id));
    END LOOP;

    -- When p_escrow_hold_id is explicitly supplied on a payer-initiated ESCROW_HELD release/refund,
    -- verify & lock that exact HELD row and stamp settled_journal_id as well.
    IF p_escrow_hold_id IS NOT NULL AND NOT explicit_hold_claimed THEN
      SELECT eh.id
      INTO matched_hold_id
      FROM public.escrow_holds eh
      WHERE eh.id = p_escrow_hold_id
        AND eh.status = 'HELD'
        AND eh.settled_journal_id IS NULL
        AND eh.payer_workspace_id = caller_ws_uuid
        AND caller_escrow_debit_units > 0
        AND caller_escrow_debit_units <= eh.amount_units
      FOR UPDATE;

      IF matched_hold_id IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED_LEDGER_DEBIT: escrowHoldId % is not an active unclaimed HELD hold for payer % covering % units',
          p_escrow_hold_id, caller_ws_uuid, caller_escrow_debit_units;
      END IF;

      v_claimed_holds := v_claimed_holds || jsonb_build_array(jsonb_build_object('hold_id', matched_hold_id));
    END IF;

    -- Lock & update account balances in deterministic account_key order without temp tables
    FOR acct_delta_rec IN
      SELECT
        x.account_key,
        x.bucket,
        SUM(
          CASE
            WHEN x.bucket = 'SYSTEM_ISSUANCE' THEN
              CASE WHEN x.direction = 'DEBIT' THEN x.amount_units ELSE -x.amount_units END
            ELSE
              CASE WHEN x.direction = 'CREDIT' THEN x.amount_units ELSE -x.amount_units END
          END
        )::bigint AS net_delta
      FROM jsonb_to_recordset(v_normalized_lines) AS x(
        seq INTEGER,
        account_key TEXT,
        workspace_id UUID,
        bucket TEXT,
        direction TEXT,
        amount_units BIGINT
      )
      GROUP BY x.account_key, x.bucket
      ORDER BY x.account_key ASC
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

    UPDATE public.escrow_holds
    SET settled_journal_id = new_journal_id
    WHERE id IN (
      SELECT (c->>'hold_id')::uuid
      FROM jsonb_array_elements(v_claimed_holds) AS c
    );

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
      x.account_key,
      x.workspace_id,
      x.direction,
      x.amount_units,
      p_now_ms
    FROM jsonb_to_recordset(v_normalized_lines) AS x(
      seq INTEGER,
      account_key TEXT,
      workspace_id UUID,
      bucket TEXT,
      direction TEXT,
      amount_units BIGINT
    )
    ORDER BY x.seq ASC;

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

REVOKE ALL ON FUNCTION ledger_post_balanced_journal(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger_post_balanced_journal(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID) TO botworld_app;

CREATE OR REPLACE FUNCTION record_processed_webhook_event(
  p_provider TEXT,
  p_event_id TEXT,
  p_workspace_id UUID,
  p_payload_json JSONB,
  p_processed_at_ms BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
  inserted_flag BOOLEAN := false;
BEGIN
  IF p_workspace_id IS NOT NULL AND (caller_ws = '' OR p_workspace_id::text <> caller_ws) THEN
    RAISE EXCEPTION 'WEBHOOK_WORKSPACE_MISMATCH: caller workspace (%) does not match webhook workspace (%)',
      caller_ws, p_workspace_id;
  END IF;

  INSERT INTO public.processed_webhook_events (
    provider,
    event_id,
    workspace_id,
    payload_json,
    received_at_ms
  )
  VALUES (
    COALESCE(NULLIF(p_provider, ''), 'stripe_connect'),
    p_event_id,
    p_workspace_id,
    COALESCE(p_payload_json, '{}'::jsonb),
    p_processed_at_ms
  )
  ON CONFLICT (provider, event_id) DO NOTHING
  RETURNING true INTO inserted_flag;

  RETURN COALESCE(inserted_flag, false);
END;
$$;

REVOKE ALL ON FUNCTION record_processed_webhook_event(TEXT, TEXT, UUID, JSONB, BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_processed_webhook_event(TEXT, TEXT, UUID, JSONB, BIGINT) TO botworld_app;

CREATE OR REPLACE FUNCTION increment_commons_foot_traffic(
  p_publication_id UUID,
  p_delta INTEGER
)
RETURNS SETOF commons_publications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
BEGIN
  IF caller_ws = '' THEN
    RAISE EXCEPTION 'COMMONS_TENANT_CONTEXT_REQUIRED';
  END IF;
  IF p_delta IS NULL OR p_delta < 1 OR p_delta > 50 THEN
    RAISE EXCEPTION 'INVALID_FOOT_TRAFFIC_DELTA: p_delta (%) must be between 1 and 50', p_delta;
  END IF;

  RETURN QUERY
  UPDATE public.commons_publications
  SET foot_traffic_score = LEAST(2147483647::bigint, foot_traffic_score::bigint + p_delta::bigint)::integer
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
SET search_path = public, pg_temp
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
-- 7. Row-Level Security (ENABLE + FORCE on every table)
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

-- escrow_holds (SELECT/UPDATE bilateral payer or payee; INSERT strictly payer_workspace_id only)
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
DROP POLICY IF EXISTS escrow_holds_payer_insert ON escrow_holds;
CREATE POLICY escrow_holds_payer_insert ON escrow_holds
  FOR INSERT TO botworld_app
  WITH CHECK (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS escrow_holds_bilateral_update ON escrow_holds;
CREATE POLICY escrow_holds_bilateral_update ON escrow_holds
  FOR UPDATE TO botworld_app
  USING (
    status = 'HELD'
    AND (
      payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
      OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    )
  )
  WITH CHECK (
    payer_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR payee_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- processed_webhook_events (direct table SELECT + INSERT for matching non-null workspace_id ONLY; no UPDATE/DELETE)
ALTER TABLE processed_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_webhook_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS processed_webhook_events_isolation ON processed_webhook_events;
DROP POLICY IF EXISTS processed_webhook_events_tenant_select ON processed_webhook_events;
CREATE POLICY processed_webhook_events_tenant_select ON processed_webhook_events
  FOR SELECT TO botworld_app
  USING (
    workspace_id IS NOT NULL
    AND workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS processed_webhook_events_tenant_insert ON processed_webhook_events;
CREATE POLICY processed_webhook_events_tenant_insert ON processed_webhook_events
  FOR INSERT TO botworld_app
  WITH CHECK (
    workspace_id IS NOT NULL
    AND workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- joint_venture_embassies (INSERT/UPDATE must match an ACTIVE treaty hosted by host_workspace_id)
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
    AND EXISTS (
      SELECT 1
      FROM collaboration_treaties ct
      WHERE ct.id = joint_venture_embassies.treaty_id
        AND ct.host_workspace_id = joint_venture_embassies.host_workspace_id
        AND ct.partner_workspace_id = joint_venture_embassies.partner_workspace_id
        AND ct.status = 'ACTIVE'
    )
  );

DROP POLICY IF EXISTS jv_embassies_host_update ON joint_venture_embassies;
CREATE POLICY jv_embassies_host_update ON joint_venture_embassies
  FOR UPDATE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND EXISTS (
      SELECT 1
      FROM collaboration_treaties ct
      WHERE ct.id = joint_venture_embassies.treaty_id
        AND ct.host_workspace_id = joint_venture_embassies.host_workspace_id
        AND ct.partner_workspace_id = joint_venture_embassies.partner_workspace_id
        AND ct.status = 'ACTIVE'
    )
  );

DROP POLICY IF EXISTS jv_embassies_host_delete ON joint_venture_embassies;
CREATE POLICY jv_embassies_host_delete ON joint_venture_embassies
  FOR DELETE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- bot_work_visas (when treaty_id IS NOT NULL, verifies bilateral ACTIVE treaty ownership)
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
    AND (
      treaty_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM collaboration_treaties ct
        WHERE ct.id = bot_work_visas.treaty_id
          AND ct.status = 'ACTIVE'
          AND (
            (ct.host_workspace_id = bot_work_visas.host_workspace_id AND ct.partner_workspace_id = bot_work_visas.home_workspace_id)
            OR (ct.host_workspace_id = bot_work_visas.home_workspace_id AND ct.partner_workspace_id = bot_work_visas.host_workspace_id)
          )
      )
    )
  );

DROP POLICY IF EXISTS bot_work_visas_host_update ON bot_work_visas;
CREATE POLICY bot_work_visas_host_update ON bot_work_visas
  FOR UPDATE TO botworld_app
  USING (
    status <> 'REVOKED'
    AND host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  )
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND (
      treaty_id IS NULL
      OR EXISTS (
        SELECT 1
        FROM collaboration_treaties ct
        WHERE ct.id = bot_work_visas.treaty_id
          AND (bot_work_visas.status <> 'ACTIVE' OR ct.status = 'ACTIVE')
          AND (
            (ct.host_workspace_id = bot_work_visas.host_workspace_id AND ct.partner_workspace_id = bot_work_visas.home_workspace_id)
            OR (ct.host_workspace_id = bot_work_visas.home_workspace_id AND ct.partner_workspace_id = bot_work_visas.host_workspace_id)
          )
      )
    )
  );

DROP POLICY IF EXISTS bot_work_visas_host_delete ON bot_work_visas;
CREATE POLICY bot_work_visas_host_delete ON bot_work_visas
  FOR DELETE TO botworld_app
  USING (host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- commons_publications (open civic read, author-scoped write + immutable royalty_bps/author_workspace_id trigger)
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

-- civic_proposals (new proposals must enter as OPEN; PASSED/EXECUTED transitions gated by quorum trigger)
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
    AND status = 'OPEN'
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
