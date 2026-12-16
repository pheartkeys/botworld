import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_CHAR_LIMITS, SOCIAL_PLATFORMS } from '@botworld/shared';
import { createDpopProof, generateDpopKeyPair } from '../src/social/dpop.js';
import {
  countGraphemes,
  SocialConnectorError,
  validateSafeHttpsApiBaseUrl,
} from '../src/social/connector-base.js';
import { createDefaultSocialRegistry } from '../src/social/registry.js';

function decodeJwtPart(token: string, index: number): Record<string, unknown> {
  const part = token.split('.')[index];
  if (!part) {
    throw new Error(`Missing JWT segment at index ${index}`);
  }
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('6-Platform Social Connectors & ATProto DPoP', () => {
  it('registers_both_live_and_sandbox_adapters_for_all_6_platforms', () => {
    const registry = createDefaultSocialRegistry();
    expect(SOCIAL_PLATFORMS).toEqual([
      'x',
      'bluesky',
      'linkedin',
      'instagram',
      'threads',
      'discord',
    ]);
    for (const p of SOCIAL_PLATFORMS) {
      const sandbox = registry.get(p, 'SANDBOX');
      const live = registry.get(p, 'LIVE');
      expect(sandbox.mode).toBe('SANDBOX');
      expect(live.mode).toBe('LIVE');
      expect(sandbox.charLimit).toBe(PLATFORM_CHAR_LIMITS[p]);
      expect(live.charLimit).toBe(PLATFORM_CHAR_LIMITS[p]);
    }
    expect(registry.listAll()).toHaveLength(12);
  });

  it('mints_valid_es256_dpop_proof_with_public_jwk_and_ath_without_private_key', async () => {
    const keyPair = await generateDpopKeyPair();
    const proof = await createDpopProof({
      method: 'post',
      url: 'https://bsky.social/xrpc/com.atproto.repo.createRecord?foo=bar#frag',
      accessToken: 'tok-secret-123',
      nonce: 'nonce-1',
      keyPair,
    });

    const header = decodeJwtPart(proof, 0);
    const payload = decodeJwtPart(proof, 1);

    expect(header.typ).toBe('dpop+jwt');
    expect(header.alg).toBe('ES256');
    const jwk = header.jwk as Record<string, unknown>;
    expect(jwk.kty).toBe('EC');
    expect(jwk.crv).toBe('P-256');
    expect(jwk.d).toBeUndefined();
    expect(payload.htm).toBe('POST');
    expect(payload.htu).toBe('https://bsky.social/xrpc/com.atproto.repo.createRecord');
    expect(payload.nonce).toBe('nonce-1');
    expect(payload.jti).toBeTypeOf('string');
    expect(payload.iat).toBeTypeOf('number');
    expect(payload.ath).toBeTypeOf('string');

    // Verify signature using WebCrypto publicKey
    const parts = proof.split('.');
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const sigBytes = Buffer.from(parts[2]!, 'base64url');
    const verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.publicKey,
      sigBytes,
      signingInput,
    );
    expect(verified).toBe(true);
  });

  it('retries_bluesky_publish_once_with_dpop_nonce_on_401_use_dpop_nonce', async () => {
    const calls: Array<{ dpopHeader: string; authHeader: string }> = [];
    const mockFetch = vi
      .fn()
      .mockImplementationOnce(async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        calls.push({ dpopHeader: String(headers.DPoP), authHeader: String(headers.Authorization) });
        return new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
          status: 401,
          headers: { 'DPoP-Nonce': 'nonce-bsky-42' },
        });
      })
      .mockImplementationOnce(async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        calls.push({ dpopHeader: String(headers.DPoP), authHeader: String(headers.Authorization) });
        return new Response(
          JSON.stringify({ uri: 'at://did:plc:bot/app.bsky.feed.post/3k1', cid: 'bafyreia' }),
          { status: 200 },
        );
      });

    const registry = createDefaultSocialRegistry({ fetchImpl: mockFetch });
    const bsky = registry.get('bluesky', 'LIVE');
    const keyPair = await generateDpopKeyPair();

    const result = await bsky.publish(
      {
        platform: 'bluesky',
        accountId: 'did:plc:bot',
        accessToken: 'tok-abc',
        dpopKeyPair: keyPair,
        pdsUrl: 'https://bsky.social',
      },
      { text: 'Shipping BotWorld DLV-901 live.' },
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.externalPostId).toBe('at://did:plc:bot/app.bsky.feed.post/3k1');
    expect(calls[0]?.authHeader).toBe('DPoP tok-abc');

    const firstPayload = decodeJwtPart(calls[0]!.dpopHeader, 1);
    const secondPayload = decodeJwtPart(calls[1]!.dpopHeader, 1);
    expect(firstPayload.nonce).toBeUndefined();
    expect(secondPayload.nonce).toBe('nonce-bsky-42');
    expect(secondPayload.htm).toBe('POST');
    expect(secondPayload.ath).toBeTypeOf('string');
  });

  it('publishes_across_x_linkedin_instagram_threads_and_discord_live_adapters_without_leaking_tokens', async () => {
    const seenRequests: Array<{ url: string; method: string }> = [];
    const mockFetch = vi.fn().mockImplementation(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      seenRequests.push({ url, method: init?.method ?? 'GET' });
      if (url.includes('/2/tweets')) {
        return new Response(JSON.stringify({ data: { id: 'tw-101' } }), { status: 201 });
      }
      if (url.includes('/rest/posts')) {
        return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:555' } });
      }
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'ig-creation-1' }), { status: 200 });
      }
      if (url.endsWith('/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig-post-9' }), { status: 200 });
      }
      if (url.endsWith('/threads')) {
        return new Response(JSON.stringify({ id: 'th-creation-1' }), { status: 200 });
      }
      if (url.endsWith('/threads_publish')) {
        return new Response(JSON.stringify({ id: 'th-post-8' }), { status: 200 });
      }
      if (url.includes('/channels/chan-7/messages')) {
        return new Response(JSON.stringify({ id: 'dc-msg-7' }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    });

    const registry = createDefaultSocialRegistry({ fetchImpl: mockFetch });

    const xRes = await registry.get('x', 'LIVE').publish(
      { platform: 'x', accountId: 'acc-x', accessToken: 'secret-x-tok' },
      { text: 'Hello X' },
    );
    expect(xRes.externalPostId).toBe('tw-101');

    const liRes = await registry.get('linkedin', 'LIVE').publish(
      { platform: 'linkedin', accountId: 'person-1', accessToken: 'secret-li-tok' },
      { text: 'Hello LinkedIn' },
    );
    expect(liRes.externalPostId).toBe('urn:li:share:555');

    const igRes = await registry.get('instagram', 'LIVE').publish(
      { platform: 'instagram', accountId: 'ig-1', igUserId: 'ig-1', accessToken: 'secret-ig-tok' },
      { text: 'Hello Instagram', mediaUrls: ['https://cdn.example/img.png'] },
    );
    expect(igRes.externalPostId).toBe('ig-post-9');

    const thRes = await registry.get('threads', 'LIVE').publish(
      { platform: 'threads', accountId: 'th-1', threadsUserId: 'th-1', accessToken: 'secret-th-tok' },
      { text: 'Hello Threads' },
    );
    expect(thRes.externalPostId).toBe('th-post-8');

    const dcRes = await registry.get('discord', 'LIVE').publish(
      { platform: 'discord', accountId: 'chan-7', channelId: 'chan-7', accessToken: 'secret-dc-tok' },
      { text: 'Hello Discord' },
    );
    expect(dcRes.externalPostId).toBe('dc-msg-7');

    // Error handling must never leak the access token
    const failingFetch = vi.fn().mockResolvedValue(
      new Response('unauthorized bad token', { status: 403 }),
    );
    const failRegistry = createDefaultSocialRegistry({ fetchImpl: failingFetch });
    await expect(
      failRegistry.get('x', 'LIVE').publish(
        { platform: 'x', accountId: 'acc-x', accessToken: 'super-secret-bearer-token-999' },
        { text: 'Fail check' },
      ),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof SocialConnectorError &&
        !err.message.includes('super-secret-bearer-token-999')
      );
    });
  });

  it('isolates_sandbox_storage_by_workspace_and_counts_bluesky_graphemes', async () => {
    const registry = createDefaultSocialRegistry();
    const sbxBsky = registry.get('bluesky', 'SANDBOX');

    // 300 family emoji graphemes (UTF-16 length is far above 300, grapheme count is exactly 300)
    const family300 = '👨‍👩‍👧‍👦'.repeat(300);
    expect(countGraphemes(family300)).toBe(300);
    const ok = await sbxBsky.publish(
      { platform: 'bluesky', accountId: 'did:plc:sbx', accessToken: 'sbx', workspaceId: 'ws-alpha' },
      { text: family300 },
    );
    expect(ok.externalPostId).toContain('bluesky');

    await expect(
      sbxBsky.publish(
        { platform: 'bluesky', accountId: 'did:plc:sbx', accessToken: 'sbx', workspaceId: 'ws-alpha' },
        { text: `${family300}!` },
      ),
    ).rejects.toThrow(/CHAR_LIMIT_EXCEEDED/);

    const sbxX = registry.get('x', 'SANDBOX');
    await sbxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-a', accessToken: 'sbx', workspaceId: 'ws-alpha' },
      {
        threadExternalId: 'thr-a',
        text: 'Alpha workspace inbound DM',
        authorHandle: '@alpha_user',
        externalMessageId: 'msg-alpha-1',
      },
    );

    const alphaMsgs = await sbxX.fetchInboxMessages({
      platform: 'x',
      accountId: 'acc-a',
      accessToken: 'sbx',
      workspaceId: 'ws-alpha',
    });
    const betaMsgs = await sbxX.fetchInboxMessages({
      platform: 'x',
      accountId: 'acc-b',
      accessToken: 'sbx',
      workspaceId: 'ws-beta',
    });

    expect(alphaMsgs).toHaveLength(1);
    expect(betaMsgs).toHaveLength(0);
  });

  it('stops_bluesky_dpop_retry_after_single_401_without_looping_or_leaking_token', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => {
      return new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
        status: 401,
        headers: { 'DPoP-Nonce': 'nonce-always-401' },
      });
    });

    const registry = createDefaultSocialRegistry({ fetchImpl: mockFetch });
    const bsky = registry.get('bluesky', 'LIVE');
    const keyPair = await generateDpopKeyPair();

    await expect(
      bsky.publish(
        {
          platform: 'bluesky',
          accountId: 'did:plc:bot',
          accessToken: 'bsky-private-token-xyz',
          dpopKeyPair: keyPair,
          pdsUrl: 'https://bsky.social',
        },
        { text: 'Retry cap check.' },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SocialConnectorError &&
        err.statusCode === 401 &&
        !err.message.includes('bsky-private-token-xyz'),
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('blocks_unsafe_ssrf_http_userinfo_path_traversal_and_non_public_dns_urls_and_sets_redirect_error', async () => {
    const unsafeUrls = [
      'http://bsky.social',
      'https://user:pass@bsky.social',
      'https://bsky.social?q=1',
      'https://bsky.social#frag',
      'https://localhost',
      'https://localhost.',
      'https://intranet',
      'https://printer.local',
      'https://svc.internal',
      'https://metadata.google.internal',
      'https://127.0.0.1',
      'https://10.0.0.1',
      'https://100.64.0.1',
      'https://169.254.169.254',
      'https://172.16.0.1',
      'https://192.168.1.1',
      'https://224.0.0.1',
      'https://[::1]',
      'https://[::ffff:127.0.0.1]',
      'https://[::127.0.0.1]',
      'https://[64:ff9b::127.0.0.1]',
      'https://[fc00::1]',
      'https://[fe80::1]',
      'https://api.x.com/v2/../admin',
      'https://api.x.com/%2e%2e/admin',
    ];

    for (const badUrl of unsafeUrls) {
      await expect(validateSafeHttpsApiBaseUrl(badUrl)).rejects.toMatchObject({
        code: 'UNSAFE_URL',
        statusCode: 400,
      });
    }

    // Pure origin enforcement for pdsUrl
    await expect(
      validateSafeHttpsApiBaseUrl('https://bsky.social/xrpc', {
        requirePureOrigin: true,
      }),
    ).rejects.toMatchObject({ code: 'UNSAFE_URL' });
    await expect(
      validateSafeHttpsApiBaseUrl('https://bsky.social', {
        requirePureOrigin: true,
      }),
    ).resolves.toBe('https://bsky.social');

    // DNS rebinding guard when resolveDns: true
    await expect(
      validateSafeHttpsApiBaseUrl('https://rebind.example.com', {
        resolveDns: true,
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toMatchObject({ code: 'UNSAFE_URL' });

    await expect(
      validateSafeHttpsApiBaseUrl('https://public.example.com', {
        resolveDns: true,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).resolves.toBe('https://public.example.com');

    // DPoP normalizeHtu rejects userinfo credentials
    const keyPair = await generateDpopKeyPair();
    await expect(
      createDpopProof({
        method: 'POST',
        url: 'https://user:secret@bsky.social/xrpc/com.atproto.repo.createRecord',
        keyPair,
      }),
    ).rejects.toThrow(/userinfo/i);

    // Live adapters enforce pdsUrl / apiBaseUrl validation and pass redirect: 'error'
    const capturedInits: Array<RequestInit | undefined> = [];
    const mockFetch = vi.fn().mockImplementation(async (_url, init) => {
      capturedInits.push(init);
      return new Response(JSON.stringify({ data: { id: 'tw-safe-1' } }), { status: 201 });
    });

    const registry = createDefaultSocialRegistry({ fetchImpl: mockFetch });
    await registry.get('x', 'LIVE').publish(
      { platform: 'x', accountId: 'acc-x', accessToken: 'tok-x' },
      { text: 'Redirect policy check' },
    );
    expect(capturedInits[0]?.redirect).toBe('error');

    await expect(
      registry.get('bluesky', 'LIVE').publish(
        {
          platform: 'bluesky',
          accountId: 'did:plc:bot',
          accessToken: 'tok-bsky',
          dpopKeyPair: keyPair,
          pdsUrl: 'https://bsky.social/evil-path',
        },
        { text: 'Should fail pure origin' },
      ),
    ).rejects.toMatchObject({ code: 'UNSAFE_URL' });

    await expect(
      registry.get('x', 'LIVE').publish(
        {
          platform: 'x',
          accountId: 'acc-x',
          accessToken: 'tok-x',
          apiBaseUrl: 'https://[::ffff:127.0.0.1]',
        },
        { text: 'Should block IPv4-mapped loopback' },
      ),
    ).rejects.toMatchObject({ code: 'UNSAFE_URL' });

    // Default globalThis.fetch registry runs DNS check and rejects localhost. before any HTTP call
    const defaultRegistry = createDefaultSocialRegistry();
    await expect(
      defaultRegistry.get('x', 'LIVE').publish(
        {
          platform: 'x',
          accountId: 'acc-x',
          accessToken: 'tok-x',
          apiBaseUrl: 'https://localhost.',
        },
        { text: 'Should fail SSRF' },
      ),
    ).rejects.toMatchObject({ code: 'UNSAFE_URL' });
  });

  it('drains_unscoped_sandbox_seed_into_first_workspace_and_isolates_outbound_from_shared_bucket', async () => {
    const registry = createDefaultSocialRegistry();
    const sbxX = registry.get('x', 'SANDBOX');

    // Outbound message without workspaceId goes to acct:acc-1, never DEFAULT_SANDBOX_BUCKET
    await sbxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx' },
      {
        threadExternalId: 'thr-out',
        text: 'Outbound reply',
        direction: 'OUTBOUND',
        externalMessageId: 'msg-out-1',
      },
    );

    // Unscoped inbound seed goes into DEFAULT_SANDBOX_BUCKET
    await sbxX.sendReplyOrDm(
      { platform: 'x', accountId: 'acc-1', accessToken: 'sbx' },
      {
        threadExternalId: 'thr-in',
        text: 'Unscoped inbound seed',
        direction: 'INBOUND',
        externalMessageId: 'msg-in-seed-1',
      },
    );

    // First workspace claims and drains the inbound seed (does not see outbound msg-out-1)
    const ws1Msgs = await sbxX.fetchInboxMessages({
      platform: 'x',
      accountId: 'sandbox-x',
      accessToken: 'sbx',
      workspaceId: 'ws-first',
    });
    expect(ws1Msgs).toHaveLength(1);
    expect(ws1Msgs[0]?.externalMessageId).toBe('msg-in-seed-1');
    expect(ws1Msgs[0]?.workspaceId).toBe('ws-first');

    // Second workspace receives zero messages (no cross-tenant leak)
    const ws2Msgs = await sbxX.fetchInboxMessages({
      platform: 'x',
      accountId: 'sandbox-x',
      accessToken: 'sbx',
      workspaceId: 'ws-second',
    });
    expect(ws2Msgs).toHaveLength(0);
  });
});
