import { describe, expect, it } from 'vitest';
import {
  AMENITY_KINDS,
  BOT_PET_SHAPES,
  CitizenAvatarSpecSchema,
  ClientWorldFrameSchema,
  DELIVERABLE_STAGES,
  DeliverableBottleneckAlertSchema,
  DeliverableCustodyEventSchema,
  DeliverableRecordSchema,
  OCCUPANT_KINDS,
  ServerWorldFrameSchema,
  TELEMETRY_WEATHERS,
  TRANSIT_MODES,
  UTILITY_GRID_KINDS,
  VERTICAL_STRATA,
  ZONE_KINDS,
  type DeliverableBottleneckAlert,
  type DeliverableCustodyEvent,
  type DeliverableRecord,
  type DeliverableStage,
} from '../src/index.js';

describe('BotWorld shared contracts', () => {
  it('locks all 26 procedural bot shapes and 8 extensible occupant archetypes', () => {
    expect(BOT_PET_SHAPES).toHaveLength(26);
    expect(BOT_PET_SHAPES).toContain('squircle');
    expect(BOT_PET_SHAPES).toContain('pumpkin');
    expect(new Set(BOT_PET_SHAPES).size).toBe(26);
    expect(OCCUPANT_KINDS).toEqual([
      'HUMAN_USER',
      'WORKSPACE_BOT',
      'VISITING_VISA_BOT',
      'FREE_AGENT_BOT',
      'CIVIC_INFRA_BOT',
      'GUILD_COLLECTIVE',
      'EXTERNAL_CUSTOMER',
      'IOT_DIGITAL_TWIN',
    ]);
  });

  it('locks the 8 canonical deliverable lifecycle stages and 4 civic utility grids', () => {
    expect(DELIVERABLE_STAGES).toEqual([
      'BRIEFED',
      'IN_PRODUCTION',
      'ASSEMBLED',
      'DETERMINISTIC_QA_GATE',
      'POLICY_OR_HUMAN_REVIEW',
      'IN_TRANSIT_OR_LIVE',
      'FIELD_MEASURED',
      'ITERATED_OR_ARCHIVED',
    ]);
    expect(UTILITY_GRID_KINDS).toEqual([
      'COMPUTE_POWER',
      'CONTEXT_FIBER',
      'MEMORY_WATERWORKS',
      'SAFETY_SCRUB_PLANT',
    ]);
    expect(VERTICAL_STRATA).toEqual(['L-1', 'L0', 'L+1', 'L+2']);
    expect(ZONE_KINDS).toEqual([
      'CIVIC_TRANSIT_CORE',
      'THIRD_PLACE_COMMONS',
      'BLUEPRINT_BOULEVARD',
      'COMPANY_CAMPUS',
      'JOINT_VENTURE_DISTRICT',
      'INDUSTRIAL_FOUNDRY',
      'FRONTIER_RESERVE',
    ]);
    expect(TRANSIT_MODES).toEqual([
      'WALKWAY_SKYBRIDGE',
      'BOT_METRO_RAIL',
      'PNEUMATIC_CAPSULE_TUBE',
      'COURIER_DRONE',
      'INTERCITY_MCP_EXPRESS',
    ]);
    expect(TELEMETRY_WEATHERS).toEqual([
      'GOLDEN_TRADE_WINDS',
      'CLEAR',
      'RATE_LIMIT_STORM',
    ]);
    expect(AMENITY_KINDS).toEqual([
      'AGORA_BOT_CAFE',
      'SKILL_EVAL_ARENA',
      'GUILD_HALL',
      'DEMO_AMPHITHEATER',
    ]);
  });

  it('requires a hover-collar color on both bot pet heads and volumetric human heads', () => {
    const humanHead = CitizenAvatarSpecSchema.parse({
      kind: 'HUMAN_DEPTH_HEAD',
      depthMeshUrl: 's3://avatars/founder.mesh.json',
      primaryColorHex: '#d99b78',
      collarColorHex: '#38bdf8',
      accessory: 'snapback_cap',
    });
    expect(humanHead.collarColorHex).toBe('#38bdf8');

    const botHead = CitizenAvatarSpecSchema.parse({
      kind: 'BOT_PET',
      shape: 'square',
      primaryColorHex: '#689fd8',
      collarColorHex: '#f59e0b',
      accessory: 'antenna',
    });
    expect(botHead.collarColorHex).toBe('#f59e0b');

    expect(() =>
      CitizenAvatarSpecSchema.parse({
        kind: 'HUMAN_DEPTH_HEAD',
        depthMeshUrl: 's3://avatars/founder.mesh.json',
        primaryColorHex: '#d99b78',
      }),
    ).toThrow();

    expect(() =>
      CitizenAvatarSpecSchema.parse({
        kind: 'BOT_PET',
        shape: 'square',
        primaryColorHex: '#689fd8',
      }),
    ).toThrow();
  });

  it('validates deliverable records, custody events, and bottleneck alerts', () => {
    const record = DeliverableRecordSchema.parse({
      id: 'dlv-1',
      workspaceId: 'ws-1',
      code: 'DLV-408',
      title: '24h Client Fulfillment & QA SOP — Variant B',
      stage: 'POLICY_OR_HUMAN_REVIEW',
      stageEnteredAtMs: 4000,
      createdAtMs: 1000,
    });
    expect(record.code).toBe('DLV-408');

    const custody = DeliverableCustodyEventSchema.parse({
      id: 'ev-1',
      deliverableId: 'dlv-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      fromStage: 'DETERMINISTIC_QA_GATE',
      toStage: 'POLICY_OR_HUMAN_REVIEW',
      activeCycleMs: 180_000,
      queueWaitMs: 660_000,
      utilityUnits: 3,
      approvalGrantId: 'grant-1',
      qaReceiptJson: { spamFlags: 0 },
      createdAtMs: 4000,
    });
    expect(custody.queueWaitMs).toBe(660_000);

    const initialCustody = DeliverableCustodyEventSchema.parse({
      id: 'ev-0',
      deliverableId: 'dlv-1',
      workspaceId: 'ws-1',
      occupantId: 'bot-1',
      fromStage: null,
      toStage: 'BRIEFED',
      activeCycleMs: 0,
      queueWaitMs: 0,
      utilityUnits: 0,
      createdAtMs: 1000,
    });
    expect(initialCustody.fromStage).toBeNull();

    const alert = DeliverableBottleneckAlertSchema.parse({
      deliverableCode: 'DLV-419',
      stage: 'POLICY_OR_HUMAN_REVIEW',
      queueWaitMs: 660_000,
    });
    expect(alert.deliverableCode).toBe('DLV-419');

    // Bidirectional structural check against pinned contract shapes
    const exactRecord: {
      id: string;
      workspaceId: string;
      code: string;
      title: string;
      stage: DeliverableStage;
      stageEnteredAtMs: number;
      createdAtMs: number;
    } = record;
    const roundTripRecord: DeliverableRecord = exactRecord;
    expect(roundTripRecord.id).toBe('dlv-1');

    const exactCustody: {
      id: string;
      deliverableId: string;
      workspaceId: string;
      occupantId: string;
      fromStage: DeliverableStage | null;
      toStage: DeliverableStage;
      activeCycleMs: number;
      queueWaitMs: number;
      utilityUnits: number;
      approvalGrantId?: string;
      qaReceiptJson?: Record<string, unknown>;
      createdAtMs: number;
    } = custody;
    const roundTripCustody: DeliverableCustodyEvent = exactCustody;
    expect(roundTripCustody.id).toBe('ev-1');

    const exactAlert: {
      deliverableCode: string;
      stage: DeliverableStage;
      queueWaitMs: number;
    } = alert;
    const roundTripAlert: DeliverableBottleneckAlert = exactAlert;
    expect(roundTripAlert.deliverableCode).toBe('DLV-419');
  });

  it('validates ClientWorldFrame and ServerWorldFrame websocket protocol frames', () => {
    const clientJoin = ClientWorldFrameSchema.parse({
      type: 'join_shard',
      occupantId: 'occ-1',
      displayName: 'Scout Bot',
      kind: 'WORKSPACE_BOT',
      preferredShardId: 'plaza:1',
    });
    expect(clientJoin.type).toBe('join_shard');

    const serverTick = ServerWorldFrameSchema.parse({
      type: 'civic_tick',
      serverTimeMs: 10_000,
      weather: 'GOLDEN_TRADE_WINDS',
      metroTrams: [
        {
          tramId: 'tram-1',
          lineName: 'Civic Loop A',
          stratum: 'L+1',
          progress01: 0.25,
        },
      ],
      capsules: [
        {
          deliverableCode: 'DLV-408',
          stage: 'IN_TRANSIT_OR_LIVE',
          stratum: 'L+1',
          progress01: 0.5,
          isBottlenecked: false,
        },
      ],
      bottlenecks: [],
    });
    expect(serverTick.type).toBe('civic_tick');

    expect(() =>
      ClientWorldFrameSchema.parse({
        type: 'unknown_action',
      }),
    ).toThrow();
  });
});
