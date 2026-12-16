import type {
  AdapterMode,
  AdProposalAction,
  AutoRepostPolicy,
  DncSuppressionRule,
  EmailVerificationStatus,
  InboxMessageDirection,
  LeadRecord,
  PaidAdProposal,
  ScheduledSocialCampaign,
  SocialConnection,
  SocialEngagementMetrics,
  SocialPlatform,
  SocialPostVariant,
  SocialPostVariantStatus,
  UnifiedInboxMessage,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export interface UpsertSocialConnectionInput {
  workspaceId?: string;
  platform: SocialPlatform;
  mode: AdapterMode;
  accountId: string;
  displayName?: string;
  encryptedCredentialsJson?: Record<string, unknown>;
  status?: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertSocialCampaignInput {
  workspaceId?: string;
  title: string;
  baseText: string;
  scheduledAtMs: number;
  autoRepostPolicy?: AutoRepostPolicy;
  deliverableId?: string;
  variants: Array<{
    platform: SocialPlatform;
    text: string;
    status?: SocialPostVariantStatus;
  }>;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpsertInboxMessageInput {
  workspaceId?: string;
  platform: SocialPlatform;
  threadExternalId: string;
  externalMessageId: string;
  direction: InboxMessageDirection;
  authorHandle: string;
  body: string;
  linkedOpportunityId?: string;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpsertLeadInput {
  workspaceId?: string;
  email: string;
  canonicalEmail: string;
  domainAscii: string;
  fullName?: string;
  company?: string;
  sourceProvider: string;
  verificationStatus?: EmailVerificationStatus;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpsertDncRuleInput {
  workspaceId?: string;
  canonicalRule: string;
  ruleKind: 'EMAIL' | 'DOMAIN';
  reason: string;
  createdAtMs?: number;
  nowMs?: number;
}

export interface InsertPaidAdProposalInput {
  workspaceId?: string;
  accountId: string;
  action: AdProposalAction;
  targetId: string;
  dailyBudgetDeltaCents: number;
  initialStatus?: 'PAUSED';
  planHash: string;
  a2uiCard?: Array<Record<string, unknown>>;
  expiresAtMs: number;
  createdAtMs?: number;
  nowMs?: number;
}

export interface BmlCampaignRunRecord {
  id: string;
  workspaceId: string;
  partnerWorkspaceId?: string;
  treatyId?: string;
  deliverableId?: string;
  v1DeliverableCode: string;
  v2DeliverableCode?: string;
  blueprintId: string;
  winningVariantId?: string;
  settledCredits: number;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  createdAtMs: number;
}

export interface InsertBmlCampaignRunInput {
  workspaceId?: string;
  partnerWorkspaceId?: string;
  treatyId?: string;
  deliverableId?: string;
  v1DeliverableCode: string;
  v2DeliverableCode?: string;
  blueprintId: string;
  winningVariantId?: string;
  settledCredits?: number;
  status?: 'RUNNING' | 'COMPLETED' | 'FAILED';
  createdAtMs?: number;
  nowMs?: number;
}

export interface ConsumeFederationNonceInput {
  sourceCityId: string;
  nonce: string;
  workspaceId?: string;
  occupantId: string;
  expiresAtMs: number;
  consumedAtMs?: number;
  nowMs?: number;
}

interface SocialConnectionRow {
  id: string;
  workspace_id: string;
  platform: SocialPlatform;
  mode: AdapterMode;
  account_id: string;
  display_name: string | null;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  created_at_ms: number | string;
}

interface SocialCampaignRow {
  id: string;
  workspace_id: string;
  title: string;
  base_text: string;
  scheduled_at_ms: number | string;
  auto_repost_policy_json: AutoRepostPolicy | null;
  created_at_ms: number | string;
}

interface SocialPostVariantRow {
  id: string;
  workspace_id: string;
  campaign_id: string;
  platform: SocialPlatform;
  text: string;
  status: SocialPostVariantStatus;
  external_post_id: string | null;
  repost_count: number | string;
  engagement_score: number | string | null;
  published_at_ms: number | string | null;
  created_at_ms: number | string;
}

interface InboxMessageRow {
  id: string;
  workspace_id: string;
  platform: SocialPlatform;
  thread_external_id: string;
  external_message_id: string;
  direction: InboxMessageDirection;
  author_handle: string;
  body: string;
  linked_opportunity_id: string | null;
  created_at_ms: number | string;
}

interface LeadRow {
  id: string;
  workspace_id: string;
  email: string;
  canonical_email: string;
  domain_ascii: string;
  full_name: string | null;
  company: string | null;
  source_provider: string;
  verification_status: EmailVerificationStatus | null;
  created_at_ms: number | string;
}

interface DncRuleRow {
  id: string;
  workspace_id: string;
  canonical_rule: string;
  rule_kind: 'EMAIL' | 'DOMAIN';
  reason: string;
  created_at_ms: number | string;
}

interface PaidAdProposalRow {
  id: string;
  workspace_id: string;
  schema_version: 'meta-ads-kit/proposal@1';
  account_id: string;
  action: AdProposalAction;
  target_id: string;
  daily_budget_delta_cents: number | string;
  initial_status: 'PAUSED' | null;
  plan_hash: string;
  a2ui_card_json: Array<Record<string, unknown>> | null;
  expires_at_ms: number | string;
  created_at_ms: number | string;
}

interface BmlCampaignRunRow {
  id: string;
  workspace_id: string;
  partner_workspace_id: string | null;
  treaty_id: string | null;
  deliverable_id: string | null;
  v1_deliverable_code: string;
  v2_deliverable_code: string | null;
  blueprint_id: string;
  winning_variant_id: string | null;
  settled_credits: number | string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  created_at_ms: number | string;
}

function mapSocialConnectionRow(row: SocialConnectionRow): SocialConnection {
  const conn: SocialConnection = {
    id: row.id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    mode: row.mode,
    accountId: row.account_id,
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.display_name !== null && row.display_name !== undefined) {
    conn.displayName = row.display_name;
  }
  return conn;
}

function mapVariantRow(row: SocialPostVariantRow): SocialPostVariant {
  const variant: SocialPostVariant = {
    id: row.id,
    campaignId: row.campaign_id,
    platform: row.platform,
    text: row.text,
    status: row.status,
    repostCount: Number(row.repost_count),
  };
  if (row.external_post_id !== null && row.external_post_id !== undefined) {
    variant.externalPostId = row.external_post_id;
  }
  if (row.engagement_score !== null && row.engagement_score !== undefined) {
    variant.engagementScore = Number(row.engagement_score);
  }
  if (row.published_at_ms !== null && row.published_at_ms !== undefined) {
    variant.publishedAtMs = Number(row.published_at_ms);
  }
  return variant;
}

function mapCampaignRow(
  row: SocialCampaignRow,
  variants: SocialPostVariant[],
): ScheduledSocialCampaign {
  const camp: ScheduledSocialCampaign = {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    baseText: row.base_text,
    scheduledAtMs: Number(row.scheduled_at_ms),
    variants,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.auto_repost_policy_json !== null && row.auto_repost_policy_json !== undefined) {
    camp.autoRepostPolicy = row.auto_repost_policy_json;
  }
  return camp;
}

function mapInboxRow(row: InboxMessageRow): UnifiedInboxMessage {
  const msg: UnifiedInboxMessage = {
    id: row.id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    threadExternalId: row.thread_external_id,
    externalMessageId: row.external_message_id,
    direction: row.direction,
    authorHandle: row.author_handle,
    body: row.body,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.linked_opportunity_id !== null && row.linked_opportunity_id !== undefined) {
    msg.linkedOpportunityId = row.linked_opportunity_id;
  }
  return msg;
}

function mapLeadRow(row: LeadRow): LeadRecord {
  const lead: LeadRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    email: row.email,
    canonicalEmail: row.canonical_email,
    domainAscii: row.domain_ascii,
    sourceProvider: row.source_provider,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.full_name !== null && row.full_name !== undefined) {
    lead.fullName = row.full_name;
  }
  if (row.company !== null && row.company !== undefined) {
    lead.company = row.company;
  }
  if (row.verification_status !== null && row.verification_status !== undefined) {
    lead.verificationStatus = row.verification_status;
  }
  return lead;
}

function mapDncRow(row: DncRuleRow): DncSuppressionRule {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    canonicalRule: row.canonical_rule,
    ruleKind: row.rule_kind,
    reason: row.reason,
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapPaidAdProposalRow(row: PaidAdProposalRow): PaidAdProposal {
  const proposal: PaidAdProposal = {
    schema: 'meta-ads-kit/proposal@1',
    id: row.id,
    workspaceId: row.workspace_id,
    accountId: row.account_id,
    action: row.action,
    targetId: row.target_id,
    dailyBudgetDeltaCents: Number(row.daily_budget_delta_cents),
    planHash: row.plan_hash,
    expiresAtMs: Number(row.expires_at_ms),
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.initial_status === 'PAUSED') {
    proposal.initialStatus = 'PAUSED';
  }
  if (Array.isArray(row.a2ui_card_json)) {
    proposal.a2uiCard = row.a2ui_card_json;
  }
  return proposal;
}

function mapBmlRunRow(row: BmlCampaignRunRow): BmlCampaignRunRecord {
  const rec: BmlCampaignRunRecord = {
    id: row.id,
    workspaceId: row.workspace_id,
    v1DeliverableCode: row.v1_deliverable_code,
    blueprintId: row.blueprint_id,
    settledCredits: Number(row.settled_credits),
    status: row.status,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.partner_workspace_id) {
    rec.partnerWorkspaceId = row.partner_workspace_id;
  }
  if (row.treaty_id) {
    rec.treatyId = row.treaty_id;
  }
  if (row.deliverable_id) {
    rec.deliverableId = row.deliverable_id;
  }
  if (row.v2_deliverable_code) {
    rec.v2DeliverableCode = row.v2_deliverable_code;
  }
  if (row.winning_variant_id) {
    rec.winningVariantId = row.winning_variant_id;
  }
  return rec;
}

export const SocialOutboundRepo = {
  async upsertSocialConnection(
    tx: DbClient,
    input: UpsertSocialConnectionInput,
  ): Promise<SocialConnection> {
    const nowMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<SocialConnectionRow>(
      `
        INSERT INTO social_connections (
          workspace_id,
          platform,
          mode,
          account_id,
          display_name,
          encrypted_credentials_json,
          status,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6::jsonb,
          $7,
          $8,
          $8
        )
        ON CONFLICT (workspace_id, platform, account_id)
        DO UPDATE SET
          mode = EXCLUDED.mode,
          display_name = EXCLUDED.display_name,
          encrypted_credentials_json = EXCLUDED.encrypted_credentials_json,
          status = EXCLUDED.status,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          platform,
          mode,
          account_id,
          display_name,
          status,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.platform,
        input.mode,
        input.accountId,
        input.displayName ?? null,
        JSON.stringify(input.encryptedCredentialsJson ?? {}),
        input.status ?? 'CONNECTED',
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert social connection for ${input.platform}`);
    }
    return mapSocialConnectionRow(row);
  },

  async listSocialConnections(
    tx: DbClient,
    filter?: { platform?: SocialPlatform; mode?: AdapterMode },
  ): Promise<SocialConnection[]> {
    const res = await tx.query<SocialConnectionRow>(
      `
        SELECT
          id,
          workspace_id,
          platform,
          mode,
          account_id,
          display_name,
          status,
          created_at_ms
        FROM social_connections
        WHERE ($1::text IS NULL OR platform = $1)
          AND ($2::text IS NULL OR mode = $2)
        ORDER BY created_at_ms ASC, id ASC
      `,
      [filter?.platform ?? null, filter?.mode ?? null],
    );
    return res.rows.map(mapSocialConnectionRow);
  },

  async getSocialConnection(
    tx: DbClient,
    platform: SocialPlatform,
    mode?: AdapterMode,
  ): Promise<SocialConnection | null> {
    const res = await tx.query<SocialConnectionRow>(
      `
        SELECT
          id,
          workspace_id,
          platform,
          mode,
          account_id,
          display_name,
          status,
          created_at_ms
        FROM social_connections
        WHERE platform = $1
          AND ($2::text IS NULL OR mode = $2)
        ORDER BY updated_at_ms DESC
        LIMIT 1
      `,
      [platform, mode ?? null],
    );
    const row = res.rows[0];
    return row ? mapSocialConnectionRow(row) : null;
  },

  async insertCampaignWithVariants(
    tx: DbClient,
    input: InsertSocialCampaignInput,
  ): Promise<ScheduledSocialCampaign> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const campRes = await tx.query<SocialCampaignRow>(
      `
        INSERT INTO social_campaigns (
          workspace_id,
          title,
          base_text,
          scheduled_at_ms,
          auto_repost_policy_json,
          deliverable_id,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5::jsonb,
          $6::uuid,
          $7
        )
        RETURNING
          id,
          workspace_id,
          title,
          base_text,
          scheduled_at_ms,
          auto_repost_policy_json,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.title,
        input.baseText,
        input.scheduledAtMs,
        input.autoRepostPolicy ? JSON.stringify(input.autoRepostPolicy) : null,
        input.deliverableId ?? null,
        createdAtMs,
      ],
    );

    const campRow = campRes.rows[0];
    if (!campRow) {
      throw new Error(`Failed to insert social campaign ${input.title}`);
    }

    const variants: SocialPostVariant[] = [];
    for (const v of input.variants) {
      const vRes = await tx.query<SocialPostVariantRow>(
        `
          INSERT INTO social_post_variants (
            workspace_id,
            campaign_id,
            platform,
            text,
            status,
            created_at_ms
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)
          RETURNING
            id,
            workspace_id,
            campaign_id,
            platform,
            text,
            status,
            external_post_id,
            repost_count,
            engagement_score,
            published_at_ms,
            created_at_ms
        `,
        [
          campRow.workspace_id,
          campRow.id,
          v.platform,
          v.text,
          v.status ?? 'SCHEDULED',
          createdAtMs,
        ],
      );
      const vRow = vRes.rows[0];
      if (vRow) {
        variants.push(mapVariantRow(vRow));
      }
    }

    return mapCampaignRow(campRow, variants);
  },

  async getCampaignById(
    tx: DbClient,
    campaignId: string,
  ): Promise<ScheduledSocialCampaign | null> {
    const campRes = await tx.query<SocialCampaignRow>(
      `
        SELECT
          id,
          workspace_id,
          title,
          base_text,
          scheduled_at_ms,
          auto_repost_policy_json,
          created_at_ms
        FROM social_campaigns
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [campaignId],
    );
    const campRow = campRes.rows[0];
    if (!campRow) {
      return null;
    }
    const varRes = await tx.query<SocialPostVariantRow>(
      `
        SELECT
          id,
          workspace_id,
          campaign_id,
          platform,
          text,
          status,
          external_post_id,
          repost_count,
          engagement_score,
          published_at_ms,
          created_at_ms
        FROM social_post_variants
        WHERE campaign_id = $1::uuid
        ORDER BY created_at_ms ASC, id ASC
      `,
      [campRow.id],
    );
    return mapCampaignRow(campRow, varRes.rows.map(mapVariantRow));
  },

  async listCampaigns(tx: DbClient): Promise<ScheduledSocialCampaign[]> {
    const campRes = await tx.query<SocialCampaignRow>(
      `
        SELECT
          id,
          workspace_id,
          title,
          base_text,
          scheduled_at_ms,
          auto_repost_policy_json,
          created_at_ms
        FROM social_campaigns
        ORDER BY scheduled_at_ms ASC, id ASC
      `,
    );
    if (campRes.rows.length === 0) {
      return [];
    }
    const campIds = campRes.rows.map((r) => r.id);
    const varRes = await tx.query<SocialPostVariantRow>(
      `
        SELECT
          id,
          workspace_id,
          campaign_id,
          platform,
          text,
          status,
          external_post_id,
          repost_count,
          engagement_score,
          published_at_ms,
          created_at_ms
        FROM social_post_variants
        WHERE campaign_id = ANY($1::uuid[])
        ORDER BY created_at_ms ASC, id ASC
      `,
      [campIds],
    );
    const byCampaign = new Map<string, SocialPostVariant[]>();
    for (const row of varRes.rows) {
      const list = byCampaign.get(row.campaign_id) ?? [];
      list.push(mapVariantRow(row));
      byCampaign.set(row.campaign_id, list);
    }
    return campRes.rows.map((c) => mapCampaignRow(c, byCampaign.get(c.id) ?? []));
  },

  async listDuePostVariants(
    tx: DbClient,
    nowMs: number,
  ): Promise<Array<SocialPostVariant & { workspaceId: string; scheduledAtMs: number }>> {
    const res = await tx.query<
      SocialPostVariantRow & { scheduled_at_ms: number | string }
    >(
      `
        SELECT
          v.id,
          v.workspace_id,
          v.campaign_id,
          v.platform,
          v.text,
          v.status,
          v.external_post_id,
          v.repost_count,
          v.engagement_score,
          v.published_at_ms,
          v.created_at_ms,
          c.scheduled_at_ms
        FROM social_post_variants v
        JOIN social_campaigns c ON c.id = v.campaign_id
        WHERE v.status = 'SCHEDULED'
          AND c.scheduled_at_ms <= $1
        ORDER BY c.scheduled_at_ms ASC, v.id ASC
      `,
      [nowMs],
    );

    return res.rows.map((row) => ({
      ...mapVariantRow(row),
      workspaceId: row.workspace_id,
      scheduledAtMs: Number(row.scheduled_at_ms),
    }));
  },

  async markVariantPublished(
    tx: DbClient,
    input: {
      variantId: string;
      externalPostId: string;
      publishedAtMs: number;
      incrementRepost?: boolean;
    },
  ): Promise<SocialPostVariant> {
    const res = await tx.query<SocialPostVariantRow>(
      `
        UPDATE social_post_variants
        SET
          status = 'PUBLISHED',
          external_post_id = $2,
          published_at_ms = $3,
          repost_count = repost_count + CASE WHEN $4 THEN 1 ELSE 0 END
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          campaign_id,
          platform,
          text,
          status,
          external_post_id,
          repost_count,
          engagement_score,
          published_at_ms,
          created_at_ms
      `,
      [
        input.variantId,
        input.externalPostId,
        input.publishedAtMs,
        Boolean(input.incrementRepost),
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Social post variant ${input.variantId} not found or inaccessible`);
    }
    return mapVariantRow(row);
  },

  async updateVariantEngagement(
    tx: DbClient,
    input: {
      variantId: string;
      engagementScore: number;
      metrics?: SocialEngagementMetrics;
    },
  ): Promise<SocialPostVariant> {
    const res = await tx.query<SocialPostVariantRow>(
      `
        UPDATE social_post_variants
        SET
          engagement_score = $2,
          engagement_metrics_json = COALESCE($3::jsonb, engagement_metrics_json)
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          campaign_id,
          platform,
          text,
          status,
          external_post_id,
          repost_count,
          engagement_score,
          published_at_ms,
          created_at_ms
      `,
      [
        input.variantId,
        input.engagementScore,
        input.metrics ? JSON.stringify(input.metrics) : null,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Social post variant ${input.variantId} not found or inaccessible`);
    }
    return mapVariantRow(row);
  },

  async upsertInboxMessage(
    tx: DbClient,
    input: UpsertInboxMessageInput,
  ): Promise<{ message: UnifiedInboxMessage; inserted: boolean }> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const insertRes = await tx.query<InboxMessageRow>(
      `
        INSERT INTO unified_inbox_messages (
          workspace_id,
          platform,
          thread_external_id,
          external_message_id,
          direction,
          author_handle,
          body,
          linked_opportunity_id,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8::uuid,
          $9
        )
        ON CONFLICT (workspace_id, platform, external_message_id) DO NOTHING
        RETURNING
          id,
          workspace_id,
          platform,
          thread_external_id,
          external_message_id,
          direction,
          author_handle,
          body,
          linked_opportunity_id,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.platform,
        input.threadExternalId,
        input.externalMessageId,
        input.direction,
        input.authorHandle,
        input.body,
        input.linkedOpportunityId ?? null,
        createdAtMs,
      ],
    );

    const insertedRow = insertRes.rows[0];
    if (insertedRow) {
      return { message: mapInboxRow(insertedRow), inserted: true };
    }

    const existingRes = await tx.query<InboxMessageRow>(
      `
        SELECT
          id,
          workspace_id,
          platform,
          thread_external_id,
          external_message_id,
          direction,
          author_handle,
          body,
          linked_opportunity_id,
          created_at_ms
        FROM unified_inbox_messages
        WHERE platform = $1
          AND external_message_id = $2
        LIMIT 1
      `,
      [input.platform, input.externalMessageId],
    );
    const existingRow = existingRes.rows[0];
    if (!existingRow) {
      throw new Error(`Inbox message conflict for ${input.externalMessageId}`);
    }
    return { message: mapInboxRow(existingRow), inserted: false };
  },

  async listInboxMessages(
    tx: DbClient,
    filter?: { platform?: SocialPlatform; threadExternalId?: string },
  ): Promise<UnifiedInboxMessage[]> {
    const res = await tx.query<InboxMessageRow>(
      `
        SELECT
          id,
          workspace_id,
          platform,
          thread_external_id,
          external_message_id,
          direction,
          author_handle,
          body,
          linked_opportunity_id,
          created_at_ms
        FROM unified_inbox_messages
        WHERE ($1::text IS NULL OR platform = $1)
          AND ($2::text IS NULL OR thread_external_id = $2)
        ORDER BY created_at_ms ASC, id ASC
      `,
      [filter?.platform ?? null, filter?.threadExternalId ?? null],
    );
    return res.rows.map(mapInboxRow);
  },

  async upsertLead(tx: DbClient, input: UpsertLeadInput): Promise<LeadRecord> {
    const nowMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<LeadRow>(
      `
        INSERT INTO outbound_leads (
          workspace_id,
          email,
          canonical_email,
          domain_ascii,
          full_name,
          company,
          source_provider,
          verification_status,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $9
        )
        ON CONFLICT (workspace_id, canonical_email)
        DO UPDATE SET
          full_name = COALESCE(EXCLUDED.full_name, outbound_leads.full_name),
          company = COALESCE(EXCLUDED.company, outbound_leads.company),
          verification_status = COALESCE(EXCLUDED.verification_status, outbound_leads.verification_status),
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          email,
          canonical_email,
          domain_ascii,
          full_name,
          company,
          source_provider,
          verification_status,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.email,
        input.canonicalEmail,
        input.domainAscii,
        input.fullName ?? null,
        input.company ?? null,
        input.sourceProvider,
        input.verificationStatus ?? null,
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert outbound lead ${input.canonicalEmail}`);
    }
    return mapLeadRow(row);
  },

  async listLeads(
    tx: DbClient,
    filter?: { verificationStatus?: EmailVerificationStatus },
  ): Promise<LeadRecord[]> {
    const res = await tx.query<LeadRow>(
      `
        SELECT
          id,
          workspace_id,
          email,
          canonical_email,
          domain_ascii,
          full_name,
          company,
          source_provider,
          verification_status,
          created_at_ms
        FROM outbound_leads
        WHERE ($1::text IS NULL OR verification_status = $1)
        ORDER BY created_at_ms DESC, id ASC
      `,
      [filter?.verificationStatus ?? null],
    );
    return res.rows.map(mapLeadRow);
  },

  async updateLeadVerificationStatus(
    tx: DbClient,
    input: {
      canonicalEmail: string;
      verificationStatus: EmailVerificationStatus;
      nowMs?: number;
    },
  ): Promise<LeadRecord | null> {
    const updatedAtMs = input.nowMs ?? Date.now();
    const res = await tx.query<LeadRow>(
      `
        UPDATE outbound_leads
        SET
          verification_status = $2,
          updated_at_ms = $3
        WHERE canonical_email = $1
        RETURNING
          id,
          workspace_id,
          email,
          canonical_email,
          domain_ascii,
          full_name,
          company,
          source_provider,
          verification_status,
          created_at_ms
      `,
      [input.canonicalEmail, input.verificationStatus, updatedAtMs],
    );
    const row = res.rows[0];
    return row ? mapLeadRow(row) : null;
  },

  async upsertDncRule(tx: DbClient, input: UpsertDncRuleInput): Promise<DncSuppressionRule> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<DncRuleRow>(
      `
        INSERT INTO dnc_suppression_rules (
          workspace_id,
          canonical_rule,
          rule_kind,
          reason,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5
        )
        ON CONFLICT (workspace_id, rule_kind, canonical_rule)
        DO UPDATE SET
          reason = EXCLUDED.reason
        RETURNING
          id,
          workspace_id,
          canonical_rule,
          rule_kind,
          reason,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.canonicalRule,
        input.ruleKind,
        input.reason,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Failed to upsert DNC suppression rule ${input.canonicalRule}`);
    }
    return mapDncRow(row);
  },

  async listDncRules(tx: DbClient): Promise<DncSuppressionRule[]> {
    const res = await tx.query<DncRuleRow>(
      `
        SELECT
          id,
          workspace_id,
          canonical_rule,
          rule_kind,
          reason,
          created_at_ms
        FROM dnc_suppression_rules
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapDncRow);
  },

  async findMatchingDncRule(
    tx: DbClient,
    input: { canonicalEmail: string; domainAscii: string },
  ): Promise<DncSuppressionRule | null> {
    const res = await tx.query<DncRuleRow>(
      `
        SELECT
          id,
          workspace_id,
          canonical_rule,
          rule_kind,
          reason,
          created_at_ms
        FROM dnc_suppression_rules
        WHERE (rule_kind = 'EMAIL' AND canonical_rule = $1)
           OR (rule_kind = 'DOMAIN' AND canonical_rule = $2)
        ORDER BY CASE WHEN rule_kind = 'EMAIL' THEN 0 ELSE 1 END ASC
        LIMIT 1
      `,
      [input.canonicalEmail, input.domainAscii],
    );
    const row = res.rows[0];
    return row ? mapDncRow(row) : null;
  },

  async insertPaidAdProposal(
    tx: DbClient,
    input: InsertPaidAdProposalInput,
  ): Promise<PaidAdProposal> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<PaidAdProposalRow>(
      `
        INSERT INTO paid_ad_proposals (
          workspace_id,
          schema_version,
          account_id,
          action,
          target_id,
          daily_budget_delta_cents,
          initial_status,
          plan_hash,
          status,
          a2ui_card_json,
          expires_at_ms,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          'meta-ads-kit/proposal@1',
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          'PROPOSED',
          $8::jsonb,
          $9,
          $10
        )
        RETURNING
          id,
          workspace_id,
          schema_version,
          account_id,
          action,
          target_id,
          daily_budget_delta_cents,
          initial_status,
          plan_hash,
          a2ui_card_json,
          expires_at_ms,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.accountId,
        input.action,
        input.targetId,
        input.dailyBudgetDeltaCents,
        input.initialStatus ?? null,
        input.planHash,
        input.a2uiCard ? JSON.stringify(input.a2uiCard) : null,
        input.expiresAtMs,
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert paid ad proposal');
    }
    return mapPaidAdProposalRow(row);
  },

  async getPaidAdProposalById(
    tx: DbClient,
    proposalId: string,
  ): Promise<PaidAdProposal | null> {
    const res = await tx.query<PaidAdProposalRow>(
      `
        SELECT
          id,
          workspace_id,
          schema_version,
          account_id,
          action,
          target_id,
          daily_budget_delta_cents,
          initial_status,
          plan_hash,
          a2ui_card_json,
          expires_at_ms,
          created_at_ms
        FROM paid_ad_proposals
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [proposalId],
    );
    const row = res.rows[0];
    return row ? mapPaidAdProposalRow(row) : null;
  },

  async listPaidAdProposals(tx: DbClient): Promise<PaidAdProposal[]> {
    const res = await tx.query<PaidAdProposalRow>(
      `
        SELECT
          id,
          workspace_id,
          schema_version,
          account_id,
          action,
          target_id,
          daily_budget_delta_cents,
          initial_status,
          plan_hash,
          a2ui_card_json,
          expires_at_ms,
          created_at_ms
        FROM paid_ad_proposals
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapPaidAdProposalRow);
  },

  async updatePaidAdProposalStatus(
    tx: DbClient,
    input: {
      id: string;
      status: 'PROPOSED' | 'SIMULATED' | 'APPLIED' | 'REJECTED' | 'EXPIRED';
    },
  ): Promise<PaidAdProposal> {
    const res = await tx.query<PaidAdProposalRow>(
      `
        UPDATE paid_ad_proposals
        SET status = $2
        WHERE id = $1::uuid
        RETURNING
          id,
          workspace_id,
          schema_version,
          account_id,
          action,
          target_id,
          daily_budget_delta_cents,
          initial_status,
          plan_hash,
          a2ui_card_json,
          expires_at_ms,
          created_at_ms
      `,
      [input.id, input.status],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Paid ad proposal ${input.id} not found or inaccessible`);
    }
    return mapPaidAdProposalRow(row);
  },

  async insertBmlCampaignRun(
    tx: DbClient,
    input: InsertBmlCampaignRunInput,
  ): Promise<BmlCampaignRunRecord> {
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<BmlCampaignRunRow>(
      `
        INSERT INTO bml_campaign_runs (
          workspace_id,
          partner_workspace_id,
          treaty_id,
          deliverable_id,
          v1_deliverable_code,
          v2_deliverable_code,
          blueprint_id,
          winning_variant_id,
          settled_credits,
          status,
          created_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2::uuid,
          $3::uuid,
          $4::uuid,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11
        )
        RETURNING
          id,
          workspace_id,
          partner_workspace_id,
          treaty_id,
          deliverable_id,
          v1_deliverable_code,
          v2_deliverable_code,
          blueprint_id,
          winning_variant_id,
          settled_credits,
          status,
          created_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.partnerWorkspaceId ?? null,
        input.treatyId ?? null,
        input.deliverableId ?? null,
        input.v1DeliverableCode,
        input.v2DeliverableCode ?? null,
        input.blueprintId,
        input.winningVariantId ?? null,
        input.settledCredits ?? 0,
        input.status ?? 'COMPLETED',
        createdAtMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert BML campaign run');
    }
    return mapBmlRunRow(row);
  },

  async listBmlCampaignRuns(tx: DbClient): Promise<BmlCampaignRunRecord[]> {
    const res = await tx.query<BmlCampaignRunRow>(
      `
        SELECT
          id,
          workspace_id,
          partner_workspace_id,
          treaty_id,
          deliverable_id,
          v1_deliverable_code,
          v2_deliverable_code,
          blueprint_id,
          winning_variant_id,
          settled_credits,
          status,
          created_at_ms
        FROM bml_campaign_runs
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapBmlRunRow);
  },

  /**
   * Atomically records a federated `OccupantPassport@1.0` `(sourceCityId, nonce)` pair.
   * Returns `true` on first admission and `false` if replayed.
   */
  async consumeFederationNonce(
    tx: DbClient,
    input: ConsumeFederationNonceInput,
  ): Promise<boolean> {
    const consumedAtMs = input.consumedAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<{ nonce: string }>(
      `
        INSERT INTO federation_passport_nonces (
          source_city_id,
          nonce,
          workspace_id,
          occupant_id,
          expires_at_ms,
          consumed_at_ms
        )
        VALUES (
          $1,
          $2,
          COALESCE($3::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $4,
          $5,
          $6
        )
        ON CONFLICT (source_city_id, nonce) DO NOTHING
        RETURNING nonce
      `,
      [
        input.sourceCityId,
        input.nonce,
        input.workspaceId ?? null,
        input.occupantId,
        input.expiresAtMs,
        consumedAtMs,
      ],
    );
    return res.rows.length > 0;
  },
};
