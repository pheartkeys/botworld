import crypto from 'node:crypto';
import type { DbClient } from '@botworld/db';
import {
  AutoRepostPolicySchema,
  SOCIAL_PLATFORMS,
  SocialEngagementMetricsSchema,
  SocialPlatformSchema,
  type AdapterMode,
  type AutoRepostPolicy,
  type ScheduledSocialCampaign,
  type SocialEngagementMetrics,
  type SocialPlatform,
  type SocialPostVariant,
  type SocialPublishReceipt,
  type TelemetryWeather,
} from '@botworld/shared';
import type { UtilityGridService } from '../civic/utility-grid.js';
import {
  assertPlatformCharLimit,
  assertPublicWriteSafe,
  authorizeWithGatekeeper,
  SocialConnectorError,
  type GatekeeperLike,
  type SocialAuthContext,
} from './connector-base.js';
import type { SocialConnectorRegistry } from './registry.js';

export interface SocialWorkspaceConnection {
  mode: AdapterMode;
  auth: SocialAuthContext;
}

export interface SocialCalendarServiceDeps {
  registry: SocialConnectorRegistry;
  gatekeeper: GatekeeperLike;
  utilityGrid?: UtilityGridService;
  nowMs?: () => number;
  tx?: DbClient;
  connectionResolver?: (
    workspaceId: string,
    platform: SocialPlatform,
  ) => SocialWorkspaceConnection | undefined;
}

export interface CreateCampaignWithVariantsInput {
  workspaceId: string;
  title: string;
  baseText: string;
  platforms?: SocialPlatform[];
  platformOverrides?: Partial<Record<SocialPlatform, string>>;
  scheduledAtMs: number;
  autoRepostPolicy?: AutoRepostPolicy;
  actorOccupantId?: string;
  deliverableCode?: string;
}

export interface PublishDuePostsOptions {
  workspaceId?: string;
  tx?: DbClient;
  approvalGrantId?: string;
  actorOccupantId?: string;
}

export interface EvaluateAutoRepostsInput {
  nowMs: number;
  weather: TelemetryWeather;
  workspaceId?: string;
  tx?: DbClient;
  approvalGrantId?: string;
}

interface InternalCampaignState {
  campaign: ScheduledSocialCampaign;
  actorOccupantId: string;
  deliverableCode?: string;
}

interface InternalVariantEntry {
  state: InternalCampaignState;
  variant: SocialPostVariant;
  lastRepostAtMs?: number;
}

/**
 * Manages scheduled omnichannel social campaigns, per-platform post forks with strict
 * character budget validation, deterministic engagement scoring, and weather-aware auto-repost.
 */
export class SocialCalendarService {
  private readonly nowMs: () => number;
  private readonly campaigns = new Map<string, InternalCampaignState>();
  private readonly variants = new Map<string, InternalVariantEntry>();
  private readonly connections = new Map<string, SocialWorkspaceConnection>();

  constructor(private readonly deps: SocialCalendarServiceDeps) {
    this.nowMs = deps.nowMs ?? Date.now;
  }

  /**
   * Registers explicit Live or Sandbox credentials for a workspace/platform pair.
   */
  registerConnection(
    workspaceId: string,
    platform: SocialPlatform,
    connection: SocialWorkspaceConnection,
  ): void {
    const cleanWs = workspaceId.trim();
    if (!cleanWs) {
      throw new Error('workspaceId must be non-empty');
    }
    if (connection.auth.workspaceId && connection.auth.workspaceId !== cleanWs) {
      throw new SocialConnectorError(
        'SOCIAL_AUTH_MISSING',
        403,
        `Social connection auth.workspaceId "${connection.auth.workspaceId}" does not match workspace "${cleanWs}"`,
      );
    }
    this.connections.set(`${cleanWs}::${platform}`, {
      mode: connection.mode,
      auth: { ...connection.auth, workspaceId: cleanWs },
    });
  }

  private resolveConnection(
    workspaceId: string,
    platform: SocialPlatform,
  ): SocialWorkspaceConnection {
    const cleanWs = workspaceId.trim();
    const forceSandbox = process.env.BOTWORLD_SANDBOX_MODE === 'true';
    const configured =
      this.connections.get(`${cleanWs}::${platform}`) ??
      this.deps.connectionResolver?.(cleanWs, platform);

    if (configured) {
      if (configured.auth.workspaceId && configured.auth.workspaceId !== cleanWs) {
        throw new SocialConnectorError(
          'SOCIAL_AUTH_MISSING',
          403,
          `Resolved social connection auth.workspaceId "${configured.auth.workspaceId}" does not match workspace "${cleanWs}"`,
        );
      }
      const stampedAuth: SocialAuthContext = {
        ...configured.auth,
        workspaceId: cleanWs,
      };
      if (!forceSandbox) {
        return { mode: configured.mode, auth: stampedAuth };
      }
      return {
        mode: 'SANDBOX',
        auth: stampedAuth,
      };
    }

    return {
      mode: 'SANDBOX',
      auth: {
        platform,
        accountId: `sandbox-${platform}`,
        accessToken: 'sandbox-token',
        workspaceId: cleanWs,
      },
    };
  }

  private resolveTargetPlatforms(
    input: CreateCampaignWithVariantsInput,
  ): SocialPlatform[] {
    if (input.platforms && input.platforms.length > 0) {
      const seen = new Set<SocialPlatform>();
      const out: SocialPlatform[] = [];
      for (const raw of input.platforms) {
        const parsed = SocialPlatformSchema.parse(raw);
        if (!seen.has(parsed)) {
          seen.add(parsed);
          out.push(parsed);
        }
      }
      return out;
    }

    const overrideKeys = input.platformOverrides
      ? (Object.keys(input.platformOverrides) as SocialPlatform[])
      : [];
    if (overrideKeys.length > 0) {
      return overrideKeys.map((p) => SocialPlatformSchema.parse(p));
    }

    return [...SOCIAL_PLATFORMS];
  }

  /**
   * Creates a scheduled campaign and per-platform forked variants, failing closed if any
   * variant exceeds `PLATFORM_CHAR_LIMITS[platform]`.
   */
  createCampaignWithVariants(
    input: CreateCampaignWithVariantsInput,
  ): ScheduledSocialCampaign {
    const workspaceId = input.workspaceId.trim();
    if (!workspaceId) {
      throw new Error('workspaceId must be non-empty');
    }
    const title = input.title.trim();
    if (!title) {
      throw new Error('title must be non-empty');
    }

    const autoRepostPolicy = input.autoRepostPolicy
      ? AutoRepostPolicySchema.parse(input.autoRepostPolicy)
      : undefined;

    const targetPlatforms = this.resolveTargetPlatforms(input);
    const campaignId = `soc-camp-${crypto.randomUUID()}`;
    const createdAtMs = this.nowMs();

    const variantList: SocialPostVariant[] = targetPlatforms.map((platform) => {
      const text = input.platformOverrides?.[platform] ?? input.baseText;
      assertPlatformCharLimit(platform, text);
      return {
        id: `soc-var-${crypto.randomUUID()}`,
        campaignId,
        platform,
        text,
        status: 'SCHEDULED',
        repostCount: 0,
      };
    });

    const campaign: ScheduledSocialCampaign = {
      id: campaignId,
      workspaceId,
      title,
      baseText: input.baseText,
      scheduledAtMs: input.scheduledAtMs,
      variants: variantList,
      ...(autoRepostPolicy ? { autoRepostPolicy } : {}),
      createdAtMs,
    };

    const state: InternalCampaignState = {
      campaign,
      actorOccupantId: input.actorOccupantId?.trim() || 'social-scheduler',
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
    };
    this.campaigns.set(campaignId, state);

    for (const variant of variantList) {
      this.variants.set(variant.id, { state, variant });
    }

    return campaign;
  }

  /**
   * Forks or overrides a single platform variant's text inside an existing campaign,
   * validating platform character limits.
   */
  forkVariant(
    campaignId: string,
    platform: SocialPlatform,
    text: string,
  ): SocialPostVariant {
    const parsedPlatform = SocialPlatformSchema.parse(platform);
    assertPlatformCharLimit(parsedPlatform, text);

    const state = this.campaigns.get(campaignId);
    if (!state) {
      throw new SocialConnectorError(
        'CAMPAIGN_NOT_FOUND',
        404,
        `Campaign ${campaignId} was not found`,
      );
    }

    const existing = state.campaign.variants.find((v) => v.platform === parsedPlatform);
    if (existing) {
      existing.text = text;
      return existing;
    }

    const created: SocialPostVariant = {
      id: `soc-var-${crypto.randomUUID()}`,
      campaignId,
      platform: parsedPlatform,
      text,
      status: 'SCHEDULED',
      repostCount: 0,
    };
    state.campaign.variants.push(created);
    this.variants.set(created.id, { state, variant: created });
    return created;
  }

  /**
   * Publishes all `SCHEDULED` variants whose `scheduledAtMs <= nowMs` after safety scrubbing
   * and `GatekeeperService.authorizeOrThrow`.
   */
  async publishDuePosts(
    nowMs: number,
    options: PublishDuePostsOptions = {},
  ): Promise<SocialPublishReceipt[]> {
    const receipts: SocialPublishReceipt[] = [];

    for (const state of this.campaigns.values()) {
      const { campaign } = state;
      if (options.workspaceId && campaign.workspaceId !== options.workspaceId) {
        continue;
      }
      if (campaign.scheduledAtMs > nowMs) {
        continue;
      }

      for (const variant of campaign.variants) {
        if (variant.status !== 'SCHEDULED') {
          continue;
        }

        assertPlatformCharLimit(variant.platform, variant.text);
        try {
          assertPublicWriteSafe(
            variant.text,
            campaign.workspaceId,
            this.deps.utilityGrid,
          );
        } catch (err) {
          variant.status = 'FAILED';
          throw err;
        }

        await authorizeWithGatekeeper(
          this.deps.gatekeeper,
          {
            workspaceId: campaign.workspaceId,
            actorOccupantId: options.actorOccupantId ?? state.actorOccupantId,
            actionKey: 'Social.PublishPost',
            summary: `Publish ${variant.platform} variant for campaign "${campaign.title}"`,
            ...(state.deliverableCode ? { deliverableCode: state.deliverableCode } : {}),
            ...(options.approvalGrantId ? { approvalGrantId: options.approvalGrantId } : {}),
            nowMs,
          },
          options.tx ?? this.deps.tx,
        );

        const { mode, auth } = this.resolveConnection(
          campaign.workspaceId,
          variant.platform,
        );
        const adapter = this.deps.registry.get(variant.platform, mode);
        const res = await adapter.publish(auth, {
          text: variant.text,
          workspaceId: campaign.workspaceId,
          nowMs,
        });

        variant.status = 'PUBLISHED';
        variant.externalPostId = res.externalPostId;
        variant.publishedAtMs = res.publishedAtMs;

        receipts.push({
          campaignId: campaign.id,
          variantId: variant.id,
          platform: variant.platform,
          mode: res.mode,
          externalPostId: res.externalPostId,
          publishedAtMs: res.publishedAtMs,
        });
      }
    }

    return receipts;
  }

  /**
   * Computes canonical weighted engagement score:
   * `likes * 1 + replies * 3 + reposts * 4 + clicks * 2`.
   */
  computeEngagementScore(metrics: SocialEngagementMetrics): number {
    const valid = SocialEngagementMetricsSchema.parse(metrics);
    return valid.likes * 1 + valid.replies * 3 + valid.reposts * 4 + valid.clicks * 2;
  }

  /**
   * Records observed post metrics and updates the variant's computed engagement score.
   */
  recordEngagement(
    variantId: string,
    metrics: SocialEngagementMetrics,
  ): number {
    const entry = this.variants.get(variantId);
    if (!entry) {
      throw new SocialConnectorError(
        'VARIANT_NOT_FOUND',
        404,
        `Social post variant ${variantId} was not found`,
      );
    }
    const score = this.computeEngagementScore(metrics);
    entry.variant.engagementScore = score;
    return score;
  }

  /**
   * Evaluates high-performing published variants for evergreen auto-reposting, halting
   * automatically during `RATE_LIMIT_STORM` weather and enforcing `minAgeMs` + `maxRepostsPerPost`.
   */
  async evaluateAutoReposts(
    input: EvaluateAutoRepostsInput,
  ): Promise<SocialPublishReceipt[]> {
    if (input.weather === 'RATE_LIMIT_STORM') {
      return [];
    }

    const receipts: SocialPublishReceipt[] = [];

    for (const entry of this.variants.values()) {
      const { state, variant } = entry;
      const { campaign } = state;

      if (input.workspaceId && campaign.workspaceId !== input.workspaceId) {
        continue;
      }

      const policy = campaign.autoRepostPolicy;
      if (!policy || !policy.enabled) {
        continue;
      }
      if (variant.status !== 'PUBLISHED' || variant.publishedAtMs === undefined) {
        continue;
      }
      if (variant.repostCount >= policy.maxRepostsPerPost) {
        continue;
      }

      const score = variant.engagementScore ?? 0;
      if (score < policy.minScore) {
        continue;
      }

      const anchorMs = entry.lastRepostAtMs ?? variant.publishedAtMs;
      if (input.nowMs - anchorMs < policy.minAgeMs) {
        continue;
      }

      assertPublicWriteSafe(variant.text, campaign.workspaceId, this.deps.utilityGrid);
      await authorizeWithGatekeeper(
        this.deps.gatekeeper,
        {
          workspaceId: campaign.workspaceId,
          actorOccupantId: state.actorOccupantId,
          actionKey: 'Social.AutoRepost',
          summary: `Auto-repost high-performing ${variant.platform} post (score=${score})`,
          ...(state.deliverableCode ? { deliverableCode: state.deliverableCode } : {}),
          ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
          nowMs: input.nowMs,
        },
        input.tx ?? this.deps.tx,
      );

      const { mode, auth } = this.resolveConnection(
        campaign.workspaceId,
        variant.platform,
      );
      const adapter = this.deps.registry.get(variant.platform, mode);
      const res = await adapter.publish(auth, {
        text: variant.text,
        ...(variant.externalPostId
          ? { repostOfExternalPostId: variant.externalPostId }
          : {}),
        workspaceId: campaign.workspaceId,
        nowMs: input.nowMs,
      });

      variant.repostCount += 1;
      entry.lastRepostAtMs = input.nowMs;

      receipts.push({
        campaignId: campaign.id,
        variantId: variant.id,
        platform: variant.platform,
        mode: res.mode,
        externalPostId: res.externalPostId,
        publishedAtMs: res.publishedAtMs,
        isRepost: true,
      });
    }

    return receipts;
  }

  listCampaigns(workspaceId?: string): ScheduledSocialCampaign[] {
    const all = Array.from(this.campaigns.values(), (s) => s.campaign);
    return workspaceId ? all.filter((c) => c.workspaceId === workspaceId) : all;
  }

  getCampaign(campaignId: string): ScheduledSocialCampaign | undefined {
    return this.campaigns.get(campaignId)?.campaign;
  }
}
