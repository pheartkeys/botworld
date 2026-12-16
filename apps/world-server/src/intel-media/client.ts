import {
  AvatarDepthMeshRequestSchema,
  AvatarDepthMeshResponseSchema,
  BrandDnaExtractRequestSchema,
  BrandDnaProfileSchema,
  CREATIVE_GRID_POSITIONS,
  CREATIVE_MODES,
  CreativeFormatSchema,
  CreativeRenderResponseSchema,
  ResearchHarvestRequestSchema,
  ResearchHarvestResponseSchema,
  ResearchItemSchema,
  VideoClipAndScoreRequestSchema,
  VideoClipAndScoreResponseSchema,
  type AvatarDepthMeshRequest,
  type AvatarDepthMeshResponse,
  type BrandDnaExtractRequest,
  type BrandDnaProfile,
  type CreativeGridPosition,
  type CreativeRenderRequest,
  type CreativeRenderResponse,
  type ResearchHarvestRequest,
  type ResearchHarvestResponse,
  type VideoClipAndScoreRequest,
  type VideoClipAndScoreResponse,
} from '@botworld/shared';
import { z } from 'zod';

const DEFAULT_TIMEOUT_MS = 15_000;
const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const WorkspaceIdSchema = z
  .string()
  .regex(WORKSPACE_ID_RE, 'workspace_id must match ^[A-Za-z0-9_-]{1,64}$');

export interface IntelMediaClientConfig {
  baseUrl: string;
  internalToken: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface IntelMediaCallOptions {
  timeoutMs?: number;
}

export type IntelMediaBrandDnaProfile = BrandDnaProfile & {
  tagline?: string;
};

export type IntelMediaGridPosition =
  | CreativeGridPosition
  | 'middle_left'
  | 'middle_right';

export type IntelMediaCreativeRenderInput = Omit<
  CreativeRenderRequest,
  'mode' | 'brand_dna' | 'grid_position'
> & {
  mode?: CreativeRenderRequest['mode'] | 'BRAND_CREATIVE';
  brand_dna: IntelMediaBrandDnaProfile;
  grid_position?: IntelMediaGridPosition;
  subheadline?: string;
  prompt_override?: string;
};

export type IntelMediaCreativeRenderResult = CreativeRenderResponse & {
  format_id?: z.infer<typeof CreativeFormatSchema>;
  photo_style_id?: string;
  foreground_hex?: string;
  background_hex?: string;
  wcag_contrast_ratio?: number;
};

export type IntelMediaVideoClipResult = VideoClipAndScoreResponse & {
  subtitle_ass_url?: string;
  duration_sec?: number;
  caption_style_applied?: string;
  face_tracking_mode?: 'yunet_onnx' | 'center_fallback';
};

export type IntelMediaResearchHarvestResult = ResearchHarvestResponse & {
  message?: string;
};

export type IntelMediaAvatarDepthMeshResult = AvatarDepthMeshResponse & {
  workspace_id?: string;
};

const ExtendedBrandDnaProfileSchema = BrandDnaProfileSchema.extend({
  tagline: z.string().optional(),
});

const ExtendedCreativeGridPositionSchema = z.enum([
  ...CREATIVE_GRID_POSITIONS,
  'middle_left',
  'middle_right',
]);

const ExtendedResearchHarvestRequestSchema = ResearchHarvestRequestSchema.extend({
  workspace_id: WorkspaceIdSchema,
});

const ExtendedBrandDnaExtractRequestSchema = BrandDnaExtractRequestSchema.extend({
  workspace_id: WorkspaceIdSchema,
});

const ExtendedVideoClipAndScoreRequestSchema = VideoClipAndScoreRequestSchema.extend({
  workspace_id: WorkspaceIdSchema,
});

const ExtendedAvatarDepthMeshRequestSchema = AvatarDepthMeshRequestSchema.extend({
  workspace_id: WorkspaceIdSchema,
});

const ExtendedResearchHarvestResponseSchema = ResearchHarvestResponseSchema.extend({
  message: z.string().optional(),
  items: z.array(
    ResearchItemSchema.extend({
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

const ExtendedCreativeRenderRequestSchema = z.object({
  workspace_id: WorkspaceIdSchema,
  mode: z.enum([...CREATIVE_MODES, 'BRAND_CREATIVE']).optional(),
  format_id: CreativeFormatSchema,
  photo_style_id: z.string().min(1).optional(),
  prefer_runner_gpu: z.boolean().optional(),
  runner_gpu_url: z.string().min(1).optional(),
  brand_dna: ExtendedBrandDnaProfileSchema,
  headline: z.string().min(1),
  subheadline: z.string().min(1).optional(),
  cta: z.string().min(1).optional(),
  prompt_override: z.string().min(1).optional(),
  grid_position: ExtendedCreativeGridPositionSchema.optional(),
});

const ExtendedCreativeRenderResponseSchema = CreativeRenderResponseSchema.extend({
  format_id: CreativeFormatSchema.optional(),
  photo_style_id: z.string().min(1).optional(),
  foreground_hex: z.string().min(1).optional(),
  background_hex: z.string().min(1).optional(),
  wcag_contrast_ratio: z.number().nonnegative().optional(),
});

const ExtendedVideoClipAndScoreResponseSchema = VideoClipAndScoreResponseSchema.extend({
  subtitle_ass_url: z.string().min(1).optional(),
  duration_sec: z.number().nonnegative().optional(),
  caption_style_applied: z.string().min(1).optional(),
  face_tracking_mode: z.enum(['yunet_onnx', 'center_fallback']).optional(),
});

const ExtendedAvatarDepthMeshResponseSchema = AvatarDepthMeshResponseSchema.and(
  z.object({
    workspace_id: z.string().min(1).optional(),
  }),
);

export class IntelMediaClientError extends Error {
  override readonly name = 'IntelMediaClientError';

  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    public readonly endpoint: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function validateIntelMediaBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('IntelMediaClient requires a non-empty baseUrl');
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`IntelMediaClient received invalid baseUrl: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `IntelMediaClient baseUrl must use http: or https: (received ${parsed.protocol})`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('IntelMediaClient baseUrl must not contain embedded credentials');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error(
      'IntelMediaClient baseUrl must not contain query strings or hash fragments',
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function defaultErrorCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'INTEL_MEDIA_BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED_INTERNAL_TOKEN';
    case 403:
      return 'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN';
    case 404:
      return 'ARTIFACT_NOT_FOUND';
    case 422:
      return 'INTEL_MEDIA_VALIDATION_ERROR';
    default:
      return status >= 500 ? 'INTEL_MEDIA_UPSTREAM_ERROR' : 'INTEL_MEDIA_HTTP_ERROR';
  }
}

function extractWorkerErrorPayload(
  rawBody: string,
  status: number,
): { code: string; message: string; details?: unknown } {
  const fallbackCode = defaultErrorCodeForStatus(status);
  if (!rawBody.trim()) {
    return {
      code: fallbackCode,
      message: `Intel-Media worker returned HTTP ${status}`,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return {
      code: fallbackCode,
      message: `Intel-Media worker returned HTTP ${status}: ${rawBody.slice(0, 240)}`,
    };
  }

  if (parsedJson && typeof parsedJson === 'object') {
    const record = parsedJson as Record<string, unknown>;
    const detail = record.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      const detailObj = detail as Record<string, unknown>;
      const code =
        typeof detailObj.code === 'string' && detailObj.code.trim().length > 0
          ? detailObj.code
          : fallbackCode;
      const message =
        typeof detailObj.message === 'string' && detailObj.message.trim().length > 0
          ? detailObj.message
          : `Intel-Media worker returned HTTP ${status}`;
      return { code, message, details: detail };
    }
    if (Array.isArray(detail)) {
      const msg = detail
        .map((item) =>
          item && typeof item === 'object' && 'msg' in item
            ? String((item as { msg: unknown }).msg)
            : JSON.stringify(item),
        )
        .join('; ');
      return {
        code: fallbackCode,
        message: msg || `Intel-Media validation error (HTTP ${status})`,
        details: detail,
      };
    }
    const code =
      typeof record.code === 'string' && record.code.trim().length > 0
        ? record.code
        : fallbackCode;
    const message =
      typeof record.message === 'string' && record.message.trim().length > 0
        ? record.message
        : `Intel-Media worker returned HTTP ${status}`;
    return { code, message, details: parsedJson };
  }

  return {
    code: fallbackCode,
    message: `Intel-Media worker returned HTTP ${status}`,
  };
}

function assertMatchingResponseWorkspaceId(
  endpoint: string,
  expectedWorkspaceId: string,
  actualWorkspaceId: string | undefined,
): void {
  if (actualWorkspaceId !== undefined && actualWorkspaceId !== expectedWorkspaceId) {
    throw new IntelMediaClientError(
      'CROSS_WORKSPACE_ARTIFACT_FORBIDDEN',
      403,
      endpoint,
      `Intel-Media worker response workspace_id "${actualWorkspaceId}" does not match requested workspace "${expectedWorkspaceId}"`,
    );
  }
}

function isTimeoutOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String((err as { name: unknown }).name) : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * Typed HTTP bridge from `world-server` to the isolated Python FastAPI
 * `services/intel-media` worker using `x-internal-token` authentication,
 * request/response Zod validation, request timeouts, and structured error mapping.
 */
export class IntelMediaClient {
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: IntelMediaClientConfig) {
    this.baseUrl = validateIntelMediaBaseUrl(config.baseUrl);
    const trimmedToken =
      typeof config.internalToken === 'string' ? config.internalToken.trim() : '';
    if (!trimmedToken) {
      throw new Error('IntelMediaClient requires a non-empty internalToken');
    }
    this.internalToken = trimmedToken;

    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('IntelMediaClient timeoutMs must be a positive finite number');
    }
    this.defaultTimeoutMs = timeoutMs;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
  }

  async harvestResearch(
    input: ResearchHarvestRequest,
    options?: IntelMediaCallOptions,
  ): Promise<IntelMediaResearchHarvestResult> {
    const parsedReq = this.parseRequest(
      ExtendedResearchHarvestRequestSchema,
      input,
      '/internal/research/harvest',
    );
    const result = await this.postJson(
      '/internal/research/harvest',
      parsedReq,
      ExtendedResearchHarvestResponseSchema,
      options,
    );
    assertMatchingResponseWorkspaceId(
      '/internal/research/harvest',
      parsedReq.workspace_id,
      result.workspace_id,
    );
    return result;
  }

  async extractBrandDna(
    input: BrandDnaExtractRequest,
    options?: IntelMediaCallOptions,
  ): Promise<IntelMediaBrandDnaProfile> {
    const parsedReq = this.parseRequest(
      ExtendedBrandDnaExtractRequestSchema,
      input,
      '/internal/brand-dna/extract',
    );
    const result = await this.postJson(
      '/internal/brand-dna/extract',
      parsedReq,
      ExtendedBrandDnaProfileSchema,
      options,
    );
    assertMatchingResponseWorkspaceId(
      '/internal/brand-dna/extract',
      parsedReq.workspace_id,
      result.workspace_id,
    );
    return result;
  }

  async renderCreative(
    input: IntelMediaCreativeRenderInput,
    options?: IntelMediaCallOptions,
  ): Promise<IntelMediaCreativeRenderResult> {
    const parsedReq = this.parseRequest(
      ExtendedCreativeRenderRequestSchema,
      input,
      '/internal/creative/render',
    );
    return this.postJson(
      '/internal/creative/render',
      parsedReq,
      ExtendedCreativeRenderResponseSchema,
      options,
    );
  }

  async clipAndScoreVideo(
    input: VideoClipAndScoreRequest,
    options?: IntelMediaCallOptions,
  ): Promise<IntelMediaVideoClipResult> {
    const parsedReq = this.parseRequest(
      ExtendedVideoClipAndScoreRequestSchema,
      input,
      '/internal/video/clip-and-score',
    );
    return this.postJson(
      '/internal/video/clip-and-score',
      parsedReq,
      ExtendedVideoClipAndScoreResponseSchema,
      options,
    );
  }

  async buildAvatarDepthMesh(
    input: AvatarDepthMeshRequest,
    options?: IntelMediaCallOptions,
  ): Promise<IntelMediaAvatarDepthMeshResult> {
    const parsedReq = this.parseRequest(
      ExtendedAvatarDepthMeshRequestSchema,
      input,
      '/internal/avatar/depth-mesh',
    );
    const result = await this.postJson(
      '/internal/avatar/depth-mesh',
      parsedReq,
      ExtendedAvatarDepthMeshResponseSchema,
      options,
    );
    assertMatchingResponseWorkspaceId(
      '/internal/avatar/depth-mesh',
      parsedReq.workspace_id,
      result.workspace_id,
    );
    return result;
  }

  async healthCheck(
    options?: IntelMediaCallOptions,
  ): Promise<{ status: string; service?: string }> {
    return this.requestJson(
      'GET',
      '/healthz',
      undefined,
      z.object({
        status: z.string().min(1),
        service: z.string().optional(),
      }),
      options,
    );
  }

  private parseRequest<T>(
    schema: z.ZodType<T>,
    input: unknown,
    endpoint: string,
  ): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      throw new IntelMediaClientError(
        'INVALID_INTEL_MEDIA_REQUEST',
        400,
        endpoint,
        `Invalid request payload for ${endpoint}: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        parsed.error.issues,
      );
    }
    return parsed.data;
  }

  private async postJson<TRes>(
    endpoint: string,
    payload: unknown,
    responseSchema: z.ZodType<TRes>,
    options?: IntelMediaCallOptions,
  ): Promise<TRes> {
    return this.requestJson('POST', endpoint, payload, responseSchema, options);
  }

  private async requestJson<TRes>(
    method: 'GET' | 'POST',
    endpoint: string,
    payload: unknown,
    responseSchema: z.ZodType<TRes>,
    options?: IntelMediaCallOptions,
  ): Promise<TRes> {
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError('timeoutMs must be a positive finite number');
    }

    const url = `${this.baseUrl}${endpoint}`;
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(
          new IntelMediaClientError(
            'INTEL_MEDIA_TIMEOUT',
            504,
            endpoint,
            `Intel-Media request to ${endpoint} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
    });
    timeoutPromise.catch(() => {});

    const fetchAndReadPromise = Promise.resolve().then(async () => {
      const response = await this.fetchImpl(url, {
        method,
        redirect: 'error',
        headers: {
          accept: 'application/json',
          'x-internal-token': this.internalToken,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}),
        signal: controller.signal,
      });
      const rawText = await response.text();
      return { response, rawText };
    });
    fetchAndReadPromise.catch(() => {});

    let response: Response;
    let rawText: string;
    try {
      const result = await Promise.race([fetchAndReadPromise, timeoutPromise]);
      response = result.response;
      rawText = result.rawText;
    } catch (err) {
      if (err instanceof IntelMediaClientError) {
        throw err;
      }
      if (timedOut || isTimeoutOrAbortError(err)) {
        throw new IntelMediaClientError(
          'INTEL_MEDIA_TIMEOUT',
          504,
          endpoint,
          `Intel-Media request to ${endpoint} timed out after ${timeoutMs}ms`,
        );
      }
      throw new IntelMediaClientError(
        'INTEL_MEDIA_UNAVAILABLE',
        503,
        endpoint,
        `Intel-Media worker request to ${endpoint} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
    if (!response.ok) {
      const extracted = extractWorkerErrorPayload(rawText, response.status);
      throw new IntelMediaClientError(
        extracted.code,
        response.status,
        endpoint,
        extracted.message,
        extracted.details,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new IntelMediaClientError(
        'INVALID_INTEL_MEDIA_RESPONSE',
        502,
        endpoint,
        `Intel-Media worker returned invalid JSON from ${endpoint}`,
      );
    }

    const validated = responseSchema.safeParse(rawJson);
    if (!validated.success) {
      throw new IntelMediaClientError(
        'INVALID_INTEL_MEDIA_RESPONSE',
        502,
        endpoint,
        `Intel-Media response from ${endpoint} failed schema validation: ${validated.error.issues.map((i) => i.message).join('; ')}`,
        validated.error.issues,
      );
    }

    return validated.data;
  }
}
