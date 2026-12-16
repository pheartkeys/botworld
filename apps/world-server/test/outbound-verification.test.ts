import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalizeEmailAndDomain,
  DncRegistryService,
} from '../src/outbound/dnc-normalizer.js';
import {
  LeadDiscoveryService,
  UnsafeTargetUrlError,
} from '../src/outbound/discovery-service.js';
import { EmailVerificationService } from '../src/outbound/verification-service.js';

describe('Clean-Room Lead Discovery & NFKC/IDNA/DNS/MX Email Verification', () => {
  it('catches_unicode_fullwidth_and_idna_punycode_homoglyphs_against_dnc', () => {
    const dnc = new DncRegistryService();
    dnc.addSuppression({
      workspaceId: 'ws-1',
      emailOrDomain: 'example.com',
      reason: 'UNSUBSCRIBED',
    });
    dnc.addSuppression({
      workspaceId: 'ws-1',
      emailOrDomain: 'bücher.example',
      reason: 'DOMAIN_BLOCK',
    });

    const fullwidth = canonicalizeEmailAndDomain('CEO@ｅｘａｍｐｌｅ.com');
    expect(fullwidth.email).toBe('ceo@example.com');
    expect(dnc.isSuppressed('ws-1', 'CEO@ｅｘａｍｐｌｅ.com').suppressed).toBe(true);
    expect(dnc.isSuppressed('ws-1', 'team@xn--bcher-kva.example').suppressed).toBe(
      true,
    );
    // Zero-width obfuscation inside email domain also cannot evade DNC
    expect(
      dnc.isSuppressed('ws-1', 'lead@ex\u200bample.com').suppressed,
    ).toBe(true);
    // Cross-workspace isolation
    expect(dnc.isSuppressed('ws-2', 'ceo@example.com').suppressed).toBe(false);
  });

  it('discovers_leads_and_verifies_via_mx_disposable_and_byok_without_any_port_25_socket', async () => {
    const sourceCode = fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        '../src/outbound/verification-service.ts',
      ),
      'utf8',
    );
    expect(sourceCode).not.toMatch(/node:net|createConnection|:25\b/);

    const discovery = new LeadDiscoveryService({
      fetchHtml: vi
        .fn()
        .mockResolvedValue(
          '<script type="application/ld+json">{"@type":"Person","name":"Ada","email":"ada@acme-saas.io"}</script>',
        ),
    });
    const leads = await discovery.discoverForWorkspace({
      workspaceId: 'ws-1',
      targetDomains: ['acme-saas.io'],
      byokProviders: ['sandbox'],
    });
    expect(leads.some((l) => l.email === 'ada@acme-saas.io')).toBe(true);

    const dnc = new DncRegistryService();
    const verifier = new EmailVerificationService({
      dnc,
      resolveMx: vi.fn().mockImplementation(async (domain: string) =>
        domain === 'acme-saas.io'
          ? [{ exchange: 'mx1.acme-saas.io', priority: 10 }]
          : [],
      ),
    });

    const valid = await verifier.verifyEmail({
      workspaceId: 'ws-1',
      email: 'ada@acme-saas.io',
      byokVerifier: 'sandbox',
    });
    expect(valid.status).toBe('VALID');
    expect(valid.verified).toBe(true);

    const disposable = await verifier.verifyEmail({
      workspaceId: 'ws-1',
      email: 'bot@mailinator.com',
    });
    expect(disposable.status).toBe('DISPOSABLE');
    expect(disposable.verified).toBe(false);

    const noMx = await verifier.verifyEmail({
      workspaceId: 'ws-1',
      email: 'user@dead-domain.invalid',
    });
    expect(noMx.status).toBe('NO_MX');
    expect(noMx.verified).toBe(false);
  });

  it('blocks_ssrf_private_loopback_link_local_and_dns_rebinding_targets_before_fetch', async () => {
    const fetchHtml = vi.fn().mockResolvedValue('<html></html>');
    const discovery = new LeadDiscoveryService({
      fetchHtml,
      resolveDns: vi.fn().mockImplementation(async (hostname: string) => {
        if (hostname === 'rebind.evil.test') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      }),
    });

    for (const unsafe of [
      'http://127.0.0.1:8080',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://user:pass@acme-saas.io',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'localhost',
      'metadata.google.internal',
      '10.0.0.1',
      '192.168.1.10',
      'rebind.evil.test',
    ]) {
      await expect(
        discovery.discoverForWorkspace({
          workspaceId: 'ws-1',
          targetDomains: [unsafe],
          byokProviders: ['sandbox'],
        }),
      ).rejects.toBeInstanceOf(UnsafeTargetUrlError);
    }

    expect(fetchHtml).not.toHaveBeenCalled();

    // Also blocks HTTP redirect to private metadata IP
    const redirectFetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data' },
      }),
    );
    const redirectDiscovery = new LeadDiscoveryService({
      fetchImpl: redirectFetch,
      resolveDns: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
    });
    await expect(
      redirectDiscovery.discoverForWorkspace({
        workspaceId: 'ws-1',
        targetDomains: ['acme-saas.io'],
        byokProviders: ['exa'],
      }),
    ).rejects.toBeInstanceOf(UnsafeTargetUrlError);
  });

  it('supports_byok_apollo_hunter_exa_and_zerobounce_https_adapters', async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string | URL) => {
      const s = String(url);
      if (s.includes('api.hunter.io/v2/domain-search')) {
        return new Response(
          JSON.stringify({
            data: {
              emails: [
                {
                  value: 'grace@hopper.example',
                  first_name: 'Grace',
                  last_name: 'Hopper',
                  position: 'VP Eng',
                  confidence: 95,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (s.includes('api.zerobounce.net/v2/validate')) {
        return new Response(JSON.stringify({ status: 'valid' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const discovery = new LeadDiscoveryService({
      fetchImpl: mockFetch,
      resolveDns: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
    });

    const leads = await discovery.discoverForWorkspace({
      workspaceId: 'ws-1',
      targetDomains: ['hopper.example'],
      byokProviders: ['hunter'],
      apiKeys: { hunter: 'hunter-test-key' },
    });
    expect(leads.some((l) => l.email === 'grace@hopper.example')).toBe(true);

    const verifier = new EmailVerificationService({
      dnc: new DncRegistryService(),
      resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.hopper.example', priority: 10 }]),
      fetchImpl: mockFetch,
      apiKeys: { zerobounce: 'zb-test-key' },
    });
    const res = await verifier.verifyEmail({
      workspaceId: 'ws-1',
      email: 'grace@hopper.example',
      byokVerifier: 'zerobounce',
    });
    expect(res.status).toBe('VALID');
    expect(res.providerUsed).toBe('zerobounce');
  });
});
