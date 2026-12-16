import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AvatarDepthMeshResponseSchema,
  BrandDnaProfileSchema,
  DncSuppressionRuleSchema,
  LeadRecordSchema,
  PaidAdProposalSchema,
  ScheduledSocialCampaignSchema,
  SocialConnectionSchema,
  UnifiedInboxMessageSchema,
} from '@botworld/shared';
import {
  createDbPool,
  DeliverablesRepo,
  IntelMediaRepo,
  runMigrations,
  SocialOutboundRepo,
  TreatiesRepo,
  withPublicCivicContext,
  withTenantContext,
} from '../src/index.js';

describe('Plans 4 & 5 PostgreSQL FORCE RLS for Intel-Media, Social, Verified Outbound, Paid Ads, BML & Federation', () => {
  const pool = createDbPool('pglite://memory');
  const wsA = '55551111-1111-4111-8111-111111111111';
  const wsB = '66662222-2222-4222-8222-222222222222';
  const wsOutsider = '77773333-3333-4333-8333-333333333333';

  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('isolates BrandDNA profiles, creative assets, and limb-free avatar depth meshes per workspace under FORCE RLS', async () => {
    const depthGrid = Array.from({ length: 16 * 16 }, (_, idx) => Number(((idx % 16) / 16).toFixed(4)));

    const mesh = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const dna = await IntelMediaRepo.upsertBrandDna(tx, {
        workspace_id: wsA,
        url: 'https://acme.example',
        brand_name: 'Acme Flow',
        primary_colors: ['#0f172a', '#38bdf8'],
        secondary_colors: ['#f59e0b'],
        fonts: ['Inter'],
        tone_of_voice: 'Direct',
        key_messages: ['Ship Ops 3x Faster'],
        screenshot_url: 's3://botworld-artifacts/wsA/shot.png',
      });
      expect(() => BrandDnaProfileSchema.parse(dna)).not.toThrow();

      await IntelMediaRepo.insertCreativeAsset(tx, {
        workspaceId: wsA,
        deliverableCode: 'DLV-901',
        formatId: 'instagram_story',
        providerUsed: 'CPU_SYNTHETIC_FALLBACK',
        assetUrl: 's3://botworld-artifacts/wsA/story.png',
        width: 1080,
        height: 1920,
        headline: 'Ship Ops 3x Faster',
        nowMs: 1_000,
      });

      const savedMesh = await IntelMediaRepo.insertAvatarDepthMesh(tx, {
        workspaceId: wsA,
        occupantId: 'human-founder-a',
        sourceKind: 'SELFIE_IMAGE',
        width: 16,
        height: 16,
        depthGrid,
        meshJsonUrl: 's3://botworld-artifacts/wsA/head-mesh.json',
        glbUrl: 's3://botworld-artifacts/wsA/head.glb',
        albedoUrl: 's3://botworld-artifacts/wsA/head-albedo.png',
        nowMs: 1_500,
      });
      expect(() => AvatarDepthMeshResponseSchema.parse(savedMesh)).not.toThrow();
      expect(savedMesh.zero_bones).toBe(true);
      return savedMesh;
    });

    // wsA can retrieve its own assets and avatar mesh
    const wsAAssets = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      IntelMediaRepo.listCreativeAssets(tx, { deliverableCode: 'DLV-901' }),
    );
    const wsAMesh = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      IntelMediaRepo.getAvatarDepthMesh(tx, 'human-founder-a'),
    );
    expect(wsAAssets).toHaveLength(1);
    expect(wsAMesh?.id).toBe(mesh.id);

    // wsB and unset public context see 0 BrandDNA profiles, 0 creative assets, and null depth mesh
    const leakedDna = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.listBrandDna(tx),
    );
    const leakedAssets = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.listCreativeAssets(tx),
    );
    const leakedMesh = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      IntelMediaRepo.getAvatarDepthMesh(tx, 'human-founder-a'),
    );
    const publicDna = await withPublicCivicContext(pool, (tx) => IntelMediaRepo.listBrandDna(tx));

    expect(leakedDna).toEqual([]);
    expect(leakedAssets).toEqual([]);
    expect(leakedMesh).toBeNull();
    expect(publicDna).toEqual([]);
  });

  it('enforces FORCE RLS on social connections, campaigns, inbox, leads, DNC, paid ads, federation nonces, and treaty-permeable BML runs', async () => {
    await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const conn = await SocialOutboundRepo.upsertSocialConnection(tx, {
        workspaceId: wsA,
        platform: 'bluesky',
        mode: 'LIVE',
        accountId: 'did:plc:botworld-a',
        displayName: 'Acme Bot',
        encryptedCredentialsJson: { pdsUrl: 'https://bsky.social' },
        createdAtMs: 1_000,
      });
      expect(() => SocialConnectionSchema.parse(conn)).not.toThrow();

      const campaign = await SocialOutboundRepo.insertCampaignWithVariants(tx, {
        workspaceId: wsA,
        title: 'Launch Day',
        baseText: 'Operational processes == sales funnels inside BotWorld.',
        scheduledAtMs: 2_000,
        autoRepostPolicy: { enabled: true, minScore: 20, minAgeMs: 3_600_000, maxRepostsPerPost: 1 },
        variants: [
          { platform: 'x', text: 'Ops processes == sales funnels inside BotWorld.' },
          { platform: 'bluesky', text: 'Operational workflows deserve the same A/B rigor as funnels.' },
        ],
        createdAtMs: 1_000,
      });
      expect(() => ScheduledSocialCampaignSchema.parse(campaign)).not.toThrow();
      expect(campaign.variants).toHaveLength(2);

      const due = await SocialOutboundRepo.listDuePostVariants(tx, 2_500);
      expect(due).toHaveLength(2);

      await SocialOutboundRepo.markVariantPublished(tx, {
        variantId: campaign.variants[0]!.id,
        externalPostId: 'tw-101',
        publishedAtMs: 2_500,
      });

      // Unified inbox deduplication on (workspace_id, platform, external_message_id)
      const firstMsg = await SocialOutboundRepo.upsertInboxMessage(tx, {
        workspaceId: wsA,
        platform: 'x',
        threadExternalId: 'thr-1',
        externalMessageId: 'msg-x-99',
        direction: 'INBOUND',
        authorHandle: '@founder_lee',
        body: 'Interested in pricing!',
        createdAtMs: 3_000,
      });
      const dupMsg = await SocialOutboundRepo.upsertInboxMessage(tx, {
        workspaceId: wsA,
        platform: 'x',
        threadExternalId: 'thr-1',
        externalMessageId: 'msg-x-99',
        direction: 'INBOUND',
        authorHandle: '@founder_lee',
        body: 'Interested in pricing!',
        createdAtMs: 3_001,
      });
      expect(firstMsg.inserted).toBe(true);
      expect(dupMsg.inserted).toBe(false);
      expect(() => UnifiedInboxMessageSchema.parse(firstMsg.message)).not.toThrow();

      // Outbound leads & NFKC/IDNA DNC suppression lookup
      const lead = await SocialOutboundRepo.upsertLead(tx, {
        workspaceId: wsA,
        email: 'Ada@Acme-SaaS.io',
        canonicalEmail: 'ada@acme-saas.io',
        domainAscii: 'acme-saas.io',
        fullName: 'Ada Lovelace',
        company: 'Acme SaaS',
        sourceProvider: 'sandbox',
        verificationStatus: 'VALID',
        createdAtMs: 3_100,
      });
      expect(() => LeadRecordSchema.parse(lead)).not.toThrow();

      const dncRule = await SocialOutboundRepo.upsertDncRule(tx, {
        workspaceId: wsA,
        canonicalRule: 'xn--bcher-kva.example',
        ruleKind: 'DOMAIN',
        reason: 'DOMAIN_BLOCK',
        createdAtMs: 3_200,
      });
      expect(() => DncSuppressionRuleSchema.parse(dncRule)).not.toThrow();

      const matchedDnc = await SocialOutboundRepo.findMatchingDncRule(tx, {
        canonicalEmail: 'ceo@xn--bcher-kva.example',
        domainAscii: 'xn--bcher-kva.example',
      });
      expect(matchedDnc?.canonicalRule).toBe('xn--bcher-kva.example');

      // Paid Ad Proposal
      const adProp = await SocialOutboundRepo.insertPaidAdProposal(tx, {
        workspaceId: wsA,
        accountId: 'act_123',
        action: 'pause',
        targetId: 'ad-1',
        dailyBudgetDeltaCents: 0,
        planHash: 'a1b2c3d4e5f6',
        expiresAtMs: 90_000,
        createdAtMs: 3_500,
      });
      expect(() => PaidAdProposalSchema.parse(adProp)).not.toThrow();
    });

    // Neighbor wsB sees zero social connections, inbox messages, leads, DNC rules, or ad proposals from wsA
    await withTenantContext(pool, { workspaceId: wsB }, async (tx) => {
      expect(await SocialOutboundRepo.listSocialConnections(tx)).toEqual([]);
      expect(await SocialOutboundRepo.listCampaigns(tx)).toEqual([]);
      expect(await SocialOutboundRepo.listInboxMessages(tx)).toEqual([]);
      expect(await SocialOutboundRepo.listLeads(tx)).toEqual([]);
      expect(await SocialOutboundRepo.listDncRules(tx)).toEqual([]);
      expect(await SocialOutboundRepo.listPaidAdProposals(tx)).toEqual([]);
    });

    // Federation passport nonce replay rejection across workspaces
    const admittedOnce = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      SocialOutboundRepo.consumeFederationNonce(tx, {
        sourceCityId: 'city-beta',
        nonce: 'nonce-fed-001',
        occupantId: 'bot-beta-7',
        expiresAtMs: 70_000,
        consumedAtMs: 20_000,
      }),
    );
    const replayedSameWs = await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      SocialOutboundRepo.consumeFederationNonce(tx, {
        sourceCityId: 'city-beta',
        nonce: 'nonce-fed-001',
        occupantId: 'bot-beta-7',
        expiresAtMs: 70_000,
        consumedAtMs: 21_000,
      }),
    );
    const replayedOtherWs = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      SocialOutboundRepo.consumeFederationNonce(tx, {
        sourceCityId: 'city-beta',
        nonce: 'nonce-fed-001',
        occupantId: 'bot-beta-7',
        expiresAtMs: 70_000,
        consumedAtMs: 22_000,
      }),
    );
    expect(admittedOnce).toBe(true);
    expect(replayedSameWs).toBe(false);
    expect(replayedOtherWs).toBe(false);

    // [IMPORTANT 5] Tenants cannot DELETE or UPDATE consumed federation_passport_nonces to erase replay protection
    await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const delNonce = await tx.query(
        `DELETE FROM federation_passport_nonces WHERE nonce = 'nonce-fed-001' RETURNING nonce`,
      );
      expect(delNonce.rows).toHaveLength(0);
      const updNonce = await tx.query(
        `UPDATE federation_passport_nonces SET nonce = 'nonce-mutated' WHERE nonce = 'nonce-fed-001' RETURNING nonce`,
      );
      expect(updNonce.rows).toHaveLength(0);
    });

    // [CRITICAL 2] Outsider cannot attach wsA's campaign_id to social_post_variants or wsA's unshared deliverable_id/treaty_id to social_campaigns/bml_campaign_runs
    const wsACampaignId = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const camps = await SocialOutboundRepo.listCampaigns(tx);
      return camps[0]!.id;
    });
    await expect(
      withTenantContext(pool, { workspaceId: wsB }, (tx) =>
        tx.query(
          `INSERT INTO social_post_variants (workspace_id, campaign_id, platform, text, status, created_at_ms)
           VALUES ($1::uuid, $2::uuid, 'x', 'Hijack variant', 'SCHEDULED', 1000)`,
          [wsB, wsACampaignId],
        ),
      ),
    ).rejects.toThrow();

    // Treaty-permeable Inter-Company JV BML campaign run visibility (visible during ACTIVE treaty, revoked after)
    const treaty = await withTenantContext(pool, { workspaceId: wsA }, async (tx) => {
      const dlv = await DeliverablesRepo.insertDeliverable(tx, {
        code: 'DLV-JV-1',
        title: 'JV Closed-Loop BML Campaign',
        stage: 'FIELD_MEASURED',
      });
      const t = await TreatiesRepo.createJointVentureTreaty(tx, {
        hostWorkspaceId: wsA,
        partnerWorkspaceId: wsB,
        embassyName: 'Acme x Partner BML War Room',
      });
      await TreatiesRepo.shareDeliverableWithTreaty(tx, { treatyId: t.id, deliverableId: dlv.id });
      await SocialOutboundRepo.insertBmlCampaignRun(tx, {
        workspaceId: wsA,
        partnerWorkspaceId: wsB,
        treatyId: t.id,
        deliverableId: dlv.id,
        v1DeliverableCode: 'DLV-JV-1',
        v2DeliverableCode: 'DLV-JV-2',
        blueprintId: 'bp-jv-1',
        winningVariantId: 'var-jv-a',
        settledCredits: 1_500,
        createdAtMs: 50_000,
      });
      return t;
    });

    const partnerBmlView = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      SocialOutboundRepo.listBmlCampaignRuns(tx),
    );
    const outsiderBmlView = await withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
      SocialOutboundRepo.listBmlCampaignRuns(tx),
    );
    expect(partnerBmlView).toHaveLength(1);
    expect(partnerBmlView[0]?.settledCredits).toBe(1_500);
    expect(outsiderBmlView).toEqual([]);

    // Revoking treaty closes partner visibility into JV BML run
    await withTenantContext(pool, { workspaceId: wsA }, (tx) =>
      TreatiesRepo.revokeTreaty(tx, treaty.id),
    );
    const partnerAfterRevoke = await withTenantContext(pool, { workspaceId: wsB }, (tx) =>
      SocialOutboundRepo.listBmlCampaignRuns(tx),
    );
    expect(partnerAfterRevoke).toEqual([]);

    // [CRITICAL 2] Outsider cannot attach wsA's treaty_id to a BML run
    await expect(
      withTenantContext(pool, { workspaceId: wsOutsider }, (tx) =>
        SocialOutboundRepo.insertBmlCampaignRun(tx, {
          workspaceId: wsOutsider,
          treatyId: treaty.id,
          v1DeliverableCode: 'DLV-ROGUE-1',
          blueprintId: 'bp-rogue',
        }),
      ),
    ).rejects.toThrow();
  });

  it('verifies every Wave 2 tenant/civic table in pg_class has both ENABLE and FORCE ROW LEVEL SECURITY active', async () => {
    const expectedForceRlsTables = [
      // Plan 2 (0002)
      'runner_nodes',
      'autonomy_policies',
      'approval_requests',
      'autopilot_window_events',
      'ledger_accounts',
      'ledger_journals',
      'ledger_postings',
      'connected_payment_accounts',
      'escrow_holds',
      'processed_webhook_events',
      'joint_venture_embassies',
      'bot_work_visas',
      'commons_publications',
      'commons_lineage_edges',
      'civic_proposals',
      'civic_proposal_votes',
      // Plan 3 (0003)
      'flow_blueprints',
      'flow_variants',
      'flow_runs',
      'boulevard_showrooms',
      'byok_stripe_configs',
      'checkout_offers',
      'checkout_order_bumps',
      'checkout_coupons',
      'checkout_orders',
      'crm_contacts',
      'crm_opportunities',
      // Plan 4 (0004)
      'brand_dna_profiles',
      'creative_assets',
      'avatar_depth_meshes',
      // Plan 5 (0005)
      'social_connections',
      'social_campaigns',
      'social_post_variants',
      'unified_inbox_messages',
      'outbound_leads',
      'dnc_suppression_rules',
      'paid_ad_proposals',
      'bml_campaign_runs',
      'federation_passport_nonces',
    ];

    const res = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `
        SELECT
          c.relname,
          c.relrowsecurity,
          c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = ANY($1::text[])
        ORDER BY c.relname ASC
      `,
      [expectedForceRlsTables],
    );

    expect(res.rows).toHaveLength(expectedForceRlsTables.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} must ENABLE ROW LEVEL SECURITY`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE ROW LEVEL SECURITY`).toBe(true);
    }

    // [CRITICAL 4] Every Wave 2 SECURITY DEFINER function pins search_path = public, pg_temp
    const definerFns = [
      'ledger_ensure_accounts',
      'ledger_post_balanced_journal',
      'record_processed_webhook_event',
      'increment_commons_foot_traffic',
      'commons_publication_author_workspace_id',
    ];
    const fnRes = await pool.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `
        SELECT p.proname, p.prosecdef, p.proconfig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = ANY($1::text[])
      `,
      [definerFns],
    );
    expect(fnRes.rows).toHaveLength(definerFns.length);
    for (const fn of fnRes.rows) {
      expect(fn.prosecdef).toBe(true);
      expect(fn.proconfig?.join(',')).toContain('search_path=public, pg_temp');
    }
  });
});
