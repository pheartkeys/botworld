-- 0001_civic_rls_deliverables.sql
-- BotWorld Plan 1: Multi-Tenant FORCE RLS, Civic Chunks, Occupants, 8-Stage Deliverables & Joint Venture Treaties

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'botworld_app') THEN
    CREATE ROLE botworld_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT botworld_app TO CURRENT_USER;

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  display_name TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS world_chunks (
  chunk_x INTEGER NOT NULL,
  chunk_z INTEGER NOT NULL,
  zone TEXT NOT NULL CHECK (
    zone IN (
      'CIVIC_TRANSIT_CORE',
      'THIRD_PLACE_COMMONS',
      'BLUEPRINT_BOULEVARD',
      'COMPANY_CAMPUS',
      'JOINT_VENTURE_DISTRICT',
      'INDUSTRIAL_FOUNDRY',
      'FRONTIER_RESERVE'
    )
  ),
  owner_workspace_id UUID,
  label TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  PRIMARY KEY (chunk_x, chunk_z)
);

CREATE TABLE IF NOT EXISTS occupants (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  workspace_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN (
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
  display_name TEXT NOT NULL,
  avatar_spec_json JSONB,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_occupants_workspace_id ON occupants (workspace_id);

CREATE TABLE IF NOT EXISTS collaboration_treaties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_workspace_id UUID NOT NULL,
  partner_workspace_id UUID NOT NULL,
  embassy_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PROPOSED', 'ACTIVE', 'REVOKED')),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  CHECK (host_workspace_id <> partner_workspace_id)
);

CREATE INDEX IF NOT EXISTS idx_treaties_host_workspace ON collaboration_treaties (host_workspace_id);
CREATE INDEX IF NOT EXISTS idx_treaties_partner_workspace ON collaboration_treaties (partner_workspace_id);

CREATE TABLE IF NOT EXISTS deliverables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  code TEXT NOT NULL CHECK (code ~ '^DLV-[A-Za-z0-9_-]+$'),
  title TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (
    stage IN (
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED'
    )
  ),
  stage_entered_at_ms BIGINT NOT NULL CHECK (stage_entered_at_ms >= 0),
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  UNIQUE (workspace_id, code)
);

CREATE INDEX IF NOT EXISTS idx_deliverables_workspace_stage ON deliverables (workspace_id, stage);
CREATE INDEX IF NOT EXISTS idx_deliverables_code ON deliverables (code);

CREATE TABLE IF NOT EXISTS treaty_shared_deliverables (
  treaty_id UUID NOT NULL REFERENCES collaboration_treaties (id) ON DELETE CASCADE,
  deliverable_id UUID NOT NULL REFERENCES deliverables (id) ON DELETE CASCADE,
  shared_by_workspace_id UUID NOT NULL,
  shared_at_ms BIGINT NOT NULL CHECK (shared_at_ms >= 0),
  PRIMARY KEY (treaty_id, deliverable_id)
);

CREATE INDEX IF NOT EXISTS idx_treaty_shared_deliverable_id ON treaty_shared_deliverables (deliverable_id);

CREATE TABLE IF NOT EXISTS deliverable_custody_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  deliverable_id UUID NOT NULL REFERENCES deliverables (id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL,
  occupant_id TEXT NOT NULL,
  from_stage TEXT CHECK (
    from_stage IS NULL OR from_stage IN (
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED'
    )
  ),
  to_stage TEXT NOT NULL CHECK (
    to_stage IN (
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED'
    )
  ),
  active_cycle_ms BIGINT NOT NULL CHECK (active_cycle_ms >= 0),
  queue_wait_ms BIGINT NOT NULL CHECK (queue_wait_ms >= 0),
  utility_units DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (utility_units >= 0),
  approval_grant_id TEXT,
  qa_receipt_json JSONB,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_custody_events_deliverable_id
  ON deliverable_custody_events (deliverable_id, created_at_ms);

-- ============================================================================
-- Non-recursive Deliverable Ownership Lookup & Treaty State-Machine Trigger
-- ============================================================================

CREATE OR REPLACE FUNCTION deliverable_owner_workspace_id(target_deliverable_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT workspace_id
  FROM public.deliverables
  WHERE id = target_deliverable_id;
$$;

REVOKE ALL ON FUNCTION deliverable_owner_workspace_id(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION deliverable_owner_workspace_id(UUID) TO botworld_app;

CREATE OR REPLACE FUNCTION enforce_collaboration_treaty_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
BEGIN
  IF NEW.host_workspace_id <> OLD.host_workspace_id
     OR NEW.partner_workspace_id <> OLD.partner_workspace_id THEN
    RAISE EXCEPTION 'collaboration_treaties participant workspace IDs are immutable';
  END IF;

  IF NEW.created_at_ms <> OLD.created_at_ms THEN
    RAISE EXCEPTION 'collaboration_treaties created_at_ms is immutable';
  END IF;

  IF OLD.status = 'REVOKED' THEN
    RAISE EXCEPTION 'Revoked collaboration treaty % is terminal and cannot be modified or reactivated', OLD.id;
  END IF;

  IF OLD.status = 'ACTIVE' AND NEW.status = 'PROPOSED' THEN
    RAISE EXCEPTION 'Cannot downgrade ACTIVE collaboration treaty % to PROPOSED', OLD.id;
  END IF;

  IF OLD.status = 'PROPOSED' AND NEW.status = 'ACTIVE' THEN
    IF caller_ws <> OLD.partner_workspace_id::text THEN
      RAISE EXCEPTION 'Only partner_workspace_id (%) may accept and activate a PROPOSED collaboration treaty', OLD.partner_workspace_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_collaboration_treaty_transition ON collaboration_treaties;
CREATE TRIGGER trg_enforce_collaboration_treaty_transition
  BEFORE UPDATE ON collaboration_treaties
  FOR EACH ROW
  EXECUTE FUNCTION enforce_collaboration_treaty_transition();

CREATE OR REPLACE FUNCTION enforce_deliverable_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  caller_ws TEXT := COALESCE(current_setting('app.current_workspace_id', true), '');
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'deliverables id is immutable';
  END IF;

  IF NEW.workspace_id <> OLD.workspace_id THEN
    RAISE EXCEPTION 'deliverables workspace_id ownership is immutable';
  END IF;

  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'deliverables code is immutable';
  END IF;

  IF NEW.created_at_ms <> OLD.created_at_ms THEN
    RAISE EXCEPTION 'deliverables created_at_ms is immutable';
  END IF;

  IF caller_ws <> OLD.workspace_id::text AND NEW.title <> OLD.title THEN
    RAISE EXCEPTION 'Only deliverable owner workspace (%) may modify deliverable title', OLD.workspace_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_deliverable_immutability ON deliverables;
CREATE TRIGGER trg_enforce_deliverable_immutability
  BEFORE UPDATE ON deliverables
  FOR EACH ROW
  EXECUTE FUNCTION enforce_deliverable_immutability();

-- Grant table privileges to non-BYPASSRLS runtime role
GRANT USAGE ON SCHEMA public TO botworld_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botworld_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botworld_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO botworld_app;

-- ============================================================================
-- Row-Level Security (ENABLE + FORCE)
-- ============================================================================

-- 1. occupants: strict single-workspace tenant isolation
ALTER TABLE occupants ENABLE ROW LEVEL SECURITY;
ALTER TABLE occupants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS occupants_tenant_isolation ON occupants;
CREATE POLICY occupants_tenant_isolation ON occupants
  FOR ALL
  TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

-- 2. collaboration_treaties: visible to participating host or partner workspace; created by host; REVOKED is terminal
ALTER TABLE collaboration_treaties ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration_treaties FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS treaties_participant_select ON collaboration_treaties;
CREATE POLICY treaties_participant_select ON collaboration_treaties
  FOR SELECT
  TO botworld_app
  USING (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS treaties_host_insert ON collaboration_treaties;
CREATE POLICY treaties_host_insert ON collaboration_treaties
  FOR INSERT
  TO botworld_app
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS treaties_participant_update ON collaboration_treaties;
CREATE POLICY treaties_participant_update ON collaboration_treaties
  FOR UPDATE
  TO botworld_app
  USING (
    status <> 'REVOKED'
    AND (
      host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
      OR partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    )
  )
  WITH CHECK (
    host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- 3. treaty_shared_deliverables: verifies deliverable ownership via SECURITY DEFINER helper without RLS recursion
ALTER TABLE treaty_shared_deliverables ENABLE ROW LEVEL SECURITY;
ALTER TABLE treaty_shared_deliverables FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS treaty_shares_participant_select ON treaty_shared_deliverables;
CREATE POLICY treaty_shares_participant_select ON treaty_shared_deliverables
  FOR SELECT
  TO botworld_app
  USING (
    EXISTS (
      SELECT 1
      FROM collaboration_treaties ct
      WHERE ct.id = treaty_shared_deliverables.treaty_id
        AND (
          ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        )
    )
  );

DROP POLICY IF EXISTS treaty_shares_owner_insert ON treaty_shared_deliverables;
CREATE POLICY treaty_shares_owner_insert ON treaty_shared_deliverables
  FOR INSERT
  TO botworld_app
  WITH CHECK (
    shared_by_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND deliverable_owner_workspace_id(treaty_shared_deliverables.deliverable_id) = treaty_shared_deliverables.shared_by_workspace_id
    AND EXISTS (
      SELECT 1
      FROM collaboration_treaties ct
      WHERE ct.id = treaty_shared_deliverables.treaty_id
        AND ct.status = 'ACTIVE'
        AND (
          ct.host_workspace_id = treaty_shared_deliverables.shared_by_workspace_id
          OR ct.partner_workspace_id = treaty_shared_deliverables.shared_by_workspace_id
        )
    )
  );

DROP POLICY IF EXISTS treaty_shares_owner_update ON treaty_shared_deliverables;
CREATE POLICY treaty_shares_owner_update ON treaty_shared_deliverables
  FOR UPDATE
  TO botworld_app
  USING (
    shared_by_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  )
  WITH CHECK (
    shared_by_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    AND deliverable_owner_workspace_id(treaty_shared_deliverables.deliverable_id) = treaty_shared_deliverables.shared_by_workspace_id
  );

DROP POLICY IF EXISTS treaty_shares_owner_delete ON treaty_shared_deliverables;
CREATE POLICY treaty_shares_owner_delete ON treaty_shared_deliverables
  FOR DELETE
  TO botworld_app
  USING (
    shared_by_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- 4. deliverables: own workspace OR explicitly shared by actual owner via ACTIVE collaboration_treaties row
ALTER TABLE deliverables ENABLE ROW LEVEL SECURITY;
ALTER TABLE deliverables FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deliverables_select_owner_or_treaty ON deliverables;
CREATE POLICY deliverables_select_owner_or_treaty ON deliverables
  FOR SELECT
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR EXISTS (
      SELECT 1
      FROM treaty_shared_deliverables tsd
      JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
      WHERE tsd.deliverable_id = deliverables.id
        AND tsd.shared_by_workspace_id = deliverables.workspace_id
        AND ct.status = 'ACTIVE'
        AND (
          ct.host_workspace_id = deliverables.workspace_id
          OR ct.partner_workspace_id = deliverables.workspace_id
        )
        AND (
          ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        )
    )
  );

DROP POLICY IF EXISTS deliverables_insert_owner ON deliverables;
CREATE POLICY deliverables_insert_owner ON deliverables
  FOR INSERT
  TO botworld_app
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS deliverables_update_owner ON deliverables;
DROP POLICY IF EXISTS deliverables_update_owner_or_treaty ON deliverables;
CREATE POLICY deliverables_update_owner_or_treaty ON deliverables
  FOR UPDATE
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR EXISTS (
      SELECT 1
      FROM treaty_shared_deliverables tsd
      JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
      WHERE tsd.deliverable_id = deliverables.id
        AND tsd.shared_by_workspace_id = deliverables.workspace_id
        AND ct.status = 'ACTIVE'
        AND (
          ct.host_workspace_id = deliverables.workspace_id
          OR ct.partner_workspace_id = deliverables.workspace_id
        )
        AND (
          ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        )
    )
  )
  WITH CHECK (
    workspace_id = deliverable_owner_workspace_id(deliverables.id)
    AND (
      workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
      OR EXISTS (
        SELECT 1
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = deliverables.id
          AND tsd.shared_by_workspace_id = deliverables.workspace_id
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = deliverables.workspace_id
            OR ct.partner_workspace_id = deliverables.workspace_id
          )
          AND (
            ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
            OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          )
      )
    )
  );

DROP POLICY IF EXISTS deliverables_delete_owner ON deliverables;
CREATE POLICY deliverables_delete_owner ON deliverables
  FOR DELETE
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

-- 5. deliverable_custody_events: own workspace, deliverable owner, OR genuinely owner-shared deliverable via ACTIVE treaty
ALTER TABLE deliverable_custody_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE deliverable_custody_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS custody_events_select_owner_or_treaty ON deliverable_custody_events;
CREATE POLICY custody_events_select_owner_or_treaty ON deliverable_custody_events
  FOR SELECT
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR deliverable_owner_workspace_id(deliverable_custody_events.deliverable_id)::text = COALESCE(current_setting('app.current_workspace_id', true), '')
    OR EXISTS (
      SELECT 1
      FROM treaty_shared_deliverables tsd
      JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
      WHERE tsd.deliverable_id = deliverable_custody_events.deliverable_id
        AND tsd.shared_by_workspace_id = deliverable_owner_workspace_id(deliverable_custody_events.deliverable_id)
        AND ct.status = 'ACTIVE'
        AND (
          ct.host_workspace_id = tsd.shared_by_workspace_id
          OR ct.partner_workspace_id = tsd.shared_by_workspace_id
        )
        AND (
          ct.host_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
          OR ct.partner_workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        )
    )
  );

DROP POLICY IF EXISTS custody_events_insert_owner ON deliverable_custody_events;
CREATE POLICY custody_events_insert_owner ON deliverable_custody_events
  FOR INSERT
  TO botworld_app
  WITH CHECK (
    (
      workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
      AND deliverable_owner_workspace_id(deliverable_custody_events.deliverable_id) = deliverable_custody_events.workspace_id
    )
    OR (
      (
        workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
        OR deliverable_owner_workspace_id(deliverable_custody_events.deliverable_id)::text = COALESCE(current_setting('app.current_workspace_id', true), '')
      )
      AND EXISTS (
        SELECT 1
        FROM treaty_shared_deliverables tsd
        JOIN collaboration_treaties ct ON ct.id = tsd.treaty_id
        WHERE tsd.deliverable_id = deliverable_custody_events.deliverable_id
          AND tsd.shared_by_workspace_id = deliverable_owner_workspace_id(deliverable_custody_events.deliverable_id)
          AND ct.status = 'ACTIVE'
          AND (
            ct.host_workspace_id = tsd.shared_by_workspace_id
            OR ct.partner_workspace_id = tsd.shared_by_workspace_id
          )
          AND (
            ct.host_workspace_id = deliverable_custody_events.workspace_id
            OR ct.partner_workspace_id = deliverable_custody_events.workspace_id
          )
      )
    )
  );

DROP POLICY IF EXISTS custody_events_update_owner ON deliverable_custody_events;
CREATE POLICY custody_events_update_owner ON deliverable_custody_events
  FOR UPDATE
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  )
  WITH CHECK (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );

DROP POLICY IF EXISTS custody_events_delete_owner ON deliverable_custody_events;
CREATE POLICY custody_events_delete_owner ON deliverable_custody_events
  FOR DELETE
  TO botworld_app
  USING (
    workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), '')
  );
