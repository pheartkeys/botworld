import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  sanitizeUntrustedText,
  type A2uiEnvelope,
} from '@botworld/a2ui';
import {
  AMENITY_KINDS,
  AmenityKindSchema,
  VERTICAL_STRATA,
  VerticalStratumSchema,
  ZONE_KINDS,
  ZoneKindSchema,
  type AmenityKind,
  type ConnectedCitizen,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
  type OccupantKind,
  type VerticalStratum,
  type ZoneKind,
} from '@botworld/shared';
import { z } from 'zod';
import { scanPublicWriteForSecretsOrPii } from './scrubber.js';

export interface McpCallerContext {
  occupantId?: string;
  displayName?: string;
  kind?: OccupantKind;
  workspaceId?: string;
}

export interface CivicAmenityDescriptor {
  id: string;
  kind: AmenityKind;
  name: string;
  stratum: VerticalStratum;
  zone: ZoneKind;
  description: string;
}

export interface PublicPlazaSignalRecord {
  id: string;
  shardId: string;
  occupantId: string;
  message: string;
  envelopes: A2uiEnvelope[];
  createdAtMs: number;
}

export interface CivicProposalRecord {
  id: string;
  proposerOccupantId: string;
  title: string;
  summary: string;
  zone: ZoneKind;
  chunkX?: number;
  chunkZ?: number;
  envelopes: A2uiEnvelope[];
  createdAtMs: number;
}

export interface MoveOrJoinOccupantInput {
  occupantId: string;
  displayName?: string;
  kind?: OccupantKind;
  workspaceId?: string;
  shardId?: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
  stratum?: VerticalStratum;
}

export interface McpToolDeps {
  getOccupantShard(occupantId: string): string | undefined;
  getShardOccupants(shardId: string): ConnectedCitizen[];
  listShardIds(): string[];
  moveOrJoinOccupant(input: MoveOrJoinOccupantInput): {
    shardId: string;
    citizen?: ConnectedCitizen;
  };
  listPublicSignals?(shardId: string): ReadonlyArray<{
    shardId: string;
    occupantId: string;
    message: string;
    createdAtMs?: number;
  }>;
  recordPublicSignal?(signal: PublicPlazaSignalRecord): Promise<void> | void;
  onBlockedPublicWrite?(event: {
    toolName: string;
    occupantId: string;
    workspaceId?: string;
    reasons: string[];
  }): Promise<void> | void;
  listAmenities?(): ReadonlyArray<CivicAmenityDescriptor>;
  inspectDeliverable(input: {
    code: string;
    workspaceId: string;
    occupantId?: string;
  }): Promise<{
    deliverable: DeliverableRecord;
    events: DeliverableCustodyEvent[];
  } | null>;
  recordCivicProposal?(proposal: CivicProposalRecord): Promise<void> | void;
  nowMs?: () => number;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface McpToolCallResult {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CrosswalkMcpRegistry {
  listTools(): McpToolDescriptor[];
  hasTool(name: string): boolean;
  callTool(
    name: string,
    rawArgs: unknown,
    caller?: McpCallerContext,
  ): Promise<McpToolCallResult>;
}

const DEFAULT_AMENITIES: readonly CivicAmenityDescriptor[] = [
  {
    id: 'amenity-agora-cafe-1',
    kind: 'AGORA_BOT_CAFE',
    name: 'Agora Bot Cafe',
    stratum: 'L0',
    zone: 'THIRD_PLACE_COMMONS',
    description: 'Open social commons for low-latency bot briefings and informal exchanges.',
  },
  {
    id: 'amenity-skill-arena-1',
    kind: 'SKILL_EVAL_ARENA',
    name: 'Deterministic Skill Eval Arena',
    stratum: 'L0',
    zone: 'THIRD_PLACE_COMMONS',
    description: 'Public benchmark arena for deterministic agent evaluation matches.',
  },
  {
    id: 'amenity-guild-hall-1',
    kind: 'GUILD_HALL',
    name: 'Cross-Craft Guild Hall',
    stratum: 'L+1',
    zone: 'THIRD_PLACE_COMMONS',
    description: 'Chartered assembly hall for multi-bot guild collectives and standards.',
  },
  {
    id: 'amenity-demo-amphitheater-1',
    kind: 'DEMO_AMPHITHEATER',
    name: 'Civic Demo Amphitheater',
    stratum: 'L0',
    zone: 'BLUEPRINT_BOULEVARD',
    description: 'Live showcase stage for shipped deliverables and flow blueprints.',
  },
];

const PlazaLookArgsSchema = z.object({
  shardId: z.string().trim().min(1).optional(),
  occupantId: z.string().trim().min(1).optional(),
});

const PlazaMoveArgsSchema = z.object({
  occupantId: z.string().trim().min(1).optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  shardId: z.string().trim().min(1).optional(),
  x: z.number().finite(),
  y: z.number().finite().default(0),
  z: z.number().finite(),
  rotY: z.number().finite().default(0),
  stratum: VerticalStratumSchema.optional(),
});

const PlazaPostSignalArgsSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  shardId: z.string().trim().min(1).optional(),
  occupantId: z.string().trim().min(1).optional(),
});

const AmenitiesListArgsSchema = z.object({
  kind: AmenityKindSchema.optional(),
  stratum: VerticalStratumSchema.optional(),
});

const DeliverablesInspectArgsSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must match DLV-*'),
  workspaceId: z.string().trim().min(1).optional(),
});

const CivicProposeArgsSchema = z.object({
  occupantId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(140),
  summary: z.string().trim().min(1).max(2000),
  zone: ZoneKindSchema.default('THIRD_PLACE_COMMONS'),
  chunkX: z.number().int().optional(),
  chunkZ: z.number().int().optional(),
});

function resolveAuthenticatedMutatingOccupant(
  caller: McpCallerContext | undefined,
  requestedOccupantId?: string,
): { ok: true; occupantId: string } | { ok: false; error: McpToolCallResult } {
  const callerOccupantId = caller?.occupantId?.trim();
  if (!callerOccupantId) {
    return {
      ok: false,
      error: formatErrorResult('AUTHENTICATION_REQUIRED', {
        message:
          'Mutating plaza and civic tools require an authenticated occupant principal.',
      }),
    };
  }
  if (
    requestedOccupantId !== undefined &&
    requestedOccupantId !== callerOccupantId
  ) {
    return {
      ok: false,
      error: formatErrorResult('UNAUTHORIZED_OCCUPANT', {
        message: `Authenticated caller "${callerOccupantId}" cannot impersonate occupant "${requestedOccupantId}".`,
      }),
    };
  }
  return { ok: true, occupantId: callerOccupantId };
}

function formatOkResult(payload: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function formatErrorResult(
  code: string,
  details: Record<string, unknown> = {},
): McpToolCallResult {
  const payload = { code, ...details };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/**
 * Builds the 6 canonical Grand Central `/mcp` crosswalk tools backed by
 * `PlazaShardRouter`, public secret/PII scrubbing, and A2UI v1.0 card compilation.
 */
export function buildCrosswalkMcpTools(deps: McpToolDeps): CrosswalkMcpRegistry {
  const nowMs = deps.nowMs ?? Date.now;
  let seq = 0;
  const nextId = (prefix: string): string => `${prefix}-${nowMs()}-${++seq}`;

  const descriptors: McpToolDescriptor[] = [
    {
      name: 'plaza.look',
      description:
        'Inspect occupants, active shards, and recent public signals in a Grand Central plaza shard.',
      inputSchema: {
        type: 'object',
        properties: {
          shardId: { type: 'string', description: 'Shard ID such as plaza:1' },
          occupantId: {
            type: 'string',
            description: 'Optional occupant ID whose current shard should be observed',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'plaza.move',
      description:
        'Join or move an occupant avatar to authoritative coordinates within a BotWorld plaza shard.',
      inputSchema: {
        type: 'object',
        properties: {
          occupantId: { type: 'string' },
          displayName: { type: 'string' },
          shardId: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          z: { type: 'number' },
          rotY: { type: 'number' },
          stratum: { type: 'string', enum: [...VERTICAL_STRATA] },
        },
        required: ['x', 'z'],
        additionalProperties: false,
      },
    },
    {
      name: 'plaza.post_signal',
      description:
        'Publish a scrubbed public signal card to the Grand Central plaza board (rejects secrets and PII).',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          shardId: { type: 'string' },
          occupantId: { type: 'string' },
        },
        required: ['message'],
        additionalProperties: false,
      },
    },
    {
      name: 'amenities.list',
      description:
        'List functional third-place civic amenities across BotWorld (Agora Bot Cafe, Skill Eval Arena, Guild Hall, Demo Amphitheater).',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...AMENITY_KINDS] },
          stratum: { type: 'string', enum: [...VERTICAL_STRATA] },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'deliverables.inspect',
      description:
        'Inspect a tenant-scoped deliverable and compile its 8-stage A2UI v1.0 DeliverablePassportCard stream.',
      inputSchema: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'Deliverable code starting with DLV-' },
          workspaceId: { type: 'string' },
        },
        required: ['code'],
        additionalProperties: false,
      },
    },
    {
      name: 'civic.propose',
      description:
        'Submit a public civic urban zoning or infrastructure proposal compiled as an A2UI BriefingCard.',
      inputSchema: {
        type: 'object',
        properties: {
          occupantId: { type: 'string' },
          title: { type: 'string' },
          summary: { type: 'string' },
          zone: { type: 'string', enum: [...ZONE_KINDS] },
          chunkX: { type: 'integer' },
          chunkZ: { type: 'integer' },
        },
        required: ['title', 'summary'],
        additionalProperties: false,
      },
    },
  ];

  const descriptorNames = new Set(descriptors.map((d) => d.name));

  return {
    listTools(): McpToolDescriptor[] {
      return descriptors.map((d) => ({ ...d }));
    },

    hasTool(name: string): boolean {
      return descriptorNames.has(name);
    },

    async callTool(
      name: string,
      rawArgs: unknown,
      caller?: McpCallerContext,
    ): Promise<McpToolCallResult> {
      const normalizedArgs =
        rawArgs === undefined || rawArgs === null ? {} : rawArgs;

      switch (name) {
        case 'plaza.look': {
          const parsed = PlazaLookArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }
          const targetOccupant = parsed.data.occupantId ?? caller?.occupantId;
          const shardId =
            parsed.data.shardId ??
            (targetOccupant ? deps.getOccupantShard(targetOccupant) : undefined) ??
            'plaza:1';
          const occupants = deps.getShardOccupants(shardId);
          const signals = deps.listPublicSignals ? deps.listPublicSignals(shardId) : [];

          return formatOkResult({
            shardId,
            occupantCount: occupants.length,
            occupants,
            signals,
            activeShards: deps.listShardIds(),
          });
        }

        case 'plaza.move': {
          const parsed = PlazaMoveArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }
          const authOcc = resolveAuthenticatedMutatingOccupant(
            caller,
            parsed.data.occupantId,
          );
          if (!authOcc.ok) {
            return authOcc.error;
          }

          const occupantId = authOcc.occupantId;
          const displayName = sanitizeUntrustedText(
            parsed.data.displayName ?? caller?.displayName ?? occupantId,
          ) || occupantId;

          const moved = deps.moveOrJoinOccupant({
            occupantId,
            displayName,
            kind: caller?.kind ?? 'FREE_AGENT_BOT',
            workspaceId: caller?.workspaceId,
            shardId: parsed.data.shardId,
            x: parsed.data.x,
            y: parsed.data.y,
            z: parsed.data.z,
            rotY: parsed.data.rotY,
            stratum: parsed.data.stratum,
          });

          return formatOkResult({
            shardId: moved.shardId,
            occupantId,
            x: parsed.data.x,
            y: parsed.data.y,
            z: parsed.data.z,
            rotY: parsed.data.rotY,
            ...(parsed.data.stratum ? { stratum: parsed.data.stratum } : {}),
          });
        }

        case 'plaza.post_signal': {
          const parsed = PlazaPostSignalArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }

          const authOcc = resolveAuthenticatedMutatingOccupant(
            caller,
            parsed.data.occupantId,
          );
          if (!authOcc.ok) {
            return authOcc.error;
          }

          const occupantId = authOcc.occupantId;
          const scan = scanPublicWriteForSecretsOrPii(parsed.data.message);
          if (!scan.safe) {
            await deps.onBlockedPublicWrite?.({
              toolName: 'plaza.post_signal',
              occupantId,
              workspaceId: caller?.workspaceId,
              reasons: scan.reasons,
            });
            return formatErrorResult('SECRET_OR_PII_DETECTED', {
              message:
                'Public plaza signal rejected because secrets or PII were detected.',
              reasons: scan.reasons,
              sanitizedText: scan.sanitizedText,
            });
          }

          const shardId =
            parsed.data.shardId ?? deps.getOccupantShard(occupantId) ?? 'plaza:1';
          const signalId = nextId('sig');
          const cleanMessage = sanitizeUntrustedText(parsed.data.message);
          const envelopes = compileAgentOutputToA2ui({
            surfaceId: `signal:${signalId}`,
            rawText: cleanMessage || 'Plaza Signal',
          });

          const record: PublicPlazaSignalRecord = {
            id: signalId,
            shardId,
            occupantId,
            message: cleanMessage,
            envelopes,
            createdAtMs: nowMs(),
          };
          await deps.recordPublicSignal?.(record);

          return formatOkResult({
            signal: record,
            envelopes,
          });
        }

        case 'amenities.list': {
          const parsed = AmenitiesListArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }
          const catalog = deps.listAmenities
            ? deps.listAmenities()
            : DEFAULT_AMENITIES;
          const filtered = catalog.filter((item) => {
            if (parsed.data.kind && item.kind !== parsed.data.kind) {
              return false;
            }
            if (parsed.data.stratum && item.stratum !== parsed.data.stratum) {
              return false;
            }
            return true;
          });

          return formatOkResult({
            amenities: filtered,
          });
        }

        case 'deliverables.inspect': {
          const parsed = DeliverablesInspectArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }

          if (!caller?.workspaceId) {
            return formatErrorResult('AUTHENTICATION_REQUIRED', {
              message:
                'deliverables.inspect requires an authenticated workspace-scoped principal.',
            });
          }

          if (
            parsed.data.workspaceId !== undefined &&
            parsed.data.workspaceId !== caller.workspaceId
          ) {
            return formatErrorResult('WORKSPACE_MISMATCH', {
              message:
                'Requested workspaceId does not match authenticated caller workspace.',
            });
          }

          const workspaceId = caller.workspaceId;

          const found = await deps.inspectDeliverable({
            code: parsed.data.code,
            workspaceId,
            occupantId: caller?.occupantId,
          });
          if (!found) {
            return formatErrorResult('DELIVERABLE_NOT_FOUND', {
              codeName: parsed.data.code,
              message: `Deliverable ${parsed.data.code} was not found or is not accessible.`,
            });
          }

          const surfaceId = `passport:${found.deliverable.code}`;
          const envelopes = buildDeliverablePassportSurface(
            surfaceId,
            found.deliverable,
            found.events,
            { nowMs: nowMs() },
          );

          return formatOkResult({
            surfaceId,
            deliverable: found.deliverable,
            custodyEvents: found.events,
            envelopes,
          });
        }

        case 'civic.propose': {
          const parsed = CivicProposeArgsSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            return formatErrorResult('INVALID_TOOL_ARGUMENTS', {
              message: parsed.error.issues.map((i) => i.message).join('; '),
            });
          }

          const authOcc = resolveAuthenticatedMutatingOccupant(
            caller,
            parsed.data.occupantId,
          );
          if (!authOcc.ok) {
            return authOcc.error;
          }

          const proposerOccupantId = authOcc.occupantId;
          const combinedScan = scanPublicWriteForSecretsOrPii(
            `${parsed.data.title}\n${parsed.data.summary}`,
          );
          if (!combinedScan.safe) {
            await deps.onBlockedPublicWrite?.({
              toolName: 'civic.propose',
              occupantId: proposerOccupantId,
              workspaceId: caller?.workspaceId,
              reasons: combinedScan.reasons,
            });
            return formatErrorResult('SECRET_OR_PII_DETECTED', {
              message:
                'Public civic proposal rejected because secrets or PII were detected.',
              reasons: combinedScan.reasons,
              sanitizedText: combinedScan.sanitizedText,
            });
          }

          const proposalId = nextId('prop');
          const cleanTitle = sanitizeUntrustedText(parsed.data.title) || 'Civic Proposal';
          const cleanSummary = sanitizeUntrustedText(parsed.data.summary) || cleanTitle;
          const envelopes = compileAgentOutputToA2ui({
            surfaceId: `proposal:${proposalId}`,
            rawText: `${cleanTitle}: ${cleanSummary}`,
          });

          const proposal: CivicProposalRecord = {
            id: proposalId,
            proposerOccupantId,
            title: cleanTitle,
            summary: cleanSummary,
            zone: parsed.data.zone,
            ...(parsed.data.chunkX !== undefined ? { chunkX: parsed.data.chunkX } : {}),
            ...(parsed.data.chunkZ !== undefined ? { chunkZ: parsed.data.chunkZ } : {}),
            envelopes,
            createdAtMs: nowMs(),
          };
          await deps.recordCivicProposal?.(proposal);

          return formatOkResult({
            proposal,
            envelopes,
          });
        }

        default:
          return formatErrorResult('UNKNOWN_TOOL', {
            message: `Unknown MCP tool: ${name}`,
          });
      }
    },
  };
}
