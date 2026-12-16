-- 0004_intel_media_rls.sql
-- BotWorld Plan 4: Tenant-RLS Persistence for BrandDNA Profiles, Creative/Video Assets & Limb-Free Volumetric Avatar Depth Meshes

CREATE TABLE IF NOT EXISTS brand_dna_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  url TEXT NOT NULL,
  brand_name TEXT NOT NULL,
  primary_colors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  secondary_colors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  fonts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tone_of_voice TEXT NOT NULL,
  key_messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  logo_url TEXT,
  screenshot_url TEXT,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, url)
);

CREATE INDEX IF NOT EXISTS idx_brand_dna_profiles_workspace
  ON brand_dna_profiles (workspace_id, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS creative_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  deliverable_code TEXT CHECK (
    deliverable_code IS NULL OR deliverable_code ~ '^DLV-[A-Za-z0-9_-]+$'
  ),
  asset_kind TEXT NOT NULL DEFAULT 'IMAGE' CHECK (asset_kind IN ('IMAGE', 'VIDEO_CLIP')),
  format_id TEXT,
  provider_used TEXT NOT NULL,
  asset_url TEXT NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  headline TEXT,
  overall_score DOUBLE PRECISION,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_creative_assets_workspace_deliverable
  ON creative_assets (workspace_id, deliverable_code, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS avatar_depth_meshes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  occupant_id TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'SELFIE_IMAGE' CHECK (
    source_kind IN ('SELFIE_IMAGE', 'SCAN_VIDEO')
  ),
  zero_bones BOOLEAN NOT NULL DEFAULT true CHECK (zero_bones = true),
  width INTEGER NOT NULL CHECK (width >= 16 AND width <= 96),
  height INTEGER NOT NULL CHECK (height >= 16 AND height <= 96),
  depth_grid_json JSONB NOT NULL,
  mesh_json_url TEXT NOT NULL,
  glb_url TEXT NOT NULL,
  albedo_url TEXT,
  created_at_ms BIGINT NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms BIGINT NOT NULL CHECK (updated_at_ms >= 0),
  UNIQUE (workspace_id, occupant_id)
);

CREATE INDEX IF NOT EXISTS idx_avatar_depth_meshes_workspace
  ON avatar_depth_meshes (workspace_id, occupant_id);

-- Grant privileges to runtime role
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botworld_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO botworld_app;

-- ============================================================================
-- Row-Level Security (ENABLE + FORCE on all Plan 4 tables)
-- ============================================================================

ALTER TABLE brand_dna_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_dna_profiles FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brand_dna_profiles_tenant_isolation ON brand_dna_profiles;
CREATE POLICY brand_dna_profiles_tenant_isolation ON brand_dna_profiles
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

ALTER TABLE creative_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE creative_assets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS creative_assets_tenant_isolation ON creative_assets;
CREATE POLICY creative_assets_tenant_isolation ON creative_assets
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));

ALTER TABLE avatar_depth_meshes ENABLE ROW LEVEL SECURITY;
ALTER TABLE avatar_depth_meshes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS avatar_depth_meshes_tenant_isolation ON avatar_depth_meshes;
CREATE POLICY avatar_depth_meshes_tenant_isolation ON avatar_depth_meshes
  FOR ALL TO botworld_app
  USING (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''))
  WITH CHECK (workspace_id::text = COALESCE(current_setting('app.current_workspace_id', true), ''));
