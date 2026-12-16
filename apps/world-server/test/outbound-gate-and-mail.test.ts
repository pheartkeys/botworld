import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { DncRegistryService } from '../src/outbound/dnc-normalizer.js';
import { LeadDiscoveryService } from '../src/outbound/discovery-service.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';
import {
  OutboundGateValidator,
  countUniqueOutboundLinks,
  extractOutboundLinksFromHtml,
} from '../src/outbound/outbound-gate.js';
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

  it('enforces_triple_brace_merge_tags_multi_url_markdown_html_body_and_parity_unsubscribe_defaults', async () => {
    const dnc = new DncRegistryService();
    const gate = new OutboundGateValidator({ dnc });

    // Important 1: triple-brace merge tag & multi-URL markdown link counting
    expect(countUniqueOutboundLinks('[https://one.test](https://one.test)')).toBe(1);
    expect(countUniqueOutboundLinks('[https://one.test](https://two.test)')).toBe(2);
    expect(
      countUniqueOutboundLinks('[https://one.test https://two.test](https://three.test)'),
    ).toBe(3);

    const tripleBrace = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Quick question',
      body: 'Hi {{{first_name}}}, let us chat.\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
    });
    expect(tripleBrace.allowed).toBe(false);
    expect(tripleBrace.reasons).toEqual(['UNRESOLVED_MERGE_TAG']);

    const multiUrlMarkdown = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Quick question',
      body: 'Check [https://one.test https://two.test](https://three.test)\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
    });
    expect(multiUrlMarkdown.allowed).toBe(false);
    expect(multiUrlMarkdown.reasons).toEqual(['TOO_MANY_LINKS']);

    // Critical 2: htmlBody validation (words, links across body+htmlBody, merge tags, AI tells, unsubscribe)
    const badHtml = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Clean subject',
      body: 'Clean short text with https://one.test\nReply STOP to unsubscribe.',
      htmlBody:
        '<p>' +
        'word '.repeat(221) +
        '<a href="https://two.test">here</a> I&#8203;hope this email finds you well <a href="https://one.test?t={{tok}}">go</a></p>',
      verificationStatus: 'VALID',
    });
    expect(badHtml.allowed).toBe(false);
    expect(badHtml.reasons).toEqual(
      expect.arrayContaining([
        'BODY_TOO_LONG',
        'TOO_MANY_LINKS',
        'UNRESOLVED_MERGE_TAG',
        'SPAM_OR_AI_TELL_DETECTED',
        'MISSING_UNSUBSCRIBE',
      ]),
    );

    // Multipart email with same single URL and unsubscribe in both body and htmlBody is allowed
    const goodMultipart = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Clean subject',
      body: 'See https://acme.co/sop\nReply STOP to unsubscribe.',
      htmlBody:
        '<p>See <a href="https://acme.co/sop">our SOP</a></p><p>Reply STOP to unsubscribe.</p>',
      verificationStatus: 'VALID',
    });
    expect(goodMultipart.allowed).toBe(true);

    // Important 2: validateWithWorkerParity forwards has_unsubscribe_footer: true when body has unsubscribe
    const parityFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ allowed: true, reasons: [] }), { status: 200 }),
    );
    const parityGate = new OutboundGateValidator({
      dnc,
      intelMediaBaseUrl: 'http://intel-media.local',
      internalToken: 'tok',
      fetchImpl: parityFetch,
    });
    await parityGate.validateWithWorkerParity({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Clean subject',
      body: 'Quick note.\nReply STOP to unsubscribe.',
      verificationStatus: 'VALID',
    });
    expect(parityFetch).toHaveBeenCalledOnce();
    const sentPayload = JSON.parse(
      String((parityFetch.mock.calls[0]?.[1] as RequestInit).body),
    );
    expect(sentPayload.has_unsubscribe_footer).toBe(true);
  });

  it('blocks_sandbox_webhook_in_live_bare_domain_poisoning_permanent_bounces_and_send_unsub_bypass', async () => {
    const signingSecret = 'test-signing-secret-carbon-fixes-32b';
    const webhookSecret = 'whsec_carbon_fixes_123';
    const dnc = new DncRegistryService();
    const discovery = new LeadDiscoveryService({
      fetchHtml: vi.fn().mockResolvedValue(''),
      resolveDns: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
    });
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.acme-saas.io', priority: 10 }]),
    });
    const outboundGate = new OutboundGateValidator({ dnc });
    const mailRegistry = createDefaultMailRegistry({ dnc, webhookSecret });

    // Critical 1: handleWebhook enforces HMAC even for provider='sandbox'
    await expect(
      mailRegistry.handleWebhook({
        provider: 'sandbox',
        rawBody: JSON.stringify({
          type: 'email.bounced',
          workspaceId: 'ws-1',
          email: 'ada@acme-saas.io',
        }),
      }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_WEBHOOK_SIGNATURE' });

    // Critical 1 & Important 3: bare domain rejected with 400; Display Name <addr> & Permanent bounce accepted
    const bareDomainBody = JSON.stringify({
      type: 'email.bounced',
      workspaceId: 'ws-1',
      email: 'gmail.com',
      bounceType: 'hard',
    });
    await expect(
      mailRegistry.handleWebhook({
        provider: 'resend',
        rawBody: bareDomainBody,
        signatureHex: createHmac('sha256', webhookSecret).update(bareDomainBody).digest('hex'),
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_WEBHOOK_EMAIL' });
    expect(dnc.isSuppressed('ws-1', 'user@gmail.com').suppressed).toBe(false);

    const permanentDisplayBody = JSON.stringify({
      type: 'email.bounced',
      workspaceId: 'ws-1',
      email: 'Ada Lovelace <Ada@ＡＣＭＥ-ＰＥＲＭ.example>',
      bounceType: 'Permanent',
    });
    await mailRegistry.handleWebhook({
      provider: 'resend',
      rawBody: permanentDisplayBody,
      signatureHex: createHmac('sha256', webhookSecret)
        .update(permanentDisplayBody)
        .digest('hex'),
    });
    expect(dnc.isSuppressed('ws-1', 'ada@acme-perm.example').suppressed).toBe(true);

    // Live Fastify app blocks /webhooks/mail/sandbox (403) & rejects client hasUnsubscribeFooter: true bypass (422)
    const app = Fastify();
    await registerOutboundRoutes(app, {
      authConfig: { mode: 'live', approvalSigningSecret: signingSecret },
      dnc,
      discovery,
      verifier,
      outboundGate,
      mailRegistry,
    });

    const sandboxHookRes = await app.inject({
      method: 'POST',
      url: '/webhooks/mail/sandbox',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ type: 'email.bounced', email: 'x@acme-saas.io' }),
    });
    expect(sandboxHookRes.statusCode).toBe(403);
    expect(sandboxHookRes.json().code).toBe('SANDBOX_WEBHOOK_DISABLED_IN_LIVE');

    const badEmailHookRes = await app.inject({
      method: 'POST',
      url: '/webhooks/mail/resend',
      headers: {
        'content-type': 'application/json',
        'x-resend-signature': createHmac('sha256', webhookSecret)
          .update(bareDomainBody)
          .digest('hex'),
      },
      payload: bareDomainBody,
    });
    expect(badEmailHookRes.statusCode).toBe(400);
    expect(badEmailHookRes.json().code).toBe('INVALID_WEBHOOK_EMAIL');

    const wsId = '77777777-7777-4777-8777-777777777777';
    const token = issueHumanSessionToken(
      { occupantId: 'human-sec', workspaceId: wsId },
      signingSecret,
    );

    const bypassAttempt = await app.inject({
      method: 'POST',
      url: '/api/outbound/send',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        provider: 'resend',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Quick note',
        body: 'Please check out our proposal today.',
        hasUnsubscribeFooter: true,
        sandbox: true,
      },
    });
    expect(bypassAttempt.statusCode).toBe(422);
    expect(bypassAttempt.json().reasons).toContain('MISSING_UNSUBSCRIBE');

    const htmlLinkBypassAttempt = await app.inject({
      method: 'POST',
      url: '/api/outbound/send',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        provider: 'resend',
        from: 'ops@botworld.test',
        to: 'ada@acme-saas.io',
        subject: 'Quick note',
        body: 'See https://one.test\nReply STOP to unsubscribe.',
        htmlBody:
          '<p>See <a href="https://two.test">here</a></p><p>Reply STOP to unsubscribe.</p>',
        sandbox: true,
      },
    });
    expect(htmlLinkBypassAttempt.statusCode).toBe(422);
    expect(htmlLinkBypassAttempt.json().reasons).toContain('TOO_MANY_LINKS');

    await app.close();
  });

  it('handles_tricky_html_attributes_image_only_unsub_whitespace_workspaceId_and_linear_O_N_benchmarks', async () => {
    const dnc = new DncRegistryService();
    const gate = new OutboundGateValidator({ dnc });

    // Edge case 1: data-href ignored, title="->" does not close tag early, WHATWG &#10; stripped, and <a>U</a> deduped
    expect(
      extractOutboundLinksFromHtml(
        '<a data-href="cta" title="Learn more ->" href="https://two.&#10;test">go</a>',
      ),
    ).toEqual(['https://two.test']);

    expect(
      extractOutboundLinksFromHtml(
        '<a href="https://one.test">https://one.test</a>',
      ),
    ).toEqual(['https://one.test']);

    // Edge case 2: empty body OR image-only htmlBody without unsubscribe fails MISSING_UNSUBSCRIBE
    const emptyBodyWithHtmlUnsub = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Clean subject',
      body: '',
      htmlBody: '<p>Hi</p><p>Reply STOP to unsubscribe.</p>',
      verificationStatus: 'VALID',
    });
    expect(emptyBodyWithHtmlUnsub.allowed).toBe(false);
    expect(emptyBodyWithHtmlUnsub.reasons).toEqual(['MISSING_UNSUBSCRIBE']);

    const imageOnlyHtml = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Clean subject',
      body: 'Clean note.\nReply STOP to unsubscribe.',
      htmlBody: '<img src="https://cdn.example/banner.png">',
      verificationStatus: 'VALID',
    });
    expect(imageOnlyHtml.allowed).toBe(false);
    expect(imageOnlyHtml.reasons).toEqual(['MISSING_UNSUBSCRIBE']);

    // Edge case 3: Linear O(N) benchmarks (< 100ms) for adversarial HTML & merge-tag payloads
    const manyAnchors = `${'<a href="https://a.co">'.repeat(8000)}</a>`;
    extractOutboundLinksFromHtml('<a href="https://a.co">warmup</a>');
    const startHtmlMs = performance.now();
    const anchorLinks = extractOutboundLinksFromHtml(manyAnchors);
    const htmlElapsedMs = performance.now() - startHtmlMs;
    expect(anchorLinks).toHaveLength(8000);
    expect(htmlElapsedMs).toBeLessThan(100);

    const adversarialBraces = `${'{'.repeat(50_000)}\n}}`;
    const startMergeMs = performance.now();
    const mergeRes = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Perf test',
      body: `${adversarialBraces}\nReply STOP to unsubscribe.`,
      verificationStatus: 'VALID',
    });
    const mergeElapsedMs = performance.now() - startMergeMs;
    expect(mergeRes.allowed).toBe(true);
    expect(mergeElapsedMs).toBeLessThan(100);

    // Edge case 4: whitespace workspaceId falls back to 'default' cleanly without 500
    const webhookSecret = 'whsec_ws_trim_123';
    const mailRegistry = createDefaultMailRegistry({ dnc, webhookSecret });
    const wsWhitespacePayload = JSON.stringify({
      type: 'email.bounced',
      workspaceId: '   ',
      email: 'bounce@ｅｘａｍｐｌｅ.com',
      bounceType: 'hard',
    });
    const hookRes = await mailRegistry.handleWebhook({
      provider: 'resend',
      rawBody: wsWhitespacePayload,
      signatureHex: createHmac('sha256', webhookSecret)
        .update(wsWhitespacePayload)
        .digest('hex'),
    });
    expect(hookRes.suppressedEmail).toBe('bounce@example.com');
    expect(dnc.isSuppressed('default', 'bounce@example.com').suppressed).toBe(true);

    // UTF-16 length-expanding uppercase Unicode (U+0130 'İ') must preserve exact index alignment
    const unicodeBody = 'İyi günler https://one.test and https://two.test\nReply STOP to unsubscribe.';
    const unicodeHtml =
      '<p>İyi günler <a href="https://one.test">one</a> <a href="https://two.test">two</a></p><p>Reply STOP to unsubscribe.</p>';
    expect(extractOutboundLinksFromHtml(unicodeHtml)).toEqual([
      'https://one.test',
      'https://two.test',
    ]);
    const unicodeRes = gate.validate({
      workspaceId: 'ws-1',
      recipientEmail: 'ada@acme-saas.io',
      subject: 'Merhaba',
      body: unicodeBody,
      htmlBody: unicodeHtml,
      verificationStatus: 'VALID',
    });
    expect(unicodeRes.allowed).toBe(false);
    expect(unicodeRes.reasons).toEqual(['TOO_MANY_LINKS']);
  });
});
