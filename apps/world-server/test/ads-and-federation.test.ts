import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { validateA2uiEnvelope } from '@botworld/a2ui';
import { PaidAdsSandboxAdapter } from '../src/ads/paid-ads-sandbox.js';
import { registerAdsRoutes } from '../src/routes/ads.js';
import {
  issueAgentSessionToken,
  issueHumanSessionToken,
} from '../src/routes/approvals.js';

describe('Paid Ads Sandbox Slot (meta-ads-kit/proposal@1)', () => {
  it('flags_bleeders_and_winners_and_blocks_live_mutations_in_phase_1', async () => {
    const ads = new PaidAdsSandboxAdapter();
    const diag = ads.analyzeCampaigns([
      {
        adId: 'ad-1',
        spendCents: 12_000,
        ctr: 0.004,
        frequency: 4.1,
        cpaCents: 9_000,
        targetCpaCents: 4_000,
        peakCtr: 0.015,
      },
      {
        adId: 'ad-2',
        spendCents: 8_000,
        ctr: 0.024,
        frequency: 1.5,
        cpaCents: 2_500,
        targetCpaCents: 4_000,
        peakCtr: 0.025,
      },
    ]);
    expect(diag.bleeders).toEqual(['ad-1']);
    expect(diag.winners).toEqual(['ad-2']);
    expect(diag.fatigued).toEqual(['ad-1']);

    const proposal = ads.proposeAction({
      workspaceId: 'ws-1',
      accountId: 'act_123',
      action: 'pause',
      targetId: 'ad-1',
      dailyBudgetDeltaCents: 0,
      nowMs: 10_000,
    });
    expect(proposal.planHash).toHaveLength(12);
    expect(JSON.stringify(proposal.a2uiCard)).toContain('ApprovalGateCard');
    for (const envelope of proposal.a2uiCard) {
      expect(() => validateA2uiEnvelope(envelope)).not.toThrow();
    }

    // Phase 1 sandbox mode refuses live apply with 403
    await expect(
      ads.applyProposal({
        proposal,
        confirmPlanHash: proposal.planHash,
        actorKind: 'HUMAN_USER',
        approvalGrantId: 'grant-1',
        enableLiveMutations: false,
        nowMs: 20_000,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'PHASE_1_SANDBOX_ONLY' });

    // Sandbox preview simulation works cleanly
    const sim = await ads.simulateInSandbox(proposal);
    expect(sim.mode).toBe('SANDBOX');
  });

  it('enforces_human_session_expiry_and_plan_hash_guards_when_live_mutations_enabled', async () => {
    const ads = new PaidAdsSandboxAdapter();
    const proposal = ads.proposeAction({
      workspaceId: 'ws-1',
      accountId: 'act_123',
      action: 'create-ad',
      targetId: 'adset_99',
      dailyBudgetDeltaCents: 0,
      nowMs: 10_000,
    });
    expect(proposal.initialStatus).toBe('PAUSED');

    // Non-human agent rejected even if live mutations enabled
    await expect(
      ads.applyProposal({
        proposal,
        confirmPlanHash: proposal.planHash,
        actorKind: 'WORKSPACE_BOT',
        approvalGrantId: 'grant-1',
        enableLiveMutations: true,
        nowMs: 20_000,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'HUMAN_SESSION_REQUIRED' });

    // Expired proposal rejected with 409 PROPOSAL_EXPIRED
    await expect(
      ads.applyProposal({
        proposal,
        confirmPlanHash: proposal.planHash,
        actorKind: 'HUMAN_USER',
        approvalGrantId: 'grant-1',
        enableLiveMutations: true,
        nowMs: proposal.expiresAtMs + 1,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'PROPOSAL_EXPIRED' });

    // Mismatched confirmPlanHash rejected with 409 PLAN_HASH_MISMATCH
    await expect(
      ads.applyProposal({
        proposal,
        confirmPlanHash: '000000000000',
        actorKind: 'HUMAN_USER',
        approvalGrantId: 'grant-1',
        enableLiveMutations: true,
        nowMs: 20_000,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'PLAN_HASH_MISMATCH' });

    // Matching human + grant + unexpired + planHash succeeds
    const applied = await ads.applyProposal({
      proposal,
      confirmPlanHash: proposal.planHash,
      actorKind: 'HUMAN_USER',
      approvalGrantId: 'grant-human-1',
      enableLiveMutations: true,
      nowMs: 20_000,
    });
    expect(applied.mode).toBe('LIVE');
    expect(applied.status).toBe('APPLIED');
  });

  it('blocks_http_live_apply_bypass_attempts_in_phase_1_routes', async () => {
    const signingSecret = 'test-signing-secret-ads-routes-32bytes';
    const adsAdapter = new PaidAdsSandboxAdapter();
    const app = Fastify();
    await registerAdsRoutes(app, {
      authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
      adsAdapter,
      enableLiveMutations: false,
    });

    const wsId = '55555555-5555-4555-8555-555555555555';
    const humanToken = issueHumanSessionToken(
      { occupantId: 'human-ads', workspaceId: wsId },
      signingSecret,
    );
    const botToken = issueAgentSessionToken(
      { occupantId: 'bot-ads', workspaceId: wsId },
      signingSecret,
    );

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/ads/proposals',
      headers: { authorization: `Bearer ${botToken}` },
      payload: {
        accountId: 'act_123',
        action: 'pause',
        targetId: 'ad-1',
        dailyBudgetDeltaCents: 0,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const proposal = createRes.json().proposal;

    // Even if client sends enableLiveMutations: true in body, server Phase-1 guard refuses with 403
    const applyRes = await app.inject({
      method: 'POST',
      url: `/api/ads/proposals/${proposal.id}/apply`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {
        confirmPlanHash: proposal.planHash,
        approvalGrantId: 'grant-1',
        enableLiveMutations: true,
      },
    });
    expect(applyRes.statusCode).toBe(403);
    expect(applyRes.json().code).toBe('PHASE_1_SANDBOX_ONLY');

    const simRes = await app.inject({
      method: 'POST',
      url: `/api/ads/proposals/${proposal.id}/simulate`,
      headers: { authorization: `Bearer ${humanToken}` },
    });
    expect(simRes.statusCode).toBe(200);
    expect(simRes.json().receipt.mode).toBe('SANDBOX');

    // Cross-workspace tenant isolation -> 404
    const otherWsHuman = issueHumanSessionToken(
      {
        occupantId: 'human-other',
        workspaceId: '66666666-6666-4666-8666-666666666666',
      },
      signingSecret,
    );
    const crossTenant = await app.inject({
      method: 'POST',
      url: `/api/ads/proposals/${proposal.id}/simulate`,
      headers: { authorization: `Bearer ${otherWsHuman}` },
    });
    expect(crossTenant.statusCode).toBe(404);

    await app.close();
  });
});
