/**
 * Six-platform Live HTTP/OAuth/ATProto-DPoP and deterministic Sandbox social adapters
 * (X, Bluesky, LinkedIn, Instagram, Threads, Discord).
 *
 * Provider architecture adapted from Mixpost (`SocialProviders/Twitter`, `SocialProviders/Meta`,
 * `SocialProvider`), MIT License — Copyright (c) 2022-present, Dima Botezatu, Inovector <ask@inovector.com>.
 */

import {
  PLATFORM_CHAR_LIMITS,
  type AdapterMode,
  type SocialEngagementMetrics,
  type SocialPlatform,
} from '@botworld/shared';
import {
  assertPlatformCharLimit,
  SocialConnectorError,
  validateSafeHttpsApiBaseUrl,
  type SocialAuthContext,
  type SocialConnectorAdapter,
  type SocialPublishPayload,
  type SocialPublishResult,
  type SocialRemoteMessage,
  type SocialReplyOrDmPayload,
} from './connector-base.js';
import { createDpopProof } from './dpop.js';

interface SandboxWorkspaceBucket {
  seq: number;
  posts: SocialPublishResult[];
  messages: SocialRemoteMessage[];
  metricsByPostId: Map<string, SocialEngagementMetrics>;
}

const DEFAULT_SANDBOX_BUCKET = '__unscoped_default__';

function createEmptyBucket(): SandboxWorkspaceBucket {
  return {
    seq: 0,
    posts: [],
    messages: [],
    metricsByPostId: new Map(),
  };
}

/**
 * Deterministic in-memory Sandbox social adapter isolated per workspace.
 * Unscoped `INBOUND` seed messages land in `DEFAULT_SANDBOX_BUCKET` and are
 * atomically drained into the first syncing workspace so tenants never share state.
 * `OUTBOUND` messages and `publish` calls never touch `DEFAULT_SANDBOX_BUCKET`.
 */
export class SandboxSocialAdapter implements SocialConnectorAdapter {
  readonly mode: AdapterMode = 'SANDBOX';
  readonly charLimit: number;
  private readonly buckets = new Map<string, SandboxWorkspaceBucket>();

  constructor(readonly platform: SocialPlatform) {
    this.charLimit = PLATFORM_CHAR_LIMITS[platform];
  }

  private getOrCreateBucket(workspaceKey: string): SandboxWorkspaceBucket {
    let bucket = this.buckets.get(workspaceKey);
    if (!bucket) {
      bucket = createEmptyBucket();
      this.buckets.set(workspaceKey, bucket);
    }
    return bucket;
  }

  private resolveIsolatedKey(
    auth: SocialAuthContext,
    payloadWorkspaceId?: string,
  ): string {
    return (
      auth.workspaceId?.trim() ||
      payloadWorkspaceId?.trim() ||
      `acct:${auth.accountId}`
    );
  }

  private resolveInboundSeedKey(
    auth: SocialAuthContext,
    payloadWorkspaceId?: string,
  ): string {
    return (
      auth.workspaceId?.trim() ||
      payloadWorkspaceId?.trim() ||
      DEFAULT_SANDBOX_BUCKET
    );
  }

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    const key = this.resolveIsolatedKey(auth, payload.workspaceId);
    const bucket = this.getOrCreateBucket(key);
    bucket.seq += 1;

    const publishedAtMs = payload.nowMs ?? Date.now();
    const externalPostId = `sbx:${this.platform}:${key}:${bucket.seq}`;
    const result: SocialPublishResult = {
      platform: this.platform,
      mode: 'SANDBOX',
      externalPostId,
      publishedAtMs,
    };
    bucket.posts.push(result);
    return result;
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    const direction = payload.direction ?? 'INBOUND';
    const key =
      direction === 'OUTBOUND'
        ? this.resolveIsolatedKey(auth, payload.workspaceId)
        : this.resolveInboundSeedKey(auth, payload.workspaceId);

    const bucket = this.getOrCreateBucket(key);
    bucket.seq += 1;

    const createdAtMs = payload.createdAtMs ?? Date.now();
    const externalMessageId =
      payload.externalMessageId?.trim() ||
      `sbx-msg:${this.platform}:${key}:${bucket.seq}`;

    const scopedWs = auth.workspaceId?.trim() || payload.workspaceId?.trim();
    const message: SocialRemoteMessage = {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId,
      direction,
      authorHandle: payload.authorHandle ?? `@${auth.accountId}`,
      body: payload.text,
      createdAtMs,
      ...(scopedWs ? { workspaceId: scopedWs } : {}),
    };

    const alreadyStored = bucket.messages.some(
      (m) => m.externalMessageId === message.externalMessageId,
    );
    if (!alreadyStored) {
      bucket.messages.push(message);
    }
    return message;
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    const wsKey = auth.workspaceId?.trim();
    const targetKey = wsKey || `acct:${auth.accountId}`;

    // Atomically claim & drain any unscoped seed messages into the first syncing workspace/account.
    const defaultBucket = this.buckets.get(DEFAULT_SANDBOX_BUCKET);
    if (defaultBucket && defaultBucket.messages.length > 0) {
      const claimed = defaultBucket.messages.splice(
        0,
        defaultBucket.messages.length,
      );
      const targetBucket = this.getOrCreateBucket(targetKey);
      for (const msg of claimed) {
        const stamped: SocialRemoteMessage = wsKey
          ? { ...msg, workspaceId: wsKey }
          : { ...msg };
        if (
          !targetBucket.messages.some(
            (m) => m.externalMessageId === stamped.externalMessageId,
          )
        ) {
          targetBucket.messages.push(stamped);
        }
      }
    }

    const scoped = this.buckets.get(targetKey)?.messages ?? [];
    return scoped
      .filter((msg) => sinceMs === undefined || msg.createdAtMs >= sinceMs)
      .map((msg) => ({ ...msg }));
  }

  async fetchMetrics(
    auth: SocialAuthContext,
    externalPostId: string,
  ): Promise<SocialEngagementMetrics> {
    const key = this.resolveIsolatedKey(auth);
    const stored = this.buckets.get(key)?.metricsByPostId.get(externalPostId);
    return (
      stored ?? {
        likes: 0,
        replies: 0,
        reposts: 0,
        clicks: 0,
        impressions: 0,
      }
    );
  }
}

async function readJsonSafe(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (!text) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function buildSafeHttpError(
  platform: SocialPlatform,
  status: number,
  detail?: string,
): SocialConnectorError {
  const suffix = detail ? ` (${detail})` : '';
  return new SocialConnectorError(
    'SOCIAL_PUBLISH_FAILED',
    status >= 400 && status < 600 ? status : 502,
    `${platform} API request failed with HTTP ${status}${suffix}`,
  );
}

async function resolveSafeBaseUrl(
  rawUrl: string | undefined,
  defaultUrl: string,
  fetchImpl: typeof fetch,
  requirePureOrigin: boolean,
): Promise<string> {
  const candidate = rawUrl ?? defaultUrl;
  return validateSafeHttpsApiBaseUrl(candidate, {
    requirePureOrigin,
    resolveDns: fetchImpl === globalThis.fetch,
  });
}

function assertAccessToken(auth: SocialAuthContext): void {
  if (!auth.accessToken || auth.accessToken.trim().length === 0) {
    throw new SocialConnectorError(
      'SOCIAL_AUTH_MISSING',
      401,
      `Missing accessToken for ${auth.platform} live adapter`,
    );
  }
}

/**
 * Live X (Twitter v2) OAuth 2.0 PKCE bearer connector (`POST /2/tweets`).
 */
export class XLiveAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'x';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.x;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.x.com',
      this.fetchImpl,
      false,
    );
    const url = `${base}/2/tweets`;
    const body: Record<string, unknown> = { text: payload.text };
    if (payload.replyToExternalPostId) {
      body.reply = { in_reply_to_tweet_id: payload.replyToExternalPostId };
    }
    if (payload.repostOfExternalPostId) {
      body.quote_tweet_id = payload.repostOfExternalPostId;
    }

    const res = await this.fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const json = await readJsonSafe(res);
    const data = json.data as Record<string, unknown> | undefined;
    const externalPostId = String(data?.id ?? json.id ?? '');
    if (!externalPostId) {
      throw buildSafeHttpError(this.platform, 502, 'missing tweet id');
    }

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId,
      publishedAtMs: payload.nowMs ?? Date.now(),
      rawResponse: json,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.x.com',
      this.fetchImpl,
      false,
    );
    const url = payload.isDm
      ? `${base}/2/dm_conversations/with/${encodeURIComponent(payload.threadExternalId)}/messages`
      : `${base}/2/tweets`;
    const body = payload.isDm
      ? { text: payload.text }
      : { text: payload.text, reply: { in_reply_to_tweet_id: payload.threadExternalId } };

    const res = await this.fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const json = await readJsonSafe(res);
    const data = json.data as Record<string, unknown> | undefined;
    const externalMessageId = String(
      data?.dm_event_id ?? data?.id ?? json.id ?? payload.externalMessageId ?? '',
    );

    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId: externalMessageId || `x-out-${Date.now()}`,
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? `@${auth.accountId}`,
      body: payload.text,
      createdAtMs: payload.createdAtMs ?? Date.now(),
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    assertAccessToken(auth);
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.x.com',
      this.fetchImpl,
      false,
    );
    const url = `${base}/2/users/${encodeURIComponent(auth.accountId)}/mentions`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const items = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
    return items
      .map((item) => {
        const createdAtMs = item.created_at ? Date.parse(String(item.created_at)) : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.conversation_id ?? item.id ?? ''),
          externalMessageId: String(item.id ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(item.author_id ?? '@x_user'),
          body: String(item.text ?? ''),
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}

/**
 * Live Bluesky ATProto connector using ES256 DPoP proofs (`DPoP <token>`, `DPoP` JWT,
 * and automatic single retry on `401 use_dpop_nonce` with fresh `DPoP-Nonce`).
 */
export class BlueskyAtprotoAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'bluesky';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.bluesky;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  private async resolveSafePdsOrigin(auth: SocialAuthContext): Promise<string> {
    if (auth.pdsUrl !== undefined) {
      return resolveSafeBaseUrl(
        auth.pdsUrl,
        'https://bsky.social',
        this.fetchImpl,
        true,
      );
    }
    return resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://bsky.social',
      this.fetchImpl,
      true,
    );
  }

  private async dpopFetch(
    auth: SocialAuthContext,
    method: 'GET' | 'POST',
    url: string,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    assertAccessToken(auth);
    if (!auth.dpopKeyPair) {
      throw new SocialConnectorError(
        'SOCIAL_AUTH_MISSING',
        401,
        'Bluesky ATProto DPoP requires dpopKeyPair in SocialAuthContext',
      );
    }

    const sendWithNonce = async (nonce?: string): Promise<Response> => {
      const proof = await createDpopProof({
        method,
        url,
        accessToken: auth.accessToken,
        nonce,
        keyPair: auth.dpopKeyPair!,
      });
      const headers: Record<string, string> = {
        Authorization: `DPoP ${auth.accessToken}`,
        DPoP: proof,
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      return this.fetchImpl(url, {
        method,
        redirect: 'error',
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    };

    const firstRes = await sendWithNonce();
    if (firstRes.status !== 401) {
      return firstRes;
    }

    const serverNonce = firstRes.headers.get('DPoP-Nonce')?.trim();
    const wwwAuth = firstRes.headers.get('WWW-Authenticate') ?? '';
    const errJson = await readJsonSafe(firstRes.clone());
    const needsNonce =
      errJson.error === 'use_dpop_nonce' || wwwAuth.includes('use_dpop_nonce');

    if (serverNonce && needsNonce) {
      return sendWithNonce(serverNonce);
    }

    return firstRes;
  }

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    const pds = await this.resolveSafePdsOrigin(auth);
    const url = `${pds}/xrpc/com.atproto.repo.createRecord`;

    const nowMs = payload.nowMs ?? Date.now();
    const res = await this.dpopFetch(auth, 'POST', url, {
      repo: auth.accountId,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: payload.text,
        createdAt: new Date(nowMs).toISOString(),
      },
    });

    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const json = await readJsonSafe(res);
    const externalPostId = String(json.uri ?? json.cid ?? '');
    if (!externalPostId) {
      throw buildSafeHttpError(this.platform, 502, 'missing ATProto record URI');
    }

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId,
      publishedAtMs: nowMs,
      rawResponse: json,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    const pds = await this.resolveSafePdsOrigin(auth);
    const nowMs = payload.createdAtMs ?? Date.now();
    const url = payload.isDm
      ? `${pds}/xrpc/chat.bsky.convo.sendMessage`
      : `${pds}/xrpc/com.atproto.repo.createRecord`;
    const body = payload.isDm
      ? { convoId: payload.threadExternalId, message: { text: payload.text } }
      : {
          repo: auth.accountId,
          collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post',
            text: payload.text,
            createdAt: new Date(nowMs).toISOString(),
            reply: {
              root: { uri: payload.threadExternalId, cid: payload.threadExternalId },
              parent: { uri: payload.threadExternalId, cid: payload.threadExternalId },
            },
          },
        };

    const res = await this.dpopFetch(auth, 'POST', url, body);
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const externalMessageId = String(
      json.id ?? json.uri ?? payload.externalMessageId ?? `bsky-out-${nowMs}`,
    );

    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId,
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? auth.accountId,
      body: payload.text,
      createdAtMs: nowMs,
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    const pds = await this.resolveSafePdsOrigin(auth);
    const url = `${pds}/xrpc/app.bsky.notification.listNotifications`;
    const res = await this.dpopFetch(auth, 'GET', url);
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const items = Array.isArray(json.notifications)
      ? (json.notifications as Array<Record<string, unknown>>)
      : [];

    return items
      .filter((item) => item.reason === 'reply' || item.reason === 'mention')
      .map((item) => {
        const author = item.author as Record<string, unknown> | undefined;
        const record = item.record as Record<string, unknown> | undefined;
        const indexedAt = item.indexedAt ? Date.parse(String(item.indexedAt)) : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.uri ?? ''),
          externalMessageId: String(item.cid ?? item.uri ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(author?.handle ?? author?.did ?? '@bsky.user'),
          body: String(record?.text ?? ''),
          createdAtMs: Number.isFinite(indexedAt) ? indexedAt : Date.now(),
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}

/**
 * Live LinkedIn OpenID / Pages REST Posts connector (`POST /rest/posts`).
 */
export class LinkedInLiveAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'linkedin';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.linkedin;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  private resolveAuthorUrn(auth: SocialAuthContext): string {
    if (auth.authorUrn) {
      return auth.authorUrn;
    }
    return auth.accountId.startsWith('urn:')
      ? auth.accountId
      : `urn:li:person:${auth.accountId}`;
  }

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.linkedin.com',
      this.fetchImpl,
      false,
    );
    const url = `${base}/rest/posts`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
        'Linkedin-Version': '202411',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify({
        author: this.resolveAuthorUrn(auth),
        commentary: payload.text,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
      }),
    });

    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const headerId = res.headers.get('x-restli-id')?.trim();
    const json = await readJsonSafe(res);
    const externalPostId = headerId || String(json.id ?? '');
    if (!externalPostId) {
      throw buildSafeHttpError(this.platform, 502, 'missing LinkedIn post URN');
    }

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId,
      publishedAtMs: payload.nowMs ?? Date.now(),
      rawResponse: json,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.linkedin.com',
      this.fetchImpl,
      false,
    );
    const url = `${base}/rest/socialActions/${encodeURIComponent(payload.threadExternalId)}/comments`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
        'Linkedin-Version': '202411',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify({
        actor: this.resolveAuthorUrn(auth),
        message: { text: payload.text },
      }),
    });

    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const nowMs = payload.createdAtMs ?? Date.now();
    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId: String(
        res.headers.get('x-restli-id') ?? json.id ?? payload.externalMessageId ?? `li-out-${nowMs}`,
      ),
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? this.resolveAuthorUrn(auth),
      body: payload.text,
      createdAtMs: nowMs,
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    assertAccessToken(auth);
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://api.linkedin.com',
      this.fetchImpl,
      false,
    );
    const url = `${base}/rest/socialActions/${encodeURIComponent(this.resolveAuthorUrn(auth))}/comments`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Linkedin-Version': '202411',
      },
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const items = Array.isArray(json.elements)
      ? (json.elements as Array<Record<string, unknown>>)
      : [];
    return items
      .map((item) => {
        const msg = item.message as Record<string, unknown> | undefined;
        const created = item.created as Record<string, unknown> | undefined;
        const createdAtMs =
          typeof created?.time === 'number' ? created.time : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.object ?? auth.accountId),
          externalMessageId: String(item.id ?? item.$URN ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(item.actor ?? 'linkedin-member'),
          body: String(msg?.text ?? ''),
          createdAtMs,
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}

/**
 * Live Instagram Graph 2-step container publish connector (`/{igUserId}/media` -> `/{igUserId}/media_publish`).
 */
export class InstagramLiveAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'instagram';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.instagram;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://graph.facebook.com/v21.0',
      this.fetchImpl,
      false,
    );
    const igUserId = encodeURIComponent(auth.igUserId ?? auth.accountId);
    const mediaBody: Record<string, unknown> = { caption: payload.text };
    if (payload.mediaUrls?.[0]) {
      mediaBody.image_url = payload.mediaUrls[0];
    }

    const createRes = await this.fetchImpl(`${base}/${igUserId}/media`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(mediaBody),
    });
    if (!createRes.ok) {
      throw buildSafeHttpError(this.platform, createRes.status);
    }

    const createJson = await readJsonSafe(createRes);
    const creationId = String(createJson.id ?? '');
    if (!creationId) {
      throw buildSafeHttpError(this.platform, 502, 'missing Instagram media creation id');
    }

    const publishRes = await this.fetchImpl(`${base}/${igUserId}/media_publish`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ creation_id: creationId }),
    });
    if (!publishRes.ok) {
      throw buildSafeHttpError(this.platform, publishRes.status);
    }

    const publishJson = await readJsonSafe(publishRes);
    const externalPostId = String(publishJson.id ?? '');
    if (!externalPostId) {
      throw buildSafeHttpError(this.platform, 502, 'missing Instagram published media id');
    }

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId,
      publishedAtMs: payload.nowMs ?? Date.now(),
      rawResponse: publishJson,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://graph.facebook.com/v21.0',
      this.fetchImpl,
      false,
    );
    const igUserId = encodeURIComponent(auth.igUserId ?? auth.accountId);
    const url = payload.isDm
      ? `${base}/${igUserId}/messages`
      : `${base}/${encodeURIComponent(payload.threadExternalId)}/replies`;
    const body = payload.isDm
      ? { recipient: { id: payload.threadExternalId }, message: { text: payload.text } }
      : { message: payload.text };

    const res = await this.fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const json = await readJsonSafe(res);
    const nowMs = payload.createdAtMs ?? Date.now();
    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId: String(json.id ?? payload.externalMessageId ?? `ig-out-${nowMs}`),
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? `@${auth.accountId}`,
      body: payload.text,
      createdAtMs: nowMs,
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    assertAccessToken(auth);
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://graph.facebook.com/v21.0',
      this.fetchImpl,
      false,
    );
    const igUserId = encodeURIComponent(auth.igUserId ?? auth.accountId);
    const res = await this.fetchImpl(`${base}/${igUserId}/comments`, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const items = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
    return items
      .map((item) => {
        const createdAtMs = item.timestamp ? Date.parse(String(item.timestamp)) : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.media_id ?? item.id ?? ''),
          externalMessageId: String(item.id ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(item.username ?? '@ig_user'),
          body: String(item.text ?? ''),
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}

/**
 * Live Threads Graph 2-step container publish connector (`/{threadsUserId}/threads` -> `/{threadsUserId}/threads_publish`).
 */
export class ThreadsLiveAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'threads';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.threads;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  private async createAndPublishThread(
    auth: SocialAuthContext,
    text: string,
    replyToId?: string,
  ): Promise<{ id: string; rawResponse: Record<string, unknown> }> {
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://graph.threads.net/v1.0',
      this.fetchImpl,
      false,
    );
    const threadsUserId = encodeURIComponent(auth.threadsUserId ?? auth.accountId);

    const createRes = await this.fetchImpl(`${base}/${threadsUserId}/threads`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        media_type: 'TEXT',
        text,
        ...(replyToId ? { reply_to_id: replyToId } : {}),
      }),
    });
    if (!createRes.ok) {
      throw buildSafeHttpError(this.platform, createRes.status);
    }

    const createJson = await readJsonSafe(createRes);
    const creationId = String(createJson.id ?? '');
    if (!creationId) {
      throw buildSafeHttpError(this.platform, 502, 'missing Threads creation id');
    }

    const publishRes = await this.fetchImpl(`${base}/${threadsUserId}/threads_publish`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ creation_id: creationId }),
    });
    if (!publishRes.ok) {
      throw buildSafeHttpError(this.platform, publishRes.status);
    }

    const publishJson = await readJsonSafe(publishRes);
    const id = String(publishJson.id ?? '');
    if (!id) {
      throw buildSafeHttpError(this.platform, 502, 'missing Threads published id');
    }

    return { id, rawResponse: publishJson };
  }

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const { id, rawResponse } = await this.createAndPublishThread(
      auth,
      payload.text,
      payload.replyToExternalPostId,
    );

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId: id,
      publishedAtMs: payload.nowMs ?? Date.now(),
      rawResponse,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const { id } = await this.createAndPublishThread(
      auth,
      payload.text,
      payload.threadExternalId,
    );
    const nowMs = payload.createdAtMs ?? Date.now();
    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId: id,
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? `@${auth.accountId}`,
      body: payload.text,
      createdAtMs: nowMs,
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    assertAccessToken(auth);
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://graph.threads.net/v1.0',
      this.fetchImpl,
      false,
    );
    const threadsUserId = encodeURIComponent(auth.threadsUserId ?? auth.accountId);
    const res = await this.fetchImpl(`${base}/${threadsUserId}/replies`, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const items = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : [];
    return items
      .map((item) => {
        const createdAtMs = item.timestamp ? Date.parse(String(item.timestamp)) : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.replied_to ?? item.id ?? ''),
          externalMessageId: String(item.id ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(item.username ?? '@threads_user'),
          body: String(item.text ?? ''),
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}

/**
 * Live Discord v10 REST channel message connector (`POST /api/v10/channels/{channelId}/messages`).
 */
export class DiscordLiveAdapter implements SocialConnectorAdapter {
  readonly platform: SocialPlatform = 'discord';
  readonly mode: AdapterMode = 'LIVE';
  readonly charLimit = PLATFORM_CHAR_LIMITS.discord;

  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  private authHeader(auth: SocialAuthContext): string {
    return `${auth.botTokenPrefix ?? 'Bot'} ${auth.accessToken}`;
  }

  async publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://discord.com',
      this.fetchImpl,
      false,
    );
    const channelId = encodeURIComponent(auth.channelId ?? auth.accountId);
    const body: Record<string, unknown> = { content: payload.text };
    if (payload.replyToExternalPostId) {
      body.message_reference = { message_id: payload.replyToExternalPostId };
    }

    const res = await this.fetchImpl(`${base}/api/v10/channels/${channelId}/messages`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: this.authHeader(auth),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }

    const json = await readJsonSafe(res);
    const externalPostId = String(json.id ?? '');
    if (!externalPostId) {
      throw buildSafeHttpError(this.platform, 502, 'missing Discord message id');
    }

    return {
      platform: this.platform,
      mode: this.mode,
      externalPostId,
      publishedAtMs: payload.nowMs ?? Date.now(),
      rawResponse: json,
    };
  }

  async sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage> {
    assertPlatformCharLimit(this.platform, payload.text);
    assertAccessToken(auth);

    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://discord.com',
      this.fetchImpl,
      false,
    );
    const channelId = encodeURIComponent(payload.threadExternalId);
    const res = await this.fetchImpl(`${base}/api/v10/channels/${channelId}/messages`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: this.authHeader(auth),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: payload.text }),
    });
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const json = await readJsonSafe(res);
    const nowMs = payload.createdAtMs ?? Date.now();
    return {
      platform: this.platform,
      threadExternalId: payload.threadExternalId,
      externalMessageId: String(json.id ?? payload.externalMessageId ?? `dc-out-${nowMs}`),
      direction: payload.direction ?? 'OUTBOUND',
      authorHandle: payload.authorHandle ?? auth.accountId,
      body: payload.text,
      createdAtMs: nowMs,
    };
  }

  async fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]> {
    assertAccessToken(auth);
    const base = await resolveSafeBaseUrl(
      auth.apiBaseUrl,
      'https://discord.com',
      this.fetchImpl,
      false,
    );
    const channelId = encodeURIComponent(auth.channelId ?? auth.accountId);
    const res = await this.fetchImpl(
      `${base}/api/v10/channels/${channelId}/messages?limit=50`,
      {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: this.authHeader(auth) },
      },
    );
    if (!res.ok) {
      throw buildSafeHttpError(this.platform, res.status);
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : [];
    } catch {
      parsed = [];
    }
    const items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
    return items
      .map((item) => {
        const author = item.author as Record<string, unknown> | undefined;
        const createdAtMs = item.timestamp ? Date.parse(String(item.timestamp)) : Date.now();
        return {
          platform: this.platform,
          threadExternalId: String(item.channel_id ?? auth.channelId ?? auth.accountId),
          externalMessageId: String(item.id ?? ''),
          direction: 'INBOUND' as const,
          authorHandle: String(author?.username ?? 'discord-user'),
          body: String(item.content ?? ''),
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
        };
      })
      .filter((m) => m.externalMessageId && (sinceMs === undefined || m.createdAtMs >= sinceMs));
  }
}
