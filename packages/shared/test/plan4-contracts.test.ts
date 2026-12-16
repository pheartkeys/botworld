import { describe, expect, it } from 'vitest';
import {
  AvatarDepthMeshRequestSchema,
  AvatarDepthMeshResponseSchema,
  BrandDnaExtractRequestSchema,
  BrandDnaProfileSchema,
  CREATIVE_FORMATS,
  CreativeRenderRequestSchema,
  CreativeRenderResponseSchema,
  RESEARCH_CHANNELS,
  ResearchHarvestRequestSchema,
  ResearchHarvestResponseSchema,
  VideoClipAndScoreRequestSchema,
  VideoClipAndScoreResponseSchema,
} from '../src/index.js';

describe('Plan 4 shared contracts (Intel-Media Foundry: 15 Channels, BrandDNA, Creative/Video, Volumetric Head)', () => {
  it('locks all 15 research channels and 8 creative platform formats', () => {
    expect(RESEARCH_CHANNELS).toHaveLength(15);
    expect(RESEARCH_CHANNELS).toEqual([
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
    ]);
    expect(CREATIVE_FORMATS).toHaveLength(8);
    expect(CREATIVE_FORMATS).toEqual([
      'instagram_feed',
      'instagram_story',
      'linkedin_post',
      'facebook_ad',
      'x_post',
      'web_banner',
      'email_header',
      'youtube_thumbnail',
    ]);
  });

  it('validates research harvest, BrandDNA extraction, creative render, and video clip-and-score payloads', () => {
    const req = ResearchHarvestRequestSchema.parse({
      workspace_id: 'ws-1',
      channel: 'web',
      query: 'autonomous outbound',
      limit: 5,
    });
    expect(req.channel).toBe('web');

    const res = ResearchHarvestResponseSchema.parse({
      workspace_id: 'ws-1',
      channel: 'xiaohongshu',
      status: 'NEED_LOGIN',
      error_code: 'CDP_OPT_IN_REQUIRED',
      items: [],
    });
    expect(res.status).toBe('NEED_LOGIN');

    const dnaReq = BrandDnaExtractRequestSchema.parse({
      workspace_id: 'ws-1',
      url: 'https://acme.example',
    });
    expect(dnaReq.url).toBe('https://acme.example');

    const dna = BrandDnaProfileSchema.parse({
      url: 'https://acme.example',
      brand_name: 'Acme Flow',
      primary_colors: ['#0f172a', '#38bdf8'],
      secondary_colors: ['#f59e0b'],
      fonts: ['Inter', 'JetBrains Mono'],
      tone_of_voice: 'Direct',
      key_messages: ['Ship Ops 3x Faster'],
      screenshot_url: 's3://botworld-artifacts/ws-1/brand-dna/shot.png',
    });
    expect(dna.primary_colors).toEqual(['#0f172a', '#38bdf8']);

    const creativeReq = CreativeRenderRequestSchema.parse({
      workspace_id: 'ws-1',
      mode: 'PHOTO_STUDIO',
      format_id: 'instagram_story',
      photo_style_id: 'studio_clean_marble',
      prefer_runner_gpu: true,
      brand_dna: dna,
      headline: 'Ship Ops 3x Faster',
      cta: 'Run Audit',
      grid_position: 'bottom_left',
    });
    expect(creativeReq.format_id).toBe('instagram_story');

    const creativeRes = CreativeRenderResponseSchema.parse({
      image_url: 's3://botworld-artifacts/ws-1/creative/story.png',
      provider_used: 'CPU_SYNTHETIC_FALLBACK',
      width: 1080,
      height: 1920,
    });
    expect(creativeRes.width).toBe(1080);

    const videoReq = VideoClipAndScoreRequestSchema.parse({
      workspace_id: 'ws-1',
      source_video_url: 's3://botworld-artifacts/ws-1/raw/demo.mp4',
      start_sec: 0,
      end_sec: 3,
      transcript_words: [{ word: 'Ship', start: 0.1, end: 0.5 }],
    });
    expect(videoReq.end_sec).toBe(3);

    const videoRes = VideoClipAndScoreResponseSchema.parse({
      clip_video_url: 's3://botworld-artifacts/ws-1/shorts/demo-916.mp4',
      width: 1080,
      height: 1920,
      overall_score: 86.5,
      predicted_retention_curve: [{ second: 1, retention_pct: 92 }],
      captions: [{ text: 'Ship faster', start: 0.1, end: 1.0 }],
    });
    expect(videoRes.overall_score).toBe(86.5);
  });

  it('enforces zero-bones, bounded [0,1] depth_grid, and width*height length on AvatarDepthMeshResponseSchema', () => {
    const meshReq = AvatarDepthMeshRequestSchema.parse({
      workspace_id: 'ws-1',
      source_url: 's3://botworld-artifacts/ws-1/avatars/founder.png',
      source_kind: 'SELFIE_IMAGE',
      grid_size: 16,
    });
    expect(meshReq.source_kind).toBe('SELFIE_IMAGE');

    const validGrid = Array.from({ length: 16 * 16 }, () => 0.5);
    const meshRes = AvatarDepthMeshResponseSchema.parse({
      zero_bones: true,
      width: 16,
      height: 16,
      depth_grid: validGrid,
      mesh_json_url: 's3://botworld-artifacts/ws-1/avatars/founder.mesh.json',
      glb_url: 's3://botworld-artifacts/ws-1/avatars/founder.glb',
    });
    expect(meshRes.zero_bones).toBe(true);
    expect(meshRes.depth_grid).toHaveLength(256);

    expect(() =>
      AvatarDepthMeshResponseSchema.parse({
        zero_bones: true,
        width: 16,
        height: 16,
        depth_grid: [0.5, 0.5],
        mesh_json_url: 's3://botworld-artifacts/ws-1/avatars/founder.mesh.json',
        glb_url: 's3://botworld-artifacts/ws-1/avatars/founder.glb',
      }),
    ).toThrow();

    expect(() =>
      AvatarDepthMeshResponseSchema.parse({
        zero_bones: true,
        width: 16,
        height: 16,
        depth_grid: Array.from({ length: 256 }, () => 1.5),
        mesh_json_url: 's3://botworld-artifacts/ws-1/avatars/founder.mesh.json',
        glb_url: 's3://botworld-artifacts/ws-1/avatars/founder.glb',
      }),
    ).toThrow();
  });
});
