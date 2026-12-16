import { z } from 'zod';
import { TelemetryWeatherSchema, VerticalStratumSchema } from './civic.js';
import {
  DeliverableBottleneckAlertSchema,
  DeliverableStageSchema,
} from './deliverables.js';
import { CollarIndicatorSchema } from './gatekeeper.js';
import { WorkVisaStatusSchema } from './intercompany.js';
import { CitizenAvatarSpecSchema, OccupantKindSchema } from './occupants.js';

export const ConnectedCitizenSchema = z.object({
  occupantId: z.string().min(1),
  displayName: z.string().min(1),
  kind: OccupantKindSchema,
  workspaceId: z.string().min(1).optional(),
  homeWorkspaceId: z.string().min(1).optional(),
  visitingVisaId: z.string().min(1).optional(),
  collarIndicator: CollarIndicatorSchema.optional(),
  avatar: CitizenAvatarSpecSchema.optional(),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  rotY: z.number(),
  stratum: VerticalStratumSchema.optional(),
});

export type ConnectedCitizen = z.infer<typeof ConnectedCitizenSchema>;

export const MetroTramStateSchema = z.object({
  tramId: z.string().min(1),
  lineName: z.string().min(1),
  stratum: VerticalStratumSchema,
  progress01: z.number().min(0).max(1),
});

export type MetroTramState = z.infer<typeof MetroTramStateSchema>;

export const PneumaticCapsuleStateSchema = z.object({
  deliverableCode: z.string().min(1),
  stage: DeliverableStageSchema,
  stratum: VerticalStratumSchema,
  progress01: z.number().min(0).max(1),
  isBottlenecked: z.boolean(),
});

export type PneumaticCapsuleState = z.infer<typeof PneumaticCapsuleStateSchema>;

/** Frames sent by connected clients over `/ws/world`. */
export const ClientWorldFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('join_shard'),
    occupantId: z.string().min(1),
    displayName: z.string().min(1),
    kind: OccupantKindSchema,
    workspaceId: z.string().min(1).optional(),
    preferredShardId: z.string().min(1).optional(),
    avatar: CitizenAvatarSpecSchema.optional(),
    x: z.number().default(0),
    y: z.number().default(0),
    z: z.number().default(0),
    rotY: z.number().default(0),
    stratum: VerticalStratumSchema.optional(),
  }),
  z.object({
    type: z.literal('move'),
    occupantId: z.string().min(1),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    rotY: z.number(),
    stratum: VerticalStratumSchema.optional(),
  }),
  z.object({
    type: z.literal('teleport_shard'),
    occupantId: z.string().min(1),
    targetShardId: z.string().min(1),
  }),
  z.object({
    type: z.literal('leave_shard'),
    occupantId: z.string().min(1),
  }),
  z.object({
    type: z.literal('ping'),
    clientTimeMs: z.number().nonnegative(),
  }),
]);

export type ClientWorldFrame = z.infer<typeof ClientWorldFrameSchema>;

/** Authoritative frames broadcast by `world-server` over `/ws/world`. */
export const ServerWorldFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('shard_snapshot'),
    shardId: z.string().min(1),
    occupants: z.array(ConnectedCitizenSchema),
    serverTimeMs: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('citizen_joined'),
    shardId: z.string().min(1),
    citizen: ConnectedCitizenSchema,
  }),
  z.object({
    type: z.literal('citizen_moved'),
    shardId: z.string().min(1),
    occupantId: z.string().min(1),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    rotY: z.number(),
    stratum: VerticalStratumSchema.optional(),
  }),
  z.object({
    type: z.literal('citizen_left'),
    shardId: z.string().min(1),
    occupantId: z.string().min(1),
  }),
  z.object({
    type: z.literal('civic_tick'),
    serverTimeMs: z.number().nonnegative(),
    weather: TelemetryWeatherSchema,
    metroTrams: z.array(MetroTramStateSchema),
    capsules: z.array(PneumaticCapsuleStateSchema),
    bottlenecks: z.array(DeliverableBottleneckAlertSchema),
  }),
  z.object({
    type: z.literal('citizen_collar_alert'),
    shardId: z.string().min(1).optional(),
    occupantId: z.string().min(1),
    indicator: CollarIndicatorSchema,
    approvalRequestId: z.string().min(1).optional(),
    visaId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('citizenCollarAlert'),
    shardId: z.string().min(1).optional(),
    occupantId: z.string().min(1),
    indicator: CollarIndicatorSchema,
    approvalRequestId: z.string().min(1).optional(),
    visaId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('embassy_visa_presence'),
    shardId: z.string().min(1),
    occupantId: z.string().min(1),
    hostWorkspaceId: z.string().min(1),
    homeWorkspaceId: z.string().min(1),
    visaId: z.string().min(1),
    status: WorkVisaStatusSchema,
    indicator: CollarIndicatorSchema,
  }),
  z.object({
    type: z.literal('error'),
    code: z.string().min(1),
    message: z.string().min(1),
  }),
  z.object({
    type: z.literal('pong'),
    clientTimeMs: z.number().nonnegative(),
    serverTimeMs: z.number().nonnegative(),
  }),
]);

export type ServerWorldFrame = z.infer<typeof ServerWorldFrameSchema>;
