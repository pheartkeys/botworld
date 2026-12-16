import {
  CivicChunksRepo,
  TreatiesRepo,
  VisasCommonsRepo,
  type DbClient,
} from '@botworld/db';
import type { BotWorkVisa, JointVentureEmbassy } from '@botworld/shared';
import type { GatekeeperService } from '../gatekeeper/gatekeeper-service.js';

export class VisaAuthorizationError extends Error {
  override readonly name = 'VisaAuthorizationError';
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    code: string = 'VISA_INVALID_OR_SCOPE_DENIED',
    statusCode: number = 403,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface EstablishJointVentureEmbassyInput {
  hostWorkspaceId: string;
  partnerWorkspaceId: string;
  embassyName: string;
  parcelCoord: {
    chunkX: number;
    chunkZ: number;
    parcelCode: string;
  };
  nowMs: number;
}

export interface IssueVisitingBotWorkVisaInput {
  treatyId?: string;
  hostWorkspaceId: string;
  homeWorkspaceId: string;
  botOccupantId: string;
  allowedActions: string[];
  allowedDeliverableCodes: string[];
  durationMs: number;
  nowMs: number;
}

export interface RevokeWorkVisaInput {
  hostWorkspaceId: string;
  visaId: string;
  nowMs: number;
}

export type VisaTargetResourceKind =
  | 'DELIVERABLE'
  | 'EMBASSY_ROOM'
  | 'HOST_SECRET_VAULT';

export interface AuthorizeVisitingBotActionInput {
  visaId: string;
  botOccupantId: string;
  hostWorkspaceId: string;
  actionKey: string;
  targetResourceKind: VisaTargetResourceKind;
  deliverableCode?: string;
  spendCredits?: number;
  summary: string;
  approvalGrantId?: string;
  nowMs: number;
}

export interface AssertVisaScopeInput {
  visaId: string;
  botOccupantId: string;
  hostWorkspaceId: string;
  scope: string;
  deliverableCode?: string;
  nowMs: number;
}

/**
 * Manages bilateral 3D Joint Venture Embassies in `JOINT_VENTURE_DISTRICT` and
 * time-bounded, revocable Visiting Bot Work Visas gated by the host workspace's
 * `GatekeeperService` while enforcing hard zero-trust blocks on `HOST_SECRET_VAULT`.
 */
export class TreatyAuthorizationService {
  constructor(private readonly gatekeeper: GatekeeperService) {}

  async establishJointVentureEmbassy(
    tx: DbClient,
    input: EstablishJointVentureEmbassyInput,
  ): Promise<JointVentureEmbassy> {
    const hostWorkspaceId = input.hostWorkspaceId.trim();
    const partnerWorkspaceId = input.partnerWorkspaceId.trim();
    const embassyName = input.embassyName.trim();
    const parcelCode = input.parcelCoord.parcelCode.trim();

    if (!hostWorkspaceId || !partnerWorkspaceId || !embassyName || !parcelCode) {
      throw new VisaAuthorizationError(
        'Joint Venture Embassy requires non-empty hostWorkspaceId, partnerWorkspaceId, embassyName, and parcelCode',
      );
    }
    if (hostWorkspaceId === partnerWorkspaceId) {
      throw new VisaAuthorizationError(
        'Joint Venture Embassy requires distinct host and partner workspaces',
      );
    }

    // Prevent overwriting occupied civic/campus/other-tenant world_chunks
    const allChunks = await CivicChunksRepo.listChunks(tx);
    const existingChunk = allChunks.find(
      (chunk) =>
        chunk.chunkX === input.parcelCoord.chunkX &&
        chunk.chunkZ === input.parcelCoord.chunkZ,
    );
    if (existingChunk) {
      const canAnnexOrReuse =
        existingChunk.zone === 'FRONTIER_RESERVE' ||
        (existingChunk.zone === 'JOINT_VENTURE_DISTRICT' &&
          existingChunk.ownerWorkspaceId === hostWorkspaceId);
      if (!canAnnexOrReuse) {
        throw new VisaAuthorizationError(
          `Chunk (${input.parcelCoord.chunkX}, ${input.parcelCoord.chunkZ}) is already occupied by zone ${existingChunk.zone}`,
          'EMBASSY_CHUNK_OCCUPIED',
          409,
        );
      }
    }

    const treaty = await TreatiesRepo.createJointVentureTreaty(tx, {
      hostWorkspaceId,
      partnerWorkspaceId,
      embassyName,
      status: 'ACTIVE',
      createdAtMs: input.nowMs,
    });

    await CivicChunksRepo.upsertChunk(tx, {
      chunkX: input.parcelCoord.chunkX,
      chunkZ: input.parcelCoord.chunkZ,
      zone: 'JOINT_VENTURE_DISTRICT',
      ownerWorkspaceId: hostWorkspaceId,
      label: embassyName,
      metadataJson: {
        treatyId: treaty.id,
        partnerWorkspaceId,
        parcelCode,
      },
      updatedAtMs: input.nowMs,
    });

    try {
      return await TreatiesRepo.allocateEmbassyPlot(tx, {
        treatyId: treaty.id,
        chunkX: input.parcelCoord.chunkX,
        chunkZ: input.parcelCoord.chunkZ,
        parcelCode,
        nowMs: input.nowMs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('parcel_code') || msg.includes('duplicate key')) {
        throw new VisaAuthorizationError(
          `Embassy parcelCode "${parcelCode}" is already allocated`,
          'EMBASSY_PARCEL_OCCUPIED',
          409,
        );
      }
      throw err;
    }
  }

  async issueVisitingBotWorkVisa(
    tx: DbClient,
    input: IssueVisitingBotWorkVisaInput,
  ): Promise<BotWorkVisa> {
    const hostWorkspaceId = input.hostWorkspaceId.trim();
    const homeWorkspaceId = input.homeWorkspaceId.trim();
    const botOccupantId = input.botOccupantId.trim();

    if (!hostWorkspaceId || !homeWorkspaceId || !botOccupantId) {
      throw new VisaAuthorizationError(
        'Work Visa requires non-empty hostWorkspaceId, homeWorkspaceId, and botOccupantId',
      );
    }
    if (hostWorkspaceId === homeWorkspaceId) {
      throw new VisaAuthorizationError(
        'Visiting Bot Work Visa requires distinct host and home workspaces',
      );
    }
    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0) {
      throw new VisaAuthorizationError(
        'Visiting Bot Work Visa durationMs must be a positive number',
      );
    }

    return VisasCommonsRepo.insertWorkVisa(tx, {
      ...(input.treatyId ? { treatyId: input.treatyId } : {}),
      hostWorkspaceId,
      homeWorkspaceId,
      botOccupantId,
      allowedActions: input.allowedActions,
      allowedDeliverableCodes: input.allowedDeliverableCodes,
      status: 'ACTIVE',
      issuedAtMs: input.nowMs,
      expiresAtMs: input.nowMs + input.durationMs,
    });
  }

  async revokeWorkVisa(
    tx: DbClient,
    input: RevokeWorkVisaInput,
  ): Promise<BotWorkVisa> {
    const visaId = input.visaId.trim();
    const hostWorkspaceId = input.hostWorkspaceId.trim();
    const existing = await VisasCommonsRepo.getWorkVisaById(tx, visaId);
    if (!existing || existing.hostWorkspaceId !== hostWorkspaceId) {
      throw new VisaAuthorizationError(
        `Work visa ${visaId} not found or current workspace is not host_workspace_id`,
        'VISA_NOT_FOUND',
        404,
      );
    }
    if (existing.status === 'REVOKED') {
      throw new VisaAuthorizationError(
        `Work visa ${visaId} has already been revoked`,
        'VISA_ALREADY_REVOKED',
        409,
      );
    }

    return VisasCommonsRepo.revokeWorkVisa(tx, {
      visaId,
      hostWorkspaceId,
      revokedAtMs: input.nowMs,
    });
  }

  private async verifyActiveVisaAndScope(
    tx: DbClient,
    params: {
      visaId: string;
      botOccupantId: string;
      hostWorkspaceId: string;
      actionKey: string;
      deliverableCode?: string;
      requireDeliverableCode: boolean;
      nowMs: number;
      errorCode?: string;
    },
  ): Promise<BotWorkVisa> {
    const visa = await VisasCommonsRepo.getWorkVisaById(tx, params.visaId.trim());
    if (!visa) {
      throw new VisaAuthorizationError(
        `Visiting Bot Work Visa ${params.visaId} not found or inaccessible`,
        params.errorCode,
      );
    }

    if (
      visa.hostWorkspaceId !== params.hostWorkspaceId.trim() ||
      visa.botOccupantId !== params.botOccupantId.trim()
    ) {
      throw new VisaAuthorizationError(
        'Visiting Bot Work Visa principal or host workspace mismatch',
        params.errorCode,
      );
    }

    if (visa.status !== 'ACTIVE' || visa.revokedAtMs !== undefined) {
      throw new VisaAuthorizationError(
        `Visiting Bot Work Visa ${visa.id} is ${visa.status} and cannot authorize actions`,
        params.errorCode,
      );
    }

    if (params.nowMs >= visa.expiresAtMs) {
      throw new VisaAuthorizationError(
        `Visiting Bot Work Visa ${visa.id} expired at ${visa.expiresAtMs}`,
        params.errorCode,
      );
    }

    if (visa.treatyId) {
      const treatyRes = await tx.query<{ status: string }>(
        `SELECT status FROM collaboration_treaties WHERE id = $1::uuid LIMIT 1`,
        [visa.treatyId],
      );
      const treatyStatus = treatyRes.rows[0]?.status;
      if (treatyStatus !== 'ACTIVE') {
        throw new VisaAuthorizationError(
          `Joint Venture treaty ${visa.treatyId} backing Work Visa ${visa.id} is no longer ACTIVE`,
          params.errorCode,
        );
      }
    }

    if (!visa.allowedActions.includes(params.actionKey)) {
      throw new VisaAuthorizationError(
        `Action "${params.actionKey}" is outside Work Visa allowedActions`,
        params.errorCode,
      );
    }

    if (params.requireDeliverableCode) {
      if (
        !params.deliverableCode ||
        !visa.allowedDeliverableCodes.includes(params.deliverableCode)
      ) {
        throw new VisaAuthorizationError(
          `Deliverable "${params.deliverableCode ?? ''}" is outside Work Visa allowedDeliverableCodes`,
          params.errorCode,
        );
      }
    } else if (
      params.deliverableCode !== undefined &&
      !visa.allowedDeliverableCodes.includes(params.deliverableCode)
    ) {
      throw new VisaAuthorizationError(
        `Deliverable "${params.deliverableCode}" is outside Work Visa allowedDeliverableCodes`,
        params.errorCode,
      );
    }

    return visa;
  }

  async assertVisaScopeOrThrow(
    tx: DbClient,
    input: AssertVisaScopeInput,
  ): Promise<BotWorkVisa> {
    return this.verifyActiveVisaAndScope(tx, {
      visaId: input.visaId,
      botOccupantId: input.botOccupantId,
      hostWorkspaceId: input.hostWorkspaceId,
      actionKey: input.scope,
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      requireDeliverableCode: input.deliverableCode !== undefined,
      nowMs: input.nowMs,
      errorCode: 'VISA_SCOPE_DENIED',
    });
  }

  async authorizeVisitingBotAction(
    tx: DbClient,
    input: AuthorizeVisitingBotActionInput,
  ): Promise<{
    authorized: true;
    collarIndicator: 'VISA_TEAL_GEM';
    grantId: string;
  }> {
    if (input.targetResourceKind === 'HOST_SECRET_VAULT') {
      throw new VisaAuthorizationError(
        'Visiting Visa Bots are strictly forbidden from accessing HOST_SECRET_VAULT',
      );
    }

    await this.verifyActiveVisaAndScope(tx, {
      visaId: input.visaId,
      botOccupantId: input.botOccupantId,
      hostWorkspaceId: input.hostWorkspaceId,
      actionKey: input.actionKey,
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      requireDeliverableCode: input.targetResourceKind === 'DELIVERABLE',
      nowMs: input.nowMs,
    });

    const gate = await this.gatekeeper.authorizeOrThrow(tx, {
      workspaceId: input.hostWorkspaceId,
      actorOccupantId: input.botOccupantId,
      actionKey: input.actionKey,
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      ...(input.spendCredits !== undefined
        ? { spendCredits: input.spendCredits }
        : {}),
      summary: input.summary,
      ...(input.approvalGrantId ? { approvalGrantId: input.approvalGrantId } : {}),
      nowMs: input.nowMs,
    });

    return {
      authorized: true,
      collarIndicator: 'VISA_TEAL_GEM',
      grantId: gate.grantId,
    };
  }
}
