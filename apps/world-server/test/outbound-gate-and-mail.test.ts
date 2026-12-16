import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { LeadDiscoveryService } from '../src/outbound/discovery-service.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';
import { OutboundGateValidator } from '../src/outbound/outbound-gate.js';
import {
  MailTransportRegistry,
  createDefaultMailRegistry,
} from '../src/outbound/mail-transport.js';
import { registerOutboundRoutes } from '../src/routes/outbound.js';
import { issueHumanSessionToken } from '../src/routes/approvals.js';

describe('Deterministic Outbound Gate & Multi-Provider Mail Sync', () => {
  it('mirrors_all_8_deterministic_outbound_gate_rejections_and_allows_compliant_copy', () => {
    const dnc = new DncRegistryService();
    dnc.addSuppression({
      workspaceId: 'ws-1',
      emailOrDomain: 'blocked.example',
      reason: 'BOUNCE',
    });
    const gate = new OutboundGateValidator({ dnc });

    const rejected = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ceo@ｂｌｏｃｋｅｄ.example',
      subject: 's'.repeat(91),
      body:
        'word '.repeat(221) +
        '{{company}} https://one.test https://two.test let’s delve into synergy',
      verificationStatus: 'DISPOSABLE',
      hasUnsubscribeFooter: false,
    });
    expect(rejected.allowed).toBe(false);
    expect(rejected.reasons).toEqual(
      expect.arrayContaining([
        'SUBJECT_TOO_LONG',
        'BODY_TOO_LONG',
        'TOO_MANY_LINKS',
        'UNRESOLVED_MERGE_TAG',
        'SPAM_OR_AI_TELL_DETECTED',
        'DNC_MATCH',
        'UNVERIFIED_RECIPIENT',
        'MISSING_UNSUBSCRIBE',
      ]),
    );

    // Zero-width obfuscated AI-tell must also be caught; single markdown link [https://acme.co](https://acme.co) must NOT double-count
    const zeroWidthRejected = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Quick SOP note',
      body: 'I\u200bhope this email finds you well. See [https://acme.co/sop](https://acme.co/sop).\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
      hasUnsubscribeFooter: true,
    });
    expect(zeroWidthRejected.allowed).toBe(false);
    expect(zeroWidthRejected.reasons).toEqual(['SPAM_OR_AI_TELL_DETECTED']);

    const clean = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Quick question on your 24h onboarding SOP',
      body: 'Saw your team ships client onboarding in two days. Want our benchmark checklist? [SOP guide](https://acme.co/sop)\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
      hasUnsubscribeFooter: true,
    });
    expect(clean.allowed).toBe(true);
    expect(clean.reasons).toEqual([]);
  });

  it('verifies_resend_webhook_hmac_and_auto_adds_bounced_recipient_to_nfkc_dnc', async () => {
    const mailSource = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/outbound/mail-transport.ts'),
      'utf8',
    );
    expect(mailSource).not.toMatch(/node:net|createConnection|:25\b/);

    const dnc = new DncRegistryService();
    const inbox = { ingestMailReply: vi.fn().mockResolvedValue(undefined) };
    const registry: MailTransportRegistry = createDefaultMailRegistry({
      dnc,
      inbox,
      webhookSecret: 'whsec_test_secret_123',
    });

    const payload = JSON.stringify({
      type: 'email.bounced',
      workspaceId: 'ws-1',
      email: 'Lead@ＡＣＭＥ.example',
      bounceType: 'hard',
    });
    const sig = createHmac('sha256', 'whsec_test_secret_123')
      .update(payload)
      .digest('hex');

    await registry.handleWebhook({
      provider: 'resend',
      rawBody: payload,
      signatureHex: sig,
    });
    expect(dnc.isSuppressed('ws-1', 'lead@acme.example').suppressed).toBe(true);

    // Invalid HMAC must be rejected
    await expect(
      registry.handleWebhook({
        provider: 'resend',
        rawBody: payload,
        signatureHex: '0'.repeat(64),
      }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_WEBHOOK_SIGNATURE' });

    // Postmark spam complaint also suppresses via NFKC+IDNA
    const complaintPayload = JSON.stringify({
      RecordType: 'SpamComplaint',
      workspaceId: 'ws-1',
      Email: 'Founder@ＢÜＣＨＥＲ.example',
    });
    const complaintSig = createHmac('sha256', 'whsec_test_secret_123')
      .update(complaintPayload)
      .digest('hex');
    await registry.handleWebhook({
      provider: 'postmark',
      rawBody: complaintPayload,
      signatureHex: complaintSig,
    });
    expect(
      dnc.isSuppressed('ws-1', 'founder@xn--bcher-kva.example').suppressed,
    ).toBe(true);

    // Gmail OAuth, IMAP/SMTP (587/465), Resend, Postmark, and Sandbox transports are registered and dispatch cleanly in sandbox mode
    for (const provider of [
      'gmail_oauth',
      'imap_smtp',
      'resend',
      'postmark',
      'sandbox',
    ] as const) {
      const receipt = await registry.get(provider).send({
        workspaceId: 'ws-1',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Benchmark SOP checklist',
        body: 'Quick follow-up.\nReply STOP to unsubscribe.',
        sandbox: true,
      });
      expect(receipt.status).toBe('SENT');
    }

    // DNC-suppressed recipient is refused at registry.send
    await expect(
      registry.send('sandbox', {
        workspaceId: 'ws-1',
        from: 'ops@botworld.test',
        to: 'lead@acme.example',
        subject: 'Benchmark SOP checklist',
        body: 'Quick follow-up.\nReply STOP to unsubscribe.',
        sandbox: true,
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'DNC_MATCH' });

    // Live IMAP/SMTP adapter refuses non-587/465 port while accepting 587
    const smtpSeam = {
      sendMail: vi.fn().mockResolvedValue({ messageId: 'smtp-live-1' }),
    };
    const smtpRegistry = createDefaultMailRegistry({ dnc, smtpSeam });
    await expect(
      smtpRegistry.send('imap_smtp', {
        workspaceId: 'ws-1',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Benchmark SOP checklist',
        body: 'Quick follow-up.\nReply STOP to unsubscribe.',
        credentials: {
          smtpHost: 'smtp.example.com',
          smtpPort: 25,
          smtpUser: 'u',
          smtpPass: 'p',
        },
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_SMTP_PORT' });
    const liveSmtp = await smtpRegistry.send('imap_smtp', {
      workspaceId: 'ws-1',
      from: 'ops@botworld.test',
      to: 'ada@acme-saas.io',
      subject: 'Benchmark SOP checklist',
      body: 'Quick follow-up.\nReply STOP to unsubscribe.',
      credentials: {
        smtpHost: 'smtp.example.com',
        smtpPort: 587,
        smtpUser: 'u',
        smtpPass: 'p',
      },
    });
    expect(liveSmtp.mode).toBe('LIVE');
    expect(smtpSeam.sendMail).toHaveBeenCalledOnce();

    // Inbound reply webhook routes to UnifiedInboxService.ingestMailReply
    const replyPayload = JSON.stringify({
      type: 'email.replied',
      workspaceId: 'ws-1',
      messageId: 'msg-reply-1',
      from: 'ada@acme-saas.io',
      to: 'ops@botworld.test',
      subject: 'Re: Benchmark SOP checklist',
      body: 'Send me the checklist!',
    });
    const replySig = createHmac('sha256', 'whsec_test_secret_123')
      .update(replyPayload)
      .digest('hex');
    await registry.handleWebhook({
      provider: 'resend',
      rawBody: replyPayload,
      signatureHex: replySig,
    });
    expect(inbox.ingestMailReply).toHaveBeenCalledOnce();
  });

  it('exposes_authenticated_outbound_routes_and_verified_mail_webhook_endpoints', async () => {
    const signingSecret = 'test-signing-secret-outbound-routes-32b';
    const dnc = new DncRegistryService();
    const discovery = new LeadDiscoveryService({
      fetchHtml: vi
        .fn()
        .mockResolvedValue('<a href="mailto:ada@acme-saas.io">Ada</a>'),
      resolveDns: vi
        .fn()
        .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
    });
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi
        .fn()
        .mockResolvedValue([{ exchange: 'mx.acme-saas.io', priority: 10 }]),
    });
    const outboundGate = new OutboundGateValidator({ dnc });
    const mailRegistry = createDefaultMailRegistry({
      dnc,
      webhookSecret: 'whsec_route_secret_123',
    });

    const app = Fastify();
    await registerOutboundRoutes(app, {
      authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
      dnc,
      discovery,
      verifier,
      outboundGate,
      mailRegistry,
    });

    const wsId = '44444444-4444-4444-8444-444444444444';
    const token = issueHumanSessionToken(
      { occupantId: 'human-1', workspaceId: wsId },
      signingSecret,
    );

    const unauth = await app.inject({
      method: 'POST',
      url: '/api/outbound/validate',
      payload: {
        recipientEmail: 'ada@acme-saas.io',
        subject: 'Hi',
        body: 'Hello\nReply STOP to unsubscribe.',
      },
    });
    expect(unauth.statusCode).toBe(401);

    const sendRes = await app.inject({
      method: 'POST',
      url: '/api/outbound/send',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        provider: 'resend',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Quick SOP question',
        body: 'Short clean note.\nReply STOP to unsubscribe.',
        hasUnsubscribeFooter: true,
        sandbox: true,
      },
    });
    expect(sendRes.statusCode).toBe(200);
    expect(sendRes.json().receipt.status).toBe('SENT');

    const hookBody = JSON.stringify({
      type: 'email.complained',
      workspaceId: wsId,
      email: 'ada@ＡＣＭＥ-ＳＡＡＳ.io',
    });
    const hookSig = createHmac('sha256', 'whsec_route_secret_123')
      .update(hookBody)
      .digest('hex');

    const hookRes = await app.inject({
      method: 'POST',
      url: '/webhooks/mail/resend',
      headers: {
        'content-type': 'application/json',
        'x-resend-signature': hookSig,
      },
      payload: hookBody,
    });
    expect(hookRes.statusCode).toBe(200);
    expect(dnc.isSuppressed(wsId, 'ada@acme-saas.io').suppressed).toBe(true);

    await app.close();
  });
});
