import { z } from 'zod';
import { HexColorSchema } from './occupants.js';

/**
 * Fifteen multi-source research channels supported by `services/intel-media`.
 */
export const RESEARCH_CHANNELS = [
  'web',
  'github',
  'reddit',
  'twitter',
  'youtube',
  'linkedin',
  'instagram',
  'facebook',
  'bilibili',
  'xiaohongshu',
  'xiaoyuzhou',
  'xueqiu',
  'v2ex',
  'boss',
  'opencli_site',
] as const;

export const ResearchChannelSchema = z.enum(RESEARCH_CHANNELS);
export type ResearchChannel = z.infer<typeof ResearchChannelSchema>;

export const ResearchAccessModeSchema = z.enum(['public', 'runner_cdp', 'sandbox']);
export type ResearchAccessMode = z.infer<typeof ResearchAccessModeSchema>;

export const ResearchStatusSchema = z.enum(['OK', 'NEED_LOGIN', 'ERROR']);
export type ResearchStatus = z.infer<typeof ResearchStatusSchema>;

export const ResearchItemSchema = z.object({
  url: z.string().min(1),
  title: z.string(),
  summary: z.string(),
  access_mode: ResearchAccessModeSchema,
  author: z.string().optional(),
  published_at: z.string().optional(),
});

export type ResearchItem = z.infer<typeof ResearchItemSchema>;

export const ResearchHarvestRequestSchema = z.object({
  workspace_id: z.string().min(1),
  channel: ResearchChannelSchema,
  query: z.string().min(1).optional(),
  target_url: z.string().min(1).optional(),
  limit: z.number().int().positive().max(100).optional(),
  cdp_relay_url: z.string().min(1).optional(),
  cdp_relay_token: z.string().min(1).optional(),
});

export type ResearchHarvestRequest = z.infer<typeof ResearchHarvestRequestSchema>;

export const ResearchHarvestResponseSchema = z.object({
  workspace_id: z.string().min(1),
  channel: ResearchChannelSchema,
  status: ResearchStatusSchema,
  error_code: z.string().min(1).optional(),
  items: z.array(ResearchItemSchema),
});

export type ResearchHarvestResponse = z.infer<typeof ResearchHarvestResponseSchema>;

export const BrandDnaExtractRequestSchema = z.object({
  workspace_id: z.string().min(1),
  url: z.string().min(1),
});

export type BrandDnaExtractRequest = z.infer<typeof BrandDnaExtractRequestSchema>;

/**
 * Extracted brand visual palette, typography, tone of voice, and messaging profile.
 */
export const BrandDnaProfileSchema = z.object({
  workspace_id: z.string().min(1).optional(),
  url: z.string().min(1),
  brand_name: z.string().min(1),
  primary_colors: z.array(HexColorSchema).min(1),
  secondary_colors: z.array(HexColorSchema).optional(),
  fonts: z.array(z.string().min(1)).min(1),
  tone_of_voice: z.string().min(1),
  key_messages: z.array(z.string().min(1)).optional(),
  logo_url: z.string().min(1).optional(),
  screenshot_url: z.string().min(1).optional(),
});

export type BrandDnaProfile = z.infer<typeof BrandDnaProfileSchema>;

/**
 * Eight supported output canvas formats for Brand-DNA creative rendering.
 */
export const CREATIVE_FORMATS = [
  'instagram_feed',
  'instagram_story',
  'linkedin_post',
  'facebook_ad',
  'x_post',
  'web_banner',
  'email_header',
  'youtube_thumbnail',
] as const;

export const CreativeFormatSchema = z.enum(CREATIVE_FORMATS);
export type CreativeFormat = z.infer<typeof CreativeFormatSchema>;

export const CREATIVE_MODES = ['BRAND_CAMPAIGN', 'PHOTO_STUDIO'] as const;
export const CreativeModeSchema = z.enum(CREATIVE_MODES);
export type CreativeMode = z.infer<typeof CreativeModeSchema>;

export const CREATIVE_PROVIDERS = [
  'RUNNER_LOCAL_GPU',
  'IMAGEN',
  'OPENAI_GPT_IMAGE_1',
  'FLUX',
  'MUAPI',
  'CPU_SYNTHETIC_FALLBACK',
] as const;

export const CreativeProviderSchema = z.enum(CREATIVE_PROVIDERS);
export type CreativeProvider = z.infer<typeof CreativeProviderSchema>;

export const CREATIVE_GRID_POSITIONS = [
  'top_left',
  'top_center',
  'top_right',
  'center_left',
  'center',
  'center_right',
  'bottom_left',
  'bottom_center',
  'bottom_right',
] as const;

export const CreativeGridPositionSchema = z.enum(CREATIVE_GRID_POSITIONS);
export type CreativeGridPosition = z.infer<typeof CreativeGridPositionSchema>;

export const CreativeRenderRequestSchema = z.object({
  workspace_id: z.string().min(1),
  mode: CreativeModeSchema.optional(),
  format_id: CreativeFormatSchema,
  photo_style_id: z.string().min(1).optional(),
  prefer_runner_gpu: z.boolean().optional(),
  runner_gpu_url: z.string().min(1).optional(),
  brand_dna: BrandDnaProfileSchema,
  headline: z.string().min(1),
  cta: z.string().min(1).optional(),
  grid_position: CreativeGridPositionSchema.optional(),
});

export type CreativeRenderRequest = z.infer<typeof CreativeRenderRequestSchema>;

export const CreativeRenderResponseSchema = z.object({
  image_url: z.string().min(1),
  provider_used: CreativeProviderSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export type CreativeRenderResponse = z.infer<typeof CreativeRenderResponseSchema>;

export const TranscriptWordSchema = z.object({
  word: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});

export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const CaptionSegmentSchema = z.object({
  text: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});

export type CaptionSegment = z.infer<typeof CaptionSegmentSchema>;

export const RetentionPointSchema = z.object({
  second: z.number().nonnegative(),
  retention_pct: z.number().min(0).max(100),
});

export type RetentionPoint = z.infer<typeof RetentionPointSchema>;

export const VideoClipAndScoreRequestSchema = z.object({
  workspace_id: z.string().min(1),
  source_video_url: z.string().min(1),
  start_sec: z.number().nonnegative().optional(),
  end_sec: z.number().positive().optional(),
  caption_style: z.string().min(1).optional(),
  transcript_words: z.array(TranscriptWordSchema).optional(),
});

export type VideoClipAndScoreRequest = z.infer<typeof VideoClipAndScoreRequestSchema>;

export const VideoClipAndScoreResponseSchema = z.object({
  clip_video_url: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  overall_score: z.number().min(0).max(100),
  predicted_retention_curve: z.array(RetentionPointSchema),
  captions: z.array(CaptionSegmentSchema),
  hook_score: z.number().min(0).max(100).optional(),
  pacing_score: z.number().min(0).max(100).optional(),
  audio_score: z.number().min(0).max(100).optional(),
});

export type VideoClipAndScoreResponse = z.infer<typeof VideoClipAndScoreResponseSchema>;

export const AVATAR_SOURCE_KINDS = ['SELFIE_IMAGE', 'SCAN_VIDEO'] as const;
export const AvatarSourceKindSchema = z.enum(AVATAR_SOURCE_KINDS);
export type AvatarSourceKind = z.infer<typeof AvatarSourceKindSchema>;

export const AvatarDepthMeshRequestSchema = z.object({
  workspace_id: z.string().min(1),
  source_url: z.string().min(1),
  source_kind: AvatarSourceKindSchema,
  grid_size: z.number().int().min(16).max(96).optional(),
  require_face_detection: z.boolean().optional(),
});

export type AvatarDepthMeshRequest = z.infer<typeof AvatarDepthMeshRequestSchema>;

/**
 * Limb-free volumetric floating-head depth grid (`zero_bones: true`) matching
 * `buildHumanDepthHeadGeometry(depthGrid, width, height)`.
 */
export const AvatarDepthMeshResponseSchema = z
  .object({
    zero_bones: z.literal(true),
    width: z.number().int().min(16).max(96),
    height: z.number().int().min(16).max(96),
    depth_grid: z.array(z.number().min(0).max(1)),
    mesh_json_url: z.string().min(1),
    glb_url: z.string().min(1),
    albedo_url: z.string().min(1).optional(),
  })
  .superRefine((val, ctx) => {
    const expectedLen = val.width * val.height;
    if (val.depth_grid.length !== expectedLen) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `depth_grid length (${val.depth_grid.length}) must equal width * height (${expectedLen})`,
        path: ['depth_grid'],
      });
    }
  });

export type AvatarDepthMeshResponse = z.infer<typeof AvatarDepthMeshResponseSchema>;
