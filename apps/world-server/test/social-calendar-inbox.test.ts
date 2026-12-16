import { describe, expect, it, vi } from 'vitest';
import { buildWorldServer } from '../src/server.js';
import { createDefaultSocialRegistry } from '../src/social/registry.js';
import { SocialCalendarService } from '../src/social/calendar-service.js';
import { UnifiedInboxService } from '../src/social/inbox-service.js';
import { registerSocialRoutes } from '../src/routes/social.js';

describe('Editorial Calendar, Post Forks, Unified Inbox & Engagement Auto-Repost', () => {
  it('enforces_platform_char_limits_and_blocks_auto_repost_during_rate_limit_storm', async () => {
    const registry = createDefaultSocialRegistry();
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const calendar = new SocialCalendarService({ registry, gatekeeper });

    const longCopy =
      'Automated operational processes deserve equal billing with revenue funnels. '.repeat(6);
    expect(() =>
      calendar.createCampaignWithVariants({
        workspaceId: 'ws-1',
        title: 'Launch Day',
        baseText: longCopy,
        scheduledAtMs: 1_000,
      }),
    ).toThrow(/CHAR_LIMIT_EXCEEDED/);

    const camp = calendar.createCampaignWithVariants({
      workspaceId: 'ws-1',
      title: 'Launch Day',
      baseText: longCopy,
      platformOverrides: {
        x: 'Ops processes == sales funnels inside BotWorld.',
        bluesky: 'Operational workflows deserve the same A/B rigor as growth funnels.',
      },
      scheduledAtMs: 1_000,
      autoRepostPolicy: {
        enabled: true,
        minScore: 20,
        minAgeMs: 3_600_000,
        maxRepostsPerPost: 1,
      },
    });

    const receipts = await calendar.publishDuePosts(1_500);
    expect(receipts).toHaveLength(2);

    // Record viral engagement score = (10*1 + 4*3 + 3*4 + 5*2) = 44 >= 20
    calendar.recordEngagement(camp.variants[0]!.id, {
      likes: 10,
      replies: 4,
      reposts: 3,
      clicks: 5,
      impressions: 500,
    });
    expect(
      calendar.computeEngagementScore({
        likes: 10,
        replies: 4,
        reposts: 3,
        clicks: 5,
        impressions: 500,
      }),
    ).toBe(44);

    // During RATE_LIMIT_STORM -> auto-repost suppressed
    const stormed = await calendar.evaluateAutoReposts({
      nowMs: 5_000_000,
      weather: 'RATE_LIMIT_STORM',
    });
    expect(stormed).toEqual([]);

    // In CLEAR weather -> fires once, then stops at maxRepostsPerPost=1
    const first = await calendar.evaluateAutoReposts({ nowMs: 5_000_000, weather: 'CLEAR' });
    expect(first).toHaveLength(1);
    expect(first[0]?.isRepost).toBe(true);
    const second = await calendar.evaluateAutoReposts({ nowMs: 9_000_000, weather: 'CLEAR' });
    expect(second).toEqual([]);
  });

  it('scrubs_secrets_and_pii_before_social_publish_and_inbox_reply', async () => {
    const registry = createDefaultSocialRegistry();
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const calendar = new SocialCalendarService({ registry, gatekeeper });

    calendar.createCampaignWithVariants({
      workspaceId: 'ws-1',
      title: 'Leaky Post',
      baseText: 'Do not leak sk-proj-ABCDEF1234567890abcdef in public!',
      platformOverrides: {
        x: 'Do not leak sk-proj-ABCDEF1234567890abcdef in public!',
      },
      scheduledAtMs: 500,
    });

    await expect(calendar.publishDuePosts(1_000)).rejects.toMatchObject({
      code: 'SECRET_OR_PII_DETECTED',
      statusCode: 400,
    });
    expect(gatekeeper.authorizeOrThrow).not.toHaveBeenCalled();

    const sandboxX = registry.get('x', 'SANDBOX');
    await sandboxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx', workspaceId: 'ws-1' },
      {
        threadExternalId: 'thr-scrub',
        text: 'Can you share docs?',
        authorHandle: '@alice',
        externalMessageId: 'msg-scrub-1',
      },
    );

    const crm = { upsertLeadFromInbound: vi.fn().mockResolvedValue({ opportunityId: 'opp-scrub' }) };
    const inbox = new UnifiedInboxService({ registry, gatekeeper, crm });
    await inbox.syncAllPlatforms('ws-1');

    await expect(
      inbox.replyToMessage({
        workspaceId: 'ws-1',
        threadId: 'thr-scrub',
        actorOccupantId: 'bot-1',
        body: 'Email me at private.person@corp.com for secrets',
      }),
    ).rejects.toMatchObject({
      code: 'SECRET_OR_PII_DETECTED',
      statusCode: 400,
    });
    expect(gatekeeper.authorizeOrThrow).not.toHaveBeenCalled();

    const safeReply = await inbox.replyToMessage({
      workspaceId: 'ws-1',
      threadId: 'thr-scrub',
      actorOccupantId: 'bot-1',
      body: 'Here are the public benchmark docs!',
    });
    expect(safeReply.direction).toBe('OUTBOUND');
    expect(gatekeeper.authorizeOrThrow).toHaveBeenCalledOnce();
  });

  it('deduplicates_unified_inbox_replies_links_crm_leads_and_ingests_mail_replies', async () => {
    const registry = createDefaultSocialRegistry();
    const sandboxX = registry.get('x', 'SANDBOX');
    await sandboxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx' },
      {
        threadExternalId: 'thr-1',
        text: 'Interested in pricing for 25 bots!',
        authorHandle: '@founder_lee',
        externalMessageId: 'msg-x-99',
      },
    );

    const crm = { upsertLeadFromInbound: vi.fn().mockResolvedValue({ opportunityId: 'opp-1' }) };
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const inbox = new UnifiedInboxService({ registry, gatekeeper, crm });

    const firstSync = await inbox.syncAllPlatforms('ws-1');
    const secondSync = await inbox.syncAllPlatforms('ws-1');
    const otherTenantSync = await inbox.syncAllPlatforms('ws-2');
    expect(firstSync).toHaveLength(1);
    expect(firstSync[0]?.linkedOpportunityId).toBe('opp-1');
    expect(secondSync).toHaveLength(0); // idempotent dedup
    expect(otherTenantSync).toHaveLength(0); // drained from DEFAULT_SANDBOX_BUCKET, zero cross-tenant leak
    expect(crm.upsertLeadFromInbound).toHaveBeenCalledOnce();

    // Mail reply ingestion helper (compatible with MailTransportRegistry seam: threadId, inReplyTo, toEmail)
    await inbox.ingestMailReply({
      workspaceId: 'ws-1',
      provider: 'resend',
      externalMessageId: 'mail-msg-1',
      inReplyTo: 'email-thr-42',
      fromEmail: 'buyer@acme.example',
      toEmail: 'ops@botworld.test',
      subject: 'Re: Benchmark SOP',
      body: 'Let us schedule a demo.',
      receivedAtMs: 5_000,
    });
    await inbox.ingestMailReply({
      workspaceId: 'ws-1',
      provider: 'postmark',
      externalMessageId: 'mail-msg-2',
      threadId: 'pm-thr-99',
      fromEmail: 'cto@acme.example',
      toEmail: 'ops@botworld.test',
      subject: 'Re: Pricing',
      body: 'Send invoice details.',
      receivedAtMs: 6_000,
    });
    // Re-ingesting identical mail reply is idempotent
    await inbox.ingestMailReply({
      workspaceId: 'ws-1',
      provider: 'resend',
      externalMessageId: 'mail-msg-1',
      inReplyTo: 'email-thr-42',
      fromEmail: 'buyer@acme.example',
      toEmail: 'ops@botworld.test',
      subject: 'Re: Benchmark SOP',
      body: 'Let us schedule a demo.',
      receivedAtMs: 5_000,
    });
    expect(crm.upsertLeadFromInbound).toHaveBeenCalledTimes(3);
    const mailReplies = inbox.listMailReplies('ws-1');
    expect(mailReplies).toHaveLength(2);
    expect(mailReplies[0]?.threadExternalId).toBe('email-thr-42');
    expect(mailReplies[1]?.threadExternalId).toBe('pm-thr-99');

    // Mismatched auth.workspaceId on registerConnection must be rejected
    const calendar = new SocialCalendarService({ registry, gatekeeper });
    expect(() =>
      calendar.registerConnection('ws-1', 'x', {
        mode: 'SANDBOX',
        auth: { platform: 'x', accountId: 'acc', accessToken: 'tok', workspaceId: 'ws-other' },
      }),
    ).toThrow(/does not match workspace/);
    expect(() =>
      inbox.registerConnection('ws-1', {
        platform: 'x',
        accountId: 'acc',
        accessToken: 'tok',
        workspaceId: 'ws-other',
      }),
    ).toThrow(/does not match workspace/);
  });

  it('exposes_authenticated_social_routes_with_tenant_isolation', async () => {
    const signingSecret = 'test-signing-secret-for-social-32b';
    const registry = createDefaultSocialRegistry();
    const gatekeeper = { authorizeOrThrow: vi.fn().mockResolvedValue({ allowed: true }) };
    const calendar = new SocialCalendarService({ registry, gatekeeper });
    const inbox = new UnifiedInboxService({ registry, gatekeeper });

    const app = await buildWorldServer({
      mode: 'memory-test',
      approvalSigningSecret: signingSecret,
    });
    await registerSocialRoutes(app, {
      authConfig: {
        mode: 'memory-test',
        approvalSigningSecret: signingSecret,
      },
      calendarService: calendar,
      inboxService: inbox,
    });

    const anon = await app.inject({ method: 'GET', url: '/api/social/campaigns' });
    expect(anon.statusCode).toBe(401);

    const wsId = '11111111-1111-4111-8111-111111111111';
    const token = app.world.issueAgentSessionToken({
      occupantId: 'bot-social-1',
      workspaceId: wsId,
    });

    // Header workspace mismatch -> 403 WORKSPACE_MISMATCH
    const mismatch = await app.inject({
      method: 'GET',
      url: '/api/social/campaigns',
      headers: {
        authorization: `Bearer ${token}`,
        'x-workspace-id': '99999999-9999-4999-8999-999999999999',
      },
    });
    expect(mismatch.statusCode).toBe(403);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/social/campaigns',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        title: 'Social Route Test',
        baseText: 'Short announcement copy.',
        platformOverrides: { x: 'Short announcement on X.' },
        scheduledAtMs: 1_000,
        autoRepostPolicy: {
          enabled: true,
          minScore: 10,
          minAgeMs: 1_000,
          maxRepostsPerPost: 1,
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.variants).toHaveLength(1);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/social/campaigns',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().campaigns).toHaveLength(1);

    const publishRes = await app.inject({
      method: 'POST',
      url: '/api/social/campaigns/publish-due',
      headers: { authorization: `Bearer ${token}` },
      payload: { nowMs: 2_000 },
    });
    expect(publishRes.statusCode).toBe(200);
    expect(publishRes.json().receipts).toHaveLength(1);

    const metricsRes = await app.inject({
      method: 'POST',
      url: `/api/social/variants/${created.variants[0].id}/engagement`,
      headers: { authorization: `Bearer ${token}` },
      payload: { likes: 5, replies: 2, reposts: 1, clicks: 1, impressions: 100 },
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().engagementScore).toBe(17);

    const repostRes = await app.inject({
      method: 'POST',
      url: '/api/social/auto-repost/evaluate',
      headers: { authorization: `Bearer ${token}` },
      payload: { nowMs: 5_000, weather: 'CLEAR' },
    });
    expect(repostRes.statusCode).toBe(200);
    expect(repostRes.json().receipts).toHaveLength(1);

    // Seed inbound sandbox DM and sync/reply via /api/social/inbox/*
    await registry.get('x', 'SANDBOX').sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx', workspaceId: wsId },
      {
        threadExternalId: 'thr-route-1',
        text: 'Hello from route test',
        authorHandle: '@buyer',
        externalMessageId: 'msg-route-1',
      },
    );

    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/social/inbox/sync',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().ingested).toHaveLength(1);

    const replyRes = await app.inject({
      method: 'POST',
      url: '/api/social/inbox/thr-route-1/reply',
      headers: { authorization: `Bearer ${token}` },
      payload: { body: 'Thanks for reaching out!' },
    });
    expect(replyRes.statusCode).toBe(201);
    expect(replyRes.json().direction).toBe('OUTBOUND');

    const inboxGetRes = await app.inject({
      method: 'GET',
      url: '/api/social/inbox',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(inboxGetRes.statusCode).toBe(200);
    expect(inboxGetRes.json().messages).toHaveLength(2);

    await app.close();
  });
});
