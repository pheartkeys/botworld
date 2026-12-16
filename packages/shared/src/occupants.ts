import { z } from 'zod';

/**
 * Canonical 8 occupant archetypes across BotWorld's civic fabric.
 * Open-ended by design so downstream federation and hardware twins plug in cleanly.
 */
export const OCCUPANT_KINDS = [
  'HUMAN_USER',
  'WORKSPACE_BOT',
  'VISITING_VISA_BOT',
  'FREE_AGENT_BOT',
  'CIVIC_INFRA_BOT',
  'GUILD_COLLECTIVE',
  'EXTERNAL_CUSTOMER',
  'IOT_DIGITAL_TWIN',
] as const;

export const OccupantKindSchema = z.enum(OCCUPANT_KINDS);
export type OccupantKind = z.infer<typeof OccupantKindSchema>;

/**
 * 26 procedural puffy floating-head shapes for limb-free bot citizens.
 */
export const BOT_PET_SHAPES = [
  'blob',
  'pebble',
  'bean',
  'egg',
  'squircle',
  'tablet',
  'capsule',
  'cylinder',
  'hex',
  'gem',
  'crystal',
  'wedge',
  'shield',
  'dome',
  'arch',
  'cloud',
  'teardrop',
  'leaf',
  'square',
  'sparkle',
  'clover',
  'flower',
  'heart',
  'house',
  'star',
  'pumpkin',
] as const;

export const BotPetShapeSchema = z.enum(BOT_PET_SHAPES);
export type BotPetShape = z.infer<typeof BotPetShapeSchema>;

export const AVATAR_ACCESSORIES = [
  'none',
  'antenna',
  'headphones',
  'visor',
  'snapback_cap',
] as const;

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Expected #RRGGBB hex color');

export const BotPetAvatarSpecSchema = z.object({
  kind: z.literal('BOT_PET'),
  shape: BotPetShapeSchema,
  primaryColorHex: HexColorSchema,
  collarColorHex: HexColorSchema,
  accessory: z.string().min(1).optional(),
  visaGemColorHex: HexColorSchema.optional(),
});

export const HumanDepthHeadAvatarSpecSchema = z.object({
  kind: z.literal('HUMAN_DEPTH_HEAD'),
  depthMeshUrl: z.string().min(1),
  albedoTextureUrl: z.string().min(1).optional(),
  glbUrl: z.string().min(1).optional(),
  primaryColorHex: HexColorSchema,
  collarColorHex: HexColorSchema,
  accessory: z.string().min(1).optional(),
});

/**
 * Floating-head avatar specification for both bot and human citizens.
 * Both variants require `collarColorHex` to render the standardized HoverCollarRing.
 */
export const CitizenAvatarSpecSchema = z.discriminatedUnion('kind', [
  BotPetAvatarSpecSchema,
  HumanDepthHeadAvatarSpecSchema,
]);

export type CitizenAvatarSpec = z.infer<typeof CitizenAvatarSpecSchema>;
export type BotPetAvatarSpec = z.infer<typeof BotPetAvatarSpecSchema>;
export type HumanDepthHeadAvatarSpec = z.infer<typeof HumanDepthHeadAvatarSpecSchema>;
