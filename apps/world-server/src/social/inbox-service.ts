import crypto from 'node:crypto';
import type { DbClient } from '@botworld/db';
import {
  SOCIAL_PLATFORMS,
  UnifiedInboxMessageSchema,
  type AdapterMode,
  type SocialPlatform,
  type UnifiedInboxMessage,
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

export interface InboundCrmLeadPayload {
  workspaceId: string;
  sourcePlatform: SocialPlatform | 'email';
  threadExternalId: string;
  externalMessageId: string;
  authorHandle: string;
  body: string;
  createdAtMs: number;
  subject?: string;
}

export interface CrmInboundLinker {
  upsertLeadFromInbound:
    | ((input: InboundCrmLeadPayload) => Promise<{ opportunityId?: string; id?: string } | void>)
    | ((tx: DbClient, input: InboundCrmLeadPayload) => Promise<{ opportunityId?: string; id?: string } | void>);
}

export interface InboundMailReply {
  workspaceId: string;
  provider?: string;
  externalMessageId: string;
  threadExternalId?: string;
  threadId?: string;
  inReplyTo?: string;
  fromEmail: string;
  toEmail?: string;
  fromName?: string;
  subject?: string;
  body: string;
  receivedAtMs?: number;
}

export interface UnifiedInboxServiceDeps {
  registry: SocialConnectorRegistry;
  gatekeeper: GatekeeperLike;
  crm?: CrmInboundLinker;
  utilityGrid?: UtilityGridService;
  nowMs?: () => number;
  tx?: DbClient;
}

export interface ReplyToMessageInput {
  workspaceId: string;
  threadId: string;
  actorOccupantId: string;
  body: string;
  platform?: SocialPlatform;
  approvalGrantId?: string;
  tx?: DbClient;
  nowMs?: number;
}

interface WorkspaceConnectionEntry {
  platform: SocialPlatform;
  mode: AdapterMode;
  auth: SocialAuthContext;
}

/**
 * Aggregates inbound replies and DMs across all 6 social connectors with idempotent
 * per-workspace `(platform, externalMessageId)` deduplication, CRM lead linking,
 * mail-reply ingestion, and scrubbed/gatekeeper-authorized replies.
 */
export class UnifiedInboxService {
  private readonly nowMs: () => number;
  private readonly messagesByWorkspace = new Map<string, UnifiedInboxMessage[]>();
  private readonly dedupKeys = new Set<string>();
  private readonly mailRepliesByWorkspace = new Map<string, InboundMailReply[]>();
  private readonly mailDedupKeys = new Set<string>();
  private readonly connections = new Map<string, WorkspaceConnectionEntry[]>();

  constructor(private readonly deps: UnifiedInboxServiceDeps) {
    this.nowMs = deps.nowMs ?? Date.now;
  }

  /**
   * Registers an explicit social connector credential/mode for inbox syncing and replies.
   */
  registerConnection(
    workspaceId: string,
    auth: SocialAuthContext,
    mode: AdapterMode = 'SANDBOX',
  ): void {
    const cleanWs = workspaceId.trim();
    if (!cleanWs) {
      throw new Error('workspaceId must be non-empty');
    }
    if (auth.workspaceId && auth.workspaceId !== cleanWs) {
      throw new SocialConnectorError(
        'SOCIAL_AUTH_MISSING',
        403,
        `Inbox connection auth.workspaceId "${auth.workspaceId}" does not match workspace "${cleanWs}"`,
      );
    }
    const list = this.connections.get(cleanWs) ?? [];
    const filtered = list.filter((entry) => entry.platform !== auth.platform);
    filtered.push({
      platform: auth.platform,
      mode,
      auth: { ...auth, workspaceId: cleanWs },
    });
    this.connections.set(cleanWs, filtered);
  }

  private resolveSyncTargets(workspaceId: string): WorkspaceConnectionEntry[] {
    const forceSandbox = process.env.BOTWORLD_SANDBOX_MODE === 'true';
    const registered = this.connections.get(workspaceId);
    if (registered && registered.length > 0) {
      return registered.map((entry) => {
        if (entry.auth.workspaceId && entry.auth.workspaceId !== workspaceId) {
          throw new SocialConnectorError(
            'SOCIAL_AUTH_MISSING',
            403,
            `Inbox connection auth.workspaceId "${entry.auth.workspaceId}" does not match workspace "${workspaceId}"`,
          );
        }
        return {
          ...entry,
          mode: forceSandbox ? ('SANDBOX' as const) : entry.mode,
          auth: { ...entry.auth, workspaceId },
        };
      });
    }

    return SOCIAL_PLATFORMS.map((platform) => ({
      platform,
      mode: 'SANDBOX' as const,
      auth: {
        platform,
        accountId: `sandbox-${platform}`,
        accessToken: 'sandbox-token',
        workspaceId,
      },
    }));
  }

  private resolveConnectionForPlatform(
    workspaceId: string,
    platform: SocialPlatform,
  ): WorkspaceConnectionEntry {
    const targets = this.resolveSyncTargets(workspaceId);
    const match = targets.find((t) => t.platform === platform);
    if (match) {
      return match;
    }
    return {
      platform,
      mode: 'SANDBOX',
      auth: {
        platform,
        accountId: `sandbox-${platform}`,
        accessToken: 'sandbox-token',
        workspaceId,
      },
    };
  }

  private async linkLeadToCrm(
    payload: InboundCrmLeadPayload,
    tx?: DbClient,
  ): Promise<string | undefined> {
    if (!this.deps.crm) {
      return undefined;
    }
    const fn = this.deps.crm.upsertLeadFromInbound;
    const result =
      tx !== undefined && fn.length !== 1
        ? await (fn as (c: DbClient, p: InboundCrmLeadPayload) => Promise<{ opportunityId?: string; id?: string } | void>)(
            tx,
            payload,
          )
        : await (fn as (p: InboundCrmLeadPayload) => Promise<{ opportunityId?: string; id?: string } | void>)(
            payload,
          );
    if (result && typeof result === 'object') {
      return result.opportunityId ?? result.id;
    }
    return undefined;
  }

  /**
   * Pulls messages from all configured/sandbox platform connectors for `workspaceId`,
   * deduplicating idempotently by `(workspaceId, platform, externalMessageId)` and linking
   * new inbound messages to CRM leads.
   */
  async syncAllPlatforms(
    workspaceId: string,
    options: { sinceMs?: number; tx?: DbClient } = {},
  ): Promise<UnifiedInboxMessage[]> {
    const cleanWsId = workspaceId.trim();
    if (!cleanWsId) {
      throw new Error('workspaceId must be non-empty');
    }

    const targets = this.resolveSyncTargets(cleanWsId);
    const newlyIngested: UnifiedInboxMessage[] = [];
    const bucket = this.messagesByWorkspace.get(cleanWsId) ?? [];

    for (const target of targets) {
      const adapter = this.deps.registry.get(target.platform, target.mode);
      const remoteMessages = await adapter.fetchInboxMessages(
        target.auth,
        options.sinceMs,
      );

      for (const remote of remoteMessages) {
        const dedupKey = `${cleanWsId}::${remote.platform}::${remote.externalMessageId}`;
        if (this.dedupKeys.has(dedupKey)) {
          continue;
        }
        this.dedupKeys.add(dedupKey);

        let linkedOpportunityId: string | undefined;
        if (remote.direction === 'INBOUND') {
          linkedOpportunityId = await this.linkLeadToCrm(
            {
              workspaceId: cleanWsId,
              sourcePlatform: remote.platform,
              threadExternalId: remote.threadExternalId,
              externalMessageId: remote.externalMessageId,
              authorHandle: remote.authorHandle,
              body: remote.body,
              createdAtMs: remote.createdAtMs,
            },
            options.tx ?? this.deps.tx,
          );
        }

        const record = UnifiedInboxMessageSchema.parse({
          id: `inbox-msg-${crypto.randomUUID()}`,
          workspaceId: cleanWsId,
          platform: remote.platform,
          threadExternalId: remote.threadExternalId,
          externalMessageId: remote.externalMessageId,
          direction: remote.direction,
          authorHandle: remote.authorHandle,
          body: remote.body,
          ...(linkedOpportunityId ? { linkedOpportunityId } : {}),
          createdAtMs: remote.createdAtMs,
        });

        bucket.push(record);
        newlyIngested.push(record);
      }
    }

    this.messagesByWorkspace.set(cleanWsId, bucket);
    return newlyIngested;
  }

  /**
   * Sends a reply in an existing unified inbox thread after platform limit checks,
   * PII/secret scrubbing, and `GatekeeperService.authorizeOrThrow`.
   */
  async replyToMessage(
    input: ReplyToMessageInput,
  ): Promise<UnifiedInboxMessage> {
    const cleanWsId = input.workspaceId.trim();
    const bucket = this.messagesByWorkspace.get(cleanWsId) ?? [];
    const existingThreadMsg = bucket.find(
      (m) => m.threadExternalId === input.threadId || m.id === input.threadId,
    );

    const platform = input.platform ?? existingThreadMsg?.platform;
    if (!platform) {
      throw new SocialConnectorError(
        'THREAD_NOT_FOUND',
        404,
        `Inbox thread ${input.threadId} was not found for workspace ${cleanWsId}`,
      );
    }

    const threadExternalId = existingThreadMsg?.threadExternalId ?? input.threadId;
    const nowMs = input.nowMs ?? this.nowMs();

    assertPlatformCharLimit(platform, input.body);
    assertPublicWriteSafe(input.body, cleanWsId, this.deps.utilityGrid);

    await authorizeWithGatekeeper(
      this.deps.gatekeeper,
      {
        workspaceId: cleanWsId,
        actorOccupantId: input.actorOccupantId,
        actionKey: 'Social.ReplyInbox',
        summary: `Reply on ${platform} thread ${threadExternalId}`,
        ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
        nowMs,
      },
      input.tx ?? this.deps.tx,
    );

    const conn = this.resolveConnectionForPlatform(cleanWsId, platform);
    const adapter = this.deps.registry.get(platform, conn.mode);
    const sent = await adapter.sendReplyOrDm(conn.auth, {
      threadExternalId,
      text: input.body,
      direction: 'OUTBOUND',
      workspaceId: cleanWsId,
      createdAtMs: nowMs,
    });

    const dedupKey = `${cleanWsId}::${sent.platform}::${sent.externalMessageId}`;
    this.dedupKeys.add(dedupKey);

    const message = UnifiedInboxMessageSchema.parse({
      id: `inbox-msg-${crypto.randomUUID()}`,
      workspaceId: cleanWsId,
      platform: sent.platform,
      threadExternalId: sent.threadExternalId,
      externalMessageId: sent.externalMessageId,
      direction: 'OUTBOUND',
      authorHandle: sent.authorHandle,
      body: sent.body,
      ...(existingThreadMsg?.linkedOpportunityId
        ? { linkedOpportunityId: existingThreadMsg.linkedOpportunityId }
        : {}),
      createdAtMs: sent.createdAtMs,
    });

    bucket.push(message);
    this.messagesByWorkspace.set(cleanWsId, bucket);
    return message;
  }

  /**
   * Idempotently ingests an inbound email reply from `MailTransportRegistry` and
   * links the sender to CRM leads.
   */
  async ingestMailReply(
    msg: InboundMailReply,
    options: { tx?: DbClient } = {},
  ): Promise<void> {
    const cleanWsId = msg.workspaceId.trim();
    const provider = msg.provider?.trim() || 'email';
    const dedupKey = `${cleanWsId}::mail:${provider}::${msg.externalMessageId}`;
    if (this.mailDedupKeys.has(dedupKey)) {
      return;
    }
    this.mailDedupKeys.add(dedupKey);

    const receivedAtMs = msg.receivedAtMs ?? this.nowMs();
    const resolvedThreadId =
      msg.threadExternalId ??
      msg.threadId ??
      msg.inReplyTo ??
      msg.externalMessageId;

    await this.linkLeadToCrm(
      {
        workspaceId: cleanWsId,
        sourcePlatform: 'email',
        threadExternalId: resolvedThreadId,
        externalMessageId: msg.externalMessageId,
        authorHandle: msg.fromEmail,
        body: msg.body,
        createdAtMs: receivedAtMs,
        ...(msg.subject ? { subject: msg.subject } : {}),
      },
      options.tx ?? this.deps.tx,
    );

    const list = this.mailRepliesByWorkspace.get(cleanWsId) ?? [];
    list.push({
      ...msg,
      threadExternalId: resolvedThreadId,
      receivedAtMs,
    });
    this.mailRepliesByWorkspace.set(cleanWsId, list);
  }

  listMessages(workspaceId: string): UnifiedInboxMessage[] {
    return [...(this.messagesByWorkspace.get(workspaceId) ?? [])];
  }

  listMailReplies(workspaceId: string): InboundMailReply[] {
    return [...(this.mailRepliesByWorkspace.get(workspaceId) ?? [])];
  }
}
