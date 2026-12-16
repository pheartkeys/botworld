import { describe, expect, it } from 'vitest';
import {
  AdCampaignSnapshotSchema,
  AdDiagnosticReportSchema,
  DeliverableManifestV1Schema,
  DncSuppressionRuleSchema,
  EMAIL_VERIFICATION_STATUSES,
  EmailVerificationResultSchema,
  LeadRecordSchema,
  MAIL_TRANSPORT_PROVIDERS,
  OUTBOUND_GATE_REJECTION_CODES,
  OccupantPassportV1Schema,
  OutboundGateInputSchema,
  OutboundGateResultSchema,
  PLATFORM_CHAR_LIMITS,
  PaidAdProposalSchema,
  SOCIAL_PLATFORMS,
  ScheduledSocialCampaignSchema,
  SocialPublishReceiptSchema,
  UnifiedInboxMessageSchema,
} from '../src/index.js';

describe('Plan 5 shared contracts (Omnichannel Social, Outbound Gate, Paid Ads Sandbox, Federation)', () => {
  it('locks the 6 social platforms, exact char limits, verification statuses, and outbound gate rejection codes', () => {
    expect(SOCIAL_PLATFORMS).toEqual(['x', 'bluesky', 'linkedin', 'instagram', 'threads', 'discord']);
    expect(PLATFORM_CHAR_LIMITS).toEqual({
      x: 280,
      bluesky: 300,
      threads: 500,
      discord: 2000,
      instagram: 2200,
      linkedin: 3000,
    });
    expect(EMAIL_VERIFICATION_STATUSES).toContain('VALID');
    expect(EMAIL_VERIFICATION_STATUSES).toContain('DISPOSABLE');
    expect(EMAIL_VERIFICATION_STATUSES).toContain('NO_MX');
    expect(MAIL_TRANSPORT_PROVIDERS).toEqual(['gmail_oauth', 'imap_smtp', 'resend', 'postmark', 'sandbox']);
    expect(OUTBOUND_GATE_REJECTION_CODES).toEqual([
      'SUBJECT_TOO_LONG',
      'BODY_TOO_LONG',
      'TOO_MANY_LINKS',
      'UNRESOLVED_MERGE_TAG',
      'SPAM_OR_AI_TELL_DETECTED',
      'DNC_MATCH',
      'UNVERIFIED_RECIPIENT',
      'MISSING_UNSUBSCRIBE',
    ]);
  });

  it('validates social calendar, inbox, lead/verification, outbound gate, and PaidAdProposal contracts', () => {
    const campaign = ScheduledSocialCampaignSchema.parse({
      id: 'camp-1',
      workspaceId: 'ws-1',
      title: 'Launch Day',
      baseText: 'Ops processes == sales funnels inside BotWorld.',
      scheduledAtMs: 1_000,
      variants: [
        {
          id: 'sv-1',
          campaignId: 'camp-1',
          platform: 'x',
          text: 'Ops processes == sales funnels inside BotWorld.',
          status: 'SCHEDULED',
          repostCount: 0,
        },
      ],
      autoRepostPolicy: {
        enabled: true,
        minScore: 20,
        minAgeMs: 3_600_000,
        maxRepostsPerPost: 1,
      },
      createdAtMs: 900,
    });
    expect(campaign.variants[0]?.platform).toBe('x');

    const receipt = SocialPublishReceiptSchema.parse({
      platform: 'bluesky',
      mode: 'SANDBOX',
      externalPostId: 'at://did:plc:bot/app.bsky.feed.post/3k1',
      publishedAtMs: 1_200,
    });
    expect(receipt.mode).toBe('SANDBOX');

    const inboxMsg = UnifiedInboxMessageSchema.parse({
      id: 'msg-1',
      workspaceId: 'ws-1',
      platform: 'x',
      threadExternalId: 'thr-1',
      externalMessageId: 'msg-x-99',
      direction: 'INBOUND',
      authorHandle: '@founder_lee',
      body: 'Interested in pricing for 25 bots!',
      createdAtMs: 1_500,
    });
    expect(inboxMsg.direction).toBe('INBOUND');

    const lead = LeadRecordSchema.parse({
      id: 'lead-1',
      workspaceId: 'ws-1',
      email: 'ada@acme-saas.io',
      canonicalEmail: 'ada@acme-saas.io',
      domainAscii: 'acme-saas.io',
      sourceProvider: 'sandbox',
      verificationStatus: 'VALID',
      createdAtMs: 1_000,
    });
    expect(lead.verificationStatus).toBe('VALID');

    const verification = EmailVerificationResultSchema.parse({
      email: 'ada@acme-saas.io',
      canonicalEmail: 'ada@acme-saas.io',
      domainAscii: 'acme-saas.io',
      status: 'VALID',
      mxRecords: ['mx1.acme-saas.io'],
    });
    expect(verification.status).toBe('VALID');

    const dnc = DncSuppressionRuleSchema.parse({
      workspaceId: 'ws-1',
      canonicalRule: 'example.com',
      ruleKind: 'DOMAIN',
      reason: 'UNSUBSCRIBED',
      createdAtMs: 1_000,
    });
    expect(dnc.ruleKind).toBe('DOMAIN');

    const gateIn = OutboundGateInputSchema.parse({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Benchmark SOP checklist',
      body: 'Quick follow-up.\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
      hasUnsubscribeFooter: true,
    });
    const gateOut = OutboundGateResultSchema.parse({
      allowed: true,
      reasons: [],
      canonicalRecipient: gateIn.recipientEmail,
    });
    expect(gateOut.allowed).toBe(true);

    const adSnap = AdCampaignSnapshotSchema.parse({
      adId: 'ad-1',
      spendCents: 12_000,
      ctr: 0.004,
      frequency: 4.1,
      cpaCents: 9_000,
      targetCpaCents: 4_000,
      peakCtr: 0.015,
    });
    const adDiag = AdDiagnosticReportSchema.parse({
      bleeders: [adSnap.adId],
      winners: [],
      fatigued: [adSnap.adId],
    });
    expect(adDiag.bleeders).toEqual(['ad-1']);

    const proposal = PaidAdProposalSchema.parse({
      schema: 'meta-ads-kit/proposal@1',
      id: 'prop-ad-1',
      workspaceId: 'ws-1',
      accountId: 'act_123',
      action: 'pause',
      targetId: 'ad-1',
      dailyBudgetDeltaCents: 0,
      planHash: '0123456789ab',
      expiresAtMs: 1_810_000,
      createdAtMs: 10_000,
    });
    expect(proposal.planHash).toHaveLength(12);
  });

  it('validates OccupantPassport@1.0 and DeliverableManifest@1.0 federation contracts', () => {
    const passport = OccupantPassportV1Schema.parse({
      schema: 'OccupantPassport@1.0',
      sourceCityId: 'city-beta',
      targetCityId: 'city-alpha',
      occupantId: 'bot-beta-7',
      displayName: 'Beta Scout',
      nonce: 'nonce-fed-001',
      issuedAtMs: 10_000,
      expiresAtMs: 70_000,
      scopes: ['crosswalk:public', 'deliverables:inspect'],
      signature: 'hmac-sig-hex',
    });
    expect(passport.schema).toBe('OccupantPassport@1.0');

    const manifest = DeliverableManifestV1Schema.parse({
      schema: 'DeliverableManifest@1.0',
      sourceCityId: 'city-beta',
      deliverable: {
        id: 'dlv-fed-1',
        workspaceId: 'ws-beta',
        code: 'DLV-FED-77',
        title: 'Cross-City Launch Brief',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 15_000,
        createdAtMs: 10_000,
      },
      custodyEvents: [],
      exportedAtMs: 16_000,
      signature: 'hmac-manifest-sig',
    });
    expect(manifest.schema).toBe('DeliverableManifest@1.0');

    expect(() =>
      OccupantPassportV1Schema.parse({
        schema: 'OccupantPassport@2.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-beta-7',
        displayName: 'Beta Scout',
        nonce: 'nonce-fed-002',
        issuedAtMs: 10_000,
        expiresAtMs: 70_000,
        scopes: [],
        signature: 'sig',
      }),
    ).toThrow();
  });
});
