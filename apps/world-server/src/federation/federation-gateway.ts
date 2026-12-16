import crypto from 'node:crypto';
import type { DbClient } from '@botworld/db';
import {
  DeliverableCustodyEventSchema,
  DeliverableManifestV1Schema,
  DeliverableRecordSchema,
  OccupantPassportV1Schema,
  type DeliverableCustodyEvent,
  type DeliverableManifestV1,
  type DeliverableRecord,
  type OccupantPassportV1,
} from '@botworld/shared';
import type { DeliverableLifecycleService } from '../deliverables/lifecycle-service.js';
import type { PlazaShardRouter } from '../presence/shard-router.js';

export type FederationErrorCode =
  | 'INVALID_FEDERATION_SIGNATURE'
  | 'REPLAYED_PASSPORT_NONCE'
  | 'REPLAYED_MANIFEST'
  | 'PASSPORT_EXPIRED'
  | 'TARGET_CITY_MISMATCH'
  | 'WORKSPACE_MISMATCH'
  | 'INVALID_FEDERATION_PAYLOAD';

export class FederationError extends Error {
  override readonly name = 'FederationError';

  constructor(
    public readonly code: FederationErrorCode,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface FederationNonceRepoLike {
  tryConsumeNonce(
    input: {
      sourceCityId: string;
      nonce: string;
      expiresAtMs: number;
      nowMs: number;
    },
    tx?: DbClient,
  ): Promise<boolean>;
}

export interface FederationGatewayDeps {
  cityId: string;
  trustedPeerSecrets: Record<string, string>;
  shardRouter: PlazaShardRouter;
  lifecycle: DeliverableLifecycleService;
  nonceRepo?: FederationNonceRepoLike;
}

export interface AdmittedVisitorReceipt {
  admittedShardId: string;
  occupantKind: 'VISITING_VISA_BOT';
  occupantId: string;
  sourceCityId: string;
  scopes: string[];
}

export interface ImportedManifestLineage {
  sourceCityId?: string;
  sourceDeliverableId: string;
  sourceStage: DeliverableRecord['stage'];
  custodyEvents: DeliverableCustodyEvent[];
  importedAtMs: number;
}

/**
 * Deterministic canonical JSON serializer sorting object keys lexicographically
 * and omitting `undefined` object fields so HMAC-SHA256 signatures remain stable.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined ? 'null' : canonicalJson(item),
    );
    return `[${items.join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of sortedKeys) {
    const prop = record[key];
    if (prop === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalJson(prop)}`);
  }
  return `{${entries.join(',')}}`;
}

function signHmacSha256Hex(payload: string, secret: string): string {
  if (!secret || secret.trim().length === 0) {
    throw new FederationError(
      'INVALID_FEDERATION_SIGNATURE',
      403,
      'Federation signing secret must be non-empty',
    );
  }
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function timingSafeEqualSecret(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Inter-City MCP Federation Gateway implementing HMAC-SHA256 signing and verification
 * for `OccupantPassport@1.0` and `DeliverableManifest@1.0` with atomic replay protection.
 */
export class FederationGateway {
  private readonly seenNonces = new Map<string, number>();
  private readonly inFlightNonces = new Set<string>();
  private readonly importedLineageByDeliverableId = new Map<
    string,
    ImportedManifestLineage
  >();

  constructor(private readonly deps: FederationGatewayDeps) {}

  private resolveVerificationSecret(
    sourceCityId: string | undefined,
    explicitSecret?: string,
  ): string {
    const hasPeerEntry =
      sourceCityId !== undefined &&
      Object.hasOwn(this.deps.trustedPeerSecrets, sourceCityId);
    const rawPeerSecret = hasPeerEntry
      ? this.deps.trustedPeerSecrets[sourceCityId]
      : undefined;
    const peerSecret =
      typeof rawPeerSecret === 'string' && rawPeerSecret.length > 0
        ? rawPeerSecret
        : undefined;

    if (explicitSecret !== undefined) {
      if (hasPeerEntry) {
        if (!peerSecret || !timingSafeEqualSecret(explicitSecret, peerSecret)) {
          throw new FederationError(
            'INVALID_FEDERATION_SIGNATURE',
            403,
            `Provided secret does not match trusted secret for peer city "${sourceCityId}"`,
          );
        }
      }
      if (!explicitSecret || explicitSecret.trim().length === 0) {
        throw new FederationError(
          'INVALID_FEDERATION_SIGNATURE',
          403,
          'Federation signing secret must be non-empty',
        );
      }
      return explicitSecret;
    }

    if (!peerSecret) {
      throw new FederationError(
        'INVALID_FEDERATION_SIGNATURE',
        403,
        `Untrusted or unconfigured federation peer city "${sourceCityId ?? 'unknown'}"`,
      );
    }

    return peerSecret;
  }

  private async runWithNonceReplayGuard<T>(
    params: {
      sourceCityId: string;
      nonce: string;
      expiresAtMs: number;
      nowMs: number;
      replayCode: 'REPLAYED_PASSPORT_NONCE' | 'REPLAYED_MANIFEST';
      replayMessage: string;
      tx?: DbClient;
    },
    fn: () => Promise<T>,
  ): Promise<T> {
    const fullKey = `${params.sourceCityId}::${params.nonce}`;
    if (this.seenNonces.has(fullKey) || this.inFlightNonces.has(fullKey)) {
      throw new FederationError(params.replayCode, 409, params.replayMessage);
    }

    this.inFlightNonces.add(fullKey);
    try {
      if (this.deps.nonceRepo) {
        const accepted = await this.deps.nonceRepo.tryConsumeNonce(
          {
            sourceCityId: params.sourceCityId,
            nonce: params.nonce,
            expiresAtMs: params.expiresAtMs,
            nowMs: params.nowMs,
          },
          params.tx,
        );
        if (!accepted) {
          throw new FederationError(
            params.replayCode,
            409,
            params.replayMessage,
          );
        }
      }

      const result = await fn();
      this.seenNonces.set(fullKey, params.expiresAtMs);
      return result;
    } finally {
      this.inFlightNonces.delete(fullKey);
    }
  }

  /**
   * Signs an `OccupantPassport@1.0` payload using canonical JSON HMAC-SHA256.
   */
  signOccupantPassport(
    passport: Omit<OccupantPassportV1, 'signature'>,
    citySecret: string,
  ): OccupantPassportV1 {
    const unsigned = OccupantPassportV1Schema.omit({ signature: true }).parse(
      passport,
    );
    const signature = signHmacSha256Hex(canonicalJson(unsigned), citySecret);
    return OccupantPassportV1Schema.parse({
      ...unsigned,
      signature,
    });
  }

  /**
   * Verifies signature (`timingSafeEqual`), expiry, and atomic nonce uniqueness of an incoming
   * `OccupantPassport@1.0`, admitting the citizen into `PlazaShardRouter` as `VISITING_VISA_BOT`.
   */
  async verifyAndAdmitPassport(
    passport: OccupantPassportV1,
    citySecret?: string,
    nowMs: number = Date.now(),
    options: { tx?: DbClient; preferredShardId?: string } = {},
  ): Promise<AdmittedVisitorReceipt> {
    const parsed = OccupantPassportV1Schema.safeParse(passport);
    if (!parsed.success) {
      const sigIssue = parsed.error.issues.some((i) => i.path.includes('signature'));
      throw new FederationError(
        sigIssue ? 'INVALID_FEDERATION_SIGNATURE' : 'INVALID_FEDERATION_PAYLOAD',
        sigIssue ? 403 : 400,
        `Invalid OccupantPassport@1.0 payload: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      );
    }

    const data = parsed.data;
    if (data.targetCityId !== this.deps.cityId) {
      throw new FederationError(
        'TARGET_CITY_MISMATCH',
        403,
        `Passport targetCityId "${data.targetCityId}" does not match city "${this.deps.cityId}"`,
      );
    }

    const secret = this.resolveVerificationSecret(data.sourceCityId, citySecret);
    const { signature, ...unsigned } = data;
    const expectedSig = signHmacSha256Hex(canonicalJson(unsigned), secret);

    if (!timingSafeEqualString(signature, expectedSig)) {
      throw new FederationError(
        'INVALID_FEDERATION_SIGNATURE',
        403,
        'OccupantPassport@1.0 HMAC signature verification failed',
      );
    }

    if (data.issuedAtMs > data.expiresAtMs || data.expiresAtMs <= nowMs) {
      throw new FederationError(
        'PASSPORT_EXPIRED',
        403,
        `OccupantPassport@1.0 expired at ${data.expiresAtMs} (nowMs=${nowMs})`,
      );
    }

    return this.runWithNonceReplayGuard(
      {
        sourceCityId: data.sourceCityId,
        nonce: data.nonce,
        expiresAtMs: data.expiresAtMs,
        nowMs,
        replayCode: 'REPLAYED_PASSPORT_NONCE',
        replayMessage: `Replayed federation passport nonce "${data.nonce}" from city "${data.sourceCityId}"`,
        tx: options.tx,
      },
      async () => {
        const joined = this.deps.shardRouter.joinPlaza(
          {
            occupantId: data.occupantId,
            displayName: data.displayName,
            kind: 'VISITING_VISA_BOT',
            x: 0,
            y: 0,
            z: 0,
            rotY: 0,
            ...(data.avatar ? { avatar: data.avatar } : {}),
          },
          options.preferredShardId,
        );

        return {
          admittedShardId: joined.shardId,
          occupantKind: 'VISITING_VISA_BOT',
          occupantId: data.occupantId,
          sourceCityId: data.sourceCityId,
          scopes: [...data.scopes],
        };
      },
    );
  }

  /**
   * Exports a signed `DeliverableManifest@1.0` bundle preserving deliverable state and custody lineage.
   */
  exportDeliverableManifest(
    deliverable: DeliverableRecord,
    custodyEvents: DeliverableCustodyEvent[],
    citySecret: string,
    options: { sourceCityId?: string; exportedAtMs?: number } = {},
  ): DeliverableManifestV1 {
    const validDeliverable = DeliverableRecordSchema.parse(deliverable);
    const validEvents = custodyEvents.map((e) =>
      DeliverableCustodyEventSchema.parse(e),
    );

    const unsigned = {
      schema: 'DeliverableManifest@1.0' as const,
      sourceCityId: options.sourceCityId ?? this.deps.cityId,
      deliverable: validDeliverable,
      custodyEvents: validEvents,
      ...(options.exportedAtMs !== undefined
        ? { exportedAtMs: options.exportedAtMs }
        : {}),
    };

    const signature = signHmacSha256Hex(canonicalJson(unsigned), citySecret);
    return DeliverableManifestV1Schema.parse({
      ...unsigned,
      signature,
    });
  }

  /**
   * Verifies a signed `DeliverableManifest@1.0` via `timingSafeEqual`, enforces atomic
   * manifest replay protection (`manifest:${signature}`), and spawns the deliverable inside
   * `targetWorkspaceId` while recording imported custody lineage.
   */
  async importDeliverableManifest(
    tx: DbClient,
    manifest: DeliverableManifestV1,
    targetWorkspaceId: string,
    citySecret?: string,
    nowMs: number = Date.now(),
    options: { actorOccupantId?: string } = {},
  ): Promise<DeliverableRecord> {
    const cleanTargetWs = targetWorkspaceId?.trim();
    if (!cleanTargetWs) {
      throw new FederationError(
        'INVALID_FEDERATION_PAYLOAD',
        400,
        'targetWorkspaceId must be non-empty when importing DeliverableManifest@1.0',
      );
    }

    const parsed = DeliverableManifestV1Schema.safeParse(manifest);
    if (!parsed.success) {
      const sigIssue = parsed.error.issues.some((i) => i.path.includes('signature'));
      throw new FederationError(
        sigIssue ? 'INVALID_FEDERATION_SIGNATURE' : 'INVALID_FEDERATION_PAYLOAD',
        sigIssue ? 403 : 400,
        `Invalid DeliverableManifest@1.0 payload: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      );
    }

    const data = parsed.data;
    const secret = this.resolveVerificationSecret(data.sourceCityId, citySecret);
    const { signature, ...unsigned } = data;
    const expectedSig = signHmacSha256Hex(canonicalJson(unsigned), secret);

    if (!timingSafeEqualString(signature, expectedSig)) {
      throw new FederationError(
        'INVALID_FEDERATION_SIGNATURE',
        403,
        'DeliverableManifest@1.0 HMAC signature verification failed',
      );
    }

    const sourceCity = data.sourceCityId ?? 'unknown';
    const manifestNonce = `manifest:${signature}`;
    const lastCustodian = data.custodyEvents.at(-1)?.occupantId;
    const actorOccupantId =
      options.actorOccupantId?.trim() || lastCustodian || 'federation-gateway';

    return this.runWithNonceReplayGuard(
      {
        sourceCityId: sourceCity,
        nonce: manifestNonce,
        expiresAtMs: nowMs + 365 * 24 * 60 * 60 * 1000,
        nowMs,
        replayCode: 'REPLAYED_MANIFEST',
        replayMessage: `Replayed DeliverableManifest@1.0 signature from city "${sourceCity}"`,
        tx,
      },
      async () => {
        const spawned = await this.deps.lifecycle.spawnDeliverable(tx, {
          code: data.deliverable.code,
          title: data.deliverable.title,
          actorOccupantId,
          nowMs,
        });

        if (spawned.workspaceId && spawned.workspaceId !== cleanTargetWs) {
          throw new FederationError(
            'WORKSPACE_MISMATCH',
            403,
            `Imported deliverable workspaceId "${spawned.workspaceId}" does not match targetWorkspaceId "${cleanTargetWs}"`,
          );
        }

        this.importedLineageByDeliverableId.set(spawned.id, {
          ...(data.sourceCityId ? { sourceCityId: data.sourceCityId } : {}),
          sourceDeliverableId: data.deliverable.id,
          sourceStage: data.deliverable.stage,
          custodyEvents: data.custodyEvents,
          importedAtMs: nowMs,
        });

        return spawned;
      },
    );
  }

  getImportedManifestLineage(
    deliverableId: string,
  ): ImportedManifestLineage | undefined {
    return this.importedLineageByDeliverableId.get(deliverableId);
  }
}
