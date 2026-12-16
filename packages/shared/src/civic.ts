import { z } from 'zod';

/** Four vertical civic strata from subterranean utilities to express drone corridors. */
export const VERTICAL_STRATA = ['L-1', 'L0', 'L+1', 'L+2'] as const;
export const VerticalStratumSchema = z.enum(VERTICAL_STRATA);
export type VerticalStratum = z.infer<typeof VerticalStratumSchema>;

/** Seven civic urban zoning classifications. */
export const ZONE_KINDS = [
  'CIVIC_TRANSIT_CORE',
  'THIRD_PLACE_COMMONS',
  'BLUEPRINT_BOULEVARD',
  'COMPANY_CAMPUS',
  'JOINT_VENTURE_DISTRICT',
  'INDUSTRIAL_FOUNDRY',
  'FRONTIER_RESERVE',
] as const;
export const ZoneKindSchema = z.enum(ZONE_KINDS);
export type ZoneKind = z.infer<typeof ZoneKindSchema>;

/** Four metered civic utility grids powering workspace and plaza operations. */
export const UTILITY_GRID_KINDS = [
  'COMPUTE_POWER',
  'CONTEXT_FIBER',
  'MEMORY_WATERWORKS',
  'SAFETY_SCRUB_PLANT',
] as const;
export const UtilityGridKindSchema = z.enum(UTILITY_GRID_KINDS);
export type UtilityGridKind = z.infer<typeof UtilityGridKindSchema>;

export const UTILITY_GRID_STATUSES = [
  'NOMINAL',
  'BROWNOUT_FAILOVER',
  'DEGRADED',
] as const;
export const UtilityGridStatusSchema = z.enum(UTILITY_GRID_STATUSES);
export type UtilityGridStatus = z.infer<typeof UtilityGridStatusSchema>;

/** Five physical and logical transit modes across BotWorld. */
export const TRANSIT_MODES = [
  'WALKWAY_SKYBRIDGE',
  'BOT_METRO_RAIL',
  'PNEUMATIC_CAPSULE_TUBE',
  'COURIER_DRONE',
  'INTERCITY_MCP_EXPRESS',
] as const;
export const TransitModeSchema = z.enum(TRANSIT_MODES);
export type TransitMode = z.infer<typeof TransitModeSchema>;

/** Telemetry weather states derived from live platform conversion and error signals. */
export const TELEMETRY_WEATHERS = [
  'GOLDEN_TRADE_WINDS',
  'CLEAR',
  'RATE_LIMIT_STORM',
] as const;
export const TelemetryWeatherSchema = z.enum(TELEMETRY_WEATHERS);
export type TelemetryWeather = z.infer<typeof TelemetryWeatherSchema>;

/** Functional third-place social amenities for bot and human interaction. */
export const AMENITY_KINDS = [
  'AGORA_BOT_CAFE',
  'SKILL_EVAL_ARENA',
  'GUILD_HALL',
  'DEMO_AMPHITHEATER',
] as const;
export const AmenityKindSchema = z.enum(AMENITY_KINDS);
export type AmenityKind = z.infer<typeof AmenityKindSchema>;

export const CIVIC_LENS_MODES = [
  'FULL_CITY',
  'DELIVERABLE_XRAY',
  'UTILITY_GRIDS',
  'BOT_TRANSIT',
  'AMENITIES',
] as const;
export const CivicLensModeSchema = z.enum(CIVIC_LENS_MODES);
export type CivicLensMode = z.infer<typeof CivicLensModeSchema>;

export const CAMERA_MODES = [
  'ISOMETRIC_CAMPUS',
  'STREET_THIRD_PERSON',
] as const;
export const CameraModeSchema = z.enum(CAMERA_MODES);
export type CameraMode = z.infer<typeof CameraModeSchema>;

/** Open integer chunk coordinate on the horizontal world grid. */
export const ChunkCoordSchema = z.object({
  chunkX: z.number().int(),
  chunkZ: z.number().int(),
});
export type ChunkCoord = z.infer<typeof ChunkCoordSchema>;
