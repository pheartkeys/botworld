/**
 * Unified social provider connector contract, character limit enforcement,
 * and shared safety-scrub / gatekeeper authorization helpers.
 *
 * Provider contract structure adapted from Mixpost (`SocialProvider`),
 * MIT License — Copyright (c) 2022-present, Dima Botezatu, Inovector <ask@inovector.com>.
 */

import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import {
  PLATFORM_CHAR_LIMITS,
  type AdapterMode,
  type SocialEngagementMetrics,
  type SocialPlatform,
} from '@botworld/shared';
import type { DbClient } from '@botworld/db';
import type { UtilityGridService } from '../civic/utility-grid.js';

const DEFAULT_SAFETY_SCRUB_QUOTA = 10_000;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

export type SocialConnectorErrorCode =
  | 'CHAR_LIMIT_EXCEEDED'
  | 'SECRET_OR_PII_DETECTED'
  | 'SOCIAL_PUBLISH_FAILED'
  | 'SOCIAL_AUTH_MISSING'
  | 'ADAPTER_NOT_FOUND'
  | 'CAMPAIGN_NOT_FOUND'
  | 'VARIANT_NOT_FOUND'
  | 'THREAD_NOT_FOUND';

export class SocialConnectorError extends Error {
  override readonly name = 'SocialConnectorError';

  constructor(
    public readonly code: SocialConnectorErrorCode,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SocialAuthContext {
  platform: SocialPlatform;
  accountId: string;
  accessToken: string;
  workspaceId?: string;
  dpopKeyPair?: CryptoKeyPair;
  pdsUrl?: string;
  apiBaseUrl?: string;
  authorUrn?: string;
  igUserId?: string;
  threadsUserId?: string;
  channelId?: string;
  botTokenPrefix?: 'Bot' | 'Bearer';
}

export interface SocialPublishPayload {
  text: string;
  mediaUrls?: string[];
  replyToExternalPostId?: string;
  repostOfExternalPostId?: string;
  workspaceId?: string;
  nowMs?: number;
}

export interface SocialPublishResult {
  platform: SocialPlatform;
  mode: AdapterMode;
  externalPostId: string;
  externalUrl?: string;
  publishedAtMs: number;
  rawResponse?: unknown;
}

export interface SocialReplyOrDmPayload {
  threadExternalId: string;
  text: string;
  authorHandle?: string;
  externalMessageId?: string;
  direction?: 'INBOUND' | 'OUTBOUND';
  isDm?: boolean;
  createdAtMs?: number;
  workspaceId?: string;
}

export interface SocialRemoteMessage {
  platform: SocialPlatform;
  threadExternalId: string;
  externalMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  authorHandle: string;
  body: string;
  createdAtMs: number;
  workspaceId?: string;
}

export interface SocialConnectorAdapter {
  readonly platform: SocialPlatform;
  readonly mode: AdapterMode;
  readonly charLimit: number;
  publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult>;
  sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage>;
  fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]>;
  fetchMetrics?(
    auth: SocialAuthContext,
    externalPostId: string,
  ): Promise<SocialEngagementMetrics>;
}

export interface GatekeeperAuthorizeInput {
  workspaceId: string;
  actorOccupantId: string;
  actionKey: string;
  summary: string;
  nowMs: number;
  deliverableCode?: string;
  spendCredits?: number;
  approvalGrantId?: string;
}

export interface GatekeeperLike {
  authorizeOrThrow:
    | ((input: GatekeeperAuthorizeInput) => Promise<unknown>)
    | ((tx: DbClient, input: GatekeeperAuthorizeInput) => Promise<unknown>);
}

/**
 * Counts Unicode grapheme clusters using `Intl.Segmenter` (used for Bluesky ATProto 300-grapheme budgets).
 */
export function countGraphemes(text: string): number {
  let count = 0;
  for (const _segment of GRAPHEME_SEGMENTER.segment(text)) {
    count += 1;
  }
  return count;
}

/**
 * Computes effective character count for a platform (graphemes for Bluesky, UTF-16 length otherwise).
 */
export function measurePlatformTextLength(
  platform: SocialPlatform,
  text: string,
): number {
  return platform === 'bluesky' ? countGraphemes(text) : text.length;
}

/**
 * Enforces non-empty text within `PLATFORM_CHAR_LIMITS[platform]`, throwing `CHAR_LIMIT_EXCEEDED` on overflow.
 */
export function assertPlatformCharLimit(
  platform: SocialPlatform,
  text: string,
): void {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new SocialConnectorError(
      'CHAR_LIMIT_EXCEEDED',
      400,
      `CHAR_LIMIT_EXCEEDED: ${platform} post text must be non-empty`,
    );
  }
  const limit = PLATFORM_CHAR_LIMITS[platform];
  const measured = measurePlatformTextLength(platform, text);
  if (measured > limit) {
    throw new SocialConnectorError(
      'CHAR_LIMIT_EXCEEDED',
      400,
      `CHAR_LIMIT_EXCEEDED: ${platform} allows at most ${limit} characters, received ${measured}`,
    );
  }
}

/**
 * Scans outbound social text for secrets/PII before publishing or replying, metering blocked writes.
 */
export function assertPublicWriteSafe(
  text: string,
  workspaceId: string,
  utilityGrid?: UtilityGridService,
): void {
  const scan = scanPublicWriteForSecretsOrPii(text);
  if (!scan.safe) {
    if (utilityGrid && workspaceId.trim().length > 0) {
      utilityGrid.recordDraw({
        workspaceId,
        grid: 'SAFETY_SCRUB_PLANT',
        units: 1,
        quotaCap: DEFAULT_SAFETY_SCRUB_QUOTA,
      });
    }
    throw new SocialConnectorError(
      'SECRET_OR_PII_DETECTED',
      400,
      `SECRET_OR_PII_DETECTED: public social write blocked (${scan.reasons.join(', ')})`,
    );
  }
}

/**
 * Invokes either a 1-arg test/service gatekeeper or a 2-arg `(tx, input)` DB-backed `GatekeeperService`.
 */
export async function authorizeWithGatekeeper(
  gatekeeper: GatekeeperLike,
  input: GatekeeperAuthorizeInput,
  tx?: DbClient,
): Promise<unknown> {
  if (tx !== undefined && gatekeeper.authorizeOrThrow.length !== 1) {
    return (
      gatekeeper.authorizeOrThrow as (
        client: DbClient,
        arg: GatekeeperAuthorizeInput,
      ) => Promise<unknown>
    )(tx, input);
  }
  return (
    gatekeeper.authorizeOrThrow as (
      arg: GatekeeperAuthorizeInput,
    ) => Promise<unknown>
  )(input);
}
