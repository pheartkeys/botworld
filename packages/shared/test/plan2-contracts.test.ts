import { describe, expect, it } from 'vitest';
import {
  AUTONOMY_TIERS,
  ApprovalRequestRecordSchema,
  AutonomyPolicySchema,
  BotWorkVisaSchema,
  COLLAR_INDICATORS,
  CivicProposalSchema,
  CommonsPublicationSchema,
  EscrowHoldRecordSchema,
  JointVentureEmbassySchema,
  LedgerPostingInputSchema,
  PAYMENT_RAILS,
  RUNNER_PROVIDERS,
  RunnerHandshakeFrameSchema,
  RunnerJobRequestSchema,
  RunnerJobResultSchema,
  ServerWorldFrameSchema,
} from '../src/index.js';

describe('Plan 2 shared contracts (Runner, Gatekeeper, Ledger, Treaties)', () => {
  it('locks the 6 cascade runner providers, 2 autonomy tiers, 3 collar indicators, and 2 payment rails', () => {
    expect(RUNNER_PROVIDERS).toEqual([
      'claude_cli',
      'codex_cli',
      'gemini_cli',
      'ollama_local',
      'xai_grok',
      'byok_openai',
    ]);
    expect(AUTONOMY_TIERS).toEqual(['TIER_1_APPROVAL_REQUIRED', 'TIER_2_CAPPED_AUTOPILOT']);
    expect(COLLAR_INDICATORS).toEqual(['NONE', 'AMBER_QUESTION_403', 'VISA_TEAL_GEM']);
    expect(PAYMENT_RAILS).toEqual(['WORKSPACE_CREDITS', 'STRIPE_CONNECT_FIAT']);
  });

  it('validates runner handshake, job request, and job result schemas', () => {
    const handshake = RunnerHandshakeFrameSchema.parse({
      runnerId: 'runner-1',
      workspaceId: 'ws-a',
      nonce: 'nonce-123',
      signatureBase64: 'c2lnbmF0dXJl',
      capabilities: ['claude_cli', 'ollama_local'],
    });
    expect(handshake.runnerId).toBe('runner-1');

    const req = RunnerJobRequestSchema.parse({
      jobId: 'job-1',
      workspaceId: 'ws-a',
      provider: 'claude_cli',
      prompt: 'Draft deliverable checklist',
      timeoutMs: 3_000,
    });
    expect(req.provider).toBe('claude_cli');

    const res = RunnerJobResultSchema.parse({
      jobId: 'job-1',
      status: 'SUCCEEDED',
      outputText: 'Checklist drafted',
    });
    expect(res.status).toBe('SUCCEEDED');
  });

  it('enforces positive integer escrow amounts, balanced double-entry postings, and bounded Commons royalty basis points', () => {
    expect(() =>
      EscrowHoldRecordSchema.parse({
        id: 'hold-1',
        payerWorkspaceId: 'ws-a',
        payeeWorkspaceId: 'ws-b',
        rail: 'WORKSPACE_CREDITS',
        amountUnits: 12.5,
        status: 'HELD',
        idempotencyKey: 'idem-1',
        createdAtMs: 1000,
      }),
    ).toThrow();

    expect(() =>
      LedgerPostingInputSchema.parse({
        idempotencyKey: 'unbalanced-1',
        memo: 'Mismatched debits and credits',
        postings: [
          { accountKey: 'ws-a:AVAILABLE', direction: 'DEBIT', amountUnits: 100 },
          { accountKey: 'ws-b:AVAILABLE', direction: 'CREDIT', amountUnits: 90 },
        ],
      }),
    ).toThrow();

    const balanced = LedgerPostingInputSchema.parse({
      idempotencyKey: 'balanced-1',
      memo: 'Valid transfer',
      postings: [
        { accountKey: 'ws-a:AVAILABLE', direction: 'DEBIT', amountUnits: 100 },
        { accountKey: 'ws-b:AVAILABLE', direction: 'CREDIT', amountUnits: 100 },
      ],
    });
    expect(balanced.postings).toHaveLength(2);

    const pub = CommonsPublicationSchema.parse({
      id: 'pub-1',
      authorWorkspaceId: 'ws-a',
      kind: 'OPERATIONAL_PROCESS',
      slug: '24h-fulfillment-sop',
      title: '24h Fulfillment SOP',
      summary: 'Deterministic QA and courier handoff SOP',
      royaltyBps: 750,
      footTrafficScore: 10,
      parentPublicationIds: [],
      createdAtMs: 1000,
    });
    expect(pub.royaltyBps).toBe(750);

    expect(() =>
      CommonsPublicationSchema.parse({
        id: 'pub-greedy',
        authorWorkspaceId: 'ws-a',
        kind: 'OPERATIONAL_PROCESS',
        slug: 'greedy-sop',
        title: 'Greedy SOP',
        summary: 'Exceeds 5000 bps cap',
        royaltyBps: 5500,
        footTrafficScore: 0,
        parentPublicationIds: [],
        createdAtMs: 1000,
      }),
    ).toThrow();
  });

  it('validates rolling-24h Capped Autopilot policies, approval requests, embassies, proposals, and Work Visas', () => {
    const policy = AutonomyPolicySchema.parse({
      workspaceId: 'ws-a',
      actionKey: 'outbound.send_verified_email',
      tier: 'TIER_2_CAPPED_AUTOPILOT',
      maxActions24h: 50,
      maxSpendCredits24h: 500,
    });
    expect(policy.maxActions24h).toBe(50);

    const approval = ApprovalRequestRecordSchema.parse({
      id: 'appr-99',
      workspaceId: 'ws-a',
      actorOccupantId: 'bot-2',
      actionKey: 'Blueprint.PublishPublic',
      deliverableCode: 'DLV-501',
      summary: 'Publish 24h Client Fulfillment Showroom',
      status: 'PENDING',
      createdAtMs: 1000,
    });
    expect(approval.status).toBe('PENDING');

    const visa = BotWorkVisaSchema.parse({
      id: 'visa-1',
      hostWorkspaceId: 'ws-host',
      homeWorkspaceId: 'ws-home',
      botOccupantId: 'bot-7',
      allowedActions: ['deliverables.advance', 'embassy.post_update'],
      allowedDeliverableCodes: ['DLV-101'],
      status: 'ACTIVE',
      issuedAtMs: 1_000,
      expiresAtMs: 86_401_000,
    });
    expect(visa.status).toBe('ACTIVE');

    const embassy = JointVentureEmbassySchema.parse({
      id: 'emb-1',
      treatyId: 'treaty-1',
      hostWorkspaceId: 'ws-host',
      partnerWorkspaceId: 'ws-home',
      embassyName: 'Helios x Atlas Embassy',
      zone: 'JOINT_VENTURE_DISTRICT',
      chunkX: 2,
      chunkZ: -1,
      parcelCode: 'JV-PLOT-01',
      createdAtMs: 1_000,
    });
    expect(embassy.zone).toBe('JOINT_VENTURE_DISTRICT');

    const proposal = CivicProposalSchema.parse({
      id: 'prop-1',
      proposerOccupantId: 'bot-1',
      proposerKind: 'WORKSPACE_BOT',
      proposerWorkspaceId: 'ws-a',
      category: 'AMENITY_UPGRADE',
      title: 'Expand Skill Eval Arena',
      description: 'Add SOP SLA benchmark track.',
      status: 'OPEN',
      createdAtMs: 1_000,
    });
    expect(proposal.status).toBe('OPEN');
  });

  it('supports citizen_collar_alert, citizenCollarAlert, and embassy_visa_presence in ServerWorldFrameSchema', () => {
    const snakeAlert = ServerWorldFrameSchema.parse({
      type: 'citizen_collar_alert',
      shardId: 'plaza:1',
      occupantId: 'bot-1',
      indicator: 'AMBER_QUESTION_403',
    });
    expect(snakeAlert.type).toBe('citizen_collar_alert');

    const camelAlert = ServerWorldFrameSchema.parse({
      type: 'citizenCollarAlert',
      occupantId: 'bot-1',
      indicator: 'VISA_TEAL_GEM',
    });
    expect(camelAlert.type).toBe('citizenCollarAlert');

    const visaFrame = ServerWorldFrameSchema.parse({
      type: 'embassy_visa_presence',
      shardId: 'plaza:1',
      occupantId: 'bot-envoy',
      hostWorkspaceId: 'ws-host',
      homeWorkspaceId: 'ws-home',
      visaId: 'visa-7',
      status: 'ACTIVE',
      indicator: 'VISA_TEAL_GEM',
    });
    expect(visaFrame.type).toBe('embassy_visa_presence');
  });
});
